import { alignedText, hasMarkup } from '../lib/markup';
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

// Only a guard for ambiguous multi-run content, not a check on the
// correctness of ordinary translations or localized currency formatting.
export function changedFigures(source: string, result: string): boolean {
  if (!/\p{Nd}/u.test(source + result)) return false;
  const signature = (s: string) =>
    s.match(/[\p{Sc}%‰]|[+\-−]?(?:\p{Nd}+(?:[.,:]\p{Nd}+)*)/gu)?.join('|') ?? '';
  return signature(source) !== signature(result);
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
    const parent = node.parentElement;
    if (!parent || parent.closest('button,input,label,select,summary,[onclick],[tabindex],[contenteditable],' +
        '[role="button"],[role="option"],[role="tab"],[role="menuitem"],[role="link"],[aria-controls]')) return null;
  }
  // Do not allow a colon to transfer an amount to a different semantic run.
  const pieces = /^([^:：\r\n]+)([:：][^:：\r\n]+)$/.exec(value.trim());
  if (!pieces || !pieces[1]!.trim() || !pieces[2]!.slice(1).trim()) return null;
  const values = [pieces[1]!, pieces[2]!];
  return sources.every((source, i) => !changedFigures(source.value, values[i]!))
    ? values : null;
}

/** Reject ambiguous runs rather than merging Text nodes or moving links. */
export function planText({ host, parts, payload, sources }: Passage, value: string): TextWrite[] | null {
  if (!sources?.length || !value.trim()) return null;
  if (!parts.size && /<\/?[gx]\d/i.test(value)) return null;
  let previous: Text | undefined;
  for (const { node, parent, link, href } of sources) {
    if (node.parentNode !== parent || !host.contains(node) || node.previousSibling?.nodeType === 3 ||
        node.nextSibling?.nodeType === 3 || (node.parentElement?.closest('a') ?? null) !== link ||
        (link?.getAttribute('href') ?? null) !== href) return null;
    if (previous && !(previous.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
    previous = node;
  }
  const runs = sources.length === 1 && !parts.size && !hasMarkup(payload) && !hasMarkup(value)
    ? [value.trim()]
    : alignedText(payload, value, sources.map(s => s.value)) ??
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
