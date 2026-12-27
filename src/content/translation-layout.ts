import { CONTROL_SELECTOR } from './source-policy';
import { isShortLabel, type Passage } from './model';

export type HeadingRow = 'flex' | 'grid' | 'letters';

// Read the track definitions from the style map. getComputedStyle expands both explicit
// and implicit tracks to pixels, so it cannot tell us what grid-column: 1 / -1 will span.
const ICON_COLUMNS = /^(?:auto|[\d.]+px) (?:1fr|minmax\(0px, 1fr\))$/;

/** A bilingual translation can take a row of its own when the heading can grow and the
 * original row has no layout decisions to make about other items. Read before painting. */
export function headingRow({ host, text, nodes, sameLine, glyphRow }: Passage, output: Element | null): HeadingRow | null {
  if (!sameLine || !(host instanceof HTMLElement)) return null;
  const nested = glyphRow && host.localName === 'span' && !host.closest(CONTROL_SELECTOR) &&
    host.parentElement?.matches('h1,h2,h3,h4,h5,h6,[role="heading" i]') && host.parentElement.childElementCount === 1;
  if (!nested && !/^h[1-6]$/.test(host.localName) &&
      !(glyphRow && host.matches('[role="heading" i]') && host.localName !== 'a')) return null;
  const source = nodes[0];
  if (!source || source.parentNode !== host || (!glyphRow && (nodes.length !== 1 || source.nodeType !== Node.TEXT_NODE))) return null;
  if (host.shadowRoot || host.matches('[role]:not([role="heading" i]),[onclick],[tabindex]')) return null;

  const style = getComputedStyle(host);
  if (style.display !== 'flex' && style.display !== 'grid') return null;
  if (style.writingMode !== 'horizontal-tb' || style.whiteSpace !== 'normal') return null;
  if (style.overflowX !== 'visible' || style.overflowY !== 'visible') return null;
  const map = host.computedStyleMap?.();
  if (!map || String(map.get('height')) !== 'auto' || String(map.get('max-height')) !== 'none') return null;
  // Generated boxes participate in flex and grid just like children.
  if (getComputedStyle(host, '::before').content !== 'none' || getComputedStyle(host, '::after').content !== 'none') return null;
  // Never enable wrapping on a multi-item row. Only use a row the site
  // already allows, without shrinking a single letter.
  if (glyphRow) return style.display === 'flex' && style.flexWrap === 'wrap' &&
    style.flexDirection === 'row' ? 'letters' : null;
  const others = Array.from(host.children).filter((child) => child !== output);
  if (style.display === 'flex') {
    // Allowing wrap with even one sibling could send the original text to a line below its icon.
    if (others.length || isShortLabel(text)) return null;
    return style.flexDirection === 'row' && style.flexWrap !== 'wrap-reverse' ? 'flex' : null;
  }

  // One auto-placed icon followed by anonymous text. Even a short label would land in the icon column.
  const icon = others[0];
  if (others.length !== 1 || !icon || icon !== source.previousSibling || !icon.matches('svg,img')) return null;
  if (style.gridAutoFlow !== 'row' || style.gridAutoRows !== 'auto') return null;
  if (String(map.get('grid-template-rows')) !== 'none' || !ICON_COLUMNS.test(String(map.get('grid-template-columns')))) return null;
  const item = getComputedStyle(icon);
  return item.position === 'static' && item.display !== 'none' && item.gridArea === 'auto' && item.order === '0'
    ? 'grid' : null;
}
