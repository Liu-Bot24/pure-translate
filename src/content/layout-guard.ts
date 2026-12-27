import type { Output } from './presenter';
import { renderedIn } from './player-boundary';
import { CONTROL_SELECTOR } from './source-policy';
import { isFullscreen } from './overlay';

interface Clip {
  element: Element;
  x: boolean;
  y: boolean;
  /** Only actions fully inside the clipping edge before the translation. */
  actions?: Action[];
}

interface Baseline {
  host: HTMLElement;
  width: number;
  height: number;
  clip: Clip[];
}

const clips = (value: string) => value === 'hidden' || value === 'clip';
export type ClipCache = Map<Element, Clip[]>;

/** Sibling paragraphs usually have exactly the same chain of clipping ancestors. */
function clipping(host: Element, cache: ClipCache): Clip[] {
  const path: Element[] = [];
  let parent: Element | null = host;
  while (parent && parent !== document.body && parent !== document.documentElement && !cache.has(parent)) {
    path.push(parent);
    parent = renderedIn(parent);
  }
  let clip: Clip[] = (parent && cache.get(parent)) || [];
  for (let i = path.length - 1; i >= 0; i--) {
    const el = path[i]!;
    const style = getComputedStyle(el);
    const x = clips(style.overflowX);
    const y = clips(style.overflowY);
    if (style.position === 'fixed') clip = [];
    if (style.position === 'absolute' && clip.length && el instanceof HTMLElement) {
      // A static wrapper between an absolute panel and its actual containing
      // block doesn't clip the panel. Keep the containing block and its ancestors.
      const owner = el.offsetParent;
      if (owner && owner.contains(el)) {
        clip = clip.filter(edge => edge.element === owner || !owner.contains(edge.element));
      }
    }
    if ((x || y) && style.display !== 'inline') clip = [...clip, { element: el, x, y }];
    cache.set(el, clip);
  }
  return clip;
}

/** A ShadowRoot has no box of its own. Its host is the first box that
 * can actually clip a bare text node inside the component. */
export function layoutHost(output: Output): HTMLElement | undefined {
  const { host } = output.passage;
  const box = host instanceof ShadowRoot ? host.host : host;
  return box instanceof HTMLElement ? box : undefined;
}

interface Action {
  ref: WeakRef<Element>;
  placement: string;
}

/** A carousel, sliding toolbar or scrollport can move independently of a
 * translation. Compare only page-driven movement, not normal flow offsets:
 * even a fully clipped button can be one that our text has pushed out. */
function placement(action: Element, edge: Element): string | null {
  let result = '';
  for (let el: Element | null = action; el !== edge; el = renderedIn(el)) {
    if (!el) return null; // removed or now in a different slot
    const style = getComputedStyle(el);
    if (style.transform !== 'none' || style.translate !== 'none') result += style.transform + '/' + style.translate + ';';
    if (style.position !== 'static') result += style.position + ':' + style.left + ',' + style.top + ';';
    if (el.scrollLeft || el.scrollTop) result += el.scrollLeft + ':' + el.scrollTop + ';';
  }
  return result;
}

/** Inspect a bounded set of controls per clipping ancestor. Visit siblings
 * before descending into e.g. a long decorative tree. Follow the same
 * rendered slots as the paragraphs, without modifying any page elements. */
