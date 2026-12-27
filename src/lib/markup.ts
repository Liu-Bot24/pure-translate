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

const markerId = (m: RegExpMatchArray) => m[3] ? 'x' + m[3] : m[1] + 'g' + m[2];

/** Compare the same logical tags as alignedText, including paired HTML atoms. */
export function sameMarkers(source: string, result: string): boolean {
  const sequence = (s: string) => Array.from(s.matchAll(TOKEN_RE), markerId).join('|');
  return sequence(source) === sequence(result);
}

/** Plain reading of a translation, for comparisons and copying. */
export function stripMarkup(input: string, atom?: (id: number) => string): string {
  if (!atom) return input.replace(TOKEN_RE, '');
  // Insert verbatim local text after matching, so examples in code are never parsed as tags.
  return input.replace(TOKEN_RE, (_match, _slash, _group, number) => number ? atom(Number(number)) : '');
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

/** In-place rendering cannot move or invent nodes. Compare raw tokens before the
 * permissive parser can repair a missing closing tag or discard a stray one. */
export function alignedText(source: string, translated: string, originals: readonly string[]): string[] | null {
  const split = (input: string) => {
    const words: string[] = [];
    const tags: string[] = [];
    let start = 0;
    for (const m of input.matchAll(TOKEN_RE)) {
      words.push(input.slice(start, m.index));
      tags.push(markerId(m));
      start = m.index + m[0].length;
    }
    words.push(input.slice(start));
    return { words, tags };
  };
  const from = split(source);
  const to = split(translated);
  if (from.tags.length !== to.tags.length || from.tags.some((tag, i) => tag !== to.tags[i])) return null;
  const clean = (text: string) => text.trim().replace(/[ \t\n\r\f]+/g, ' ');
  const result: string[] = [];
  for (let i = 0; i < from.words.length; ++i) {
    const raw = from.words[i]!;
    const text = to.words[i]!;
    if (/<\/?[gx]\d/i.test(text)) return null;
    if (!raw.trim() && !text.trim()) continue;
    if (!raw.trim() || !text.trim()) return null;
    // A single Text can itself contain line breaks. Only split at explicit breaks
    // when the source really has distinct runs on either side.
    const one = clean(raw) === clean(originals[result.length] ?? '');
    const before = one ? [raw] : raw.trim().split(/\n+/);
    const after = one ? [text] : text.trim().split(/\n+/);
    if (before.length !== after.length) return null;
    for (let j = 0; j < before.length; j++) {
      const word = after[j]!;
      if (!word.trim() || clean(before[j]!) !== clean(originals[result.length] ?? '')) return null;
      result.push(word);
    }
  }
  return result.length === originals.length ? result : null;
}
