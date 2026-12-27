import type { Appearance, Output } from './presenter';
import { INK } from './translation-ink';
import { renderedIn } from './player-boundary';

export const RENDER = 'data-pt-render';
export const SIZE = 'data-pt-size';

export interface Decoration {
  host: HTMLElement;
  marker: string;
  size: string | null;
  ratio: number;
}

/** Only style a complete passage. An input between two sentences must never inherit the
 * styling of either. Never overwrite inline styles, IDs, roles, or the page's own language. */
export class InPlaceStyles {
  private readonly applied = new WeakMap<Output, Decoration>();
  private readonly owners = new WeakMap<Element, Output>();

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
    let ratio = 0;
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
      // Avoid resizing boxes whose width depends on their font. Scale
      // inherited text relatively so that a parent can still hide it.
      if (look.fontScale !== 100 && free && style.maxWidth === 'none' && String(map?.get('width')) === 'auto' &&
          (!host.hasAttribute(SIZE) || prior?.size === host.getAttribute(SIZE))) {
        // A default h1 starts at 2em. Scale its own measure rather than
        // shrinking it to the body size. Keep the ratio across style cycles.
        const parent = renderedIn(host);
        const inherited = parent && parseFloat(getComputedStyle(parent).fontSize);
        if (inherited && inherited > 0) {
          ratio = prior?.ratio || parseFloat(style.fontSize) / inherited;
          if (ratio > 0 && Number.isFinite(ratio)) size = `${ratio * look.fontScale}%`;
        }
      }
    }
    if (look.style === 'plain' && !look.color && !size && !look.language.rtl && !look.custom) return null;
    return { host, marker: tokens.join(' '), size, ratio };
  }

  apply(output: Output, decoration: Decoration | null) {
    const prior = this.applied.get(output);
    if (prior && prior.host === decoration?.host && prior.marker === decoration.marker && prior.size === decoration.size) return;
    this.remove(output);
    if (!decoration) return;
    const { host, marker, size } = decoration;
    if (host.hasAttribute(RENDER)) return;
    this.applied.set(output, decoration);
    this.owners.set(host, output);
    host.setAttribute(RENDER, marker);
    if (size) host.setAttribute(SIZE, size);
  }

  remove(output: Output) {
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
    element.removeAttribute(INK);
  }
}
