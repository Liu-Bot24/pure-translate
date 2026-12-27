import { parentAcross, renderedIn, type PlayerBoundary } from './player-boundary';
import type { SiteRule } from './site-rules';

const PRIVATE_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S+|webauthn)(?=\s|$)/i;
const PROTECTED = '[hidden],[inert],[aria-hidden="true" i]';
const OPT_OUT_ATTRIBUTE = '[translate="no" i]';
const OPT_OUT_CLASS = '.notranslate';
const NO_TRANSLATE = OPT_OUT_ATTRIBUTE + ',' + OPT_OUT_CLASS;
/** Use the same class boundaries for scanning and for a later reveal. */
export const SCREEN_READER_ONLY = /(?:^|\s)(?:sr-only|visually-hidden|visuallyhidden|screen-reader-text|screen-reader-only|show-for-sr|u-hidden-visually|a11y-hidden|assistive-text|element-invisible)(?:\s|$)/;
export const ACTION_SELECTOR = 'a[href],button,summary,input,select,textarea,label,[onclick],[contenteditable],' +
  '[aria-controls],[aria-haspopup],[role="button" i],[role="option" i],[role="link" i],[role="tab" i],' +
  '[role="menuitem" i],[role="switch" i],[role="radio" i],[role="checkbox" i],[role="treeitem" i]';
export const CONTROL_SELECTOR = ACTION_SELECTOR + ',[tabindex]';

/** Custom editors can store the user's draft in ordinary text nodes.
 * A select-only combobox, unlike an autocomplete field, can have ordinary menu labels. */
export function textWidget(element: Element): boolean {
  const role = element.getAttribute('role');
  if (!role) return false;
  if (/(?:^|\s)(?:textbox|searchbox|spinbutton)(?:\s|$)/i.test(role)) return true;
  if (!/(?:^|\s)combobox(?:\s|$)/i.test(role)) return false;
  if (element.matches('[aria-autocomplete]:not([aria-autocomplete="none" i])')) return true;
  if (element.matches('button,select,[aria-readonly="true" i]')) return false;
  // A clear button or a suggestion list beside a typed query does not
  // make it a select-only widget. Only exempt a wrapper of choices alone.
  let choices = false;
  for (const node of element.childNodes) {
    if (node instanceof Text && node.data.trim()) return true;
    if (!(node instanceof Element)) continue;
    if (!node.matches('button,select,[role="listbox" i]')) return true;
    choices = true;
  }
  return !choices;
}

/** Controls on which even a translated child can change event delegation. */
export const LABEL_ACTION = 'button,a[href],summary,[role="button" i],[role="link" i],[role="option" i],[role="tab" i],' +
  '[role="switch" i],[role="menuitem" i],[role="menuitemradio" i],[role="menuitemcheckbox" i],[role="treeitem" i]';
export const COMMAND_ATTRIBUTES = ['aria-controls', 'aria-haspopup', 'popovertarget', 'data-action', 'onclick', 'form', 'download'];

