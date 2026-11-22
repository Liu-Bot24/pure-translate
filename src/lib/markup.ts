/**
 * Inline formatting travels through translators as small placeholder tags:
 * <g1>…</g1> wraps a link or emphasis, <x2/> stands for something kept verbatim (code, an image).
 * Translators may move them to follow the target language's word order.
 */
export type MarkupNode =
  | { type: 'text'; text: string }
  | { type: 'group'; id: number; children: MarkupNode[] }
  | { type: 'atom'; id: number };

const TOKEN_RE = /<(\/?)g(\d+)>|<x(\d+)\s*(?:\/>|>(?:\s*<\/x\3>)?)/g;
const ANY_TOKEN_RE = /<\/?g\d+>|<x\d+\s*\/?>(?:\s*<\/x\d+>)?/;

export function hasMarkup(text: string): boolean {
  return ANY_TOKEN_RE.test(text);
}

/**
 * Parses a translation back into a tree. Translators are not trusted to balance anything:
 * unknown ids stay as text, a stray closing tag is dropped and an unclosed group ends with
 * the text. The result is only ever turned into nodes, never into HTML.
 */
export function parseMarkup(input: string, isKnown: (id: number) => boolean): MarkupNode[] {
  const root: MarkupNode[] = [];
  const stack: { id: number; children: MarkupNode[] }[] = [];
  const top = () => stack[stack.length - 1]?.children ?? root;
  const addText = (text: string) => {
    if (!text) return;
    const siblings = top();
    const last = siblings[siblings.length - 1];
    if (last?.type === 'text') last.text += text;
    else siblings.push({ type: 'text', text });
  };

  let position = 0;
  for (const match of input.matchAll(TOKEN_RE)) {
    addText(input.slice(position, match.index));
    position = match.index + match[0].length;
    const atom = match[3];
    if (atom !== undefined) {
      const id = Number(atom);
      if (isKnown(id)) top().push({ type: 'atom', id });
      else addText(match[0]);
      continue;
    }
    const id = Number(match[2]);
    if (!isKnown(id)) {
      addText(match[0]);
    } else if (match[1]) {
      const open = stack.findLastIndex((frame) => frame.id === id);
      if (open !== -1) stack.length = open;
    } else {
      const group: MarkupNode = { type: 'group', id, children: [] };
      top().push(group);
      stack.push(group);
    }
  }
  addText(input.slice(position));
  return root;
}

/** Plain reading of a translation, for comparisons and copying. */
export function stripMarkup(input: string): string {
  return input.replace(new RegExp(TOKEN_RE.source, 'g'), '');
}

/** Ids of the atoms a parsed translation still holds. */
export function atomIds(nodes: MarkupNode[], into = new Set<number>()): Set<number> {
  for (const node of nodes) {
    if (node.type === 'atom') into.add(node.id);
    else if (node.type === 'group') atomIds(node.children, into);
  }
  return into;
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Escapes the text for an HTML-aware translator while leaving the placeholders as tags. */
export function escapeAroundMarkup(input: string): string {
  let output = '';
  let position = 0;
  for (const match of input.matchAll(TOKEN_RE)) {
    output += escapeHtml(input.slice(position, match.index));
    output += match[3] !== undefined ? `<x${match[3]}></x${match[3]}>` : match[0];
    position = match.index + match[0].length;
  }
  return output + escapeHtml(input.slice(position));
}
