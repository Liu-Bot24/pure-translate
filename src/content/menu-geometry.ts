import { renderedIn } from './player-boundary';

export interface LabelBox {
  text: DOMRect;
  row: DOMRect;
  left: number;
  right: number;
  size: number;
  font: string;
  color: string;
  rtl: boolean;
  center: boolean;
}

export interface Placement {
  x: number;
  y: number;
  size: number;
  line: number;
  width: number;
  /** A stacked label paints both strings, without adding text to the button. */
  stack?: boolean;
  /** A centered pair in the original row, for labels with empty space on both sides. */
  pair?: { x: number; width: number };
  mask?: boolean;
}

/** Look through open shadow roots. Never label a control under another menu. */
function hit(row: Element, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
  let el = document.elementFromPoint(x, y);
  while (el?.shadowRoot) {
    // On directly assigned text Chromium sometimes returns its outer
    // host. The first actual hit in that shadow tree is still the button.
    let child = el.shadowRoot.elementFromPoint(x, y);
    if (child === el) {
      const first = el.shadowRoot.elementsFromPoint(x, y)[0];
      if (!first || first.getRootNode() !== el.shadowRoot) break;
      child = first;
    }
    if (!child || child === el) break;
    el = child;
  }
  for (let at = el; at; at = renderedIn(at)) if (at === row) return true;
  return false;
}

export function rowVisible(row: HTMLElement) {
  const box = row.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && hit(row, box.left + box.width / 2, box.top + box.height / 2);
}

/** Descendants can participate in the parent's stacking order unless an
 * intervening stacking context groups them together. */
function layerLevel(el: Element, inner: number): number {
  const css = getComputedStyle(el);
  if (css.zIndex !== 'auto') {
    if (css.position !== 'static') return Number(css.zIndex);
    let parent = renderedIn(el);
    while (parent && getComputedStyle(parent).display === 'contents') parent = renderedIn(parent);
    if (parent && /^(inline-)?(flex|grid)$/.test(getComputedStyle(parent).display)) return Number(css.zIndex);
  }
  if (css.position === 'fixed' || css.position === 'sticky' || css.isolation === 'isolate' ||
      Number(css.opacity) < 1 || css.transform !== 'none' || css.filter !== 'none' ||
      css.perspective !== 'none' || css.mixBlendMode !== 'normal' ||
      [css.translate, css.rotate, css.scale, css.backdropFilter].some(v => v && v !== 'none') ||
      /\b(layout|paint|strict|content)\b/.test(css.contain)) return 0;
  return inner;
}

// Hit testing skips painted surfaces with pointer-events:none. Limit this
// additional check to positioned siblings along the label's ancestor path.
// Reuse the list of positioned siblings during a scroll, but never their
// coordinates or visible state. A changing DOM invalidates the list.
export function passiveCovers(candidates: WeakMap<ParentNode, Element[]>) {
  type Shade = { element: Element; bounds: DOMRect; z: number };
  const groups = new Map<ParentNode, Shade[]>();
  function shades(parent: ParentNode) {
    const previous = groups.get(parent);
    if (previous) return previous;
    const layers: Shade[] = [];
    let positioned = candidates.get(parent);
    if (!positioned) {
      positioned = Array.from(parent.children).filter(element => {
        const position = getComputedStyle(element).position;
        return position === 'fixed' || position === 'absolute';
      });
      candidates.set(parent, positioned);
    }
    for (const element of positioned) {
      const css = getComputedStyle(element);
      if (css.pointerEvents !== 'none' || css.display === 'none' || css.visibility !== 'visible' ||
          (css.position !== 'fixed' && css.position !== 'absolute') || Number(css.opacity) < 0.05) continue;
      if (css.backgroundImage === 'none') {
        // A faint paint and an equally faint element have the same effect.
        const color = css.backgroundColor;
        const alpha = /(?:^rgba\(.+,\s*|\/\s*)([\d.]+)(%?)\)$/.exec(color);
        const fill = alpha ? Number(alpha[1]) / (alpha[2] ? 100 : 1) : 1;
        if (color === 'transparent' || fill * Number(css.opacity) < 0.05) continue;
      }
      const bounds = element.getBoundingClientRect();
      if (bounds.width && bounds.height) layers.push({ element, bounds, z: Number(css.zIndex) || 0 });
    }
    groups.set(parent, layers);
    return layers;
  }
  return (source: Element, rect: DOMRect) => {
    const covers: DOMRect[] = [];
    const path: Element[] = [];
    let z = 0;
    for (let el: Element | null = source; el; el = renderedIn(el)) {
      if (el.matches('dialog:modal') || ('showPopover' in el && el.matches('[popover]:popover-open'))) break;
      path.push(el);
      if (!el.parentNode) continue;
      const siblings = shades(el.parentNode);
      if (!siblings.length) continue;
      for (const level of path) z = layerLevel(level, z);
      path.length = 0;
      for (const layer of siblings) {
        if (el === layer.element || layer.z < z ||
            (layer.z === z && !(el.compareDocumentPosition(layer.element) & Node.DOCUMENT_POSITION_FOLLOWING))) continue;
        const b = layer.bounds;
        if (b.left < rect.right && b.right > rect.left && b.top < rect.bottom && b.bottom > rect.top) covers.push(b);
      }
    }
    return covers;
  };
}

