import { browser } from 'wxt/browser';
import { sendChecked } from './dispatch';
import { chooseRetry } from './retry-menu';
import { ACTION_SELECTOR, closestAcross, documentOptedOut, editorSource, focusControl, renderedSource, visible, type InputScope } from './source-policy';
import { selectionFor, textNodesIn } from './selection-range';
import { pageAddress } from '@/lib/context-service';
import { getLanguage } from '@/lib/languages';
import { changedSymbol } from './text-projection';
import { hasMarkup, sameMarkers, stripMarkup } from '@/lib/markup';
import { IDLE_PAGE_STATE, type PageState, type ReadingEntry, type TranslateResponse } from '@/lib/messages';
import { resolveEngine, retryChoices } from '@/lib/router';
import type { EffectiveSettings } from '@/lib/rules';
import { canonicalJson } from '@/lib/settings';
import { changedFigures, changedQuantities, hasOwnScript, sameText, scriptVerdict } from '@/lib/text-filter';
import { createChangeTracker, topmost } from './change-tracker';
import { TRANSLATION_TAG, type Host, type Passage, type SourceText } from './model';
import { readPageText } from './page-text';
import { composedContains, createPlayerBoundary, parentAcross, renderedIn, type PlayerBoundary } from './player-boundary';
import { readingOrder } from './reading-order';
import { readingText } from './reading-text';
import { createPresenter, type Output, type View } from './presenter';
import { RENDER } from './in-place-styles';
import { createLateRootWatch, createRevealWatch } from './reveal-watch';
import { createSegmenter } from './segmenter';
import { findSiteRule, mergeSiteRule, type SiteRule } from './site-rules';
import { isFullscreen, OVERLAY_TAG, readableAround } from './overlay';
import { appearanceCss, injectStyle, removeStyle } from './styles';
import { createViewportGate, type ViewportGate } from './viewport-gate';
import { createWorkQueue } from './work-queue';
import { t } from '@/lib/i18n';

type State = 'pending' | 'queued' | 'loading' | 'done' | 'error' | 'skipped';

interface Item {
  passage: Passage;
  state: State;
  output: Output;
  translation?: string;
  error?: string;
  /** Bound to this failed item for one attempt only. */
  retryEngine?: string;
  /** Element watched for visibility while the item waits. */
  target: Element | null;
  /** Source is gone or changed; nothing may render this item any more. */
  dead: boolean;
  reinserts: number;
  copies?: MutationObserver;
  maskedCopy?: boolean;
  /** Explicitly requested by the user: always translate and always show the result. */
  forced?: boolean;
  previewed?: boolean;
  markerMismatch?: boolean;
  /** A failed answer may be previewed with a warning on an explicit selection only. */
  incomplete?: string;
  /** Sent without the page being read: too little needed a model so far for a reading to pay off. */
  direct?: boolean;
  /** Send just this text, without a page reading, title or neighbours. */
  isolated?: boolean;
}

interface ScanTask {
  host: Host;
  /** Also scan the hosts nested in it. */
  deep: boolean;
}

/** Batch size when the engine cannot be told; otherwise a batch is what one request to it takes. */
const BATCH_ITEMS = 40;
const BATCH_CHARS = 5000;
const MAX_IN_FLIGHT = 4;
/** Translations remembered on the page during one run; an endless feed would otherwise grow it for ever. */
const PAGE_CACHE_LIMIT = 4000;
/**
 * Reading a page costs about as much as translating a screenful of it. It pays off once this
 * much text has needed a model; a short post or two on a page is sent without it.
 */
const READ_MIN_CHARS = 1000;
/** A page may put up a placeholder title while it loads; a title is taken once it has stood this long. */
const TITLE_SETTLE_MS = 1000;
const TITLE_SETTLE_MAX_MS = 5000;
const MUTATION_DELAY_MS = 300;
const MAX_REINSERTS = 3;
const STATE_NOTIFY_MS = 250;
/** Translation does not wait longer than this for the page to be read. */
const CONTEXT_WAIT_MS = 10_000;
/** Asking what is already known of a page is answered locally; this only guards against no answer at all. */
const CONTEXT_LOOKUP_MS = 2000;
/** A site that swaps pages without loading needs a moment to put the new one up. */
const NAVIGATION_SETTLE_MS = 1000;
const NEIGHBOUR_CHARS = 300;
const NEIGHBOUR_HOPS = 4;
/** Long enough for the browser's language detector to be worth asking. */
const MIN_DETECT_CHARS = 24;

interface ParagraphTarget {
  host: Host;
  passage: Passage;
  item?: Item;
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function isShown(target: ParagraphTarget): boolean {
  return !!target.item?.output.shown || !!target.item?.previewed;
}

type Preview = (source: string, translation: string, valid: () => boolean) => (() => void) | undefined;

function readableTranslation({ passage, translation }: Item): string {
  return readingText(passage, translation ?? '');
}

/** A missing local command or formula cannot be put back at a guessed position.
 * A decorative image is allowed to disappear, as before. */
function lostLocalText(passage: Passage, value: string): boolean {
  const needed = new Set<number>();
  for (const [id, part] of passage.parts) if (part.atom && (part.words || part.formula)) needed.add(id);
  if (!needed.size) return false;
  let invalid = false;
  stripMarkup(value, id => {
    const part = passage.parts.get(id);
    if (!part?.atom || ((part.words || part.formula) && !needed.delete(id))) invalid = true;
    return '';
  });
  return invalid || needed.size > 0;
}

/** The topmost element at a point, looking through open shadow roots. */
function deepElementFromPoint(x: number, y: number): Element | null {
  let element = document.elementFromPoint(x, y);
  while (element?.shadowRoot) {
    const inner = element.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === element) break;
    element = inner;
  }
  return element;
}

/** Whether a root of the set is the host or above it, shadow trees included. */
function isCovered(host: Host, roots: Pick<ReadonlySet<Host>, 'has'>): boolean {
  for (let node: Node | null = host; node; node = node.parentNode ?? (node instanceof ShadowRoot ? node.host : null)) {
    if (roots.has(node as Host)) return true;
  }
  return false;
}

/** A newly mounted article may have a linked title immediately followed
 * by prose. Leave standalone commands, menus and active targets untouched. */
function articleLink({ host, sources, envelope }: Passage): boolean {
  if (!(host instanceof HTMLElement) || !/^h[1-6]$/.test(host.localName) ||
      !(host.parentNode instanceof ShadowRoot) || host.nextElementSibling?.localName !== 'p' ||
      sources.length !== 1 || !(envelope instanceof HTMLAnchorElement) || envelope.parentElement !== host ||
      sources[0]!.link !== envelope || !/^https?:$/.test(envelope.protocol) ||
      envelope.matches('[role],[onclick],[tabindex],[aria-controls],[aria-haspopup],[download]') ||
      envelope.onclick || host.parentNode.host.matches(':hover,:focus-within')) return false;
  return !closestAcross(host, ACTION_SELECTOR + ',nav,header,footer,menu,dialog,[role],[tabindex],[popover]');
}

/** Text is as editable as what it sits in. */
function isEditable(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return element instanceof HTMLElement && element.isContentEditable;
}

function holdsEditor(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  for (const inner of node.querySelectorAll('[contenteditable]')) if (isEditable(inner)) return true;
  return false;
}

/** The matches under root and inside the open shadow trees there, with those trees. */
function matchesDeep(root: ParentNode, selector: string): { matches: Element[]; roots: ShadowRoot[] } {
  const matches = [...root.querySelectorAll(selector)];
  const roots: ShadowRoot[] = [];
  const visit = (element: Element) => {
    const inner = element.shadowRoot;
    if (!inner || element.localName === OVERLAY_TAG) return;
    roots.push(inner);
    for (const found of inner.querySelectorAll(selector)) matches.push(found);
    for (const below of inner.querySelectorAll('*')) visit(below);
  };
  if (root instanceof Element) visit(root);
  for (const element of root.querySelectorAll('*')) visit(element);
  return { matches, roots };
}

/**
 * Which item each passage of a host carries on: the one with the same words made of the same nodes; failing
 * that, one whose nodes have all left the host, where as many left as arrived, taken in order. Two paragraphs
 * with the same words are never taken for each other, however their list is ordered.
 */
function continued(host: Host, items: readonly Item[], passages: readonly Passage[]): Map<Passage, Item> {
  const result = new Map<Passage, Item>();
  if (items.length === 0) return result;
  const byNode = new Map<Node, Item>();
  for (const item of items) for (const node of item.passage.nodes) byNode.set(node, item);
  const free = new Set(items);
  const arrived = new Map<string, Passage[]>();
  for (const passage of passages) {
    let same: Item | undefined;
    for (const node of passage.nodes) {
      const item = byNode.get(node);
      if (!item || !free.has(item) || item.passage.text !== passage.text) continue;
      same = item;
      break;
    }
    if (same) {
      free.delete(same);
      result.set(passage, same);
    } else {
      const list = arrived.get(passage.text);
      if (list) list.push(passage);
      else arrived.set(passage.text, [passage]);
    }
  }
  if (arrived.size === 0) return result;
  const left = new Map<string, Item[]>();
  for (const item of free) {
    if (!arrived.has(item.passage.text) || item.passage.nodes.some((node) => node.parentNode === host)) continue;
    const list = left.get(item.passage.text);
    if (list) list.push(item);
    else left.set(item.passage.text, [item]);
  }
  for (const [words, gone] of left) {
    const come = arrived.get(words)!;
    if (come.length === gone.length) come.forEach((passage, index) => result.set(passage, gone[index]!));
  }
  return result;
}

export class PageTranslator {
  /** The whole page is being translated, as opposed to single requested paragraphs. */
  active = false;
  /** Observers and styles are in place; true for a whole page or a single paragraph. */
  private running = false;
  private settings: EffectiveSettings;
  private generation = 0;
  private rule: SiteRule | undefined;
  // A deliberate point outside a built-in post filter is about this exact
  // passage. A later rescan must not inherit that permission for new text.
  private readonly pointed = new Set<Passage>();
  private readonly presenter = createPresenter(() => ({
    language: getLanguage(this.settings.targetLang),
    style: this.settings.displayStyle,
    translationOnly: this.settings.displayMode === 'translationOnly',
    fontScale: this.settings.fontScale,
    color: this.settings.translationColor,
    custom: !!this.settings.extraCss,
  }), (output) => {
    const item = this.itemByOutput.get(output);
    if (item && !item.dead) this.render(item);
  }, () => {
    this.segmenter.beginPass();
    return output => {
      const item = this.itemByOutput.get(output);
      return this.running && !!item && !item.dead && item.state === 'done' &&
        this.safePassage(item.passage, item.forced) && this.segmenter.copiesVisible(item.passage);
    };
  });
  private readonly segmenter = this.makeSegmenter(true);

  // Validating a popup snapshot must never register a hidden element for
  // rediscovery. A newly scheduled scan could submit unrelated text.
  private makeSegmenter(watch: boolean) {
    return createSegmenter({
      excluded: (el) => this.guard.isPlayer(el) || (!!this.rule?.exclude && el.matches(this.rule.exclude)),
      contentOnly: () => this.settings.range === 'main',
      minLength: () => this.settings.minChars,
      readText: (node) => this.presenter.readText(node),
      ownsTranslation: element => !!this.presenter.outputOf(element),
      hidden: (el) => { if (watch) this.gate?.whenShown(el); },
      invisible: (el, waitForText) => {
        if (watch && this.running) this.reveals.watch(el, waitForText);
      },
      shadow: (root) => { if (watch) this.watchShadowRoot(root); },
      revealedWrapper: (host) => !!this.lateAreas?.has(host),
      pendingComponent: (host, inline) => {
        if (watch && this.active) this.lateRoots.watch(host, inline);
      },
    });
  }
  private readonly tracker = createChangeTracker({
    edited: (node) => this.presenter.pageEdited(node),
    inUse: (element) => !!this.presenter.outputOf(element),
    changed: () => {
      this.presenter.menuChanged();
      this.guardStale = true;
      this.scheduleMutations();
    },
  });
  private readonly reveals = createRevealWatch({
    revealed: (elements) => {
      for (const element of elements) this.tracker.add(element);
      this.scheduleMutations();
    },
  });
  private readonly lateRoots = createLateRootWatch(root => {
    if (!this.active || this.shadowRoots.has(root)) return;
    (this.lateAreas ??= new WeakSet()).add(root);
    this.tracker.redistribute(root);
    this.scheduleMutations();
  });
  /** The page changed since every video's box was last read. */
  private guardStale = false;
  /** Players found while boxes are still being read, so that nothing is written in between. */
  private foundPlayers: Element[] | null = null;
  /** Scans in short slices, so turning translation on for a huge page never blocks input for long. */
  private readonly scanning = createWorkQueue<ScanTask>({
    work: (task) => this.scan(task),
    beforeSlice: () => this.segmenter.beginPass(),
    paused: () => !this.running || isFullscreen(),
  });