// Focus is often used for keyboard commands as well as article navigation.
// A paragraph or panel stops the search, even if it also takes focus.
const PROSE = 'main,article,p,section,blockquote,[role="main" i],[role="article" i],[role="tabpanel" i]';
export function focusControl(node: Node): HTMLElement | null {
  const el = closestAcross(node, '[tabindex],' + PROSE);
  return el instanceof HTMLElement && !el.matches(PROSE) ? el : null;
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', '']);

// Some applications opt the entire document out of built-in browser
// translation. Honour that for automatic reading. Only a direct request
// can translate there, and nested opt-outs still apply to every request.
export function documentOptedOut(): boolean {
  return document.documentElement.matches(NO_TRANSLATE) || !!document.body?.matches(NO_TRANSLATE);
}

export function plainField(field: HTMLInputElement | HTMLTextAreaElement): boolean {
  return !(field instanceof HTMLInputElement) || TEXT_INPUT_TYPES.has(field.type);
}

export function masked(style: CSSStyleDeclaration) {
  const security = style.getPropertyValue('-webkit-text-security');
  return !!security && security !== 'none';
}

/** Only reject shapes with provably zero area. Use computed CSS spelling,
 * and leave partial masks, negative offsets and unresolved units alone. */
function emptyClip(path: string): boolean {
  if (!path || path === 'none') return false;
  if (path.startsWith('inset(') && path.endsWith(')')) {
    const edges = path.slice(6, -1).split(' round ', 1)[0]!.split(' ');
    if (!edges.length || edges.length > 4 || !edges.every(s => /^[\d.]+(?:px|%)$/.test(s))) return false;
    // Positive pixel offsets can only reduce the remaining area.
    const value = (s: string) => s.endsWith('%') ? parseFloat(s) : 0;
    const top = value(edges[0]!);
    const right = edges[1] ? value(edges[1]) : top;
    const bottom = edges[2] ? value(edges[2]) : top;
    const left = edges[3] ? value(edges[3]) : right;
    return top + bottom >= 100 || left + right >= 100;
  }
  if (/^(?:circle|ellipse)\(0(?:px|%)(?: |\))/.test(path) ||
      /^ellipse\([\d.]+(?:px|%) 0(?:px|%)(?: |\))/.test(path)) return true;
  if (path.startsWith('polygon(') && path.endsWith(')')) {
    const vertices = path.slice(8, -1).split(', ');
    return vertices.length > 1 && vertices.every(v => v === vertices[0]);
  }
  return false;
}

const FULLY_CLEAR = /^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/;

export function usesTextBackground(style: CSSStyleDeclaration): boolean {
  return !!style.backgroundClip?.includes('text') &&
    (style.backgroundImage !== 'none' || !FULLY_CLEAR.test(style.backgroundColor));
}

export function clearFill(style: CSSStyleDeclaration): boolean {
  return FULLY_CLEAR.test(style.webkitTextFillColor || style.color);
}

/** Check the glyph, not the whole container. A child can supply its own
 * visible ink. A clipped gradient or a stroke can paint transparent text. */
export function concealedText(owner: Element, style: CSSStyleDeclaration): boolean {
  if (style.fontSize === '0px') return true;
  if (!clearFill(style)) return false;
  if (parseFloat(style.webkitTextStrokeWidth) > 0 && !FULLY_CLEAR.test(style.webkitTextStrokeColor)) return false;
  // A sharp, centered shadow can paint the entire glyph. Blurred
  // shadows are commonly deliberate spoilers and remain protected.
  const ink = style.textShadow?.match(/^((?:rgb|rgba)\([^)]+\)) 0px 0px 0px$/);
  if (ink && !FULLY_CLEAR.test(ink[1]!)) return false;
  for (let at: Element | null = owner; at; at = renderedIn(at)) {
    const paint = at === owner ? style : getComputedStyle(at);
    if (usesTextBackground(paint)) return false;
  }
  return true;
}

export function concealedByStyle(style: CSSStyleDeclaration): boolean {
  if (style.opacity === '0' || style.contentVisibility === 'hidden' ||
      /(?:^|\s)opacity\(0%?\)(?:$|\s)/.test(style.filter)) return true;
  if (emptyClip(style.clipPath)) return true;
  if (!style.clip || style.clip === 'auto' || (style.position !== 'absolute' && style.position !== 'fixed')) return false;
  const edges = /^rect\(([-.\d]+)px, ([-.\d]+)px, ([-.\d]+)px, ([-.\d]+)px\)$/.exec(style.clip);
  return !!edges && (+edges[1]! >= +edges[3]! || +edges[4]! >= +edges[2]!);
}

/** Light DOM ancestry still decides site rules even where a slot renders it elsewhere. */
export function closestAcross(node: Node, selector: string): Element | null {
  let from: Node | null = node;
  while (from) {
    const found: Element | null | undefined = (from instanceof Element ? from : from.parentElement)?.closest(selector);
    if (found) return found;
    const root: Node = from.getRootNode();
    from = root instanceof ShadowRoot ? root.host : null;
  }
  return null;
}

/** Draft.js and other editors opt their own surface out of page translation.
 * A trusted shortcut can override only the document and editor markers that
 * already existed at that keystroke, never a new or nested opt-out. */
