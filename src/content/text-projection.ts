import { alignedText, hasMarkup } from '../lib/markup';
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
    : alignedText(payload, value, sources.map(s => s.value));
  if (!runs) return null;
  return sources.map((source, i) => {
    // Only whitespace outside the passage belongs to the page. Inside markup
    // the translated language decides where words need separation.
    const prefix = i === 0 && !payload.startsWith('<') ? source.value.match(/^\s*/u)![0] : '';
    const suffix = i === sources.length - 1 && !payload.endsWith('>') ? source.value.match(/\s*$/u)![0] : '';
    return { ...source, translation: prefix + runs[i]! + suffix };
  });
}