function visibleActions(clip: Clip): Action[] {
  const { element, x, y } = clip;
  const actions: Action[] = [];
  const queue: Element[] = [];
  const limit = 80;
  const enqueue = (el: Element) => {
    // Inspect both ends: a card's footer often comes after many hidden
    // siblings. Keep the same budget even for a large feed or named slot.
    if (el instanceof HTMLSlotElement) {
      const assigned = el.assignedElements({ flatten: true });
      for (let i = 0, j = assigned.length - 1; i <= j && queue.length < limit; i++, j--) {
        queue.push(assigned[i]!);
        if (i < j && queue.length < limit) queue.push(assigned[j]!);
      }
      return;
    }
    const root = el.shadowRoot ?? el;
    let first = root.firstElementChild, last = root.lastElementChild;
    while (first && last && queue.length < limit) {
      queue.push(first);
      if (first === last || queue.length === limit) break;
      queue.push(last);
      if (first.nextElementSibling === last) break;
      first = first.nextElementSibling;
      last = last.previousElementSibling;
    }
  };
  enqueue(element);
  const box = element.getBoundingClientRect();
  for (let i = 0; i < queue.length && actions.length < 12; i++) {
    const action = queue[i]!;
    if (action.localName === 'pttranslation' || action.hasAttribute('hidden')) continue;
    if (queue.length < limit) enqueue(action);
    if (!action.matches(CONTROL_SELECTOR)) continue;
    const r = action.getBoundingClientRect();
    if (!r.width || !r.height || (x && (r.left < box.left - 1 || r.right > box.right + 1)) ||
        (y && (r.top < box.top - 1 || r.bottom > box.bottom + 1))) continue;
    const position = placement(action, element);
    if (position !== null) actions.push({ ref: new WeakRef(action), placement: position });
  }
  return actions;
}

// A copied code token can be wider than its card, or the original can have
// a hanging indent. Only measure that range when a horizontal edge is hit.
function newOverflow(output: Output, range: Range, text: DOMRect, box: DOMRect, margin: number): boolean {
  const { host, nodes } = output.passage;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (!first || !last || first.parentNode !== host || last.parentNode !== host ||
      text.right <= box.left || text.left >= box.right) return true;
  range.setStartBefore(first);
  range.setEndAfter(last);
  const original = range.getBoundingClientRect();
  // Never accept clipped prose just because a longer original already
  // overflowed. Allow a small inherited indent, or the unchanged code
  // fragment alone if every translated run on either side still fits.
  const left = Math.max(box.left - 2 * margin, Math.min(original.left, box.left) - margin);
  const right = Math.min(box.right + 2 * margin, Math.max(original.right, box.right) + margin);
  if (text.left >= left && text.right <= right) return false;
  if (!output.element || original.width <= box.width || !output.element.querySelector('code')) return true;
  const words = document.createTreeWalker(output.element, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) {
    if (words.currentNode.parentElement?.closest('code')) continue;
    range.selectNodeContents(words.currentNode);
    const run = range.getBoundingClientRect();
    if (run.width && (run.left < box.left - margin || run.right > box.right + margin)) return true;
  }
  return false;
}

/** Read the original box before a batch paints. Do not force a width back onto the page. */
export function measureLayout(output: Output, cache: ClipCache, beside = false): Baseline | null {
  const host = layoutHost(output);
  if (!host) return null;
  const clip = clipping(host, cache);
  // A bilingual label in a fixed-height card can be present in the DOM
  // but completely cut off. Don't watch normal, freely flowing paragraphs.
  if (beside && !output.passage.introHeader && !output.passage.glyphRow &&
      !clip.length) return null;
  const rect = host.getBoundingClientRect();
  if (!rect.width || !rect.height || getComputedStyle(host).writingMode !== 'horizontal-tb') return null;
  for (const edge of clip) edge.actions ??= visibleActions(edge);
  return { host, width: rect.width, height: rect.height, clip };
}

/** Text beyond a feed's inner scrollport can be reached by scrolling.
 * Do not waive clipping if the outer panel cuts off the scrollport itself. */
function reachable(host: Element, frame: Element, box: DOMRect, margin: number, axis: 'x' | 'y'): boolean {
  for (let el: Element | null = host; el && el !== frame; el = renderedIn(el)) {
    const horizontal = axis === 'x';
    const client = horizontal ? el.clientWidth : el.clientHeight;
    if (!client || (horizontal ? el.scrollWidth : el.scrollHeight) <= client) continue;
    const style = getComputedStyle(el);
    if (!/^(auto|scroll)$/.test(horizontal ? style.overflowX : style.overflowY)) continue;
    const r = el.getBoundingClientRect();
    if (horizontal ? r.left >= box.left - margin && r.right <= box.right + margin
                   : r.top >= box.top - margin && r.bottom <= box.bottom + margin) return true;
  }
  return false;
}

