import { changedFigures, sameText, scriptVerdict } from '../text-filter';
import type { TranslateRequest } from './types';

const QUOTATION = /["'“”＂«»„‟「」『』‘’‹›]/;

// Only the flat string arrays we request. Consume a complete string before
// looking for a comma. JSON handles escapes in standard strings; never guess
// how to interpret an escape or another delimiter in a nonstandard one.
export function punctuatedStrings(reply: string, sources: string[]): string[] | null {
  const text = reply.trim();
  if (!(text.startsWith('[') && text.endsWith(']') || text.startsWith('［') && text.endsWith('］'))) return null;

  const token = /"(?:[^"\\]|\\.)*"|“[^“”"＂\\]*”|＂[^"＂\\]*＂/y;
  const spaces = /[ \t\r\n]*/y;
  const values: string[] = [];
  spaces.lastIndex = 1;
  for (const source of sources) {
    spaces.exec(text);
    token.lastIndex = spaces.lastIndex;
    const literal = token.exec(text)?.[0];
    if (!literal) return null;
    if (literal.startsWith('"')) {
      try {
        values.push(JSON.parse(literal));
      } catch {
        return null;
      }
    } else {
      // An outer pair might belong to the sentence itself.
      if (QUOTATION.test(source) || /[\u0000-\u001f]/.test(literal)) return null;
      values.push(literal.slice(1, -1));
    }
    spaces.lastIndex = token.lastIndex;
    spaces.exec(text);
    if (values.length < sources.length) {
      const separator = text[spaces.lastIndex++];
      if (separator !== ',' && separator !== '，') return null;
    }
  }
  return spaces.lastIndex === text.length - 1 ? values : null;
}

// Some models close a JSON string with ” even after a perfectly valid
// sequence of JSON escapes. Only the final delimiter may be wrong. Never
// repair a batch, scan for a separator inside prose, or consume a quotation.
function singleCurvedEnd(reply: string, source: string): string | undefined {
  const text = reply.trim();
  if (!text.startsWith('[') || !text.endsWith(']') || QUOTATION.test(source)) return;
  const literal = text.slice(1, -1).trim();
  if (!literal.startsWith('"') || !literal.endsWith('”')) return;
  try {
    const value: unknown = JSON.parse(literal.slice(0, -1) + '"');
    if (typeof value === 'string' && !QUOTATION.test(value)) return value;
  } catch {
    // A second item, malformed escape, or missing delimiter remains an error.
  }
}

// Additional vetoes, not a test of translation quality.
const PREFACE = /^(?:很?抱歉|对不起|我?(?:无法|不能)|(?:这是|以下是)?(?:翻译|译文|翻译结果|翻译如下)\s*[:：]|sorry\b|as an? ai\b|i(?:['’]m| am) (?:sorry|unable)\b|i can(?:not|['’]t)\b|here(?:'s| is)\b|translation\s*[:：])/i;
const UNSAFE = /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u;

/** A display-only candidate, never an alternate parser for a successful response. */
export function confirmedTranslation(
  { texts, target, prompt }: TranslateRequest, first: string, retry: string, batchValue?: string,
): string | undefined {
  if (texts.length !== 1) return;
  const source = texts[0]!;
  if (/[<>]/.test(source)) return;
  const standard = punctuatedStrings(retry, texts)?.[0];
  // Require both single-item attempts to agree for this extra exception.
  const value = standard ?? singleCurvedEnd(retry, source);
  if (!value || UNSAFE.test(value)) return;
  const plain = value.trim();
  if (!/\p{L}/u.test(plain) || /^[\[［{【]/.test(plain) || sameText(plain, source) || PREFACE.test(plain)) return;
  if (changedFigures(source, value) || scriptVerdict(plain, target.code) === 'foreign') return;
  const references = [prompt.title, prompt.domain, prompt.summary, prompt.around, ...(prompt.before ?? [])];
  if (references.some(line => line?.includes(plain))) return;

  // Require two bounded answers with identical content. A split item can also
  // agree with its own slot in a malformed batch; bare text alone never suffices.
  if (batchValue !== undefined && batchValue !== value) return;
  if (standard === undefined) return singleCurvedEnd(first, source) === value ? value : undefined;
  const previous = punctuatedStrings(first, texts)?.[0];
  if (previous === value || (batchValue === value && first.trim() === value)) return value;
}
