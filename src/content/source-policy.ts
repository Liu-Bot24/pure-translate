import { parentAcross, type PlayerBoundary } from './player-boundary';
import type { SiteRule } from './site-rules';

const PRIVATE_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S+|webauthn)(?=\s|$)/i;
const PROTECTED = '[hidden],[inert],[aria-hidden="true" i],[translate="no" i],.notranslate';
export const ACTION_SELECTOR = 'a[href],button,summary,input,select,textarea,label,[onclick],[contenteditable],' +
  '[aria-controls],[aria-haspopup],[role="button" i],[role="option" i],[role="link" i],[role="tab" i],' +
  '[role="menuitem" i],[role="switch" i],[role="radio" i],[role="checkbox" i],[role="treeitem" i]';
export const CONTROL_SELECTOR = ACTION_SELECTOR + ',[tabindex]';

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
  const off = '[translate="no" i],.notranslate';
  return document.documentElement.matches(off) || !!document.body?.matches(off);
}

export function plainField(field: HTMLInputElement | HTMLTextAreaElement): boolean {
  return !(field instanceof HTMLInputElement) || TEXT_INPUT_TYPES.has(field.type);
}

export function masked(style: CSSStyleDeclaration) {
  const security = style.getPropertyValue('-webkit-text-security');
  return !!security && security !== 'none';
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

export function visible(element: Element, rule?: SiteRule): boolean {
  if (element.matches(PROTECTED) || (rule?.exclude && element.matches(rule.exclude))) return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility === 'visible' && style.opacity !== '0' &&
    style.contentVisibility !== 'hidden' && !masked(style);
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
      if (!visible(slot, rule) || !(owner instanceof Element || owner instanceof ShadowRoot) ||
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
export function editorSource(node: Node, guard: PlayerBoundary, rule?: SiteRule): boolean {
  if (!node.isConnected || guard.isInside(node) || (rule?.include && !closestAcross(node, rule.include))) return false;
  if (!renderedSource(node, rule, owner => {
    for (let el: Element | null = owner instanceof Element ? owner : owner.host; el; el = el.parentElement) {
      if (!visible(el, rule) || PRIVATE_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '')) return false;
    }
    return true;
  })) return false;
  for (let at = node instanceof Element ? node : parentAcross(node); at; at = parentAcross(at)) {
    if (!visible(at, rule) || PRIVATE_AUTOCOMPLETE.test(at.getAttribute('autocomplete') ?? '')) return false;
    if (at instanceof HTMLInputElement && !plainField(at)) return false;
    if (at.matches('script,style,template,svg,canvas,.sr-only,.visually-hidden,.screen-reader-only')) return false;
  }
  return true;
}
