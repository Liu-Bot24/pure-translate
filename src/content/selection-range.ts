/** Chromium may collapse the document range at a shadow host. */
export function selectionFor(node: Node): Selection | null {
  const root = node.getRootNode() as Document | (ShadowRoot & { getSelection?(): Selection | null });
  return root.getSelection?.() ?? document.getSelection?.();
}

/** A selection inside a non-focusable shadow article is collapsed *at*
 * its host in the outer document. Follow only this indicated chain of
 * open hosts, and only while the browser reports exactly the same text. */
export function renderedSelection(node: Node): Selection | null {
  let selection = selectionFor(node);
  if (!selection?.isCollapsed || !selection.rangeCount) return selection;
  const text = selection.toString();
  if (!text) return selection;
  while (selection.isCollapsed && selection.rangeCount === 1) {
    const { startContainer, startOffset } = selection.getRangeAt(0);
    const host = startContainer.childNodes[startOffset];
    const root = host instanceof Element ? host.shadowRoot : null;
    if (!root?.isConnected) break;
    const inner = selectionFor(root);
    if (!inner || inner === selection || inner.rangeCount !== 1 ||
        inner.getRangeAt(0).commonAncestorContainer.getRootNode() !== root || inner.toString() !== text) break;
    selection = inner;
  }
  return selection;
}

/** Nonblank text covered by a selection. A triple-click often ends at offset zero of the next paragraph. */
export function textNodesIn(range: Range): Text[] {
  const root = range.commonAncestorContainer;
  if (root instanceof Text) return [root];
  if (range.collapsed) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

  // Locate each boundary once. A boundary in an element is between its children.
  function boundary(container: Node, offset: number, end: boolean): Node | null {
    walker.currentNode = container;
    if (container.nodeType === Node.TEXT_NODE) {
      return (end ? offset === 0 : offset < (container as Text).length) ? container : walker.nextNode();
    }
    const child = container.childNodes[offset];
    if (child) {
      walker.currentNode = child;
      return child.nodeType === Node.TEXT_NODE ? child : walker.nextNode();
    }
    while (walker.currentNode.lastChild) walker.currentNode = walker.currentNode.lastChild;
    return walker.nextNode();
  }

  const stop = boundary(range.endContainer, range.endOffset, true);
  let node = boundary(range.startContainer, range.startOffset, false);
  const nodes: Text[] = [];
  while (node && node !== stop) {
    if ((node as Text).data.trim()) nodes.push(node as Text);
    node = walker.nextNode();
  }
  return nodes;
}