function fails(output: Output, before: Baseline): boolean {
  const { host, width, height, clip } = before;
  const rect = host.getBoundingClientRect();
  if (!rect.width && !rect.height) return false; // tab, carousel or menu hidden by the site
  const style = getComputedStyle(host);
  if (output.element && output.passage.glyphRow &&
      (style.display !== 'flex' || style.flexWrap !== 'wrap' || style.flexDirection !== 'row')) return true;
  const font = parseFloat(style.fontSize);
  if (!rect.height || !rect.width) return true;
  const column = rect.width < 2.2 * font && width >= 2.5 * font && width > rect.width * 1.65 &&
    rect.height >= Math.max(height * 1.8, 4 * font);
  if (!clip.length && !column) return false;
  const range = document.createRange();
  // Centred copy in a clipped header can push the *next* link out of
  // reach while the translated words themselves still fit. Check the group.
  const header = output.passage.introHeader;
  if (header && host.parentElement && header.contains(host)) {
    range.selectNodeContents(host.parentElement);
    const group = range.getBoundingClientRect();
    for (const { element, x, y } of clip) {
      if (!element.contains(host.parentElement)) continue;
      const box = element.getBoundingClientRect();
      if (x && (group.left < box.left - 2 || group.right > box.right + 2)) return true;
      if (y && (group.top < box.top - 2 || group.bottom > box.bottom + 2)) return true;
    }
  }
  // The words may fit but displace a sibling action below the bottom
  // of a fixed card. A genuine scrollport can still expose that action.
  const taller = rect.height > height + 1, wider = rect.width > width + 1;
  if (taller || wider) {
    for (const { element, actions, x, y } of clip) {
      if (!actions?.length || (!(x && wider) && !(y && taller))) continue;
      const box = element.getBoundingClientRect();
      for (const saved of actions) {
        const action = saved.ref.deref();
        if (!action?.isConnected) continue;
        const r = action.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const cutY = taller && y && (r.bottom > box.bottom + 2 || r.top < box.top - 2);
        const cutX = wider && x && (r.right > box.right + 2 || r.left < box.left - 2);
        if ((!cutY && !cutX) || placement(action, element) !== saved.placement) continue;
        if (cutY && !reachable(action, element, box, 2, 'y')) return true;
        if (cutX && !reachable(action, element, box, 2, 'x')) return true;
      }
    }
  }
  // A status line is only withdrawn if it obstructs an existing action.
  if (output.shown?.kind !== 'translation') return false;
  const beside = output.element;
  for (const { node } of beside ? [{ node: beside }] : output.passage.sources) {
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    if (beside && !text.height && !text.width) return true;
    if (column && text.height > 3 * font) return true;
    for (const edge of clip) {
      const { element, x, y } = edge;
      const box = element.getBoundingClientRect();
      // A carousel may have moved the entire slide out of view. Being off
      // stage is temporary, but rejecting a translation is sticky.
      if (beside && element !== host && ((x && (rect.right <= box.left || rect.left >= box.right)) ||
          (y && (rect.bottom <= box.top || rect.top >= box.bottom)))) continue;
      const margin = Math.max(2, font * .15);
      if (x && (text.left < box.left - margin || text.right > box.right + margin) &&
          !reachable(host, element, box, margin, 'x') &&
          (!beside || newOverflow(output, range, text, box, margin))) return true;
      if (y && (text.top < box.top - margin || text.bottom > box.bottom + margin)) {
        // The text may be below a scrollport's fold but still reachable.
        // The outer frame must expose the entire scrollport for this to hold.
        if (reachable(host, element, box, margin, 'y')) continue;
        return true;
      }
    }
  }
  return false;
}

