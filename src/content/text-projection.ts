import { alignedText, hasMarkup, stripMarkup } from '../lib/markup';
import { changedFigures } from '../lib/text-filter';
import { explicitCommand } from './menu-labels';
import { renderedIn } from './player-boundary';
import { closestAcross, CONTROL_SELECTOR } from './source-policy';
import type { Passage, SourceText } from './model';

export interface TextWrite extends SourceText {
  translation: string;
}

/** The page owns its Text nodes. A record only authorizes undoing one particular write. */
export class TextWrites {
  private readonly active = new WeakMap<Text, TextWrite>();
  private readonly mixed = new WeakMap<Text, string>();

  read(node: Text): string {
    // A stream can append new text to an already translated node. The result
    // belongs to the site but must never become another translation request.
    const prefix = this.mixed.get(node);
    if (prefix && node.data.startsWith(prefix)) return '';
    const edit = this.active.get(node);
    return edit && edit.parent === node.parentNode && edit.translation === node.data ? edit.value : node.data;
  }

  edited(node: Text) {
    // Even an equal value deliberately written by the site supersedes ours.
    const edit = this.active.get(node);
    if (edit && edit.translation !== edit.value && node.data.startsWith(edit.translation)) {
      this.mixed.set(node, edit.translation);
    } else if (this.mixed.has(node) && !node.data.startsWith(this.mixed.get(node)!)) {
      this.mixed.delete(node);
    }
    this.active.delete(node);
  }

  owns(edit: TextWrite): boolean {
    return this.active.get(edit.node) === edit && edit.node.parentNode === edit.parent &&
      edit.node.data === edit.translation;
  }

  apply(edits: TextWrite[]): boolean {
    if (edits.some(({ node, parent, value }) => node.parentNode !== parent || !node.isConnected ||
        this.active.has(node) || node.data !== value)) return false;
    for (const edit of edits) {
      this.active.set(edit.node, edit);
      if (edit.value !== edit.translation) edit.node.data = edit.translation;
    }
    return true;
  }

  restore(edits: TextWrite[]) {
    for (const edit of edits) {
      if (this.active.get(edit.node) !== edit) continue;
      if (this.owns(edit) && edit.value !== edit.translation) edit.node.data = edit.value;
      this.active.delete(edit.node);
    }
  }
}

const SYMBOL = /^(?:\p{Regional_Indicator}{2}|[\p{Extended_Pictographic}\u2190-\u21ff\u2900-\u297f]\ufe0f?)$/u;
const MARKS = /[\p{Regional_Indicator}\p{Extended_Pictographic}\p{Emoji_Modifier}\u2190-\u21ff\u2900-\u297f\ufe0e\ufe0f\u200d]/gu;

/** A lost or replaced flag is misleading in the reader as well as on the page. */
export function changedSymbol(sources: SourceText[], value: string): boolean {
  if (sources.length !== 2 || !sources.some(source => SYMBOL.test(source.value.trim()))) return false;
  const marks = (text: string) => text.match(MARKS)?.join('') ?? '';
  return marks(sources[0]!.value + sources[1]!.value) !== marks(value);
}

/** Only a static span at the very edge can serve as a fixed marker. Leave
 * the span and the surrounding whitespace untouched. Never split a word. */
