import type { Appearance, Output } from './presenter';
import { renderedIn } from './player-boundary';
import { clearFill, usesTextBackground } from './source-policy';

export const INK = 'data-pt-ink';
export const FRAGMENT = 'pure-translate-fragment';

interface Entry {
  target: Element;
  path: Element[];
  marker: string | null;
  range?: Range;
}

/** A custom fill replaces inherited -webkit-text-fill-color. A highlight
 * can even paint a transparent glyph. Respect changes to the site's masks
 * on the paths that actually carry custom ink, including assigned slots. */
export class TranslationInk {
  private readonly active = new Map<Output, Entry[]>();
  private readonly paths = new WeakMap<Element, Set<Entry>>();
  private readonly pending = new Set<Entry>();
  private observer?: MutationObserver;
  private highlight?: Highlight;
  private rangeCount = 0;
  private events?: AbortController;
  private frame?: number;

  // Pseudo-classes such as :hover and :focus-within can hide words
  // without mutating any attributes. Check the affected paths once,
  // after the browser updates the pseudo-classes and before the next paint.
  private interaction = (event: Event) => {
    if (!event.isTrusted) return;
    const transition = event instanceof TransitionEvent;
    if (transition && !['color', '-webkit-text-fill-color', 'background-color', 'font-size'].includes(event.propertyName)) return;
    const other = event instanceof MouseEvent || event instanceof FocusEvent ? event.relatedTarget : null;
    for (const at of event.composedPath()) {
      if (!(at instanceof Element)) continue;
      if (other instanceof Node && at.contains(other)) break;
      for (const entry of this.paths.get(at) ?? []) this.pending.add(entry);
      if (transition) break;
    }
    if (this.pending.size && this.frame === undefined) {
      this.frame = requestAnimationFrame(() => {
        this.frame = undefined;
        this.flush();
      });
    }
  };

  private release(output: Output) {
    const previous = this.active.get(output);
    if (!previous) return;
    this.active.delete(output);
    for (const entry of previous) {
      this.pending.delete(entry);
      for (const at of entry.path) this.paths.get(at)?.delete(entry);
      if (entry.range) {
        this.highlight?.delete(entry.range);
        if (!--this.rangeCount && CSS.highlights.get(FRAGMENT) === this.highlight) CSS.highlights.delete(FRAGMENT);
      } else if (entry.marker && entry.target.getAttribute(INK) === entry.marker) {
        entry.target.removeAttribute(INK);
      }
    }
  }

  track(output: Output, target: HTMLElement | null) {
    this.release(output);
    if (target && !target.hasAttribute(INK)) this.active.set(output, [this.follow(target)]);
  }

  /** Style only the words, never adjacent inputs or icons. Leave an
   * existing highlight registered by the site alone. */
  fragments(output: Output, look: Appearance) {
    this.release(output);
    if ((!look.color && !['underline', 'dashed', 'wavy', 'highlight'].includes(look.style)) ||
        typeof Highlight === 'undefined' || !CSS.highlights ||
        (CSS.highlights.has(FRAGMENT) && CSS.highlights.get(FRAGMENT) !== this.highlight)) return;
    const entries: Entry[] = [];
    for (const { node } of output.passage.sources) {
      const owner = renderedIn(node);
      if (!owner) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      entries.push(this.follow(owner, range));
    }
    if (!entries.length) return;
    this.active.set(output, entries);
    this.rangeCount += entries.length;
    this.highlight ??= new Highlight();
    if (!CSS.highlights.has(FRAGMENT)) CSS.highlights.set(FRAGMENT, this.highlight);
  }

  private follow(target: Element, range?: Range): Entry {
    this.observer ??= new MutationObserver(records => {
      for (const { target, attributeName } of records) {
        if (attributeName === INK) continue;
        for (const entry of this.paths.get(target as Element) ?? []) this.pending.add(entry);
      }
      this.flush();
    });
    if (!this.events) {
      this.events = new AbortController();
      for (const name of ['pointerover', 'pointerout', 'focusin', 'focusout', 'transitionend', 'change']) {
        document.addEventListener(name, this.interaction, { signal: this.events.signal, capture: true, passive: true });
      }
    }
    const entry: Entry = { target, path: [], marker: null, range };
    for (let at: Element | null = target; at; at = renderedIn(at)) {
      let group = this.paths.get(at);
      if (!group?.size) {
        this.paths.set(at, group = new Set());
        this.observer.observe(at, { attributes: true });
      }
      group.add(entry);
      entry.path.push(at);
    }
    this.pending.add(entry);
    return entry;
  }

  flush() {
    if (!this.active.size) {
      this.observer?.disconnect();
      this.events?.abort();
      this.events = undefined;
      if (this.frame !== undefined) cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
    if (!this.pending.size) return;
    // Read before writing, even when the theme changes for a whole page.
    const changes = new Map<Entry, string | null>();
    for (const entry of this.pending) {
      const { target, marker, range } = entry;
      if (!target.isConnected) continue;
      if (range) {
        const style = getComputedStyle(target);
        if (clearFill(style) || style.fontSize === '0px') this.highlight?.delete(range);
        else if (!this.highlight?.has(range)) this.highlight?.add(range);
        continue;
      }
      if (target.getAttribute(INK) !== marker) continue;
      const parent = renderedIn(target);
      const surface = target.hasAttribute('data-pt-style') ? parent : target;
      const paint = surface && usesTextBackground(getComputedStyle(surface)) ? 'gradient'
        : parent && clearFill(getComputedStyle(parent)) ? null : 'tint';
      if (marker !== paint) changes.set(entry, paint);
    }
    this.pending.clear();
    for (const [entry, paint] of changes) {
      if (paint) entry.target.setAttribute(INK, paint);
      else entry.target.removeAttribute(INK);
      entry.marker = paint;
    }
  }
}
