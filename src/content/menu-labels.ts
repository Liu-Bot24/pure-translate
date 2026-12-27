import { alignedText, hasMarkup } from '../lib/markup';
import { readingText } from './reading-text';
import { measureLabel, passiveCovers, placeLabel, rowVisible, type Placement } from './menu-geometry';
import type { Passage } from './model';
import { isFullscreen, OVERLAY_TAG } from './overlay';
import { renderedIn } from './player-boundary';
import { selectionFor } from './selection-range';
import type { Appearance, Output } from './presenter';
import { COMMAND_ATTRIBUTES, focusControl, LABEL_ACTION } from './source-policy';

const MENU = 'nav,header,footer,[role="navigation" i],[role="tablist" i],[role="menu" i]';
const POPUP = 'dialog,[role="dialog" i],[role="alertdialog" i],[popover]';
const COMMAND_AREA = POPUP + ',[aria-modal="true" i],form,[role="form" i]';
const CONTENT_AREA = 'aside,article,[role="complementary" i],[role="article" i]';
const COMMAND = COMMAND_ATTRIBUTES.map(name => '[' + name + ']').join(',') +
  ',a[role="button" i],a[href="#"],a[href=""]';
const CHOICES = 'menu,[role="menu" i],[role="menubar" i],[role="tablist" i],[role="listbox" i],' +
  '[role="menuitem" i],[role="menuitemradio" i],[role="menuitemcheckbox" i]';

function renderedClosest(node: Node, selector: string): Element | null {
  for (let at: Element | null = node instanceof Element ? node : renderedIn(node); at; at = renderedIn(at)) {
    if (at.matches(selector)) return at;
  }
  return null;
}

export function explicitCommand(action: Element): boolean {
  return action.matches(COMMAND) || (action instanceof HTMLAnchorElement && action.protocol === 'javascript:');
}

/** An action's URL alone does not carry its event handler. This also catches
 * confirmation pages rendered without a dialog or a surrounding form. */
export function protectedAction(action: Element, inSentence = false): boolean {
  if (explicitCommand(action)) return true;
  // A link to a guide or the terms in a form is still a navigation link.
  if (inSentence && !action.getAttribute('href')?.trim().startsWith('#')) return false;
  // An independent article or sidebar can live inside a dialog. Its ordinary
  // labels stay in the page unless a nearer form or popup owns the action.
  if (renderedClosest(action, COMMAND_AREA + ',' + CONTENT_AREA)?.matches(COMMAND_AREA)) return true;
  return (location.hostname === 'github.com' || location.hostname === 'accounts.github.com') &&
    /^\/(?:login|sessions\/(?:sudo|two-factor))(?:\/|$)/.test(location.pathname);
}

/** Never add even a loading indicator inside text-driven menus or confirmation controls. */
export function protectedLabel(passage: Passage): boolean {
  if (passage.separateOnly) return true;
  // A host can project even its direct Text node into a shadow button.
  // Starting at the host itself would skip that node's assigned slot.
  const el = passage.sources[0]?.node ?? passage.host;
  const menu = renderedClosest(el, MENU);
  if (menu && renderedClosest(menu, POPUP)) return true;
  if (renderedClosest(el, CHOICES)) return true;
  // Leave real sentences containing an inline link on the normal prose path.
  // Several adjacent controls may share one passage.
  const action = renderedClosest(el, LABEL_ACTION);
  if (action && protectedAction(action) && passage.sources.every(({ node }, i) => {
    if (!i) return true;
    const other = renderedClosest(node, LABEL_ACTION);
    return other === action || !!other && protectedAction(other);
  })) return true;
  // Ordinary actions in an article's toolbar use the original layout
  // path. A semantic menu or a menu in a dialog was handled above.
  if (!menu || renderedClosest(menu, 'main,article,[role="main" i]')) return false;
  return !!renderedClosest(el, 'button,[role="button" i],[role="tab" i]');
}

type Group = { count: number; value: string };

type Label = {
  group: Group;
  output: Output;
  row: HTMLElement;
  node: Text;
  source: string;
  value: string;
  plain: boolean;
  look: Appearance;
};

/** Only the glyphs in an exact text range can be covered. No element is
 * hidden, resized, cloned or used as a home for translated text. */
class Ink {
  private readonly name = 'pt-label-' + Math.random().toString(36).slice(2);
  private readonly roots = new Set<Document | ShadowRoot>();
  private readonly sheet = new CSSStyleSheet();
  private readonly marked = new Highlight();