export function inputScope(element: HTMLElement) {
  return explicitScope(element, true);
}

/** An image command may ignore only pre-existing document-wide markers,
 * never a marker on the picture or its own container. */
export function explicitScope(element: HTMLElement, includeEditor = false) {
  const roots: Element[] = [document.body, document.documentElement].filter(Boolean);
  if (includeEditor) roots.push(element);
  const attribute = roots.filter(el => el.matches(OPT_OUT_ATTRIBUTE));
  const cssClass = roots.filter(el => el.matches(OPT_OUT_CLASS));
  return {
    element,
    image: !includeEditor,
    allows: (el: Element) => (!el.matches(OPT_OUT_ATTRIBUTE) || attribute.includes(el)) &&
      (!el.matches(OPT_OUT_CLASS) || cssClass.includes(el)),
  };
}

export type InputScope = ReturnType<typeof inputScope>;

export function visible(element: Element, rule?: SiteRule, input?: InputScope): boolean {
  if (element.matches(PROTECTED) || (rule?.exclude && element.matches(rule.exclude))) return false;
  if (element.matches(NO_TRANSLATE) && !input?.allows(element)) return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility === 'visible' && !concealedByStyle(style) && !masked(style);
}

/** Check the rendered path as well as the ordinary parents. This includes
 * re-projection through nested slots and the fallback of a now occupied slot. */
export function renderedSource(node: Node, rule?: SiteRule, scan?: (host: Element | ShadowRoot) => boolean): boolean {
  for (let at: Node | null = node; at;) {
    const slot: HTMLSlotElement | null = (at as Element | Text).assignedSlot;
    if (slot) {
      // The slot itself is transparent to the segmenter when it is occupied.
      // Its parent still follows every rule for reading a subtree.
      const owner = slot.parentNode;
      if (textWidget(slot) || !visible(slot, rule) || !(owner instanceof Element || owner instanceof ShadowRoot) ||
          (scan && !scan(owner))) return false;
      at = slot;
      continue;
    }
    const parent: Element | null = at.parentElement;
    if (parent?.shadowRoot) return false;
    if (parent?.localName === 'details' && !parent.hasAttribute('open') &&
        parent.querySelector(':scope > summary') !== at) return false;
    if (parent?.localName === 'slot' && (parent as HTMLSlotElement).assignedNodes().length) return false;
    at = parentAcross(at);
  }
  return true;
}

/** An explicit field translation can read editable text. It cannot lift a
 * protected subtree, a site exclusion or a credential field. */
export function editorSource(node: Node, guard: PlayerBoundary, rule?: SiteRule, input?: InputScope): boolean {
  if (input && !input.element.contains(node)) return false;
  if (!node.isConnected || guard.isInside(node) || (rule?.include && !closestAcross(node, rule.include))) return false;
  // Check ink and font on the actual text. An inner editor can restore
  // visible lettering underneath a transparent or zero-size wrapper.
  const owner = node instanceof Text ? (node.assignedSlot ?? parentAcross(node)) :
    node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ? node : null;
  if (owner && concealedText(owner, getComputedStyle(owner))) return false;
  if (!renderedSource(node, rule, owner => {
    for (let el: Element | null = owner instanceof Element ? owner : owner.host; el; el = el.parentElement) {
      if (!visible(el, rule, input) || PRIVATE_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '')) return false;
    }
    return true;
  })) return false;
  for (let at = node instanceof Element ? node : parentAcross(node); at; at = parentAcross(at)) {
    if (!visible(at, rule, input) || PRIVATE_AUTOCOMPLETE.test(at.getAttribute('autocomplete') ?? '')) return false;
    const image = input?.image && at === input.element && at === node;
    if (at instanceof HTMLInputElement && !plainField(at) && !(image && at.type === 'image')) return false;
    if ((at instanceof HTMLCanvasElement && !image) || at.matches('script,style,template,svg') ||
        SCREEN_READER_ONLY.test(at.getAttribute('class') ?? '')) return false;
  }
  return true;
}
