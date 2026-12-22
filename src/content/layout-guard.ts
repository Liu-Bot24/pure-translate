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

/** Read the original box before a batch paints. Do not force a width back onto the page. */
export function measureLayout(output: Output, cache: ClipCache): Baseline | null {
  const { host } = output.passage;
  if (!(host instanceof HTMLElement)) return null;
  const rect = host.getBoundingClientRect();
  if (!rect.width || !rect.height || getComputedStyle(host).writingMode !== 'horizontal-tb') return null;
  return { host, width: rect.width, height: rect.height, clip: clipping(host, cache) };
}

function fails(output: Output, before: Baseline): boolean {
  const { host, width, height, clip } = before;
  const rect = host.getBoundingClientRect();
  if (!rect.width && !rect.height) return false; // tab, carousel or menu hidden by the site
  const font = parseFloat(getComputedStyle(host).fontSize);
  if (!rect.height || !rect.width) return true;
  const column = rect.width < 2.2 * font && width >= 4 * font && rect.height >= Math.max(height * 1.8, 4 * font);
  if (!clip.length && !column) return false;
  const range = document.createRange();
  for (const { node } of output.passage.sources) {
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    if (column && text.height > 3 * font) return true;
    for (const { element, x, y } of clip) {
      const box = element.getBoundingClientRect();
      const margin = Math.max(2, font * .15);
      if (x && (text.left < box.left - margin || text.right > box.right + margin)) return true;
      if (y && (text.top < box.top - margin || text.bottom > box.bottom + margin)) return true;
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
