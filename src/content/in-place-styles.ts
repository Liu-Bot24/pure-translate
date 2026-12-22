import type { Appearance, Output } from './presenter';

export const RENDER = 'data-pt-render';
export const SIZE = 'data-pt-size';
export const FRAGMENT = 'pure-translate-fragment';

export interface Decoration {
  host: HTMLElement;
  marker: string;
  size: string | null;
  originalSize: number;
}

/** Only style a complete passage. An input between two sentences must never inherit the
 * styling of either. Never overwrite inline styles, IDs, roles, or the page's own language. */
export class InPlaceStyles {
  private readonly applied = new WeakMap<Output, Decoration>();
  private readonly owners = new WeakMap<Element, Output>();
  private readonly fragments = new WeakMap<Output, Range[]>();
  private highlight?: Highlight;

  hasDecoration(output: Output) {
    return this.applied.has(output);
  }

  measure(output: Output, look: Appearance): Decoration | null {
    const { host, fillsHost, sameLine } = output.passage;
    if (!fillsHost || !(host instanceof HTMLElement) || host.matches('body,html,slot') || host.shadowRoot) return null;
    const prior = this.applied.get(output);
    const marker = host.getAttribute(RENDER);
    if (marker !== null && (prior?.host !== host || marker !== prior.marker)) return null;
    const tokens = ['v1', look.style];
    if (look.language.rtl) tokens.push('rtl');
    let size: string | null = null;
    let originalSize = 0;
    if ((!sameLine && (look.style === 'border' || look.style === 'card')) || look.fontScale !== 100) {
      const style = getComputedStyle(host);
      const map = host.computedStyleMap?.();
      const free = style.display === 'block' && String(map?.get('height')) === 'auto' &&
        style.overflowX === 'visible' && style.overflowY === 'visible' &&
        !host.matches('button,summary,label,[role],[tabindex],[onclick]');
      if (!sameLine && free && (prior?.marker.endsWith(' box') ||
          (style.paddingInlineStart === '0px' && style.boxShadow === 'none' && style.backgroundImage === 'none'))) {
        tokens.push('box');
      }
      // An explicit em/ch/lh constraint would follow our font size. Keep the site's
      // measure in that case instead of freezing it as a pixel width.
      if (look.fontScale !== 100 && free && style.maxWidth === 'none' && String(map?.get('width')) === 'auto' &&
          (!host.hasAttribute(SIZE) || prior?.size === host.getAttribute(SIZE))) {
        originalSize = prior?.originalSize || parseFloat(style.fontSize);
        if (originalSize > 0) size = String(originalSize * look.fontScale / 100);
      }
    }
    if (look.style === 'plain' && !look.color && !size && !look.language.rtl && !look.custom) return null;
    return { host, marker: tokens.join(' '), size, originalSize };
  }

  apply(output: Output, decoration: Decoration | null, look: Appearance) {
    const prior = this.applied.get(output);
    if (prior && prior.host === decoration?.host && prior.marker === decoration.marker && prior.size === decoration.size) return;
    this.remove(output);
    if (!decoration) {
      // Only the words, not the icon, input or neighbouring sentence. If a site
      // already owns this highlight name, leave its registration alone.
      if (!output.passage.fillsHost && (look.color || ['underline', 'dashed', 'wavy', 'highlight'].includes(look.style)) &&
          typeof Highlight !== 'undefined' && CSS.highlights && (!CSS.highlights.has(FRAGMENT) ||
            CSS.highlights.get(FRAGMENT) === this.highlight)) {
        this.highlight ??= new Highlight();
        const ranges = output.passage.sources.map(({ node }) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          this.highlight!.add(range);
          return range;
        });
        this.fragments.set(output, ranges);
        if (!CSS.highlights.has(FRAGMENT)) CSS.highlights.set(FRAGMENT, this.highlight);
      }
      return;
    }
    const { host, marker, size } = decoration;
    if (host.hasAttribute(RENDER)) return;
    this.applied.set(output, decoration);
    this.owners.set(host, output);
    host.setAttribute(RENDER, marker);
    if (size) host.setAttribute(SIZE, size);
  }

  remove(output: Output) {
    const ranges = this.fragments.get(output);
    if (ranges && this.highlight) {
      for (const range of ranges) this.highlight.delete(range);
      this.fragments.delete(output);
      if (!this.highlight.size && CSS.highlights.get(FRAGMENT) === this.highlight) CSS.highlights.delete(FRAGMENT);
    }
    const prior = this.applied.get(output);
    if (!prior) return;
    const { host, marker, size } = prior;
    this.applied.delete(output);
    this.owners.delete(host);
    if (host.getAttribute(RENDER) === marker) host.removeAttribute(RENDER);
    if (size && host.getAttribute(SIZE) === size) host.removeAttribute(SIZE);
  }

  releaseCopy(element: Element) {
    if (this.owners.has(element) || !element.getAttribute(RENDER)?.startsWith('v1 ')) return;
    element.removeAttribute(RENDER);
    element.removeAttribute(SIZE);
  }
}
