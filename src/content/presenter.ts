import { type MarkupNode, parseMarkup } from '../lib/markup';
import { t } from '../lib/i18n';
import { ERROR_TAG, type Passage, SPINNER_TAG, TRANSLATION_TAG } from './model';
import { MenuLabels, protectedAction, protectedLabel } from './menu-labels';
import { isFullscreen } from './overlay';
import { INK, TranslationInk } from './translation-ink';
import { headingRow, type HeadingRow } from './translation-layout';
import { canShowPlainProse, planText, TextWrites, type TextWrite } from './text-projection';
import { InPlaceStyles, RENDER, SIZE, type Decoration } from './in-place-styles';
import { LayoutGuard, layoutHost, measureLayout, type ClipCache } from './layout-guard';

export interface Appearance {
  language: { code: string; rtl?: boolean };
  style: string;
  translationOnly: boolean;
  fontScale: number;
  color?: string;
  custom?: boolean;
}

export type View =
  | { kind: 'waiting' }
  | { kind: 'translation'; value: string }
  | { kind: 'error'; label: string; detail: string; choose?: (anchor: HTMLElement) => void };

export interface Output {
  /** The presentation, independent of whether it requires a separate element. */
  readonly shown: View | null;
  readonly connected: boolean;
  readonly separate: 'layout' | 'structure' | null;
  /** Only for handling DOM placement, removal and copies. */
  readonly element: HTMLElement | null;
  passage: Passage;
  /** A rescan found the same words, possibly in other nodes. Previous writes are
      reconciled against the new source identities in the next update. */
  rebind(passage: Passage): void;
}

export interface Presenter {
  open(passage: Passage, onRetry: () => void): Output;
  /** null removes the element and restores the source. One call may hold thousands of changes. */
  update(changes: Iterable<readonly [Output, View | null]>): void;
  outputOf(element: Element): Output | undefined;
  /** A node's text as the page wrote it, even while we display a translation. */
  readText(node: Text): string;
  /** The page wrote this text node: what it holds now is all there is to it. */
  pageEdited(node: Text): void;
  /** Remove copies of our markup without touching text supplied by the site. */
  releaseCopy(element: Element): void;
  resume(): void;
  menuChanged(): void;
  styleChanged(): void;
}

class State implements Output {
  element: HTMLElement | null = null;
  direct: TextWrite[] | null = null;
  separate: Output['separate'] = null;
  rejected: string | null = null;
  inlineBeside: string | null = null;
  rejectedBeside: string | null = null;
  unstyled: string | null = null;
  rejectedScale = 0;
  styleVersion = 0;
  limits?: Element[];
  obstructingNotice?: 'waiting' | 'error';
  waitingForSpace?: Set<Element>;
  pendingGrowth = false;
  get connected(): boolean {
    if (this.separate) return this.passage.host.isConnected;
    return this.direct ? this.direct.every(({ node }) => node.isConnected) : !!this.element?.isConnected;
  }
  /** What is displayed, including translations without an element. */
  shown: View | null = null;
  /** Rebound to a passage whose copied elements differ. */
  stale = false;
  private plainLinks?: WeakSet<Element>;

  /** A framework can change only the command on a link without changing
   * the URL, the label or the identity of the original node. */
  refreshLinks() {
    for (const { link } of this.passage.sources) {
      if (!link) continue;
      const plain = protectedAction(link, true);
      if (plain === !!this.plainLinks?.has(link)) continue;
      if (plain) (this.plainLinks ??= new WeakSet()).add(link);
      else this.plainLinks?.delete(link);
      this.stale = true;
    }
  }

  constructor(
    public passage: Passage,
    readonly onRetry: () => void,
  ) {}

  rebind(passage: Passage): void {
    if (this.passage.nodes[0] !== passage.nodes[0]) {
      this.unstyled = this.rejected = this.inlineBeside = this.rejectedBeside = null;
    }
    this.stale ||= !sameSources(passage, this.passage);
    this.passage = passage;
  }
}