  constructor() {
    this.sheet.replaceSync('::highlight(' + this.name +
      '){color:transparent;-webkit-text-fill-color:transparent;text-shadow:none}');
    CSS.highlights.set(this.name, this.marked);
  }

  supports(el: Element): boolean {
    const root = el.getRootNode();
    if (!(root instanceof Document || root instanceof ShadowRoot) || CSS.highlights.get(this.name) !== this.marked) return false;
    if (!this.roots.has(root)) {
      root.adoptedStyleSheets.push(this.sheet);
      this.roots.add(root);
    }
    return root.adoptedStyleSheets.includes(this.sheet) &&
      getComputedStyle(el, '::highlight(' + this.name + ')').color === 'rgba(0, 0, 0, 0)';
  }

  replace(ranges: Range[]) {
    this.marked.clear();
    for (const range of ranges) this.marked.add(range);
  }

  /** Release detached roots even on sites which keep one menu open indefinitely. */
  prune() {
    for (const root of this.roots) {
      if (root instanceof ShadowRoot && !root.host.isConnected) this.detach(root);
    }
  }

  private detach(root: Document | ShadowRoot) {
    const index = root.adoptedStyleSheets.indexOf(this.sheet);
    if (index >= 0) root.adoptedStyleSheets.splice(index, 1);
    this.roots.delete(root);
  }

  stop() {
    this.marked.clear();
    if (CSS.highlights.get(this.name) === this.marked) CSS.highlights.delete(this.name);
    for (const root of this.roots) this.detach(root);
  }
}

/** A detached visual layer does not naturally inherit opacity or rotation.
 * Read shared ancestors once per paint. Leave unsupported transforms alone. */
function opacity(node: Element | null, known: Map<Element, number>): number {
  if (!node) return 1;
  const cached = known.get(node);
  if (cached !== undefined) return cached;
  const style = getComputedStyle(node);
  let alpha = Number(style.opacity);
  if (style.rotate && style.rotate !== 'none') alpha = 0;
  if (style.scale?.includes('-')) alpha = 0;
  if (style.transform && style.transform !== 'none') {
    const m = new DOMMatrixReadOnly(style.transform);
    if (!m.is2D || m.a <= 0 || m.d <= 0 || m.b || m.c) alpha = 0;
  }
  if (alpha) alpha *= opacity(renderedIn(node), known);
  known.set(node, alpha);
  return alpha;
}

const SIGNALS = ['scroll', 'resize', 'pointerover', 'pointerout', 'pointerdown', 'pointerup', 'focusin', 'focusout',
  'transitionrun', 'transitionend', 'animationstart', 'animationend', 'toggle', 'close', 'selectionchange', 'fullscreenchange', 'visibilitychange'];

/** A single, inert surface per frame. A label always retains its entry
 * in the reader for copying or when it cannot be safely positioned. */
export class MenuLabels {
  private readonly labels = new Map<Output, Label[]>();
  private readonly host = document.createElement(OVERLAY_TAG);
  private readonly root = this.host.attachShadow({ mode: 'closed' });
  private readonly canvas = document.createElement('canvas').getContext('2d');
  private ink?: Ink;
  private frame = 0;
  private dismissed = false;
  private readonly events = new AbortController();
  private readonly resize = new ResizeObserver(() => this.schedule());
  private readonly motion = new Set<Animation>();
  private readonly watched = new Set<Element>();
  private scrollEnd = 0;
  private candidates = new WeakMap<ParentNode, Element[]>();
  private readonly changes = new MutationObserver(() => {
    // Sites sometimes remove foreign children wholesale. A mask must not
    // outlive the surface that was showing the user its replacement.
    if (this.host.parentNode !== document.documentElement) {
      this.restore();
      return;
    }
    this.changed();
  });
  private shifts?: PerformanceObserver;
  private readonly scrollRoots = new Set<ShadowRoot>();
  private layers = new Set<Element>();
  private readonly positions = new Map<Element, { margin: string; observer: IntersectionObserver }>();
  private readonly entering = new IntersectionObserver(entries => {
    if (this.labels.size && entries.some(entry => entry.isIntersecting)) this.schedule();
  });