  private items = new Map<Host, Item[]>();
  private itemByOutput = new WeakMap<Output, Item>();
  private readonly readingIds = new WeakMap<Output, number>();
  private nextReadingId = 1;
  private waiting = new Map<Element, Set<Item>>();
  private queue: Item[] = [];
  private inFlight = 0;
  private flushTimer: number | undefined;
  private cache = new Map<string, string>();

  private deferred = new Set<Item>();
  private selected = new Set<Item>();
  private preview?: { items: Item[]; show: Preview; close?: () => void };
  /** What changed in this task; drawn together at its end, so reading and writing the page never alternate. */
  private toDraw = new Set<Item>();
  private mutationTimer: number | undefined;

  private shadowRoots = new Set<ShadowRoot>();
  private introPairs = new WeakMap<Element, Element[]>();
  private gate: ViewportGate | null = null;

  private contextKey: string | undefined;
  /** Paragraphs showing an answer the cache gave while the page was unread, to be looked at again once it is read. */
  private probed = new Set<Item>();
  /** The texts of such answers: another paragraph with the same words gets the same treatment. */
  private provisional = new Set<string>();
  private contextStatus: PageState['context'] = 'none';
  /** Characters that needed a model while the page was unread, each text once. */
  private demand = 0;
  private demanded = new Set<string>();
  private contextSummary = '';
  /** Pending while the page is being read; flushing waits for it. */
  private contextReady: Promise<void> | null = null;
  /** Counts readings, so the answer for a page left behind is not taken for the current one. */
  private contextRun = 0;
  private lastError = '';
  private failureRevision = 0;
  private language = '';
  private stateTimer: number | undefined;
  private originalTitle: string | null = null;
  /** The title as we set it; the page's own later title is never overwritten. */
  private translatedTitle: string | null = null;
  /** A title translation that came due while something was fullscreen. */
  private titleDeferred = false;
  /** The page this engine last looked at; sites may swap pages without loading. */
  private address = pageAddress(location.href);
  /** Counts page swaps, so answers for the page left behind are not remembered for the new one. */
  private pageEpoch = 0;
  /** The settings are being brought in line with a swapped page; reading it waits until it settles. */
  private settling = false;
  private navigationTimer: number | undefined;
  /**
   * Asked for while something was fullscreen. Nothing on the page changes during fullscreen,
   * so these are kept and done on the way out: translation on or off, everything put back,
   * and the settings that arrived.
   */
  private heldActive: boolean | null = null;
  private heldRestore = false;
  /** Several steps are being carried out as one; their state is reported once, at the end. */
  private quiet = false;
  private heldSettings: EffectiveSettings | null = null;

  constructor(
    settings: EffectiveSettings,
    private readonly isTop: boolean,
    private readonly onStateChange: (state: PageState) => void,
    /** The address changed without a load; the caller brings the settings in line with it. */
    private readonly onNavigate: () => void = () => undefined,
    private readonly guard: PlayerBoundary = createPlayerBoundary(),
    private readonly automatic: () => boolean = () => false,
    private readonly onFrameScopeChange: () => void = () => undefined,
  ) {
    this.settings = settings;
    this.rule = this.buildRule();
    // A player found anywhere, by this or by the selection, loses whatever was translated or queued inside it.
    guard.onFound((boxes) => {
      if (this.foundPlayers) this.foundPlayers.push(...boxes);
      else this.leavePlayers(boxes);
    });
  }

  private buildRule() {
    return mergeSiteRule(findSiteRule(location.hostname), this.settings.include, this.settings.exclude);
  }

  setActive(active: boolean) {
    if (isFullscreen()) {
      // Starting or ending a translation changes the page, so it waits for the way out. A
      // restore asked for earlier stays in place and comes first; this is what follows it.
      const base = this.heldRestore ? false : this.active;
      const held = active === base ? null : active;
      if (held === this.heldActive) return;
      this.heldActive = held;
      this.holdForFullscreen();
      this.notify();
      return;
    }
    if (active === this.active) return;
    if (active) this.start();
    else this.stop();
    this.notify();
  }

  /** Back to the page as it was: the whole translation and paragraphs translated by themselves alike. */
  restore() {
    if (isFullscreen()) {
      // Whatever was asked for before, this is the last word: put back, and nothing switched on after it.
      const restore = this.heldRestore || this.running;
      if (restore === this.heldRestore && this.heldActive === null) return;
      this.heldActive = null;
      this.heldRestore = restore;
      this.holdForFullscreen();
      this.notify();
      return;
    }
    if (!this.running) return;
    this.stop();
    this.notify();
  }

  private holdForFullscreen() {
    // Our own listener for this is only in place while something is being translated.
    // A same-origin parent may be the only document receiving the exit
    // event. This must also work after our runtime messaging is gone.
    for (const doc of [document, ...readableAround()]) {
      doc.addEventListener('fullscreenchange', this.applyHeld);
      doc.addEventListener('webkitfullscreenchange', this.applyHeld);
    }
  }

  /** On the way out of fullscreen: does what was asked for meanwhile, in an order that wastes nothing. */
  private applyHeld = () => {
    if (isFullscreen()) return;
    for (const doc of [document, ...readableAround()]) {
      doc.removeEventListener('fullscreenchange', this.applyHeld);
      doc.removeEventListener('webkitfullscreenchange', this.applyHeld);
    }
    const { heldActive: active, heldSettings: settings, heldRestore: restore } = this;
    this.heldActive = this.heldSettings = null;
    this.heldRestore = false;
    // Only where this ends is told: a state passed through on the way would be sent back to
    // every frame as an instruction, and switch off and on again what had just been set up.
    this.quiet = true;
    try {
      // Off first, so that settings which came meanwhile do not restart what is about to end.
      if (restore) this.restore();
      else if (active === false) this.setActive(false);
      if (settings) this.updateSettings(settings);
      if (active === true) this.setActive(true);
    } finally {
      this.quiet = false;
    }
    if (restore || active !== null || settings) this.notify();
  };

  /** Called in a frame when the fullscreen elsewhere in the tab has ended: no event says so here. */
  leftFullscreen() {
    this.onFullscreenChange();
  }

  /** The requested state, including a stop held until fullscreen ends. */
  get pageRequested(): boolean {
    return this.heldActive ?? (this.heldRestore ? false : this.active);
  }

  get state(): PageState {
    let total = 0;
    let done = 0;
    let failed = 0;
    let translated = 0;
    let separate = 0;
    let markerMismatch = false;
    let numericFailures = 0;
    for (const item of this.allItems()) {
      if (item.state === 'pending') continue;
      total++;
      if (item.state === 'done' || item.state === 'skipped') done++;
      else if (item.state === 'error') {
        failed++;
        if (item.markerMismatch) numericFailures++;
      }
      if (item.state === 'done') translated++;
      if (item.markerMismatch) markerMismatch = true;
      if (item.output.separate && item.output.connected) separate++;
    }
    return {
      ...IDLE_PAGE_STATE,
      active: this.pageRequested,
      total,
      done,
      failed,
      failureSet: failed ? [performance.timeOrigin, this.generation, this.pageEpoch, this.failureRevision, failed].join('/') : undefined,
      translated,
      separate,
      numericWarning: markerMismatch && failed === numericFailures,
      lastError: failed > numericFailures ? this.lastError : markerMismatch ? t('部分译文的数字或符号与原文不符，已保留原文。') : '',
      context: this.contextStatus,
      contextSummary: this.contextSummary,
      language: this.language,
      fullscreen: isFullscreen(),
    };
  }

  /** Completed outputs still in this document, including ones inside its shadow trees. */
  countShown(): number {
    let count = 0;
    for (const { output, previewed } of this.allItems()) {
      if (previewed || (output.shown?.kind === 'translation' && output.connected)) count++;
    }
    return count;
  }