function covers(row: Element, x: number, y: number, width: number, height: number) {
  const right = x + width - 1;
  const bottom = y + height - 1;
  return hit(row, x + 1, y + 1) && hit(row, right, y + 1) && hit(row, x + 1, bottom) &&
    hit(row, right, bottom) && hit(row, x + width / 2, y + height / 2);
}

/** The free horizontal space of this label, excluding e.g. an icon, count or keyboard shortcut. */
export function measureLabel(node: Text, row: HTMLElement, range: Range): LabelBox | null {
  const parent = renderedIn(node);
  if (!parent || !row.isConnected || range.getClientRects().length !== 1) return null;
  const text = range.getBoundingClientRect();
  if (!text.width || !text.height || text.bottom < 0 || text.top > innerHeight ||
      !covers(row, text.left, text.top, text.width, text.height)) return null;
  const style = getComputedStyle(parent);
  if (style.writingMode !== 'horizontal-tb' || style.visibility !== 'visible') return null;
  const rect = row.getBoundingClientRect();
  const rowStyle = getComputedStyle(row);
  const pad = (value: string) => Math.min(10, parseFloat(value) || 0);
  let left = Math.max(0, rect.left + pad(rowStyle.paddingLeft));
  let right = Math.min(innerWidth, rect.right - pad(rowStyle.paddingRight));
  for (let at: Node | null = node; at && at !== row; at = renderedIn(at)) {
    const holder = renderedIn(at);
    if (!holder) break;
    const children = holder instanceof HTMLSlotElement && (at as Text | Element).assignedSlot === holder
      ? holder.assignedNodes() : holder.childNodes;
    for (const sibling of children) {
      if (sibling === at) continue;
      if (sibling instanceof Text && sibling.data.trim()) return null;
      if (!(sibling instanceof Element)) continue;
      const b = sibling.getBoundingClientRect();
      if (!b.width || !b.height || b.top >= rect.bottom || b.bottom <= rect.top) continue;
      if (b.right <= text.left + 1) left = Math.max(left, b.right + 3);
      else if (b.left >= text.right - 1) right = Math.min(right, b.left - 3);
      else return null;
    }
    if (holder === row) break;
  }
  // Generated icons do not have a DOM box we can measure.
  // An icon on a nested span can occupy either side of the label. Its
  // position is not a DOM rect, so only reuse the measured text area.
  for (let at: Element | null = parent; at && at !== row; at = renderedIn(at)) {
    if (['::before', '::after'].some(pseudo => {
      const paint = getComputedStyle(at!, pseudo);
      return !/^(none|normal)$/.test(paint.content) && paint.display !== 'none';
    })) {
      left = Math.max(left, text.left);
      right = Math.min(right, text.right);
      break;
    }
  }
  const rtl = style.direction === 'rtl';
  for (const pseudo of ['::before', '::after']) {
    const decoration = getComputedStyle(row, pseudo);
    if (/^(none|normal)$/.test(decoration.content) || decoration.display === 'none') continue;
    if (decoration.position === 'absolute') {
      if (decoration.visibility !== 'visible' || decoration.opacity === '0') continue;
      // A thin untransformed edge indicator spans the tab, unlike a generated icon.
      if (decoration.content === '""' && decoration.backgroundImage === 'none' &&
          decoration.transform === 'none' && decoration.translate === 'none' && decoration.rotate === 'none' &&
          decoration.left === '0px' && decoration.right === '0px' &&
          (decoration.bottom === '0px' || decoration.top === '0px') &&
          parseFloat(decoration.width) >= row.clientWidth - 1 && parseFloat(decoration.height) <= 4 &&
          decoration.borderWidth === '0px' && decoration.padding === '0px') continue;
    }
    const ordered = decoration.position === 'static' && decoration.order === '0' &&
      !rowStyle.flexDirection.endsWith('reverse');
    if (!ordered || (pseudo === '::before') !== rtl) left = Math.max(left, text.left);
    if (!ordered || (pseudo === '::before') === rtl) right = Math.min(right, text.right);
  }
  const color = style.getPropertyValue('-webkit-text-fill-color') || style.color;
  if (color === 'rgba(0, 0, 0, 0)' || style.backgroundClip === 'text') return null;
  // getBoundingClientRect includes transforms and CSS zoom. Font sizes do
  // not. Only follow uniform scaling, never flatten rotation or a flip.
  const sx = rect.width / row.offsetWidth;
  const sy = rect.height / row.offsetHeight;
  if (!(sx > 0 && sy > 0) || !Number.isFinite(sx + sy) || Math.abs(sx - sy) > 0.08) return null;
  const size = parseFloat(style.fontSize) * (parent.currentCSSZoom || 1) *
    (Math.abs(sx - 1) < 0.01 ? 1 : sx) / (row.currentCSSZoom || 1);
  if (!Number.isFinite(size) || !size || right <= left) return null;
  return {
    text, row: rect, left, right, size, font: style.fontFamily, color,
    rtl, center: Math.abs(text.left + text.right - rect.left - rect.right) < 3,
  };
}