/** True when a translation is built from the same elements for both passages, whatever their nodes are. */
function sameSources(a: Passage, b: Passage): boolean {
  if (a.envelope !== b.envelope || a.parts.size !== b.parts.size) return false;
  if (a.sources?.some((run, i) => run.href !== b.sources?.[i]?.href)) return false;
  for (const [id, part] of a.parts) {
    const other = b.parts.get(id);
    if (other?.element !== part.element || other.atom !== part.atom || other.media !== part.media ||
        other.words !== part.words || other.copyNodes?.size !== part.copyNodes?.size) return false;
    if (part.copyNodes) for (const node of part.copyNodes) if (!other.copyNodes?.has(node)) return false;
  }
  return true;
}

/** The slot the passage's source is assigned to by name, which the translation then has to share to be rendered. */
function slotOf(passage: Passage): string | null {
  for (let index = passage.nodes.length - 1; index >= 0; index--) {
    const node = passage.nodes[index] as Node;
    if (node.nodeType === 1) return (node as Element).getAttribute('slot');
  }
  return null;
}

function sameView(a: View | null, b: View): boolean {
  if (a?.kind !== b.kind) return false;
  if (b.kind === 'translation') return b.value === (a as typeof b).value;
  return b.kind === 'waiting' || (b.label === (a as typeof b).label && b.detail === (a as typeof b).detail);
}

function setAttribute(element: Element, name: string, value: string | null): void {
  if (element.getAttribute(name) === value) return;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

function neutralize(element: Element): void {
  // Navigation comes from a real link. An ARIA command in a clone has no handler.
  if (element.hasAttribute('role') && /\b(?:button|link|menuitem(?:checkbox|radio)?|option|checkbox|switch|tab|radio|treeitem)\b/i.test(element.getAttribute('role')!)) {
    element.removeAttribute('role');
  }
  for (const name of element.getAttributeNames()) {
    if (name === 'id' || name === RENDER || name === SIZE || name === INK || name.startsWith('on') ||
        /^(?:tabindex|accesskey|autofocus|popover|popovertarget|popovertargetaction|aria-controls|aria-haspopup|data-action|form|contenteditable|draggable)$/.test(name)) {
      element.removeAttribute(name);
    }
  }
}

/** Elements that would run, load or take input a second time, and our own: never part of a copy. */
const LIVE =
  'script,template,iframe,frame,object,embed,video,audio,input,textarea,select,button,meter,progress,' + TRANSLATION_TAG;

/** A copy of a page element that cannot be mistaken for it or do anything; null for an element that is left out. */
function copy(source: Element, deep: boolean, copyNodes?: ReadonlySet<Node>): Element | null {
  if (copyNodes?.size === 0 || source.matches(LIVE)) return null;
  // Keep the translated words in mixed prose, but never create a second,
  // focusable confirmation link that bypasses the original click handler.
  if (source.localName === 'a' && protectedAction(source, true)) return null;
  // Live elements inside are never cloned, not even to be thrown away: a cloned media element starts loading.
  const whole = deep && !copyNodes && !source.querySelector(LIVE);
  const clone = source.cloneNode(whole) as Element;
  neutralize(clone);
  if (whole) {
    for (const inner of clone.querySelectorAll('*')) neutralize(inner);
  } else if (deep) {
    for (const child of source.childNodes) {
      if (copyNodes && !copyNodes.has(child)) continue;
      const inner = child.nodeType === 1 ? copy(child as Element, true, copyNodes) : child.cloneNode();
      if (inner) clone.appendChild(inner);
    }
  }
  return clone;
}

function renderTranslation(passage: Passage, value: string): Node {
  const { parts, envelope } = passage;
  const placed = new Set<number>();
  /** Appends the copy and returns it; where an element is left out, what belongs inside goes to the parent. */
  const put = (parent: Element | DocumentFragment, element: Element, deep: boolean, copyNodes?: ReadonlySet<Node>): Element | DocumentFragment => {
    const clone = copy(element, deep, copyNodes);
    return clone ? parent.appendChild(clone) : parent;
  };
  const build = (nodes: MarkupNode[], parent: Element | DocumentFragment): void => {
    for (const node of nodes) {
      if (node.type === 'text') {
        parent.appendChild(document.createTextNode(node.text));
        continue;
      }
      const part = parts.get(node.id);
      if (!part) continue;
      const children = node.type === 'group' ? node.children : [];
      if (!part.atom) {
        const link = part.element.localName === 'a';
        const duplicate = link && placed.has(node.id);
        if (link) placed.add(node.id);
        build(children, duplicate ? parent : put(parent, part.element, false));
        continue;
      }
      // An atom is copied once, however the translator repeated or wrapped it.
      if (!placed.has(node.id) && !part.media) put(parent, part.element, true, part.copyNodes);
      placed.add(node.id);
      build(children, parent);
    }
  };
  const top = document.createDocumentFragment();
  const root = envelope ? put(top, envelope, false) : top;
  build(
    parseMarkup(value, (id) => parts.has(id)),
    root,
  );
  for (const [id, part] of parts) {
    if (!part.atom || part.media || placed.has(id)) continue;
    const clone = copy(part.element, true, part.copyNodes);
    if (clone) root.append(' ', clone);
  }
  // A model may also nest two *different* destinations. Neither is
  // trustworthy for the combined words. Unwrap only the detached copies.
  if (parts.size) for (const inner of top.querySelectorAll('a a')) {
    const outer = inner.parentElement?.closest('a');
    outer?.replaceWith(...outer.childNodes);
    inner.replaceWith(...inner.childNodes);
  }
  return top;
}

function renderView(passage: Passage, view: View, retry: () => void): Node {
  if (view.kind === 'translation') return renderTranslation(passage, view.value);
  if (view.kind === 'waiting') return document.createElement(SPINNER_TAG);
  const error = document.createElement(ERROR_TAG);
  error.textContent = view.label;
  error.title = view.detail;
  const keyboard = (el: HTMLElement, run: () => void) => {
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.isTrusted && !event.repeat && el.isConnected && !isFullscreen()) run();
    });
  };
  keyboard(error, retry);
  if (!view.choose) return error;
  const other = document.createElement('span');
  other.setAttribute('data-pt-retry-model', '');
  other.setAttribute('aria-haspopup', 'menu');
  other.setAttribute('aria-expanded', 'false');
  other.setAttribute('aria-label', t('换模型重试'));
  other.textContent = t('换模型');
  const choose = () => view.choose?.(other);
  keyboard(other, choose);
  other.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    if (event.isTrusted) choose();
  });
  const actions = document.createDocumentFragment();
  actions.append(error, other);
  return actions;
}