  constructor(private readonly beginCheck: () => (output: Output) => boolean) {
    this.host.inert = true;
    this.host.setAttribute('translate', 'no');
    this.host.setAttribute('aria-hidden', 'true');
    const css = document.createElement('style');
    css.textContent = ':host{all:initial!important;position:fixed!important;display:block!important;inset:0 auto auto 0!important;' +
      'width:0!important;height:0!important;padding:0!important;margin:0!important;border:0!important;overflow:visible!important;' +
      'pointer-events:none!important;user-select:none!important;z-index:2147483647!important;}' +
      ':host::backdrop{background:transparent!important;pointer-events:none!important}' +
      'div,span{position:absolute;display:block;box-sizing:border-box;pointer-events:none;user-select:none;white-space:nowrap}';
    this.root.append(css);
    this.root.append(this.surface);
    try {
      if (typeof Highlight !== 'undefined' && CSS.highlights) this.ink = new Ink();
    } catch { /* Older engines can still show adjacent labels and hints. */ }
    if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
      this.shifts = new PerformanceObserver(() => this.schedule());
      this.shifts.observe({ type: 'layout-shift' });
    }
    const listen = { capture: true, passive: true, signal: this.events.signal };
    for (const type of SIGNALS) window.addEventListener(type, this.signal, listen);
    document.fonts?.addEventListener('loadingdone', this.signal, listen);
    window.visualViewport?.addEventListener('resize', this.signal, listen);
    window.visualViewport?.addEventListener('scroll', this.signal, listen);
    window.addEventListener('keydown', this.escape, listen);
  }

  private readonly surface = document.createElement('div');

  add(output: Output, value: string, look: Appearance) {
    const { sources, payload, parts } = output.passage;
    const single = sources.length === 1 && !parts.size && !hasMarkup(value);
    // Several actions may be delivered in one sentence. Only the existing
    // markup alignment can assign each translation to its own action.
    const runs = single ? [value] : alignedText(payload, value, sources.map(source => source.value));
    const rowOf = (node: Text) => renderedClosest(node, LABEL_ACTION) ??
      (output.passage.separateOnly ? focusControl(node) : null) ?? node.parentElement;
    // A response with lost or reordered tags can still be read as a whole.
    // Never assign the combined result to the first of several commands.
    if (!runs && sources.length > 1) {
      const first = rowOf(sources[0]!.node);
      if (sources.some(({ node }) => rowOf(node) !== first)) return;
    }
    const labels: Label[] = [];
    const groups = new Map<HTMLElement, Group>();
    for (let i = 0; i < sources.length; i++) {
      const { node, value: source } = sources[i]!;
      if (!node.parentElement) continue;
      const row = rowOf(node);
      if (!(row instanceof HTMLElement)) continue;
      const raw = runs ? runs[i]! : readingText(output.passage, value);
      const text = raw.trim();
      if (!text) continue;
      // Only draw a multi-run label when every part of that action fits.
      // A hint keeps the spaces between runs but never combines two actions.
      const group = groups.get(row) ?? { count: 0, value: '' };
      groups.set(row, group);
      group.count++;
      group.value += raw;
      labels.push({ output, row, node, source, value: text, plain: !!runs, look, group });
      if (!runs) break;
    }
    if (groups.size === 1 && parts.size) labels[0]!.group.value = readingText(output.passage, value);
    if (labels.length) this.labels.set(output, labels);
  }

  private *entries() {
    for (const group of this.labels.values()) yield* group;
  }

  forget(output: Output) {
    this.labels.delete(output);
  }

  /** Refresh observation only on a change to the set of menu outputs. */
  commit() {
    this.entering.disconnect();
    this.resize.disconnect();
    this.changes.disconnect();
    this.motion.clear();
    this.watched.clear();
    for (const root of this.scrollRoots) root.removeEventListener('scroll', this.signal, true);
    this.scrollRoots.clear();
    if (!this.labels.size) {
      clearTimeout(this.scrollEnd);
      for (const entry of this.positions.values()) entry.observer.disconnect();
      this.positions.clear();
      cancelAnimationFrame(this.frame);
      this.shifts?.disconnect();
      this.events.abort();
      this.ink?.stop();
      this.host.remove();
      return false;
    }
    this.ink?.prune();
    if (!this.host.isConnected) document.documentElement.appendChild(this.host);
    // A sibling overlay can appear without moving the label or pointer.
    // Watch while captions exist only, coalescing style changes per frame.
    const visualChanges = {
      subtree: true, attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'aria-hidden', 'open', 'inert', 'translate',
        'aria-expanded', 'aria-selected', 'dir', 'data-state'],
    };
    this.changes.observe(document, visualChanges);
    this.changes.observe(document.documentElement, { childList: true });
    for (const { node, row } of this.entries()) {
      this.entering.observe(row);
      for (let el = renderedIn(node); el && !this.watched.has(el); el = renderedIn(el)) {
        this.watched.add(el);
        this.resize.observe(el);
        this.follow(el);
        if (el.parentNode instanceof ShadowRoot) this.scrollRoots.add(el.parentNode);
      }
    }
    for (const root of this.scrollRoots) {
      this.changes.observe(root, visualChanges);
      root.addEventListener('scroll', this.signal, { passive: true, capture: true });
    }
    this.changed();
    return true;
  }

  private follow(el: Element) {
    for (const animation of el.getAnimations()) {
      if (animation.playState === 'running' && animation.effect?.getComputedTiming().endTime !== Infinity) {
        this.motion.add(animation);
      }
    }
  }

  // Web Animations can start after the menu has been painted without a
  // mutation, resize or transition event. Let the browser watch the old
  // rectangle, not a permanent animation frame loop on every static page.
  private watchPosition(el: Element, box: DOMRect) {
    const { clientWidth, clientHeight } = document.documentElement;
    const margin = [-Math.floor(box.top), Math.ceil(box.right) - clientWidth,
      Math.ceil(box.bottom) - clientHeight, -Math.floor(box.left)].map(n => n + 'px').join(' ');
    const last = this.positions.get(el);
    if (last?.margin === margin) return;
    last?.observer.disconnect();
    const observer = new IntersectionObserver(entries => {
      if (this.positions.get(el)?.observer !== observer) return;
      const rect = entries[entries.length - 1]!.boundingClientRect;
      if (Math.abs(rect.left - box.left) > 0.5 || Math.abs(rect.top - box.top) > 0.5) {
        for (let at: Element | null = el; at; at = renderedIn(at)) this.follow(at);
        this.schedule();
      }
    }, { root: document, rootMargin: margin, threshold: [0, 1] });
    this.positions.set(el, { observer, margin });
    observer.observe(el);
  }

  private signal = (event: Event) => {
    if (event.target === this.host) return;
    if (event.type === 'scroll') {
      // Already receiving coordinates on each scroll. Re-arm the static
      // position observers once, when the viewport settles.
      clearTimeout(this.scrollEnd);
      this.scrollEnd = window.setTimeout(() => {
        this.scrollEnd = 0;
        this.schedule();
      }, 90);
    } else if (event.type === 'resize') this.candidates = new WeakMap();
    if (event.type === 'toggle' && event.target instanceof Element) this.layers.delete(event.target);
    if (event.type === 'transitionrun' || event.type === 'animationstart') {
      const target = event.composedPath()[0];
      if (target instanceof Element && this.watched.has(target)) this.follow(target);
    }
    if (event.type === 'pointerover' || event.type === 'focusin') this.dismissed = false;
    this.schedule();
  };

  private escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    this.dismissed = true;
    this.schedule();
  };

  changed() {
    this.candidates = new WeakMap();
    this.schedule();
  }

  schedule() {
    if (!this.frame) this.frame = requestAnimationFrame(this.paint);
  }

  private restore() {
    this.ink?.replace([]);
    this.surface.replaceChildren();
  }

  private paint = () => {
    this.frame = 0;
    const nodes: HTMLElement[] = [];
    const masks: Range[] = [];
    const drawn: { text: HTMLElement; original?: HTMLElement; range?: Range; pos: Placement; label: Label }[] = [];
    let hint: Label | undefined;
    const showHint = (label: Label) => {
      const { row } = label;
      if (!this.dismissed && (row.matches(':hover') || (!hint && row.matches(':focus-within'))) && rowVisible(row)) hint = label;
    };
    try {
      if (this.host.parentNode !== document.documentElement || document.hidden || isFullscreen()) return this.restore();
      // Geometry is measured in viewport coordinates even on CSS-zoomed pages.
      this.surface.style.zoom = String(1 / (this.host.currentCSSZoom || 1));
      const hostStyle = getComputedStyle(this.host);
      if (hostStyle.position !== 'fixed' || hostStyle.pointerEvents !== 'none' ||
          hostStyle.display === 'none' || hostStyle.visibility !== 'visible' || !this.host.inert) return this.restore();
      const permitted = this.beginCheck();
      const checked = new Map<Output, boolean>();
      const alphas = new Map<Element, number>();
      const observed = new Set<Element>();
      const covers = passiveCovers(this.scrollEnd ? this.candidates : new WeakMap());
      const layers = new Set<Element>();
      for (const label of this.entries()) {
        const { output, node, source, row, look, value } = label;
        const parent = renderedIn(node);
        if (!parent || node.data !== source || !row.isConnected) continue;
        const bounds = row.getBoundingClientRect();
        if (bounds.bottom <= 0 || bounds.right <= 0 || bounds.top >= innerHeight || bounds.left >= innerWidth) continue;
        // A text span may animate inside a stationary button.
        if (!this.scrollEnd) {
          const inner = parent !== row ? parent.getBoundingClientRect() : null;
          const anchor = inner?.width && inner.height ? parent : row;
          if (!observed.has(anchor)) {
            this.watchPosition(anchor, anchor === row ? bounds : inner!);
            observed.add(anchor);
          }
        }
        if (!checked.has(output)) checked.set(output, permitted(output));
        if (!checked.get(output)) continue;
        const selection = selectionFor(node);
        if (selection && !selection.isCollapsed && selection.containsNode(node, true)) continue;
        const range = new Range();
        range.setStart(node, source.length - source.trimStart().length);
        range.setEnd(node, source.trimEnd().length);
        const alpha = opacity(parent, alphas);
        if (alpha < 0.05) continue;
        // A delegated handler can read the method from event.target.dataset.
        // Do not draw its translation in the button's unrelated empty space.
        // Keep the button itself for focus/hover hints if the child is too small.
        const target = parent !== row && parent instanceof HTMLElement && row.contains(parent) &&
          Object.keys(parent.dataset).length && getComputedStyle(parent).pointerEvents !== 'none' ? parent : row;
        const box = measureLabel(node, target, range);
        const obstacles = covers(parent, bounds);
        if (obstacles.length) {
          const source = box?.text ?? range.getBoundingClientRect();
          if (obstacles.some(b => b.left < source.right && b.right > source.left &&
              b.top < source.bottom && b.bottom > source.top)) continue;
        }
        const native = typeof this.host.showPopover === 'function' &&
          renderedClosest(row, 'dialog:modal,[popover]:popover-open');
        if (native) layers.add(native);
        if (!box) {
          showHint(label);
          continue;
        }
        const weight = getComputedStyle(parent).fontWeight;
        const measure = (s: string, size: number) => {
          if (!this.canvas) return Infinity;
          this.canvas.font = weight + ' ' + size + 'px ' + box.font;
          return Math.ceil(this.canvas.measureText(s).width) + 2;
        };
        const pos = label.plain && !/[\r\n]/.test(value) && placeLabel(target, box, source.trim(), value,
          look.translationOnly, measure, !!this.ink?.supports(parent));
        if (!pos) {
          showHint(label);
          continue;
        }
        if (obstacles.length) {
          const left = Math.min(pos.x, pos.pair?.x ?? pos.x);
          const right = Math.max(pos.x + pos.width, pos.pair ? pos.pair.x + pos.pair.width : 0);
          const bottom = pos.y + pos.line * (pos.stack ? 2 : 1);
          if (obstacles.some(b => b.left < right && b.right > left && b.top < bottom && b.bottom > pos.y)) {
            showHint(label);
            continue;
          }
        }
        const ink = (s: string, y: number, translated: boolean) => {
          const bounds = !translated && pos.pair ? { ...pos, ...pos.pair } : pos;
          const span = this.caption(bounds, y, weight, box.font, box.color);
          span.dir = translated ? (look.language.rtl ? 'rtl' : 'ltr') : (box.rtl ? 'rtl' : 'ltr');
          span.lang = translated ? look.language.code : (parent.getAttribute('lang') ?? '');
          span.style.textAlign = box.center ? 'center' : box.rtl ? 'right' : 'left';
          span.textContent = s;
          if (translated) span.dataset.menuLabel = 'inline';
          span.style.opacity = String(alpha * (translated && !look.translationOnly ? 0.85 : 1));
          nodes.push(span);
          return span;
        };
        const original = pos.stack || pos.pair ? ink(source.trim(), pos.y, false) : undefined;
        const text = ink(value, pos.y + (pos.stack ? pos.line : 0), true);
        drawn.push({ text, original, range: pos.mask ? range : undefined, pos, label });
      }
      for (const [el, position] of this.positions) {
        if (!observed.has(el)) {
          position.observer.disconnect();
          this.positions.delete(el);
        }
      }
      // The browser stacks dialogs and popovers by opening order. An existing
      // caption surface may be below a newly opened submenu's opaque background.
      if (layers.size && (!this.host.matches(':popover-open') || [...layers].some(el => !this.layers.has(el)))) {
        if (this.host.matches(':popover-open')) this.host.hidePopover();
        this.host.popover = 'manual';
        this.host.showPopover();
        if (!this.host.matches(':popover-open')) return this.restore();
      } else if (!layers.size && this.host.hasAttribute('popover')) {
        this.host.removeAttribute('popover');
      }
      this.layers = layers;
      this.surface.replaceChildren(...nodes);
      // Confirm the actual font and coordinate system before covering any
      // original glyphs. A transformed root or a substituted font may differ.
      const failed = new Set<HTMLElement>();
      const fitted = new Map<Group, number>();
      for (const { text, original, pos, label: { group } } of drawn) {
        const rect = text.getBoundingClientRect();
        if (!rect.width || !rect.height || Math.abs(rect.left - pos.x) > 1 ||
            Math.abs(rect.top - pos.y - (pos.stack ? pos.line : 0)) > 1 ||
            Math.abs(rect.width - pos.width) > 1 || Math.abs(rect.height - pos.line) > 1 ||
            text.scrollWidth > text.clientWidth + 1 || (original && original.scrollWidth > original.clientWidth + 1)) {
          failed.add(text);
        } else fitted.set(group, (fitted.get(group) ?? 0) + 1);
      }
      for (const { text, original, range, label } of drawn) {
        const { group } = label;
        if (failed.has(text) || fitted.get(group) !== group.count) {
          if (failed.has(text)) showHint(label);
          text.remove();
          original?.remove();
        } else if (range) masks.push(range);
      }
      if (hint) this.hint(hint);
      this.ink?.replace(masks);
      for (const a of this.motion) if (a.playState !== 'running') this.motion.delete(a);
      if (this.motion.size) this.schedule();
    } catch {
      // A host disappearing during layout must never leave the page blank.
      this.restore();
    }
  };

  private caption(pos: Placement, y: number, weight: string, font: string, color: string) {
    const text = document.createElement('span');
    Object.assign(text.style, {
      left: pos.x + 'px', top: y + 'px', width: pos.width + 'px', height: pos.line + 'px', overflow: 'hidden',
      color, fontFamily: font, fontWeight: weight, fontSize: pos.size + 'px', lineHeight: pos.line + 'px',
    });
    return text;
  }

  private hint(label: Label) {
    const box = label.row.getBoundingClientRect();
    const tip = document.createElement('span');
    tip.dataset.menuLabel = 'hint';
    tip.lang = label.look.language.code;
    tip.dir = label.look.language.rtl ? 'rtl' : 'ltr';
    tip.textContent = label.group.value.trim();
    Object.assign(tip.style, {
      maxWidth: Math.min(360, innerWidth - 16) + 'px', width: 'max-content', whiteSpace: 'normal',
      overflowWrap: 'anywhere', font: '14px/1.4 system-ui,sans-serif', color: '#fff', background: '#222',
      padding: '5px 9px', borderRadius: '6px', boxShadow: '0 1px 6px #0004',
    });
    this.surface.appendChild(tip);
    const { width, height } = tip.getBoundingClientRect();
    const edge = renderedClosest(label.row, MENU + ',' + CHOICES)?.getBoundingClientRect() ?? box;
    const beside = edge.right + 14 + width <= innerWidth ? edge.right + 6 :
      edge.left >= width + 14 ? edge.left - width - 6 : null;
    const y = beside !== null ? (box.top + box.bottom - height) / 2 :
      box.bottom + 6 + height <= innerHeight ? box.bottom + 6 : box.top - height - 6;
    tip.style.left = Math.max(8, Math.min(beside ?? box.left, innerWidth - 8 - width)) + 'px';
    tip.style.top = Math.max(4, Math.min(y, innerHeight - height - 4)) + 'px';
  }
}