/** All coordinates are viewport pixels. A failed fit always leaves the original visible. */
export function placeLabel(
  el: HTMLElement, box: LabelBox, source: string, translation: string, only: boolean,
  width: (text: string, size: number) => number, canMask: boolean,
): Placement | null {
  const { text, row, left, right, size, rtl, center } = box;
  const span = right - left;
  const cy = (text.top + text.bottom) / 2;
  const start = (w: number) => Math.max(left, Math.min(right - w,
    center ? (left + right - w) / 2 : rtl ? text.right - w : text.left));
  const inside = (pos: Placement) => {
    const h = pos.line * (pos.stack ? 2 : 1);
    return pos.x >= left - 0.5 && pos.x + pos.width <= right + 0.5 &&
      pos.y >= row.top - 1 && pos.y + h <= row.bottom + 1 && covers(el, pos.x, pos.y, pos.width, h);
  };
  if (!only) {
    // The original remains in its natural place when a second caption fits next to it.
    const small = Math.min(size, Math.max(12, Math.round(size * 0.92)));
    const w = width(translation, small);
    const line = Math.ceil(small * 1.25);
    const x = rtl ? text.left - 6 - w : text.right + 6;
    const beside = { x, y: cy - line / 2, size: small, width: w, line };
    if (inside(beside)) return beside;
  }
  if (!canMask) return null;
  const min = Math.min(size, Math.max(12, Math.floor(size * 0.85)));
  for (let s = size; s >= min; s--) {
    const original = only ? 0 : width(source, s);
    const translated = width(translation, s);
    const w = Math.max(translated, original);
    const line = Math.ceil(s * 1.22);
    const h = only ? line : line * 2;
    const total = original + 4 + translated;
    if (!only && total <= span && line <= row.height) {
      const x = start(total);
      const y = cy - line / 2;
      if (inside({ x, y, line, width: total, size: s })) {
        const pair = { x: rtl ? x + translated + 4 : x, width: original };
        return { x: rtl ? x : x + original + 4, y, line, width: translated, size: s, mask: true, pair };
      }
    }
    if (w > span || h > row.height + 1) continue;
    const top = Math.max(row.top, Math.min(row.bottom - h, cy - h / 2));
    const pos = { x: start(w), y: top, size: s, line, width: w, mask: true, stack: !only };
    if (inside(pos)) return pos;
  }
  return null;
}