/** Verify after the browser lays out the batch, not between individual text writes.
 * A failure is sticky for this output, so rollback never starts a measurement loop. */
export class LayoutGuard {
  private readonly active = new Map<Output, Baseline>();
  private readonly pending = new Set<Output>();
  private readonly watched = new Map<Element, Set<Output>>();
  private resize?: ResizeObserver;
  private readonly widths = new WeakMap<Element, number>();
  private frame?: number;
  private readonly refresh = new Set<Output>();

  constructor(private readonly reject: (output: Output, limits: Element[]) => void) {}

  watch(output: Output, baseline: Baseline) {
    if (!this.active.size) {
      window.addEventListener('resize', this.recheck);
      document.fonts?.addEventListener('loadingdone', this.recheck);
    }
    this.active.set(output, baseline);
    // A sidebar or split view can shrink independently of the window. Observe
    // only boxes that actually clip, with one bounded observer per document.
    for (const { element } of baseline.clip) {
      let outputs = this.watched.get(element);
      if (!outputs) {
        if (this.watched.size >= 256 || typeof ResizeObserver === 'undefined') continue;
        this.resize ??= new ResizeObserver(entries => {
          for (const entry of entries) {
            // A page wrapper with overflow-x:hidden grows on nearly every
            // batch. Its height does not constrain any of these paragraphs.
            const target = entry.target;
            const width = entry.contentRect.width;
            if (this.widths.get(target) === width && !clips(getComputedStyle(target).overflowY)) continue;
            this.widths.set(target, width);
            for (const affected of this.watched.get(target) ?? []) this.pending.add(affected);
          }
          this.resume();
        });
        this.resize.observe(element);
        this.watched.set(element, (outputs = new Set()));
      }
      outputs.add(output);
    }
    this.pending.add(output);
    this.resume();
  }

  forget(output: Output) {
    if (!this.active.has(output)) return;
    this.pending.delete(output);
    this.refresh.delete(output);
    for (const { element } of this.active.get(output)?.clip ?? []) {
      const outputs = this.watched.get(element);
      if (outputs?.delete(output) && !outputs.size) {
        this.resize?.unobserve(element);
        this.widths.delete(element);
        this.watched.delete(element);
      }
    }
    if (!this.active.delete(output) || this.active.size) return;
    window.removeEventListener('resize', this.recheck);
    document.fonts?.removeEventListener('loadingdone', this.recheck);
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private recheck = () => {
    for (const output of this.active.keys()) {
      this.pending.add(output);
      this.refresh.add(output);
    }
    this.resume();
  };

  changed(output: Output) {
    if (this.active.has(output)) {
      this.pending.add(output);
      this.resume();
    }
  }

  resume() {
    if (this.frame === undefined && this.pending.size && !document.hidden && !isFullscreen()) {
      this.frame = requestAnimationFrame(this.check);
    }
  }

  private check = () => {
    this.frame = undefined;
    if (document.hidden || isFullscreen()) return;
    const restore = new Map<Output, Element[]>();
    const cache: ClipCache = new Map();
    let left = 64;
    for (const output of this.pending) {
      this.pending.delete(output);
      const before = this.active.get(output);
      if (before && output.connected) {
        let current = before;
        if (this.refresh.delete(output)) {
          // Re-evaluate clipping axes after a media query or font change, but
          // do not measure an already displaced button as the original.
          const clip = clipping(before.host, cache).map(edge => ({
            ...edge, actions: before.clip.find(old => old.element === edge.element)?.actions,
          }));
          current = { ...before, clip };
        }
        if (fails(output, current)) restore.set(output, current.clip.map(edge => edge.element));
      }
      if (!--left) break;
    }
    for (const [output, limits] of restore) this.reject(output, limits);
    this.resume();
  };
}