  /** Popup reads, unlike the normal progress notifications, need a fresh
   * visibility and ownership check. CSS can hide a subtree without any event.
   * Do not start a scan or queue a translation in response to a reader query. */
  private readerItems(id?: number): Item[] {
    if (!this.running || isFullscreen()) return [];
    const current = this.makeSegmenter(false);
    const entries: Item[] = [];
    for (const item of this.allItems()) {
      const { output, passage } = item;
      if (!output.separate || !output.connected || item.dead || item.maskedCopy || item.state !== 'done' ||
          (id !== undefined && this.readingIds.get(output) !== id)) continue;
      if (!this.safePassage(passage, item.forced, undefined, current) || !current.copiesVisible(passage)) continue;
      // Range geometry is independent of the viewport. An offscreen
      // paragraph can still be scrolled to, a closed panel cannot.
      const range = document.createRange();
      let hasBox = false;
      if (!passage.sources.every(({ node }) => {
        if (!passage.host.contains(node)) return false;
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.height && rect.width) {
          hasBox = true;
          return true;
        }
        // Zero-advance accents, bidi marks, soft hyphens and joiners can be
        // separate nodes. They cannot prove a hidden paragraph is visible.
        return /^[\p{M}\u200b-\u200f\u00ad]+$/u.test(node.data);
      }) || !hasBox) continue;
      entries.push(item);
    }
    return entries;
  }

  popupState(): PageState {
    const state = this.state;
    if (state.separate) state.separate = this.readerItems().length;
    return state;
  }

  /** Only the popup asks for text. No page HTML goes to the reader. */
  readingEntries(): ReadingEntry[] {
    const entries = this.readerItems();
    const order = readingOrder();
    entries.sort((a, b) => order(a.passage.nodes[0]!, b.passage.nodes[0]!));
    return entries.map(item => {
      const { passage, output } = item;
      let id = this.readingIds.get(output);
      if (id === undefined) this.readingIds.set(output, (id = this.nextReadingId++));
      const formula = [...passage.parts.values()].some(part => part.formula);
      return { id, source: formula ? readingText(passage, passage.payload) : passage.text, translation: readableTranslation(item),
        reason: output.separate!, lang: this.settings.targetLang };
    });
  }

  locateReading(id: number): boolean {
    const item = this.readerItems(id)[0];
    if (!item) return false;
    const { passage } = item;
    const anchor = this.makeSegmenter(false).anchorOf(passage);
    if (!anchor || !anchor.getClientRects().length || this.guard.isInside(anchor)) return false;
    anchor.scrollIntoView({ block: 'center', inline: 'nearest' });
    return true;
  }

  enteredFullscreen() {
    this.presenter.menuChanged();
  }

  setLanguage(language: string) {
    this.language = language;
  }

  private notify = () => {
    if (this.quiet) return;
    clearTimeout(this.stateTimer);
    this.stateTimer = undefined;
    this.onStateChange(this.state);
  };

  private scheduleNotify() {
    this.stateTimer ??= window.setTimeout(this.notify, STATE_NOTIFY_MS);
  }

  /** Everything that decides what a paragraph translates to. */
  private translationKey(settings: EffectiveSettings): string {
    return canonicalJson([
      settings.pageEngine, settings.targetLang, settings.promptId, settings.prompts, settings.extraPrompt,
      settings.smartContext, settings.pools,
      // A model's prices only feed the usage page's estimate; changing them translates nothing differently.
      settings.providers.map(({ id, enabled, baseUrl, defaultModel, models }) => [
        id,
        enabled,
        baseUrl,
        defaultModel,
        models.map(({ inputPrice: _input, cachedPrice: _cached, outputPrice: _output, ...model }) => model),
      ]),
      settings.range, settings.minChars, settings.include, settings.exclude, settings.skipLangs, settings.noCache,
    ]);
  }

  updateSettings(next: EffectiveSettings) {
    if (this.running && isFullscreen()) {
      // New settings may restyle, redraw or restart what is on the page; they wait for the way out.
      this.heldSettings = next;
      this.holdForFullscreen();
      return;
    }
    this.heldSettings = null;
    const prev = this.settings;
    this.settings = next;
    this.rule = this.buildRule();
    if (!this.running) return;
    if (this.translationKey(prev) !== this.translationKey(next)) {
      const wasActive = this.active;
      this.stop();
      if (wasActive) this.start();
      this.notify();
      return;
    }
    if (prev.displayStyle !== next.displayStyle || prev.displayMode !== next.displayMode ||
        prev.fontScale !== next.fontScale || prev.translationColor !== next.translationColor || prev.extraCss !== next.extraCss) {
      if (next.displayMode !== 'translationOnly') this.clearPreview();
      if (prev.displayStyle !== next.displayStyle || prev.extraCss !== next.extraCss ||
          prev.translationColor !== next.translationColor || next.fontScale < prev.fontScale) this.presenter.styleChanged();
      for (const item of this.allItems()) {
        if (item.output.shown || this.selected.has(item) || item.state === 'queued' || item.state === 'loading') this.render(item);
      }
    }
    if (prev.extraCss !== next.extraCss || prev.translationColor !== next.translationColor ||
        prev.fontScale !== next.fontScale || prev.displayStyle !== next.displayStyle) {
      removeStyle(document);
      injectStyle(document, this.customCss());
      for (const root of this.shadowRoots) {
        removeStyle(root);
        injectStyle(root, this.customCss());
      }
    }
  }

  private customCss(): string {
    const { translationColor, fontScale, extraCss } = this.settings;
    return appearanceCss(translationColor, fontScale, extraCss, this.settings.displayStyle);
  }

  private run() {
    if (this.running) return;
    // The page may have been swapped while nothing was being translated.
    const address = pageAddress(location.href);
    if (address !== this.address) {
      this.address = address;
      this.pageEpoch++;
      this.onNavigate();
    }
    this.running = true;
    this.generation++;
    this.cache.clear();
    // A swap need not change anything on the page right away; these say so where they can.
    window.addEventListener('popstate', this.onAddressEvent);
    (window as unknown as { navigation?: EventTarget }).navigation?.addEventListener('navigatesuccess', this.onAddressEvent);
    injectStyle(document, this.customCss());
    this.gate = createViewportGate({
      marginPx: this.settings.preloadPx,
      reached: (targets) => this.onReached(targets),
      shown: (elements, boxless) => {
        for (const element of elements) {
          if (boxless) (this.lateAreas ??= new WeakSet()).add(element);
          this.tracker.add(element);
        }
        this.scheduleMutations();
      },
    });
    this.tracker.start(document.documentElement, this.rule);
    document.addEventListener('focusin', this.onShadowInteraction, true);
    document.addEventListener('pointerover', this.onShadowInteraction, true);
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this.onFullscreenChange);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** The tab came to the front: what waited for someone to look at it goes ahead. */
  private onVisibilityChange = () => {
    if (document.hidden || !this.running) return;
    this.presenter.resume();
    this.scheduleFlush();
    if (this.titleDeferred && !isFullscreen()) {
      this.titleDeferred = false;
      if (this.active) void this.translateTitle();
    }
  };

  private start() {
    this.active = true;
    this.run();
    // Restarted by a page swap: the new page is read once it has settled, not while the old
    // one may still be showing.
    if (!this.settling) {
      this.lookUpContext();
      void this.translateTitle();
    }
    let roots: (Element | null)[] = [document.body];
    if (this.rule?.include) {
      const deep = matchesDeep(document, this.rule.include);
      for (const root of deep.roots) this.watchShadowRoot(root);
      roots = deep.matches;
    }
    for (const root of roots) if (root) this.tracker.add(root);
    // Never touch the page while something is fullscreen; the scan then waits for the exit.
    if (!isFullscreen()) this.processMutations();
  }

  /** Forgets what was read; a reading still under way no longer counts. */
  private resetContext() {
    this.contextRun++;
    this.contextStillAllowed = undefined;
    this.contextReady = null;
    this.contextKey = undefined;
    this.contextSummary = '';
    this.contextStatus = 'none';
    this.demand = 0;
    this.demanded.clear();
    this.probed.clear();
    this.provisional.clear();
  }

  /**
   * The cache answered some paragraphs before the page was read, so without its terms. Once
   * they are known the cache is asked again with them, which costs nothing. Where it holds
   * another translation made with these terms, that one is shown; a paragraph it does not know
   * any more has one of the terms in it and is translated with them, as it would have been
   * had the page been read first. What is on the page stays until its replacement is there.
   */
  private async recheckProbed() {
    const key = this.contextKey;
    if (!key || this.contextStatus !== 'ready') return;
    const settled = (item: Item) => !item.dead && (item.state === 'done' || item.state === 'skipped');
    this.segmenter.beginPass();
    const items = [...this.probed].filter(item => settled(item) && this.safePassage(item.passage));
    this.probed.clear();
    if (items.length === 0) return;
    const generation = this.generation;
    const run = this.contextRun;
    const current = () => generation === this.generation && run === this.contextRun;
    const ask = async (texts: string[], cachedOnly: boolean) => {
      try {
        return await sendChecked({
          type: 'translate', texts, scene: 'page', contextKey: key, cachedOnly: cachedOnly || undefined, recheck: true, job: this.job,
        }, () => {
          this.segmenter.beginPass();
          return current() && this.maySend() && this.validContext(key) &&
            texts.every(text => items.some(item => settled(item) && item.passage.payload === text && this.safePassage(item.passage)));
        });
      } catch {
        return undefined;
      }
    };
    const texts = [...new Set(items.map((item) => item.passage.payload))];
    const answers = new Map<string, string>();
    const known = await ask(texts, true);
    if (!current() || !known?.ok) return;
    texts.forEach((text, i) => known.known?.[i] && answers.set(text, known.translations[i] ?? ''));
    this.segmenter.beginPass();
    const allowed = new Set(items.filter(item => settled(item) && this.safePassage(item.passage))
      .map(item => item.passage.payload));
    const unknown = texts.filter((text) => !answers.has(text) && allowed.has(text));
    if (unknown.length > 0 && this.maySend()) {
      const fresh = await ask(unknown, false);
      if (!current()) return;
      if (fresh?.ok) unknown.forEach((text, i) => answers.set(text, fresh.translations[i] ?? ''));
    }
    for (const [text, translation] of answers) {
      this.remember(text, translation);
      this.provisional.delete(text);
    }
    for (const item of items) {
      const translation = answers.get(item.passage.payload);
      if (translation === undefined || !settled(item) || (item.state === 'done' && item.translation === translation)) continue;
      item.state = 'queued';
      this.finish(item, translation);
    }
    this.scheduleNotify();
  }

  /**
   * A site swapped its page without loading. The new page gets its own rules at once, and its
   * own reading and title once it has settled; nothing of the page left behind is carried over.
   * True when the new rules restarted or stopped the engine.
   */
  private followNavigation(): boolean {
    const address = pageAddress(location.href);
    if (address === this.address) return false;
    this.address = address;
    this.pageEpoch++;
    const generation = this.generation;
    this.settling = true;
    try {
      this.onNavigate();
    } finally {
      this.settling = false;
    }
    const restarted = generation !== this.generation;
    if (!this.active) return restarted;
    if (!restarted) {
      this.resetContext();
      // The same sentence may read differently on the new page.
      this.cache.clear();
      this.scheduleFlush();
      this.scheduleNotify();
    }
    const settled = this.generation;
    clearTimeout(this.navigationTimer);
    this.navigationTimer = window.setTimeout(() => {
      this.navigationTimer = undefined;
      if (settled !== this.generation || !this.active) return;
      if (pageAddress(location.href) !== this.address) {
        // Swapped again before this page was read; that swap brings its own reading.
        this.scheduleMutations();
        return;
      }
      this.lookUpContext();
      void this.translateTitle();
    }, NAVIGATION_SETTLE_MS);
    return restarted;
  }

  private onAddressEvent = () => {
    if (pageAddress(location.href) === this.address) return;
    // Told of the swap directly: what was read of the old page is dropped before anything else is sent.
    clearTimeout(this.mutationTimer);
    this.mutationTimer = undefined;
    if (isFullscreen()) this.scheduleMutations();
    else this.processMutations();
  };

  /**
   * Finds out what is already known about the page: notes from an earlier reading, a recent
   * failure, or nothing. This costs nothing. Having a model read the page costs a call, and
   * that waits until a paragraph is about to go to a model (see send): a page where everything
   * is skipped or comes from the cache is never read.
   */
  private lookUpContext() {
    this.resetContext();
    // Whatever waited for an earlier answer goes ahead unless this one holds it again.
    this.scheduleFlush();
    if (!this.contextApplies()) return;
    // Language detection runs when passages are queued. Before that we do
    // not yet know which words may be included in the page excerpt.
    if (this.settings.skipLangs.length) {
      this.contextStatus = 'unread';
      return;
    }
    this.askContext(false);
  }

  /** Whether a model could read this page at all: the switch, the engine, and the kind of document. */
  private contextApplies(): boolean {
    if (!this.settings.smartContext.enabled || documentOptedOut()) return false;
    // Mail bodies sit in blank frames; other frames are mostly ads and widgets.
    if (!this.isTop && location.protocol !== 'about:') return false;
    try {
      return resolveEngine(this.settings, this.settings.pageEngine).readsPage;
    } catch {
      return false;
    }
  }

  /** Has a model read the page, now that a paragraph needs one and nothing is known of the page. */
  private readPage() {
    // The reading costs like a request does and waits for the same things; what needs it
    // stays queued and asks again when sending is possible.
    if (this.contextStatus !== 'unread' || !this.maySend()) return;
    this.contextStatus = 'pending';
    this.scheduleNotify();
    this.askContext(true);
  }

  /** An explicit request may cross the navigation preference. Nothing
   * overrides a site exclusion, disabled translation or a protected field. */
  private readableSource(node: Text, explicit = false, manualSelection = false, segmenter = this.segmenter): boolean {
    if (!explicit && this.automatic() && documentOptedOut()) return false;
    const parent = node.parentNode;
    if (!node.isConnected || !(parent instanceof Element || parent instanceof ShadowRoot)) return false;
    if (this.rule?.include && (!manualSelection || this.settings.include.trim()) &&
        !closestAcross(node, this.rule.include)) return false;
    return segmenter.canScan(parent, explicit, node) && !this.guard.isInside(node) &&
      renderedSource(node, this.rule, owner => segmenter.canScan(owner, explicit));
  }

  private safePassage(passage: Passage, explicit = false, pointed = explicit && this.pointed.has(passage),
    segmenter = this.segmenter): boolean {
    return passage.sources.every(({ node, parent, value }) => node.parentNode === parent &&
      this.presenter.readText(node) === value && this.readableSource(node, explicit, pointed, segmenter));
  }

  /** Validate the iframe element and the part of this page that owns it.
   * Never inspect a child's document from its parent. */
  allowsFrame(child: Window, explicit = false): boolean {
    const selector = 'iframe,frame';
    const owns = (element: Element) => (element as HTMLIFrameElement).contentWindow === child;
    const element = [...document.querySelectorAll(selector)].find(owns) ?? matchesDeep(document, selector).matches.find(owns);
    if (!element || !visible(element, this.rule) || this.guard.isInside(element)) return false;
    // A matching selector inside a child cannot grant access to a frame
    // outside the region chosen in its parent.
    if (this.rule?.include && (!explicit || this.settings.include.trim()) && !closestAcross(element, this.rule.include)) return false;
    const owner = element.parentNode;
    const current = this.makeSegmenter(false);
    return (owner instanceof Element || owner instanceof ShadowRoot) && current.canScan(owner, explicit) &&
      renderedSource(element, this.rule, host => current.canScan(host, explicit));
  }

  /** A focused input is independent of the built-in article finder. The
   * user's include selector and all exclusions still apply to its contents. */
  // A deliberate selection can target text outside a built-in post filter.
  // Never use that exception for auto-selection, surrounding text or user rules.
  allowedSelection(nodes: Node[], editor: boolean, input?: InputScope, manual = false): boolean {
    this.segmenter.beginPass();
    const rule = input && !this.settings.include.trim() && this.rule?.include
      ? { ...this.rule, include: undefined } : this.rule;
    return nodes.length > 0 && nodes.every(node => editor ? editorSource(node, this.guard, rule, input)
      : node instanceof Text && this.readableSource(node, true, manual));
  }

  /** The native image command is deliberate. Article-only detection
   * should not restrict it, but a user's filters and protected DOM still do. */
  allowsImage(image: HTMLElement | null, scope?: InputScope, area?: HTMLAreaElement): boolean {
    // Native commands without a DOM target cannot prove that an include
    // or exclusion selector was respected. Never grant them an exception.
    if (!image) return !documentOptedOut() && !this.settings.include.trim() && !this.rule?.exclude;
    if (!image.isConnected || isEditable(image) || closestAcross(image, '[role="textbox" i],[contenteditable]:not([contenteditable="false" i])')) return false;
    const rule = !this.settings.include.trim() && this.rule?.include ? { ...this.rule, include: undefined } : this.rule;
    if (area) {
      // Map hotspots need not have a CSS box. Check the map's own
      // protected ancestry as well as that of the actual picture.
      const map = area.closest('map');
      if (!map?.name || !(image instanceof HTMLImageElement) || image.useMap !== '#' + map.name ||
          image.getRootNode() !== map.getRootNode() || area.matches('[hidden],[inert],[aria-hidden="true" i],[translate="no" i],.notranslate') ||
          (rule?.exclude && area.matches(rule.exclude)) || !editorSource(map, this.guard, rule)) return false;
    }
    return editorSource(image, this.guard, rule, scope);
  }

  private checkedLanguage = new WeakMap<Text, SourceText>();

  private contextSource(node: Text): string {
    if (!this.readableSource(node)) return '';
    const text = this.presenter.readText(node);
    const skipped = this.settings.skipLangs;
    if (skipped.length) {
      const source = this.checkedLanguage.get(node);
      if (!source || source.parent !== node.parentNode || source.value !== text) return '';
      const lang = closestAcross(node, '[lang]')?.getAttribute('lang')?.toLowerCase().split('-')[0];
      if (skipped.some(code => code.split('-')[0] === lang || scriptVerdict(text, code) === 'target')) return '';
    }
    return text;
  }

  selectionContext(root: Element, limit: number): string {
    if (!this.settings.smartContext.enabled || documentOptedOut()) return '';
    this.segmenter.beginPass();
    return readPageText(root, limit, node => this.contextSource(node));
  }

  private contextStillAllowed?: () => boolean;

  private validContext(key: string): boolean {
    if (this.contextKey !== key) return false;
    if (this.contextStillAllowed?.()) return true;
    // Retire the summary along with its old DOM references. Later batches
    // can now go directly, without repeatedly trying to use withdrawn text.
    this.contextKey = undefined;
    this.contextStillAllowed = undefined;
    this.contextSummary = '';
    this.contextStatus = 'off';
    this.scheduleNotify();
    return false;
  }

  private askContext(read: boolean) {
    const run = ++this.contextRun;
    this.segmenter.beginPass();
    const sources = new Map<Text, string>();
    // An inactive SPA view can precede the visible article. Only try
    // another candidate if the first produced no permitted text at all.
    const roots = document.querySelectorAll('main, article, [role="main"]');
    let text = '';
    for (const root of roots.length ? roots : [document.body]) {
      if (!root) continue;
      text = readPageText(root, this.settings.smartContext.maxChars, node => {
        const value = this.contextSource(node);
        if (value.trim()) sources.set(node, value);
        return value;
      });
      if (text) break;
    }
    // Neither hidden metadata nor the browser tab title is part of the selected body.
    const sample = { url: location.href, text };
    const valid = () => {
      if (run !== this.contextRun || pageAddress(location.href) !== this.address || !this.settings.smartContext.enabled || documentOptedOut()) return false;
      for (const [node, value] of sources) if (this.contextSource(node) !== value) return false;
      return true;
    };
    let revoked = false;
    const asking = sendChecked({ type: 'prepareContext', sample, read, job: this.job }, () => {
      this.segmenter.beginPass();
      revoked ||= !valid() || !!this.heldSettings || this.heldRestore || this.heldActive === false;
      return !revoked;
    }).then(
      (result) => {
        if (run !== this.contextRun) return;
        this.segmenter.beginPass();
        if (revoked || !valid()) result = { status: 'off' };
        if (pageAddress(location.href) !== this.address) {
          // The site has moved on and the swap is about to be noticed: this answer is for the old page.
          this.scheduleMutations();
          return;
        }
        // No answer to a reading counts as a failed one, never as an error that leaves the gate
        // shut; no answer to a mere question leaves things as they were.
        this.contextStatus = result?.status ?? (read ? 'failed' : 'none');
        this.contextKey = result?.status === 'ready' ? result.key : undefined;
        this.contextStillAllowed = this.contextKey ? valid : undefined;
        this.contextSummary = result?.summary ?? result?.error ?? '';
        this.scheduleNotify();
        if (read && this.contextKey) void this.recheckProbed();
      },
      () => {
        if (run === this.contextRun) this.contextStatus = read ? 'failed' : 'none';
      },
    );
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, read ? CONTEXT_WAIT_MS : CONTEXT_LOOKUP_MS));
    this.contextReady = Promise.race([asking, timeout]).then(() => {
      if (run !== this.contextRun) return;
      this.contextReady = null;
      this.flush();
    });
  }

  private async translateTitle() {
    if (!this.settings.translateTitle || !this.isTop || this.settings.include || this.settings.exclude || documentOptedOut()) return;
    const protectedTitle = () => !!document.querySelector('title')?.closest('[translate="no" i],.notranslate,[aria-hidden="true" i],[hidden],[inert]');
    if (protectedTitle()) return;
    // Nothing on the page changes while something is fullscreen, and nothing is spent on a tab
    // nobody is looking at; the title waits for the exit, or for the tab to come to the front.
    if (isFullscreen() || document.hidden) {
      this.titleDeferred = true;
      return;
    }
    const generation = this.generation;
    const epoch = this.pageEpoch;
    // Taken once it has stood for a moment: a placeholder put up while loading is not worth a request.
    let title = document.title;
    for (let waited = 0; waited < TITLE_SETTLE_MAX_MS; waited += TITLE_SETTLE_MS) {
      await new Promise((resolve) => setTimeout(resolve, TITLE_SETTLE_MS));
      if (generation !== this.generation || !this.active) return;
      if (document.title === title) break;
      title = document.title;
    }
    // Still the translation we put there: the page has not given itself a new title.
    if (!title.trim() || title === this.translatedTitle) return;
    // A title already in the target language, or in one that is left alone, is not sent anywhere.
    if (await this.textLeftAlone(title, null)) return;
    if (generation !== this.generation || document.title !== title) return;
    // Telling the language took a moment; what held the title back above may apply by now.
    if (isFullscreen() || document.hidden) {
      this.titleDeferred = true;
      return;
    }
    let response: TranslateResponse | undefined;
    try {
      response = await sendChecked({ type: 'translate', texts: [title], scene: 'page', job: this.job }, () =>
        generation === this.generation && epoch === this.pageEpoch && this.active && this.settings.translateTitle &&
        !this.heldSettings && !documentOptedOut() && !protectedTitle() && pageAddress(location.href) === this.address && document.title === title);
    } catch {
      return;
    }
    if (generation !== this.generation || epoch !== this.pageEpoch || !response.ok || document.title !== title || protectedTitle() || documentOptedOut()) return;
    if (isFullscreen()) {
      this.titleDeferred = true;
      return;
    }
    const translated = stripMarkup(response.translations[0] ?? '').trim();
    if (!translated) return;
    this.originalTitle = title;
    this.translatedTitle = translated;
    document.title = translated;
  }

  /** Observers are in place, so something on the page may show a translation. */
  get translating(): boolean {
    return this.running;
  }

  /** Tries again everything that failed, for instance after fixing a provider. */
  retryFailed(engine?: string, failureSet?: string) {
    if (engine !== undefined && (!failureSet || this.state.failureSet !== failureSet)) return;
    for (const item of this.allItems()) if (item.state === 'error') this.retry(item, engine);
  }

  /** What this run's requests are known by in the background, so they can be called off together. */
  private get job(): string {
    return `page#${this.generation}`;
  }

  private stop() {
    // Requests that have not gone out yet are not sent: their answers would be thrown away here.
    try {
      void browser.runtime.sendMessage({ type: 'cancelRequests', job: this.job }).catch(() => undefined);
    } catch {
      // The extension is gone; so is anything it had queued.
    }
    this.active = false;
    this.running = false;
    this.generation++;
    this.resetContext();
    // Only our own title is taken back: the site may have moved on to another page since.
    if (this.originalTitle !== null && document.title === this.translatedTitle) document.title = this.originalTitle;
    this.originalTitle = this.translatedTitle = null;
    this.titleDeferred = false;
    window.removeEventListener('popstate', this.onAddressEvent);
    (window as unknown as { navigation?: EventTarget }).navigation?.removeEventListener('navigatesuccess', this.onAddressEvent);
    this.gate?.stop();
    this.gate = null;
    this.checkedLanguage = new WeakMap();
    // What the page did up to this moment is read first, or text it just cleared would be put back.
    this.tracker.take();
    this.tracker.stop();
    document.removeEventListener('focusin', this.onShadowInteraction, true);
    document.removeEventListener('pointerover', this.onShadowInteraction, true);
    this.reveals.stop();
    this.lateRoots.stop();
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', this.onFullscreenChange);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    clearTimeout(this.mutationTimer);
    clearTimeout(this.flushTimer);
    clearTimeout(this.navigationTimer);
    this.mutationTimer = this.flushTimer = this.navigationTimer = undefined;
    this.scanning.clear();
    this.clearPreview();
    document.removeEventListener('selectionchange', this.retrySelected);
    this.selected.clear();
    this.drop([...this.allItems()]);
    this.items.clear();
    this.waiting.clear();
    this.queue = [];
    this.inFlight = 0;
    this.deferred.clear();
    this.toDraw.clear();
    removeStyle(document);
    for (const root of this.shadowRoots) {
      root.removeEventListener('slotchange', this.onSlotChange);
      removeStyle(root);
    }
    this.shadowRoots.clear();
    this.introPairs = new WeakMap();
  }

  private *allItems(): Generator<Item> {
    for (const list of this.items.values()) yield* list;
  }

  // ---- scanning ----

  private newItem(passage: Passage): Item {
    const output: Output = this.presenter.open(passage, () => this.retry(item));
    const item: Item = { passage, output, state: 'pending', target: null, dead: false, reinserts: 0 };
    this.itemByOutput.set(output, item);
    this.watchCopies(item);
    return item;
  }

  /** Copies lose IDs and projection. A mask may be controlled by a
   * component or an ancestor outside the paragraph. Watch those paths
   * only for the lifetime of the local placeholder. */
  private watchCopies(item: Item) {
    item.copies?.disconnect();
    item.maskedCopy = false;
    const { host, parts } = item.passage;
    for (const part of parts.values()) {
      if (!part.copyNodes) continue;
      item.copies ??= new MutationObserver(records => {
        if (item.dead || !records.some(r => !r.attributeName?.startsWith('data-pt-'))) return;
        this.tracker.touch(item.passage.host);
        // The page rescan is debounced. Withdraw a revoked copy before
        // the next paint or popup read, including a reply still in flight.
        if (item.maskedCopy || item.state === 'pending' || isFullscreen()) return;
        this.segmenter.beginPass();
        if (this.segmenter.copiesVisible(item.passage)) return;
        item.maskedCopy = true;
        if (this.preview?.items.includes(item)) this.clearPreview();
        if (item.output.element || item.output.separate) this.render(item);
      });
      item.copies.observe(part.element, { attributes: true, subtree: true });
      for (const root of part.copyRoots ?? []) {
        item.copies.observe(root, { attributes: true, subtree: true, childList: true });
      }
      for (let at = renderedIn(part.element); at; at = renderedIn(at)) {
        item.copies.observe(at, host.contains(at) ? { attributes: true }
          : { attributeFilter: ['class', 'style', 'id', 'hidden', 'aria-hidden', 'open', 'inert'] });
      }
    }
  }

  private scan({ host, deep }: ScanTask): ScanTask[] {
    if (!host.isConnected) return [];
    let copied: Set<Element> | undefined;
    for (const item of this.items.get(host) ?? []) {
      if (item.state !== 'done' || item.dead) continue;
      for (const part of item.passage.parts.values()) {
        if (part.copyNodes) (copied ??= new Set()).add(part.element);
      }
    }
    const { passages, children } = this.segmenter.read(host, deep, copied);
    // Text edits can turn a row of independent labels into one sentence.
    // Retire child translations (including pending replies) before drawing it.
    for (const passage of passages) {
      if (!passage.glyphRow && !passage.visibleFontPx) continue;
      for (const node of passage.nodes) {
        if (node instanceof Element && this.items.has(node)) this.reconcile(node, []);
      }
    }
    const header = passages[0]?.introHeader;
    if (header && this.settings.range === 'main') this.introPairs.set(header, this.segmenter.introduction(header));
    if (this.lateAreas && passages.length && isCovered(host, this.lateAreas)) {
      // A late menu can appear under a pointer that is already pressing it.
      // Keep the label, child order and click target stable in both modes.
      for (const passage of passages) {
        // A focusable article is not itself a command. Protect standalone
        // controls without splitting prose around an ordinary inline link.
        if (focusControl(host) || passage.sources.every(({ node, link }) => link || closestAcross(node, ACTION_SELECTOR))) {
          // A cloned link would keep its URL but lose the page's click
          // handler. Show the title alongside the one original link.
          if (articleLink(passage)) passage.envelope = null;
          else passage.separateOnly = true;
        }
      }
    }
    this.reconcile(host, passages);
    return children.map((child) => ({ host: child, deep: true }));
  }

  private reconcile(host: Host, passages: Passage[]) {
    const items = this.items.get(host) ?? [];
    const pointOnly = this.rule?.include && items.some(item => this.pointed.has(item.passage)) &&
      !closestAcross(host, this.rule.include);
    const carriedOn = continued(host, items, passages);
    const gone = new Set(items);
    const next: Item[] = [];
    for (const passage of passages) {
      const known = carriedOn.get(passage);
      // Reuse a result only for the exact payload. Retain the new source
      // identities even if the replacement nodes look identical to the old ones.
      const remap = !!known && known.passage.payload !== passage.payload;
      if (known && !remap) {
        // Preserve an explicit hover across unrelated mutations, but
        // never carry it to another text node even if its words match.
        const previous = known.passage;
        if (this.pointed.delete(previous)) {
          const same = passage.sources.length === previous.sources.length &&
            passage.sources.every((run, i) => run.node === previous.sources[i]!.node &&
              run.parent === previous.sources[i]!.parent && run.value === previous.sources[i]!.value);
          if (same) this.pointed.add(passage);
          else if (pointOnly) continue;
        }
        gone.delete(known);
        if (this.readingIds.has(known.output) && (previous.sources.length !== passage.sources.length ||
            previous.sources.some((source, i) => source.node !== passage.sources[i]!.node) ||
            previous.text !== passage.text)) this.readingIds.delete(known.output);
        known.passage = passage;
        this.watchCopies(known);
        known.output.rebind(known.passage);
        // Also one held back while it stood in a player or an editor, or while its nodes were being moved.
        if (known.output.shown || (known.state !== 'pending' && known.state !== 'skipped')) this.render(known);
        // What is watched for it may have been replaced by its twin, and would never come into view.
        if (known.target && known.target !== this.segmenter.anchorOf(passage)) {
          this.untrack(known);
          this.track(known);
        }
        next.push(known);
      } else if (!pointOnly && (this.active || remap)) {
        // With only single paragraphs running, a rescan must not pick up their neighbours.
        const item = this.newItem(passage);
        next.push(item);
        if (known?.forced || !this.active) {
          item.forced = true;
          void this.enqueue(item);
        } else {
          this.track(item);
        }
      }
    }
    this.drop([...gone]);
    if (next.length > 0) this.items.set(host, next);
    else this.items.delete(host);
  }

  private dropWhere(matches: (host: Host) => boolean) {
    const dropped: Item[] = [];
    for (const [host, list] of this.items) {
      if (!matches(host)) continue;
      for (const item of list) dropped.push(item);
      this.items.delete(host);
    }
    this.drop(dropped);
  }

  private lateAreas?: WeakSet<Host>;

  // attachShadow on an existing host produces no child-list mutation.
  // Observe real interactions, without patching page APIs or polling hosts.
  private onShadowInteraction = (event: Event) => {
    if (!event.isTrusted || !this.active || isFullscreen() || !(event.target instanceof Element) ||
        !event.target.shadowRoot || event.target.localName === OVERLAY_TAG) return;
    for (const node of event.composedPath()) {
      if (!(node instanceof ShadowRoot) || this.shadowRoots.has(node) || node.host.localName === OVERLAY_TAG) continue;
      (this.lateAreas ??= new WeakSet()).add(node);
      this.tracker.add(node.host);
      this.scheduleMutations();
    }
  };

  // A slot can reveal existing nodes without adding them to the light DOM.
  // Its fallback and its assigned nodes live on opposite sides of the host.
  private onSlotChange = (event: Event) => {
    const root = event.currentTarget;
    if (!this.running || !event.isTrusted || !(root instanceof ShadowRoot) || !root.isConnected) return;
    this.tracker.redistribute(root);
    this.scheduleMutations();
  };

  private watchShadowRoot(root: ShadowRoot) {
    if (!this.running || this.shadowRoots.has(root)) return;
    this.shadowRoots.add(root);
    // Before anything in it is scanned: a player may live wholly inside a shadow tree, where a
    // search from the document does not reach.
    this.guard.inspect(root);
    injectStyle(root, this.customCss());
    this.tracker.watch(root);
    root.addEventListener('slotchange', this.onSlotChange);
  }

  // ---- dynamic pages ----

  private scheduleMutations() {
    if (this.mutationTimer !== undefined) return;
    this.mutationTimer = window.setTimeout(() => {
      this.mutationTimer = undefined;
      this.processMutations();
    }, MUTATION_DELAY_MS);
  }

  private updateBoundaries(changed: Set<Element>, arrived: Set<Element>, touched: Set<Node>) {
    const closed = new Set<Host>();
    const merged = new Set<Host>();
    const include = this.active ? this.rule?.include : undefined;
    for (const element of changed) {
      if (element.getAttribute('aria-hidden')?.toLowerCase() === 'true') closed.add(element);
      else arrived.add(element);
      if (element.parentNode && (!include || closestAcross(element.parentNode, include))) touched.add(element.parentNode);
    }
    // Insertion, removal and visibility changes can all split a sentence several inline
    // wrappers up. Visit each affected parent once, stopping at its first block. A text
    // edit alone can't move this boundary. Include rules already rescan their whole scope.
    for (const node of touched) {
      if (!(node instanceof Element) || !this.segmenter.flowsWithin(node)) continue;
      if (this.items.has(node) && this.segmenter.hostOf(node) !== node && !(include && node.matches(include))) {
        merged.add(node);
      }
      if (!include && node.parentNode) touched.add(node.parentNode);
    }
    if (closed.size || merged.size) {
      const stale = (host: Host) => merged.has(host) || (closed.size > 0 && isCovered(host, closed));
      this.scanning.remove(({ host }) => stale(host));
      this.dropWhere(stale);
    }
  }

  private processMutations() {
    if (!this.running || isFullscreen()) return;
    if (this.followNavigation()) return;
    const { arrived, touched, displaced, detached, editable, ariaChanged, scopeChanged, redistributed } = this.tracker.take();
    // Existing child documents can finish before their container changes
    // scope. Notify on actual frame boundaries, never on an ordinary edit.
    if (window.length && (scopeChanged.size || ariaChanged.size || editable.size || redistributed.size)) {
      // The outer host owns light-DOM frames projected into a slot.
      for (const parent of [...scopeChanged, ...ariaChanged, ...editable, ...redistributed]) {
        if (parent.matches('iframe,frame') || parent.querySelector('iframe,frame')) {
          this.onFrameScopeChange();
          break;
        }
      }
    }
    // Forget translations whose source left the page.
    if (detached) {
      this.dropWhere((host) => !host.isConnected);
      this.gate?.releaseDetached();
      this.lateRoots.releaseDetached();
      for (const root of this.shadowRoots) {
        if (root.isConnected) continue;
        // Met again when it comes back.
        root.removeEventListener('slotchange', this.onSlotChange);
        removeStyle(root);
        this.shadowRoots.delete(root);
      }
    }

    this.segmenter.beginPass();
    this.refreshGuard();
    this.removeCopies(arrived);
    if (redistributed.size) {
      this.dropWhere(host => isCovered(host, redistributed) &&
        !!this.items.get(host)?.some(item => !this.safePassage(item.passage, item.forced)));
    }
    if (scopeChanged.size || (detached && arrived.size)) {
      const changed = detached ? arrived : scopeChanged;
      const invalid = (host: Host) => isCovered(host, changed) &&
        (!this.segmenter.canScan(host) || (!!this.rule?.include && !closestAcross(host, this.rule.include)));
      this.scanning.remove(({ host }) => invalid(host));
      this.dropWhere(invalid);
    }
    if (ariaChanged?.size || touched.size) this.updateBoundaries(ariaChanged ?? new Set(), arrived, touched);
    for (const element of editable) {
      if (!element.isConnected) continue;
      // An editor holds nothing of ours; what stopped being one is read like anything else.
      if (isEditable(element)) this.dropWhere((host) => composedContains(element, host));
      arrived.add(element);
      touched.add(element);
      // The paragraph around it has other words now: the editor's are no part of it.
      if (element.parentNode) touched.add(element.parentNode);
    }
    const inPlayer = this.guard.batch();
    // A page may move something already translated into a player; it leaves its translation behind.
    // A move takes a node out first, so without a removal there is nothing of the kind to look for.
    if (detached) {
      const guarded = [...arrived].filter((element) => element.isConnected && inPlayer(element));
      if (guarded.length > 0) this.dropWhere((host) => guarded.some((element) => composedContains(element, host)));
    }

    const added = this.active ? arrived : new Set<Element>();
    const deep = new Set<Host>();
    const shallow = new Set<Host>();
    const include = this.active ? this.rule?.include : undefined;
    if (include) {
      // Post filters skip the area a user pointed at outside the feed.
      // Reconcile only its existing paragraphs, never scan its neighbours.
      for (const { host } of this.pointed) {
        for (const node of touched) {
          if (host.contains(node)) {
            shallow.add(host);
            break;
          }
        }
      }
      for (const node of new Set<Node>([...touched, ...added])) {
        if (!node.isConnected) continue;
        const scope = closestAcross(node, include);
        if (scope) deep.add(scope);
        if (node instanceof Element) for (const match of node.querySelectorAll(include)) deep.add(match);
      }
      // What arrives may bring shadow trees, with matches of their own.
      for (const element of topmost(new Set<Host>(added))) {
        if (!element.isConnected || !(element instanceof Element)) continue;
        const { matches, roots } = matchesDeep(element, include);
        for (const root of roots) this.watchShadowRoot(root);
        for (const match of matches) deep.add(match);
      }
    } else {
      const addHost = (node: Node) => {
        const host = this.segmenter.hostOf(node);
        // With only single paragraphs running, nothing but those is kept up to date.
        if (host && (this.active || this.items.has(host))) shallow.add(host);
        // Conversely, when a group splits, every new label needs a scan,
        // even if the site only changed a single Text node.
        if (host instanceof Element) {
          for (const row of [host, host.parentElement]) {
            if (row && this.items.get(row)?.some(({ passage }) => passage.glyphRow || passage.visibleFontPx)) {
              (this.active ? deep : shallow).add(row);
            }
          }
        }
      };
      for (const element of added) {
        if (!element.isConnected) continue;
        if (this.segmenter.startsPassages(element)) deep.add(element);
        else addHost(element);
      }
      for (const node of touched) if (node.isConnected) addHost(node);
    }

    const deepRoots = new Set(topmost(deep));
    const tasks: ScanTask[] = [];
    // A paragraph asked for by itself is kept up to date wherever it stands.
    const add = (host: Host, whole: boolean) => {
      if (!inPlayer(host) && (this.items.has(host) || this.segmenter.canScan(host))) tasks.push({ host, deep: whole });
    };
    for (const root of deepRoots) add(root, true);
    // Either part of an introduction can arrive last. Recheck both, without
    // making unrelated navigation or a sibling account panel scannable.
    if (this.active && !include && this.settings.range === 'main') {
      const headers = new Set<Element>();
      const retired = new Set<Host>();
      const collect = (node: Node) => {
        const header = node instanceof Element && node.closest('header');
        if (header) headers.add(header);
      };
      arrived.forEach(collect);
      touched.forEach(collect);
      for (const header of headers) {
        const pair = this.segmenter.introduction(header);
        const previous = this.introPairs.get(header) ?? [];
        // A dialog can hide and then reveal the same header nodes. Closing
        // the background removed their translations, not the pair itself.
        if (pair.length && !arrived.has(header) && pair.every((part, i) => previous[i] === part)) continue;
        for (const old of previous) {
          if (!pair.includes(old) && old.closest('header') === header) retired.add(old);
        }
        if (!pair.length) this.introPairs.delete(header);
        for (const block of pair) if (!deepRoots.has(block)) add(block, true);
      }
      // The source may live on a block inside a heading, rather than the
      // heading itself. Cancel pending work and release all its old outputs.
      if (retired.size) {
        this.scanning.remove(({ host }) => isCovered(host, retired));
        this.dropWhere(host => isCovered(host, retired));
      }
    }
    for (const root of shallow) if (!isCovered(root, deepRoots)) add(root, false);
    this.scanning.add(tasks);
    this.scanning.run();

    for (const element of displaced) {
      const output = this.presenter.outputOf(element);
      const item = output && this.itemByOutput.get(output);
      if (!item || item.dead || element.isConnected) continue;
      if (!item.passage.nodes[0]?.isConnected || item.reinserts >= MAX_REINSERTS) continue;
      item.reinserts++;
      this.render(item);
    }
    this.gate?.pageChanged();
    this.stopIfIdle();
  }

  /**
   * A page that copies its own markup copies our elements with it, and nobody keeps those up to
   * date: a waiting mark would turn for good, a translation stand there twice. They are taken
   * out and their source shown; only a translation whose source we had emptied stays.
   */
  private removeCopies(arrived: Set<Element>) {
    const copies = new Set<Element>();
    for (const element of arrived) {
      if (!element.isConnected) continue;
      const selector = `${TRANSLATION_TAG},[${RENDER}]`;
      if (element.matches(selector) && !this.presenter.outputOf(element) && !isEditable(element.parentNode!)) copies.add(element);
      for (const copy of element.querySelectorAll(selector)) {
        if (!this.presenter.outputOf(copy) && !isEditable(copy.parentNode!)) copies.add(copy);
      }
    }
    if (copies.size > 0) this.tracker.writing(() => copies.forEach((copy) => this.presenter.releaseCopy(copy)));
  }

  /**
   * Brings the player guard up to date. Players found since last time lose whatever was
   * translated or queued inside them.
   */
  private refreshGuard() {
    this.guardStale = false;
    this.readPlayers(() => {
      this.guard.inspect(document);
      for (const root of this.shadowRoots) if (root.isConnected) this.guard.inspect(root);
    });
  }

  /** Reads every box first; what lay in the players found is taken away afterwards, in one go. */
  private readPlayers(read: () => void) {
    if (this.foundPlayers) return read();
    const found: Element[] = [];
    this.foundPlayers = found;
    try {
      read();
    } finally {
      this.foundPlayers = null;
    }
    if (found.length > 0) this.leavePlayers(found);
  }

  private leavePlayers(found: Element[]) {
    const inBox = (host: Host) => found.some((box) => composedContains(box, host));
    // Also what is only shown inside one, through a slot.
    const inPlayer = this.guard.batch();
    this.dropWhere((host) => inBox(host) || !!this.items.get(host)?.some((item) => item.passage.nodes.some(inPlayer)));
    this.scanning.remove((task) => inBox(task.host));
  }

  private stopIfIdle() {
    if (!this.running || this.active || this.items.size > 0) return;
    this.stop();
    // The last paragraph translated by itself is gone; the popup and the menu should hear of it.
    this.scheduleNotify();
  }

  private onFullscreenChange = () => {
    if (isFullscreen()) return;
    // What was asked for meanwhile comes before anything is drawn: it may end the translation.
    this.applyHeld();
    if (!this.running) return;
    // What changed meanwhile comes first: a paragraph may have ended up inside a player, or the
    // site may have swapped its page, before anything put off is written.
    this.processMutations();
    if (!this.running) return;
    for (const item of this.deferred) this.render(item);
    this.deferred.clear();
    this.scanning.run();
    this.presenter.resume();
    if (this.titleDeferred) {
      this.titleDeferred = false;
      if (this.active) void this.translateTitle();
    }
    this.scheduleFlush();
  };

  // ---- single paragraphs ----

  /**
   * Translates the paragraph at a viewport point. With toggle, a paragraph already showing
   * a translation goes back to its source, so the same gesture undoes itself.
   */
  translateParagraphAt(x: number, y: number, toggle: boolean) {
    if (isFullscreen()) return;
    const node = this.nodeAt(x, y);
    if (!node) return;
    const pointed = toggle && node instanceof Text && !!this.rule?.include &&
      !this.settings.include.trim() && !closestAcross(node, this.rule.include);
    if (pointed) {
      // caretPositionFromPoint can return the nearest word even over empty space.
      const ink = document.createRange();
      ink.selectNodeContents(node);
      if (!Array.from(ink.getClientRects()).some(r => x >= r.left && x < r.right && y >= r.top && y < r.bottom)) return;
    }
    const targets = this.locateParagraphs([node], pointed);
    if (targets.length === 0) return;
    if (targets.every(isShown)) {
      if (toggle) for (const { item } of targets) this.hideParagraph(item!);
    } else if (toggle) {
      // Asked for outright: translated whatever it is.
      this.showParagraphs(targets, pointed);
    } else {
      void this.showForeign(targets);
    }
  }

  /** For a sweep with the hover key: a paragraph already in the target language is not worth a request. */
  private async showForeign(targets: ParagraphTarget[]) {
    const generation = this.generation;
    const foreign: ParagraphTarget[] = [];
    for (const target of targets) {
      if (!isShown(target) && !(await this.isLeftAlone(target.passage, [this.settings.targetLang]))) foreign.push(target);
    }
    if (isFullscreen() || generation !== this.generation || foreign.length === 0) return;
    this.showParagraphs(foreign);
  }

  /**
   * Translates the paragraphs a selection touches, where they stand and in the page's display
   * mode; when all of them already show a translation they go back to their source.
   * False when there is nothing to do in place, such as text already in the target language.
   */
  async translateRange(range: Range, preview?: Preview): Promise<boolean> {
    if (isFullscreen()) return false;
    const targets = this.locateParagraphs(textNodesIn(range));
    if (targets.length === 0) return false;
    if (targets.every(isShown)) {
      for (const { item } of targets) this.hideParagraph(item!);
      return true;
    }
    const foreign: ParagraphTarget[] = [];
    const generation = this.generation;
    for (const target of targets) {
      if (!isShown(target) && !(await this.isLeftAlone(target.passage, [this.settings.targetLang]))) foreign.push(target);
    }
    // Telling the language takes a moment. A fullscreen entered meanwhile, or a translation
    // started or ended, is newer than this request, which then does nothing.
    if (isFullscreen() || generation !== this.generation) return true;
    if (foreign.length === 0) return false;
    this.clearPreview();
    const items = this.showParagraphs(foreign);
    if (preview && items.length && this.settings.displayMode === 'translationOnly') {
      this.preview = { items, show: preview };
    }
    return true;
  }

  /** Whether a selection lies wholly in paragraphs that already show a translation. */
  rangeIsTranslated(range: Range): boolean {
    const nodes = textNodesIn(range);
    if (nodes.length === 0) return false;
    this.segmenter.beginPass();
    return nodes.every((node) => {
      if (node.parentElement?.closest(TRANSLATION_TAG)) return true;
      const host = this.segmenter.hostOf(node);
      if (!host) return false;
      const items = this.items.get(host) ?? [];
      const item = items.find(({ passage }) => passage.nodes.some((n) => n.contains(node))) ?? (items.length === 1 && items[0]!.passage.fillsHost ? items[0] : undefined);
      return !!item?.output.shown || !!item?.previewed;
    });
  }

  private locateParagraphs(nodes: Node[], pointed = false): ParagraphTarget[] {
    this.refreshGuard();
    this.segmenter.beginPass();
    const inPlayer = this.guard.batch();
    const found = new Map<Item | Passage, ParagraphTarget>();
    const read = new Map<Host, Passage[]>();
    for (const node of nodes) {
      const element = node instanceof Element ? node : node.parentElement;
      const translation = element?.closest(TRANSLATION_TAG);
      if (translation) {
        const output = this.presenter.outputOf(translation);
        const item = output && this.itemByOutput.get(output);
        if (item) found.set(item, { host: item.passage.host, passage: item.passage, item });
        continue;
      }
      if (inPlayer(node) || (node instanceof Text && !this.readableSource(node, true, pointed))) continue;
      const host = this.segmenter.hostOf(node);
      if (!host) continue;
      let passages = read.get(host);
      if (!passages) {
        passages = this.segmenter.read(host, false).passages;
        read.set(host, passages);
      }
      const passage = passages.find((p) => p.nodes.some((n) => n === node || n.contains(node))) ?? (passages.length === 1 ? passages[0] : undefined);
      if (!passage || (pointed && !passage.sources.some(source => source.node === node)) ||
          !this.safePassage(passage, true, pointed)) continue;
      const item = this.itemOf(host, passage);
      found.set(item ?? passage, { host, passage, item });
    }
    return [...found.values()];
  }

  /** The item of this very paragraph: a container may hold two with the same words. */
  private itemOf(host: Host, passage: Passage): Item | undefined {
    return continued(host, this.items.get(host) ?? [], [passage]).get(passage);
  }

  private showParagraphs(targets: ParagraphTarget[], pointed = false) {
    this.run();
    const items: Item[] = [];
    for (const { host, passage, item: known } of targets) {
      // The target may have been found a moment ago, before another request set this paragraph up.
      let item = known ?? this.itemOf(host, passage);
      if (item?.output.shown || item?.dead) continue;
      // A shadow tree met this way has neither the styles nor anyone watching it yet.
      const root = host.getRootNode();
      if (root instanceof ShadowRoot) this.watchShadowRoot(root);
      if (!item) {
        item = this.newItem(passage);
        this.items.set(host, [...(this.items.get(host) ?? []), item]);
      }
      this.untrack(item);
      if (pointed) {
        this.pointed.add(item.passage);
        item.isolated = item.direct = true;
      }
      item.forced = true;
      items.push(item);
      if (item.state === 'done' || item.state === 'queued' || item.state === 'loading') {
        this.render(item);
        continue;
      }
      item.state = 'pending';
      void this.enqueue(item);
    }
    return items;
  }

  private hideParagraph(item: Item) {
    if (this.preview?.items.includes(item)) this.clearPreview();
    item.state = 'skipped';
    item.forced = false;
    this.pointed.delete(item.passage);
    if (!this.active) {
      const { host } = item.passage;
      const rest = (this.items.get(host) ?? []).filter((other) => other !== item);
      if (rest.length > 0) this.items.set(host, rest);
      else this.items.delete(host);
      this.drop([item]);
      this.stopIfIdle();
    } else {
      this.render(item);
    }
  }

  private nodeAt(x: number, y: number): Node | null {
    const element = deepElementFromPoint(x, y);
    if (!element) return null;
    // A caret lands on the exact text run, which matters in containers with several of them.
    const root = element.getRootNode();
    const caret = document.caretPositionFromPoint?.(x, y, root instanceof ShadowRoot ? { shadowRoots: [root] } : undefined)?.offsetNode;
    return caret && element.contains(caret) ? caret : element;
  }

  // ---- viewport gating ----

  private track(item: Item) {
    if (!this.gate) return;
    const target = this.segmenter.anchorOf(item.passage);
    if (!target) {
      // Nothing with a box to watch: it is not held back.
      void this.enqueue(item);
      return;
    }
    item.target = target;
    let set = this.waiting.get(target);
    if (!set) {
      set = new Set();
      this.waiting.set(target, set);
      this.gate.wait(target);
    }
    set.add(item);
  }

  private untrack(item: Item) {
    const target = item.target;
    item.target = null;
    if (!target) return;
    const set = this.waiting.get(target);
    if (!set) return;
    set.delete(item);
    if (set.size === 0) {
      this.waiting.delete(target);
      this.gate?.forget(target);
    }
  }

  private onReached(targets: Element[]) {
    for (const target of targets) {
      const set = this.waiting.get(target);
      this.waiting.delete(target);
      set?.forEach((item) => {
        item.target = null;
        void this.enqueue(item);
      });
    }
  }

  // ---- translation ----

  private async enqueue(item: Item) {
    if (item.state !== 'pending' || item.dead) return;
    item.state = 'queued';
    const generation = this.generation;
    const skip = !item.forced && (await this.isLeftAlone(item.passage));
    if (generation !== this.generation || item.dead) return;
    if (skip) {
      item.state = 'skipped';
      this.scheduleNotify();
      return;
    }
    if (!item.forced && this.settings.skipLangs.length) {
      for (const source of item.passage.sources) this.checkedLanguage.set(source.node, source);
    }
    const cached = item.retryEngine || item.incomplete !== undefined ? undefined : this.cache.get(item.passage.payload);
    if (cached !== undefined) {
      this.finish(item, cached);
      if (this.provisional.has(item.passage.payload)) {
        // The same words as a paragraph answered before the page was read: looked at again with it.
        this.probed.add(item);
        void this.recheckProbed();
      }
      return;
    }
    this.queue.push(item);
    // Shown as on its way from here on: the wait for the page to be read, or for a free slot,
    // would otherwise look as if nothing had happened.
    if (this.settings.displayMode !== 'translationOnly' || item.output.shown) this.render(item);
    this.scheduleFlush();
    this.scheduleNotify();
  }

  private isLeftAlone(passage: Passage, languages?: string[]): Promise<boolean> {
    return this.textLeftAlone(passage.text, passage.host instanceof Element ? passage.host : passage.host.host, languages);
  }

  /** Whether text is in the target language or one to skip; host is where it sits on the page, if anywhere. */
  private async textLeftAlone(text: string, host: Element | null, languages = [this.settings.targetLang, ...this.settings.skipLangs]): Promise<boolean> {
    const unknown: string[] = [];
    for (const language of languages) {
      const verdict = scriptVerdict(text, language);
      if (verdict === 'target') return true;
      if (verdict === 'unknown') unknown.push(language.split('-')[0]!);
    }
    if (unknown.length === 0) return false;
    const labelled = host && closestAcross(host, '[lang]');
    // Per-element lang attributes (as on X posts) are reliable; a page-wide one often is not.
    if (labelled && labelled !== document.documentElement && labelled !== document.body) {
      return unknown.includes(labelled.getAttribute('lang')?.split('-')[0]?.toLowerCase() ?? '');
    }
    if (text.length < MIN_DETECT_CHARS) return false;
    try {
      const result = await browser.i18n.detectLanguage(text);
      const top = result.languages[0]?.language.split('-')[0];
      if (!top || !unknown.includes(top)) return false;
      // Mixed text in a language with its own script already carries that script; with names
      // and terms from elsewhere in it the detector is rarely sure, and its first guess will do.
      return !!result.isReliable || hasOwnScript(top);
    } catch {
      return false;
    }
  }

  private scheduleFlush() {
    if (this.flushTimer !== undefined) return;
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, 60);
  }

  /**
   * Whether anything may be sent right now. Sending is what costs, so it waits for everything
   * that could make it unnecessary or change what is sent.
   */
  private maySend(): boolean {
    // What is known of the page is still being found out, or the page is being read.
    if (this.contextReady) return false;
    // Translation was asked to end; it only waits for fullscreen to be over.
    if (this.heldRestore || this.heldActive === false) return false;
    // Nobody is looking at this tab. It goes on when they come back.
    if (document.hidden) return false;
    // The site has swapped its page and that has not been taken in yet.
    if (pageAddress(location.href) !== this.address) {
      this.scheduleMutations();
      return false;
    }
    // A swapped page is settling. Where a model reads pages, what is sent depends on what is
    // known of the new one, which is only asked once it has settled.
    if (this.navigationTimer !== undefined && this.contextApplies()) return false;
    return true;
  }

  /**
   * How much goes in one message: what one request to the engine takes, so the background sends
   * each batch as it is. The engine's own limits are the ones the settings page sets.
   */
  private batchLimits(): { items: number; chars: number } {
    try {
      const engine = resolveEngine(this.settings, this.settings.pageEngine);
      return { items: Math.max(1, engine.maxItems), chars: Math.max(1, engine.maxChars) };
    } catch {
      return { items: BATCH_ITEMS, chars: BATCH_CHARS };
    }
  }

  private remember(text: string, translation: string) {
    if (this.cache.size >= PAGE_CACHE_LIMIT && !this.cache.has(text)) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(text, translation);
  }

  private flush() {
    // A menu may have closed between queueing the text and sending this batch.
    if (this.tracker.scopePending) {
      if (isFullscreen()) return;
      this.processMutations();
    }
    if (!this.maySend()) return;
    this.segmenter.beginPass();
    const limits = this.batchLimits();
    while (this.running && this.inFlight < MAX_IN_FLIGHT && this.queue.length > 0) {
      const batch: Item[] = [];
      const texts = new Set<string>();
      let chars = 0;
      while (this.queue.length > 0 && texts.size < limits.items) {
        const item = this.queue[0]!;
        const text = item.passage.payload;
        if (texts.size > 0 && !texts.has(text) && chars + text.length > limits.chars) break;
        // What goes without the page read and what may still find out whether it needs it travel apart.
        if (batch.length > 0 && !item.dead && item.state === 'queued' &&
            (item.retryEngine || batch[0]!.retryEngine || item.incomplete !== undefined || batch[0]!.incomplete !== undefined ||
             !!item.direct !== !!batch[0]!.direct || !!item.isolated !== !!batch[0]!.isolated)) break;
        this.queue.shift();
        if (item.dead || item.state !== 'queued') continue;
        // A queued or cached excerpt is not permission to send a stale paragraph.
        if (!this.safePassage(item.passage, item.forced)) {
          const list = this.items.get(item.passage.host);
          if (list) {
            const rest = list.filter(other => other !== item);
            if (rest.length) this.items.set(item.passage.host, rest);
            else this.items.delete(item.passage.host);
          }
          this.drop([item]);
          continue;
        }
        batch.push(item);
        if (!texts.has(text)) {
          texts.add(text);
          chars += text.length;
        }
      }
      if (batch.length > 0) void this.send(batch, [...texts]);
    }
  }

  /**
   * The paragraphs standing right before one on the page, nearest last: earlier ones of its own
   * block, then those of the blocks next to it. What was sent last is no guide to that — after
   * a scroll or in a feed it is some unrelated text — so a paragraph that opens its block gets none.
   */
  private preceding(item: Item, count: number): string[] {
    const texts: string[] = [];
    const first = item.passage.nodes[0];
    // Lists are kept in the order paragraphs were met, which a request for a single one need
    // not follow; where each stands on the page is what counts.
    const take = (list: Item[]) => {
      const earlier = list.filter((other) => {
        const node = other.passage.nodes[0];
        return other !== item && !!node && !!first && (node.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      });
      earlier.sort((a, b) => (a.passage.nodes[0]!.compareDocumentPosition(b.passage.nodes[0]!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      for (let i = earlier.length - 1; i >= 0 && texts.length < count; i--) {
        const other = earlier[i]!;
        if (other.dead || other.state === 'skipped' || !this.safePassage(other.passage)) continue;
        if (this.settings.skipLangs.length && other.passage.sources.some(({ node }) => !this.contextSource(node))) continue;
        // Verbatim spans may appear in passage.text, but never in the model payload.
        const words = stripMarkup(other.passage.payload).trim();
        if (words) texts.unshift(words.slice(0, NEIGHBOUR_CHARS));
      }
    };
    const { host } = item.passage;
    take(this.items.get(host) ?? []);
    let sibling = host instanceof Element ? host.previousElementSibling : null;
    // An image or a rule between two paragraphs is stepped over; much more than that is another passage.
    for (let hops = 0; sibling && texts.length < count && hops < NEIGHBOUR_HOPS; hops++, sibling = sibling.previousElementSibling) {
      const list = this.items.get(sibling);
      if (list) take(list);
    }
    return texts;
  }

  private async send(batch: Item[], texts: string[]) {
    const generation = this.generation;
    const epoch = this.pageEpoch;
    // A model could read this page but has not. That costs a call, so first it is found out
    // whether these paragraphs need a model at all: what the cache holds is taken as it is,
    // and only for what is left is the page read, once, before it is sent.
    const engine = batch[0]!.retryEngine;
    const retryIncomplete = batch[0]!.incomplete !== undefined && !engine;
    const probing = !engine && !retryIncomplete && this.contextStatus === 'unread' && !batch[0]!.direct;
    this.inFlight++;
    for (const item of batch) {
      item.state = 'loading';
      this.render(item);
    }
    const extras = !engine && !retryIncomplete && this.settings.smartContext.enabled && !batch[0]!.isolated && !documentOptedOut();
    const neighbours = extras ? this.settings.smartContext.neighbours : 0;
    const before = neighbours > 0 ? this.preceding(batch[0]!, neighbours) : [];
    const contextKey = extras ? this.contextKey : undefined;
    const valid = () => {
      if (generation !== this.generation || epoch !== this.pageEpoch || this.heldSettings || !this.maySend()) return false;
      this.segmenter.beginPass();
      if (contextKey && !this.validContext(contextKey)) return false;
      if (before.length && (documentOptedOut() || !sameList(before, this.preceding(batch[0]!, neighbours)))) return false;
      const live = new Set(batch.filter(item => !item.dead && item.state === 'loading' &&
        this.safePassage(item.passage, item.forced)).map(item => item.passage.payload));
      return texts.every(text => live.has(text));
    };
    let revoked = false;
    let response: TranslateResponse;
    try {
      response = await sendChecked({
        type: 'translate', texts, scene: 'page', contextKey, before, retryEngine: engine,
        cachedOnly: probing || undefined,
        partial: probing ? undefined : true,
        job: this.job,
      }, () => {
        revoked ||= !valid();
        return !revoked;
      }, batch.every(item => item.forced));
    } catch (error) {
      response = { ok: false, error: (error as Error).message };
    }
    if (generation !== this.generation) return;
    for (const item of batch) item.retryEngine = undefined;
    this.inFlight--;
    if (response && !response.ok && response.frameBlocked) return this.restore();
    if (epoch !== this.pageEpoch && !isFullscreen()) {
      // Asked on the page left behind: what the new one has already rewritten lets go of it first,
      // also where the change has not been delivered or the paragraph still waits to be scanned.
      this.tracker.flush();
      if (this.tracker.pending) this.processMutations();
      if (generation !== this.generation) return;
      this.segmenter.beginPass();
      for (const host of new Set(batch.filter((item) => !item.dead).map((item) => item.passage.host))) this.scan({ host, deep: false });
    }
    if (revoked && !engine && !retryIncomplete && !batch[0]!.isolated) {
      // A source or a neighbour was withdrawn while the provider was busy.
      // Flush revalidates each survivor separately and drops what no longer qualifies.
      for (const item of batch) {
        if (item.dead || item.state !== 'loading') continue;
        const i = texts.indexOf(item.passage.payload);
        if (response.ok && i >= 0 && !response.errors?.[i]) {
          this.finish(item, response.translations[i] ?? '');
          continue;
        }
        item.state = 'queued';
        item.isolated = true;
        item.direct = true;
        this.queue.push(item);
      }
    } else if (response?.ok) {
      const { translations, known, errors } = response;
      // Only what a cache held came back from a probe; the rest still has to be translated.
      const answered = new Set(texts.filter((_text, i) => (!probing || known?.[i]) && !errors?.[i]));
      const failed = new Map(texts.flatMap((text, i) => (errors?.[i] ? [[text, errors[i]!] as const] : [])));
      const byText = new Map(texts.map((text, i) => [text, translations[i] ?? '']));
      // An answer asked for on the page left behind is shown there but not remembered here.
      if (!engine && epoch === this.pageEpoch) texts.forEach((text, i) => {
        if (answered.has(text) && !response.temporary?.[i]) this.remember(text, byText.get(text)!);
      });
      const unanswered: Item[] = [];
      for (const item of batch) {
        const error = failed.get(item.passage.payload);
        if (error !== undefined) {
          // Its part of the request failed; the rest of the batch keeps what came back.
          if (item.dead || item.state !== 'loading') continue;
          this.lastError = error;
          this.failureRevision++;
          item.state = 'error';
          item.error = error;
          this.render(item);
        } else if (answered.has(item.passage.payload)) {
          this.finish(item, byText.get(item.passage.payload) ?? '');
          if (probing) {
            this.probed.add(item);
            this.provisional.add(item.passage.payload);
          }
        } else if (!item.dead && item.state === 'loading') {
          item.state = 'queued';
          unanswered.push(item);
        }
      }
      if (unanswered.length > 0) {
        // These do need a model. They go back to the front of the queue. Once enough has needed
        // one, the page is read before they are sent again and the queue waits for that;
        // until then they go as they are.
        for (const { passage } of unanswered) {
          if (this.demanded.has(passage.payload)) continue;
          this.demanded.add(passage.payload);
          this.demand += passage.payload.length;
        }
        if (this.demand < READ_MIN_CHARS) for (const item of unanswered) item.direct = true;
        this.queue.unshift(...unanswered);
        if (this.demand >= READ_MIN_CHARS) this.readPage();
      }
      // This answer was asked for while the page was unread and came back after it was read.
      if (probing) void this.recheckProbed();
    } else {
      this.lastError = response?.error ?? t('未知错误');
      for (const item of batch) {
        if (item.dead || item.state !== 'loading') continue;
        this.failureRevision++;
        item.state = 'error';
        item.error = this.lastError;
        this.render(item);
      }
    }
    this.scheduleNotify();
    this.flush();
  }

  private finish(item: Item, translation: string) {
    if (item.dead || (item.state !== 'loading' && item.state !== 'queued')) return;
    const { passage } = item;
    const marked = passage.parts.size > 0;
    const source = marked ? stripMarkup(passage.payload) : passage.payload;
    const result = marked ? stripMarkup(translation) : translation;
    if (item.translation !== undefined && item.translation !== translation) this.readingIds.delete(item.output);
    item.incomplete = undefined;
    item.markerMismatch = false;
    if (marked && lostLocalText(passage, translation)) {
      this.cache.delete(passage.payload);
      item.incomplete = result.trim();
      this.failureRevision++;
      item.state = 'error';
      item.translation = undefined;
      item.error = this.lastError = t('{name} 返回的译文格式不对', { name: t('翻译服务') });
      this.render(item);
      return;
    }
    // Keep the stricter ownership check for split values. Prose can spell out
    // currencies or reorder dates, but a different marked quantity is not safe
    // to show as a successful translation, including in the separate reader.
    const pair = passage.sources.length === 2 && !marked && !source.includes('\n');
    item.markerMismatch = !!result.trim() &&
      ((pair && (changedFigures(source, result) || changedSymbol(passage.sources, result))) ||
        (marked && /\p{Nd}/u.test(source) && changedQuantities(source, result, sameMarkers(passage.payload, translation))));
    if (item.markerMismatch) this.cache.delete(passage.payload);
    if (marked && item.markerMismatch) {
      // Reject only this answer. Preserve the page's exact text and actions;
      // the existing popup can retry it, including with a one-off model.
      item.translation = undefined;
      item.state = 'error';
      this.failureRevision++;
    } else if (!result.trim() || item.markerMismatch || (!item.forced && sameText(result, source))) {
      item.state = 'skipped';
      item.translation = undefined;
    } else {
      item.state = 'done';
      item.translation = translation;
    }
    this.render(item);
  }

  private retry(item: Item, engine?: string) {
    if (item.dead || item.state !== 'error') return;
    if (engine !== undefined && (isFullscreen() || !retryChoices(this.settings).some(choice => choice.ref === engine))) return;
    item.retryEngine = engine;
    if (item.markerMismatch) {
      item.markerMismatch = false;
      item.isolated = item.direct = true;
      this.cache.delete(item.passage.payload);
    }
    item.state = 'pending';
    item.error = undefined;
    void this.enqueue(item);
    this.scheduleNotify();
  }

  // ---- DOM output ----

  private clearPreview() {
    if (!this.preview) return;
    this.preview.close?.();
    for (const item of this.preview.items) item.previewed = false;
    this.preview = undefined;
  }

  private retrySelected = () => {
    document.removeEventListener('selectionchange', this.retrySelected);
    if (this.preview && !this.preview.items.some(item => this.intersectsSelection(item.passage))) this.clearPreview();
    for (const item of this.selected) this.render(item);
    this.selected.clear();
  };

  private intersectsSelection(passage: Passage): boolean {
    const selection = selectionFor(passage.host);
    if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
    const range = selection.getRangeAt(0);
    return passage.nodes.some((node) => range.intersectsNode(node));
  }

  /** Asks for an item to be drawn as it stands when the current task ends. */
  private render(item: Item) {
    if (!this.running || item.dead) return;
    if (this.toDraw.size === 0) queueMicrotask(this.draw);
    this.toDraw.add(item);
  }

  private draw = () => {
    const items = [...this.toDraw];
    this.toDraw.clear();
    if (!this.running || items.length === 0) return;
    if (isFullscreen()) {
      for (const item of items) this.deferred.add(item);
      return;
    }
    // Everything is checked where the writing happens, against the page as it is at this moment: it
    // may have moved the paragraph, or built a player or an editor around it, since it was scanned.
    this.tracker.flush();
    this.readPlayers(() => {
      this.discoverRoots(items);
      if (this.guardStale) this.refreshGuard();
      else this.guard.inspectNew();
    });
    const inPlayer = this.guard.batch();
    this.segmenter.beginPass();
    const translationOnly = this.settings.displayMode === 'translationOnly';
    const changes: [Output, View | null][] = [];
    for (const item of items) {
      // Taking in a new player may have dropped this very paragraph.
      if (item.dead) continue;
      let view = this.viewOf(item);
      if (view) {
        const { host, nodes, fillsHost } = item.passage;
        // The translation goes after the last node. One that has left its host is read again before anything
        // is written by it: that rescan draws it, or lets it go.
        if (nodes[nodes.length - 1]?.parentNode !== host) continue;
        // A response can win the race with the debounced rescan. Don't even
        // publish a fallback for content the site no longer displays.
        if (item.passage.sources?.some(({node, parent, value}) =>
            node.parentNode !== parent || !host.contains(node) || this.presenter.readText(node) !== value)) continue;
        if (this.tracker.scopePending && closestAcross(host, '[aria-hidden="true" i]')) continue;
        if (item.passage.sources && !this.safePassage(item.passage, item.forced)) view = null;
        const shown = item.output.element;
        const inside =
          (fillsHost && inPlayer(host)) || nodes.some(inPlayer) || (!!shown?.isConnected && inPlayer(shown));
        const editing =
          isEditable(host) ||
          nodes.some(isEditable) ||
          (!!shown?.parentNode && isEditable(shown.parentNode)) ||
          (translationOnly && view?.kind === 'translation' && nodes.some(holdsEditor));
        // Held back, not given up: drawn when the page takes the editor or the player away again.
        if (inside || editing) view = null;
        const previewError = view?.kind === 'error' && item.incomplete !== undefined && this.preview?.items.includes(item);
        if ((view?.kind === 'translation' || previewError) && translationOnly && this.intersectsSelection(item.passage)) {
          // Assigning Text.data collapses a selection, even when the node itself survives.
          this.selected.add(item);
          document.addEventListener('selectionchange', this.retrySelected);
          continue;
        }
      }
      this.selected.delete(item);
      changes.push([item.output, view]);
    }
    this.tracker.writing(() => this.presenter.update(changes));
    // A manual selection should give an immediate answer even while its Text
    // cannot safely be changed. The card reuses this request, including its engine.
    const preview = this.preview;
    if (preview && !preview.close && preview.items.every(item =>
      item.state === 'done' || (item.state === 'error' && item.incomplete !== undefined))) {
      if (preview.items.every(item => this.selected.has(item))) {
        const text = preview.items.map(i => stripMarkup(i.passage.payload)).join('\n');
        const answer = preview.items.map(item => item.incomplete === undefined ? readableTranslation(item) :
          t('译文可能缺少原文中的代码或符号，请对照原文。') + '\n' + item.incomplete).join('\n');
        preview.close = preview.show(text, answer, () => {
          this.segmenter.beginPass();
          return this.preview === preview && preview.items.every(i => !i.dead && this.safePassage(i.passage, true)) &&
            preview.items.map(i => stripMarkup(i.passage.payload)).join('\n') === text;
        });
        if (preview.close) {
          for (const item of preview.items) item.previewed = true;
        } else this.clearPreview();
      } else this.clearPreview();
    }
    this.gate?.pageChanged();
    this.scheduleNotify();
  };

  /**
   * A shadow root attached after its host was scanned announces itself to nobody. The ones a
   * paragraph is rendered through are looked up before it is written: a player may be in one.
   */
  private discoverRoots(items: readonly Item[]) {
    const seen = new Set<Node>();
    const roots: ShadowRoot[] = [];
    for (const item of items) {
      if (item.dead) continue;
      for (const node of [item.passage.host, ...item.passage.nodes]) {
        for (let at: Node | null = node; at && !seen.has(at); at = (at as Partial<Element>).assignedSlot ?? parentAcross(at)) {
          seen.add(at);
          const root = at instanceof Element ? at.shadowRoot : null;
          if (root && !this.shadowRoots.has(root)) roots.push(root);
        }
      }
    }
    for (const root of roots) {
      this.watchShadowRoot(root);
      this.tracker.add(root.host);
    }
    if (roots.length > 0) this.scheduleMutations();
  }

  private viewOf(item: Item): View | null {
    if (item.maskedCopy || item.markerMismatch) return null;
    switch (item.state) {
      case 'queued':
      case 'loading':
        return this.settings.displayMode === 'translationOnly' ? null : { kind: 'waiting' };
      case 'done':
        return { kind: 'translation', value: item.translation ?? '' };
      case 'error':
        return {
          kind: 'error', label: t('翻译失败，点击重试'), detail: item.error ?? '',
          choose: retryChoices(this.settings).length ? anchor => {
            if (item.dead || item.state !== 'error' || !item.output.element?.contains(anchor)) return;
            chooseRetry(anchor, this.settings, 1, engine => this.retry(item, engine));
          } : undefined,
        };
      default:
        return null;
    }
  }

  private drop(items: Item[]) {
    if (items.length === 0) return;
    for (const item of items) {
      if (this.preview?.items.includes(item)) this.clearPreview();
      item.dead = true;
      this.pointed.delete(item.passage);
      item.copies?.disconnect();
      this.untrack(item);
      this.deferred.delete(item);
      this.selected.delete(item);
    }
    this.tracker.writing(() => this.presenter.update(items.map((item) => [item.output, null] as const)));
  }
}
