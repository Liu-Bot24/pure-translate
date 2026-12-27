/** Compare nodes in their rendered tree. compareDocumentPosition alone
 * treats a shadow tree and the surrounding document as disconnected. */
export function readingOrder() {
  const paths = new Map<Node, Node[]>();
  function path(node: Node) {
    const known = paths.get(node);
    if (known) return known;
    const nodes: Node[] = [];
    for (let at: Node | null = node; at;) {
      nodes.push(at);
      at = at instanceof ShadowRoot ? at.host : (at as Element | Text).assignedSlot ?? at.parentNode;
    }
    paths.set(node, nodes.reverse());
    return nodes;
  }
  return (first: Node, second: Node): number => {
    if (first === second) return 0;
    const a = path(first), b = path(second);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (i === a.length || i === b.length) return a.length - b.length;
    const order = a[i]!.compareDocumentPosition(b[i]!);
    return order & Node.DOCUMENT_POSITION_DISCONNECTED ? 0 :
      order & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : order & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
  };
}
