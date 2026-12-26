import { TRANSLATION_TAG } from './model';
import { OVERLAY_TAG } from './overlay';

const LEFT_OUT = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'select', TRANSLATION_TAG, OVERLAY_TAG]);

/** Children as they are rendered: a shadow tree instead of the host's own, assigned nodes instead of a slot's. */
function renderedChildren(element: Element): Iterable<Node> {
  if (element.shadowRoot) return element.shadowRoot.childNodes;
  if (element.localName === 'details' && !element.hasAttribute('open')) {
    const summary = element.querySelector(':scope > summary');
    return summary ? [summary] : [];
  }
  if (element.localName === 'slot') {
    const assigned = (element as HTMLSlotElement).assignedNodes();
    if (assigned.length > 0) return assigned;
  }
  return element.childNodes;
}

/**
 * The words a reader sees under root, up to maxChars. Text runs on across inline elements, as words do;
 * everything else that has a box of its own, and a line break, separates by one space.
 */
export function readPageText(root: Element, maxChars: number, readText: (node: Text) => string): string {
  let text = '';
  const add = (piece: string): void => {
    const collapsed = piece.replace(/\s+/g, ' ');
    text += text === '' || text.endsWith(' ') ? collapsed.trimStart() : collapsed;
  };
  const walk = (parent: Element): void => {
    for (const node of renderedChildren(parent)) {
      if (text.length > maxChars) return;
      if (node.nodeType === 3) add(readText(node as Text));
      if (node.nodeType !== 1) continue;
      const element = node as Element;
      if (LEFT_OUT.has(element.localName) || element.hasAttribute('hidden')) continue;
      if (element.getAttribute('aria-hidden')?.toLowerCase() === 'true') continue;
      const display = getComputedStyle(element).display;
      if (display === 'none') continue;
      const apart = (display !== 'inline' && display !== 'contents') || element.localName === 'br';
      if (apart) add(' ');
      walk(element);
      if (apart) add(' ');
    }
  };
  walk(root);
  return text.slice(0, maxChars).trimEnd();
}