function fixedEdge(host: Passage['host'], sources: SourceText[], value: string): string[] | null {
  if (sources.length !== 2 || !(host instanceof HTMLElement) || !host.matches('td,th,p,li,dt,dd,h1,h2,h3,h4,h5,h6,div') ||
      /[\r\n]/.test(value) || changedSymbol(sources, value)) return null;
  const first = sources[0]!;
  const last = sources[1]!;
  const leading = last.parent === host;
  const marker = leading ? first : last;
  const label = leading ? last : first;
  const span = marker.node.parentElement;
  if (!span || span.localName !== 'span' || span.parentElement !== host || span.childNodes.length !== 1 ||
      label.parent !== host || marker.link || label.link || closestAcross(span, CONTROL_SELECTOR) ||
      span.onclick || host.onclick || getComputedStyle(host).cursor === 'pointer') return null;
  const literal = marker.value.trim();
  const count = !leading && /^\d{1,6}$/.test(literal) && /\s$/.test(label.value) &&
    /^[\p{L}\p{M} ]+$/u.test(label.value);
  if (!count && !SYMBOL.test(literal)) return null;
  const words = value.trim();
  if (!(leading ? words.startsWith(literal) : words.endsWith(literal))) return null;
  const translation = (leading ? words.slice(literal.length) : words.slice(0, -literal.length)).trim();
  if (!/\p{L}/u.test(translation) || changedFigures(label.value, translation)) return null;
  if (count && !/^[\p{L}\p{M} ]+$/u.test(translation)) return null;
  return leading
    ? [marker.value.trimStart(), label.value.match(/^\s*/u)![0] + translation]
    : [translation + label.value.match(/\s*$/u)![0], marker.value.trimEnd()];
}

/** A colon introducing a subtitle is an explicit boundary. Never guess
 * a split position between separate words or comment-delimited Text nodes. */
function subtitle(sources: SourceText[], value: string): string[] | null {
  if (sources.length !== 2 || /[\r\n]/.test(value)) return null;
  const first = sources[0]!;
  const second = sources[1]!;
  if (first.link || second.link || !/^[:：]/.test(second.value.trim()) ||
      /[:：\r\n]/.test(first.value + second.value.trim().slice(1))) return null;
  for (const { node } of sources) {
    if (!node.parentElement || closestAcross(node, CONTROL_SELECTOR)) return null;
    for (let at = renderedIn(node); at; at = renderedIn(at)) if (at.matches(CONTROL_SELECTOR)) return null;
  }
  // Do not allow a colon to transfer an amount to a different semantic run.
  const pieces = /^([^:：\r\n]+)([:：][^:：\r\n]+)$/.exec(value.trim());
  if (!pieces || !pieces[1]!.trim() || !pieces[2]!.slice(1).trim()) return null;
  const values = [pieces[1]!, pieces[2]!];
  return sources.every((source, i) => !changedFigures(source.value, values[i]!))
    ? values : null;
}

const NON_PROSE = CONTROL_SELECTOR + ',[aria-live],[data-action],[role]:not([role="main" i],[role="article" i],[role="paragraph" i])';

/** Only plain prose with passive, inline emphasis. Never relax the mapping
 * for links, controls, code, injected widgets or separately styled runs. */
function simpleEmphasis({ host, sources, parts, fillsHost, nodes }: Passage): boolean {
  if (!fillsHost || !parts.size || !(host instanceof HTMLElement) || !host.matches('p,li,blockquote,div') ||
      (host.localName !== 'p' && !host.closest('main,article,[role="main" i],[role="article" i]')) ||
      host.shadowRoot || host.onclick || closestAcross(host, NON_PROSE)) return false;
  const style = getComputedStyle(host);
  if (style.cursor === 'pointer' || !/^(block|list-item)$/.test(style.display)) return false;
  for (let at = renderedIn(host); at; at = renderedIn(at)) if (at.matches(NON_PROSE)) return false;
  const marks = new Set<Element>();
  for (const { atom, element } of parts.values()) {
    if (atom || !(element instanceof HTMLElement) || !element.matches('strong,em,b,i') ||
        element.parentElement !== host || element.getAttributeNames().some(name => name !== 'class') || element.onclick ||
        element.childNodes.length !== 1 || !(element.firstChild instanceof Text)) return false;
    const style = getComputedStyle(element);
    if (style.display !== 'inline' || style.cursor === 'pointer' || style.position !== 'static' ||
        (element.classList.length && ['::before', '::after'].some(p =>
          !/^(none|normal)$/.test(getComputedStyle(element, p).content)))) return false;
    marks.add(element);
  }
  return nodes.every(n => n instanceof Text || (n instanceof Element && marks.has(n))) &&
    sources.every(s => !s.link && (s.parent === host || (s.parent instanceof Element && marks.has(s.parent))));
}