function place(element: HTMLElement, { host, nodes, fillsHost, sources }: Passage): void {
  // A direct, plain label may itself be the target of a delegated click.
  // Keep the passive caption inside it, just like a blockified flex label.
  const label = nodes[0];
  if (fillsHost && host instanceof Element && host.localName === 'button' && nodes.length === 1 &&
      label instanceof Element && label.localName === 'span' && label.parentNode === host && !label.shadowRoot &&
      !label.assignedSlot && !element.childElementCount && sources.length === 1 &&
      label.firstChild === sources[0]!.node && (!label.firstChild.nextSibling || label.firstChild.nextSibling === element)) {
    if (label.lastChild !== element) label.appendChild(element);
    return;
  }
  if (fillsHost) {
    if (host.lastChild !== element) host.appendChild(element);
    return;
  }
  const last = nodes[nodes.length - 1];
  if (last?.parentNode && last.nextSibling !== element) last.parentNode.insertBefore(element, last.nextSibling);
}

/** Protected menu entries remain available for copying in the reader.
 * Their optional visual labels are drawn outside the page's controls. */
export function createPresenter(appearance: () => Appearance, redraw?: (output: Output) => void,
  beginMenuCheck: () => (output: Output) => boolean = () => () => true): Presenter {
  let menus: MenuLabels | undefined;
  let menuChanged = false;
  const outputs = new WeakMap<Element, State>();
  const writes = new TextWrites();
  const styles = new InPlaceStyles();
  const ink = new TranslationInk();
  // Reconsider a rejected result only after its restored box gains space.
  // Moving the mouse, scrolling or our own rollback must not start a loop.
  const waiting = new Map<Element, { states: Set<State>; size?: DOMRectReadOnly; clipped?: boolean }>();
  let resize: ResizeObserver | undefined;
  let returning: IntersectionObserver | undefined;
  let styleVersion = 0;

  function resetFit(state: State) {
    state.rejected = state.rejectedBeside = state.unstyled = state.inlineBeside = null;
    state.rejectedScale = 0;
  }

  function retryFit(state: State) {
    if (!state.connected || state.separate !== 'layout') return;
    if (document.hidden || isFullscreen()) {
      state.pendingGrowth = true;
      return;
    }
    state.pendingGrowth = false;
    resetFit(state);
    redraw?.(state);
  }

  function checkWaiting() {
    if (document.hidden || isFullscreen()) return;
    for (const [host, group] of waiting) {
      for (const state of group.states) {
        if (state.pendingGrowth || (state.passage.glyphRow && host === state.passage.host &&
            headingRow(state.passage, null))) retryFit(state);
      }
    }
  }

  function watchSpace(state: State) {
    const host = layoutHost(state);
    if (!redraw || !host || typeof ResizeObserver === 'undefined') return;
    resize ??= new ResizeObserver(entries => {
      for (const { target, contentRect: rect } of entries) {
        const pending = waiting.get(target);
        if (!pending || !rect.width || !rect.height) continue;
        const prev = pending.size;
        if (!prev || rect.width < prev.width || rect.height < prev.height) pending.size = rect;
        // Keep the baseline through small increments in a gradual expansion.
        if (!prev || !(rect.width > prev.width + 2 || (rect.height > prev.height + 2 && rect.width >= prev.width))) continue;
        pending.size = rect;
        for (const output of pending.states) retryFit(output);
      }
    });
    // A collapsing toolbar can push the original across its card's edge and
    // back without a size change. Only retry a real clipped -> visible transition
    // of the restored host. A scroll past the viewport alone is not enough.
    if (state.limits?.length && typeof IntersectionObserver !== 'undefined') {
      returning ??= new IntersectionObserver(entries => {
        for (const { target, intersectionRatio, boundingClientRect: rect } of entries) {
          const pending = waiting.get(target);
          if (!pending) continue;
          if (intersectionRatio < 1) {
            pending.clipped = [...pending.states].some(s => layoutHost(s) === target && s.limits?.some(edge => {
              if (edge === target) return false;
              const box = edge.getBoundingClientRect();
              return rect.top < box.top - 2 || rect.bottom > box.bottom + 2 ||
                rect.left < box.left - 2 || rect.right > box.right + 2;
            }));
            if (pending.clipped) continue;
          }
          returning?.unobserve(target);
          if (!pending.clipped) continue;
          pending.clipped = false;
          for (const s of pending.states) if (layoutHost(s) === target) retryFit(s);
        }
      }, { threshold: 1 });
    }
    // When a card opens, its clip can grow without moving the original text.
    for (const box of [host, ...(state.limits ?? [])]) {
      let group = waiting.get(box);
      if (!group) {
        if (waiting.size >= 128) continue;
        if (!waiting.size) window.addEventListener('resize', checkWaiting);
        waiting.set(box, (group = { states: new Set() }));
        resize.observe(box);
      }
      group.states.add(state);
      if (box === host && state.limits?.length) returning?.observe(box);
      (state.waitingForSpace ??= new Set()).add(box);
    }
  }
  const guard = redraw && new LayoutGuard((output, limits) => {
    const state = output as State;
    if (state.element && (state.shown?.kind === 'waiting' || state.shown?.kind === 'error')) {
      // The popup still shows status and offers retry, including model choice.
      state.obstructingNotice = state.shown.kind;
      redraw(state);
      return;
    }
    state.limits = limits;
    if (state.element && state.shown?.kind === 'translation') {
      // A fixed card can be too short for a second line but still wide
      // enough for both texts. Try inline once, without resizing the card.
      const { fillsHost, sameLine, introHeader, glyphRow } = state.passage;
      if (fillsHost && !sameLine && !introHeader && !glyphRow && state.inlineBeside !== state.shown.value) {
        state.inlineBeside = state.shown.value;
      } else state.rejectedBeside = state.shown.value;
      redraw(state);
      return;
    }
    if (state.shown?.kind !== 'translation' || !state.direct?.every(edit => writes.owns(edit))) return;
    // Give natural text one chance before falling back. Do not retry the same
    // decoration on every rescan of the same passage.
    if (state.unstyled !== state.shown.value && styles.hasDecoration(state)) state.unstyled = state.shown.value;
    else state.rejected = state.shown.value;
    redraw(output);
  });

  function createElement(state: State): HTMLElement {
    const element = document.createElement(TRANSLATION_TAG);
    setAttribute(element, 'translate', 'no');
    element.addEventListener('click', event => {
      if (state.shown?.kind !== 'error' || state.element !== element) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.isTrusted && !isFullscreen()) state.onRetry();
    });
    outputs.set(element, state);
    return element;
  }

  function clear(state: State) {
    ink.track(state, null);
    if (state.waitingForSpace) {
      for (const box of state.waitingForSpace) {
        const group = waiting.get(box);
        if (group?.states.delete(state) && !group.states.size) {
          resize?.unobserve(box);
          returning?.unobserve(box);
          waiting.delete(box);
        }
      }
      if (!waiting.size) window.removeEventListener('resize', checkWaiting);
      state.waitingForSpace = undefined;
      state.pendingGrowth = false;
    }
    if (menus && state.separate) {
      menus.forget(state);
      menuChanged = true;
    }
    if (state.element) {
      guard?.forget(state);
      outputs.delete(state.element);
      state.element.remove();
      state.element = null;
    }
    if (state.direct) {
      guard?.forget(state);
      styles.remove(state);
      writes.restore(state.direct);
      state.direct = null;
    }
    state.separate = null;
    state.shown = null;
  }

  function beside(state: State, view: View, row: HeadingRow | null, look: Appearance) {
    if (!state.element) clear(state);
    const element = (state.element ??= createElement(state));
    setAttribute(element, 'lang', look.language.code);
    setAttribute(element, 'dir', look.language.rtl ? 'rtl' : 'auto');
    setAttribute(element, 'data-pt-style', look.style);
    const font = state.passage.visibleFontPx;
    if (font || element.style.fontSize) element.style.fontSize = font ? (font * look.fontScale / 100) + 'px' : '';
    const inline = state.passage.sameLine || (view.kind === 'translation' && state.inlineBeside === view.value);
    setAttribute(element, 'data-pt-inline', inline && !row ? '' : null);
    setAttribute(element, 'data-pt-row', row);
    setAttribute(element, 'data-pt-intro', state.passage.introHeader ? '' : null);
    setAttribute(element, 'slot', slotOf(state.passage));
    if (view.kind === 'translation') state.refreshLinks();
    if (state.stale || !sameView(state.shown, view)) {
      element.replaceChildren(renderView(state.passage, view, state.onRetry));
      state.shown = view;
      state.stale = false;
    }
    place(element, state.passage);
    ink.track(state, view.kind === 'translation' && look.color ? element : null);
  }

  type Plan =
    | { state: State; kind: 'remove' }
    | { state: State; kind: 'beside'; view: View; row: HeadingRow | null; baseline: ReturnType<typeof measureLayout> }
    | { state: State; kind: 'menu'; view: Extract<View, { kind: 'translation' }> }
    | { state: State; kind: 'separate'; view: View; reason: 'layout' | 'structure' }
    | { state: State; kind: 'direct'; view: View; edits: TextWrite[]; keep: boolean;
        decoration: Decoration | null; baseline: ReturnType<typeof measureLayout> };

  function prepare(state: State, view: View | null, look: Appearance, clips: ClipCache): Plan {
    if (!view || state.obstructingNotice === view.kind) return { state, kind: 'remove' };
    state.obstructingNotice = undefined;
    const passage = state.passage;
    // A menu can dispatch commands by its text or child order. Even adding a
    // spinner or a bilingual sibling can change the action or the hit target.
    if (protectedLabel(passage)) {
      return view.kind === 'translation' ? { state, kind: 'menu', view } : { state, kind: 'remove' };
    }
    if (passage.glyphRow && view.kind !== 'translation') return { state, kind: 'remove' };
    if (state.styleVersion !== styleVersion || look.fontScale < state.rejectedScale) {
      resetFit(state);
      state.styleVersion = styleVersion;
    }
    if (!look.translationOnly || view.kind !== 'translation' || canShowPlainProse(passage, view.value)) {
      if (view.kind === 'translation' && state.rejectedBeside === view.value) {
        return { state, kind: 'separate', view, reason: 'layout' };
      }
      const row = view.kind === 'translation' ? headingRow(passage, state.element) : null;
      if (passage.glyphRow && !row) return { state, kind: 'separate', view, reason: 'layout' };
      const baseline = guard ? measureLayout(state, clips, true) : null;
      return { state, kind: 'beside', view, row, baseline };
    }
    if (state.rejected === view.value) return { state, kind: 'separate', view, reason: 'layout' };
    const edits = planText(passage, view.value);
    if (!edits) return { state, kind: 'separate', view, reason: 'structure' };
    const keep = !!state.direct && edits.length === state.direct.length && state.direct.every((edit, i) =>
      writes.owns(edit) && edit.node === edits[i]!.node && edit.translation === edits[i]!.translation);
    return {
      state, kind: 'direct', view, edits, keep,
      decoration: state.unstyled === view.value ? null : styles.measure(state, look),
      baseline: guard && !keep ? measureLayout(state, clips) : null,
    };
  }

  return {
    resume: () => { guard?.resume(); menus?.schedule(); checkWaiting(); },
    styleChanged: () => { styleVersion++; },
    menuChanged: () => menus?.changed(),
    open: (passage, onRetry) => new State(passage, onRetry),

    update(changes) {
      const look = appearance();
      const batch = Array.from(changes);
      // Remove obsolete bilingual copies as one batch. They must not enlarge
      // the original baseline or push a control out of the pre-write snapshot.
      for (const [output, view] of batch) {
        const state = output as State;
        if (state.element && view?.kind === 'translation' &&
            ((look.translationOnly && !canShowPlainProse(state.passage, view.value)) ||
              (state.inlineBeside === view.value && !state.element.hasAttribute('data-pt-inline')))) clear(state);
      }
      // Sample the page as it is now, without our own previous copy, spinner
      // or error contributing to the size. Keep the actual nodes and preserve
      // a site's hidden state. Perform one read phase for the entire batch.
      const hidden: [HTMLElement, string | null][] = [];
      const clips: ClipCache = new Map();
      let plans: Plan[];
      try {
        for (const [output] of batch) {
          const el = output.element;
          if (!el?.isConnected || el.hasAttribute('hidden')) continue;
          // Author rules such as p > * { display:block } override [hidden].
          // Suppress only our own copy and restore its exact inline styling.
          hidden.push([el, el.getAttribute('style')]);
          el.style.setProperty('display', 'none', 'important');
        }
        plans = batch.map(([output, view]) => prepare(output as State, view, look, clips));
      } finally {
        for (const [el, style] of hidden) setAttribute(el, 'style', style);
      }
      for (const plan of plans) {
        const { state } = plan;
        if (plan.kind === 'beside') {
          if (state.element) guard?.forget(state);
          beside(state, plan.view, plan.row, look);
          if (plan.baseline) guard?.watch(state, plan.baseline);
          continue;
        }
        if (plan.kind !== 'direct' || !plan.keep) clear(state);
        if (plan.kind === 'menu') {
          state.separate = 'structure';
          state.shown = plan.view;
          (menus ??= new MenuLabels(beginMenuCheck)).add(state, plan.view.value, look);
          menuChanged = true;
        } else if (plan.kind === 'separate') {
          state.separate = plan.reason;
          state.shown = plan.view;
          if (plan.reason === 'layout') {
            state.rejectedScale = Math.min(state.rejectedScale || Infinity, look.fontScale);
            watchSpace(state);
          }
        } else if (plan.kind === 'direct') {
          if (!plan.keep) {
            if (!writes.apply(plan.edits)) continue;
            state.direct = plan.edits;
          }
          state.shown = plan.view;
          styles.apply(state, plan.decoration);
          if (!state.passage.fillsHost) ink.fragments(state, look);
          else ink.track(state, look.color && styles.hasDecoration(state) ? plan.decoration?.host ?? null : null);
          if (plan.baseline) guard?.watch(state, plan.baseline);
          else guard?.changed(state);
        }
      }
      ink.flush();
      if (menuChanged) {
        menuChanged = false;
        if (menus && !menus.commit()) menus = undefined;
      }
    },

    outputOf: (element) => outputs.get(element),
    readText: node => writes.read(node),
    pageEdited: node => writes.edited(node),

    releaseCopy(element) {
      if (element.localName !== TRANSLATION_TAG) {
        styles.releaseCopy(element);
      } else if (!outputs.has(element) && element.getAttribute('translate') === 'no' && element.hasAttribute('data-pt-style')) {
        element.remove();
      }
    },
  };
}
