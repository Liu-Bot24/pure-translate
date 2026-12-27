import type { Output } from './presenter';
import { parentAcross } from './player-boundary';
import { isFullscreen } from './overlay';

interface Clip {
  element: Element;
  x: boolean;
  y: boolean;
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
    parent = parent.assignedSlot ?? parentAcross(parent);
  }
  let clip: Clip[] = (parent && cache.get(parent)) || [];
  for (let i = path.length - 1; i >= 0; i--) {
    const el = path[i]!;
    const style = getComputedStyle(el);
    const x = clips(style.overflowX);
    const y = clips(style.overflowY);
    if (style.position === 'fixed') clip = [];
    if ((x || y) && style.display !== 'inline') clip = [...clip, { element: el, x, y }];
    cache.set(el, clip);
  }
  return clip;
}

// A component may put its fixed height on an outer frame. Follow a single
// column only, stopping at siblings and independent scrolling viewports.
function clipsBeside(host: Element, { element, y }: Clip): boolean {
  if (element === host || element === host.parentElement) return true;
  if (!y || !element.contains(host)) return false;
  for (let at = host.parentElement; at; at = at.parentElement) {
    if (at.childElementCount !== 1) break;
    if (at === element) return true;
    if (/^(?:auto|scroll)$/.test(getComputedStyle(at).overflowY)) break;
  }
  return false;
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
  const { host } = output.passage;
  if (!(host instanceof HTMLElement)) return null;
  const clip = clipping(host, cache);
  // A bilingual label in a fixed-height card can be present in the DOM
  // but completely cut off. Don't watch normal, freely flowing paragraphs.
  if (beside && !output.passage.introHeader && !output.passage.glyphRow &&
      !clip.some(c => clipsBeside(host, c))) return null;
  const rect = host.getBoundingClientRect();
  if (!rect.width || !rect.height || getComputedStyle(host).writingMode !== 'horizontal-tb') return null;
  return { host, width: rect.width, height: rect.height, clip };
}

/** Text beyond a feed's inner scrollport can be reached by scrolling.
 * Do not waive clipping if the outer panel cuts off the scrollport itself. */
function reachable(host: Element, frame: Element, box: DOMRect, margin: number, axis: 'x' | 'y'): boolean {
  for (let el: Element | null = host; el && el !== frame; el = el.assignedSlot ?? parentAcross(el)) {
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
  const column = rect.width < 2.2 * font && width >= 4 * font && rect.height >= Math.max(height * 1.8, 4 * font);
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
  const beside = !header && output.element;
  for (const { node } of beside ? [{ node: beside }] : output.passage.sources) {
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    if (beside && !text.height && !text.width) return true;
    if (column && text.height > 3 * font) return true;
    for (const edge of clip) {
      const { element, x, y } = edge;
      if (beside && !clipsBeside(host, edge)) continue;
      const box = element.getBoundingClientRect();
      // A carousel may have moved the entire slide out of view. Being off
      // stage is temporary, but rejecting a translation is sticky.
      if (beside && element !== host && ((x && (rect.right <= box.left || rect.left >= box.right)) ||
          (y && (rect.bottom <= box.top || rect.top >= box.bottom)))) continue;
      const margin = Math.max(2, font * .15);
      if (x && (!beside || element === host || element === host.parentElement) &&
          (text.left < box.left - margin || text.right > box.right + margin) &&
          (beside ? newOverflow(output, range, text, box, margin) : !reachable(host, element, box, margin, 'x'))) return true;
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
  private frame?: number;
  private readonly refresh = new Set<Output>();

  constructor(private readonly reject: (output: Output) => void) {}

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
            for (const affected of this.watched.get(entry.target) ?? []) this.pending.add(affected);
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
    const restore: Output[] = [];
    const cache: ClipCache = new Map();
    let left = 64;
    for (const output of this.pending) {
      this.pending.delete(output);
      const before = this.active.get(output);
      if (before && output.connected) {
        const current = this.refresh.delete(output) ? { ...before, clip: clipping(before.host, cache) } : before;
        if (fails(output, current)) restore.push(output);
      }
      if (!--left) break;
    }
    for (const output of restore) this.reject(output);
    this.resume();
  };
}