/** A model can move a sentence stop outside the last emphasis or vice
 * versa. Change only the formatting boundary and re-run strict alignment. */
function alignSentenceStop(passage: Passage, value: string, originals: string[]): string[] | null {
  const edge = /(?:([.!?。！？])(<\/g\d+>)|(<\/g\d+>)([.!?。！？]))$/u;
  // Ignore ASCII padding only at the final CJK stop after a closing tag.
  value = value.replace(/(<\/g\d+>)[ \t]+([。！？])$/u, '$1$2');
  const src = edge.exec(passage.payload);
  const dst = edge.exec(value);
  if (!src || !dst || !!src[1] === !!dst[1] || (src[2] ?? src[3]) !== (dst[2] ?? dst[3]) ||
      !simpleEmphasis(passage) || changedFigures(passage.text, stripMarkup(value)) ||
      changedSymbol(passage.sources, stripMarkup(value))) return null;
  const stop = dst[1] ?? dst[4]!;
  const tag = dst[2] ?? dst[3]!;
  return alignedText(passage.payload, value.slice(0, dst.index) + (src[1] ? stop + tag : tag + stop), originals);
}

/** If the model discarded only formatting, keep the original emphasis
 * intact and put the unmarked sentence beside it, subject to layout checks. */
export function canShowPlainProse(passage: Passage, value: string): boolean {
  return passage.parts.size > 0 && !!value.trim() && !/[<>\r\n]/.test(value) &&
    simpleEmphasis(passage) && !changedFigures(passage.text, value) && !changedSymbol(passage.sources, value);
}

/** Reject ambiguous runs rather than merging Text nodes or moving links. */
export function planText(passage: Passage, value: string): TextWrite[] | null {
  const { host, parts, payload, sources } = passage;
  if (!sources?.length || !value.trim()) return null;
  // An example such as "Use <g1> here" did not issue any placeholders.
  const literal = !parts.size && hasMarkup(payload) && sources.length === 1;
  if (literal) {
    const tokens = (s: string) => s.match(/<\/?[gx]\d+[^>]*>/gi)?.join('\0');
    if (tokens(payload) !== tokens(value)) return null;
  } else if (!parts.size && /<\/?[gx]\d/i.test(value)) return null;
  let previous: Text | undefined;
  for (const { node, parent, link, href } of sources) {
    if (link && explicitCommand(link)) return null;
    if (node.parentNode !== parent || !host.contains(node) || node.previousSibling?.nodeType === 3 ||
        node.nextSibling?.nodeType === 3 || (node.parentElement?.closest('a') ?? null) !== link ||
        (link?.getAttribute('href') ?? null) !== href) return null;
    if (previous && !(previous.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
    previous = node;
  }
  const originals = sources.map(s => s.value);
  const runs = literal || (sources.length === 1 && !parts.size && !hasMarkup(payload) && !hasMarkup(value))
    ? [value.trim()]
    : alignedText(payload, value, originals) ?? alignSentenceStop(passage, value, originals) ??
      (!parts.size && !hasMarkup(payload) && !hasMarkup(value) ? subtitle(sources, value) ?? fixedEdge(host, sources, value) : null);
  if (!runs) return null;
  return sources.map((source, i) => {
    // Only whitespace outside the passage belongs to the page. Inside markup
    // the translated language decides where words need separation.
    const prefix = i === 0 && !payload.startsWith('<') ? source.value.match(/^\s*/u)![0] : '';
    const suffix = i === sources.length - 1 && !payload.endsWith('>') ? source.value.match(/\s*$/u)![0] : '';
    return { ...source, translation: prefix + runs[i]! + suffix };
  });
}
