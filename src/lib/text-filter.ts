export type ScriptVerdict = 'target' | 'foreign' | 'unknown';

type Script = 'latin' | 'han' | 'kana' | 'hangul' | 'cyrillic' | 'arabic' | 'thai' | 'other';
type Counts = Record<Script, number> & { letters: number };

const LETTER_RE = /\p{L}/u;
/** Kana by script extension, so that the prolonged sound mark (ー) counts with them. */
const SCRIPTS: readonly (readonly [Script, RegExp])[] = [
  ['latin', /\p{sc=Latin}/u],
  ['han', /\p{sc=Han}/u],
  ['kana', /[\p{scx=Hiragana}\p{scx=Katakana}]/u],
  ['hangul', /\p{sc=Hangul}/u],
  ['cyrillic', /\p{sc=Cyrillic}/u],
  ['arabic', /\p{sc=Arabic}/u],
  ['thai', /\p{sc=Thai}/u],
];

/** Script of each non-ASCII code point met so far (null: not a letter), so Unicode is asked once per character. */
const known = new Map<number, Script | null>();

function scriptOf(codePoint: number): Script | null {
  let script = known.get(codePoint);
  if (script === undefined) {
    const char = String.fromCodePoint(codePoint);
    script = LETTER_RE.test(char) ? (SCRIPTS.find((entry) => entry[1].test(char))?.[0] ?? 'other') : null;
    known.set(codePoint, script);
  }
  return script;
}

function countScripts(text: string): Counts {
  const counts: Counts = { letters: 0, latin: 0, han: 0, kana: 0, hangul: 0, cyrillic: 0, arabic: 0, thai: 0, other: 0 };
  for (let index = 0; index < text.length; index++) {
    let code = text.charCodeAt(index);
    let script: Script | null;
    if (code < 0x80) {
      const lower = code | 0x20;
      script = lower >= 0x61 && lower <= 0x7a ? 'latin' : null;
    } else {
      if (code >= 0xd800 && code <= 0xdbff) {
        code = text.codePointAt(index) ?? code;
        if (code > 0xffff) index++;
      }
      script = scriptOf(code);
    }
    if (script) {
      counts[script]++;
      counts.letters++;
    }
  }
  return counts;
}

/** From this share of the letters on, a script is what the text is written in. */
const CLEAR = 0.5;
/** Below this share, a script is a quoted name or term inside a text in something else. */
const TRACE = 0.05;

const OWN_SCRIPT_RE = /^(zh|ja|ko|ru|ar|th)(?:[-_]|$)/i;

type OwnScriptLanguage = 'zh' | 'ja' | 'ko' | 'ru' | 'ar' | 'th';

function ownScriptLanguage(code: string): OwnScriptLanguage | undefined {
  return OWN_SCRIPT_RE.exec(code)?.[1]?.toLowerCase() as OwnScriptLanguage | undefined;
}

/** Share of the letters written in the language's script. Kana decides between Chinese and Japanese. */
function ownShare(counts: Counts, language: OwnScriptLanguage): number {
  const japanese = counts.kana >= TRACE * counts.letters;
  switch (language) {
    case 'zh':
      return japanese ? 0 : counts.han / counts.letters;
    case 'ja':
      return japanese ? (counts.han + counts.kana) / counts.letters : 0;
    case 'ko':
      return counts.hangul / counts.letters;
    case 'ru':
      return counts.cyrillic / counts.letters;
    case 'ar':
      return counts.arabic / counts.letters;
    case 'th':
      return counts.thai / counts.letters;
  }
}

/** Characters that only one of the two ways of writing Chinese has, worked out from its standard character set. */
let writings: { simplified: Set<string>; traditional: Set<string> } | undefined;

function chineseWritings() {
  if (writings) return writings;
  const charactersOf = (encoding: string, leads: number[][], trails: number[][]): Set<string> => {
    const bytes: number[] = [];
    for (const [from, to] of leads as [number, number][]) {
      for (let lead = from; lead <= to; lead++) {
        for (const [first, last] of trails as [number, number][]) {
          for (let trail = first; trail <= last; trail++) bytes.push(lead, trail);
        }
      }
    }
    return new Set(new TextDecoder(encoding).decode(new Uint8Array(bytes)).match(/\p{sc=Han}/gu) ?? []);
  };
  const mainland = charactersOf('gbk', [[0xb0, 0xf7]], [[0xa1, 0xfe]]);
  const taiwan = charactersOf('big5', [[0xa4, 0xc6], [0xc9, 0xf9]], [[0x40, 0x7e], [0xa1, 0xfe]]);
  writings = {
    simplified: new Set([...mainland].filter((char) => !taiwan.has(char))),
    traditional: new Set([...taiwan].filter((char) => !mainland.has(char))),
  };
  return writings;
}

const TRADITIONAL_CODE_RE = /^zh[-_](?:tw|hk|mo|hant)/i;

function readsSimplified(text: string): boolean {
  const { simplified, traditional } = chineseWritings();
  let balance = 0;
  for (const char of text) balance += simplified.has(char) ? 1 : traditional.has(char) ? -1 : 0;
  return balance > 0;
}

/** Letters of Persian and Urdu that Arabic does without. */
const NOT_ARABIC_RE = /[\u067e\u0686\u0698\u06a9\u06af\u06cc\u06d2]/g;

/** The script is the language's, the language another one's. */
function onlySharesScript(text: string, targetCode: string): boolean {
  if (TRADITIONAL_CODE_RE.test(targetCode)) return readsSimplified(text);
  return /^ar(?:[-_]|$)/i.test(targetCode) && (text.match(NOT_ARABIC_RE)?.length ?? 0) >= 2;
}

export function hasOwnScript(code: string): boolean {
  return OWN_SCRIPT_RE.test(code);
}

export function scriptVerdict(text: string, targetCode: string): ScriptVerdict {
  const counts = countScripts(text);
  if (!counts.letters) return 'target';
  const language = ownScriptLanguage(targetCode);
  if (!language) return counts.latin >= CLEAR * counts.letters ? 'unknown' : 'foreign';
  const share = ownShare(counts, language);
  if (share >= CLEAR) return onlySharesScript(text, targetCode) ? 'foreign' : 'target';
  return share < TRACE ? 'foreign' : 'unknown';
}

export function scriptLanguage(text: string): '' | 'zh' | 'ja' | 'ko' {
  const counts = countScripts(text);
  if (!counts.letters) return '';
  for (const language of ['zh', 'ja', 'ko'] as const) {
    if (ownShare(counts, language) >= CLEAR) return language;
  }
  return '';
}

const TWO_LETTERS_RE = /\p{L}\P{L}*\p{L}/u;
/** `@handle`, `#tag`, `$TICKER`, and the leading dot or slash of `.github` and `/usr`. */
const PREFIXED_RE = /^[@#$.\/\\][\p{L}\p{N}_]/u;
/** Parts joined the way identifiers, paths, domains and addresses join them. */
const JOIN_RE = /[\p{L}\p{N}][-_.\/:\\@]+[\p{L}\p{N}]/u;
/**
 * Scripts written without spaces make a whole sentence one token, and a sentence may hold `1.2`, `10:30`,
 * `A-B` or `example.com`. There only a join that touches a letter of the script counts, and only by the
 * characters of a path, domain or address: `文档/说明.md`, `例子.cn`.
 */
const UNSPACED_RE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u;
const UNSPACED_JOIN_RE = new RegExp(
  `${UNSPACED_RE.source}[_./\\\\@]+[\\p{L}\\p{N}]|[\\p{L}\\p{N}][_./\\\\@]+${UNSPACED_RE.source}`,
  'u',
);
/** `e.g.`, `U.S.`: single letters with dots. */
const ABBREVIATION_RE = /^\p{L}(?:\.\p{L})*$/u;
/** `Well-known`, `Sign-in`: a capitalised hyphenated word is a label, unlike `wxt-dev`. */
const HYPHENATED_WORD_RE = /^\p{Lu}\p{Ll}*(?:-\p{L}\p{Ll}*)+$/u;
const SENTENCE_END = '.,:;!?';
/**
 * Unit symbols that read the same everywhere: bytes, bits, seconds, hours, hertz, power, length, weight, volume
 * and a few screen measures.
 * Case counts (`MiB`, `ms`, `kHz`), and units that are words or could be one (`min`, `m`) are left out.
 */
const UNIT_RE =
  /^(?:(?:[kKMGTPE]i?)?(?:B|b|bps|bit)|[nµμm]?s|[kMGT]?Hz|[mkMG]?(?:W|Wh)|mAh|dB|dBm|px|fps|rpm|°[CF]|[kcmnµμ]m|[kmµμ]g|m[lL]|h)$/u;

/** A value and nothing to say: a digit, and no letters but those of units, as in `341 B/s` and `↑1.4 KiB ↓3 B`. */
function isReading(text: string): boolean {
  if (!/\d/.test(text)) return false;
  for (const [word] of text.matchAll(/°?\p{L}+/gu)) {
    if (!UNIT_RE.test(word)) return false;
  }
  return true;
}

export function isTranslatableText(text: string): boolean {
  if (!TWO_LETTERS_RE.test(text)) return false;
  const token = text.trim();
  // A dashboard rewrites these every few seconds: each would be a request and a waiting mark.
  if (isReading(token)) return false;
  if (/\s/.test(token)) return true;
  // One token: a word, however decorated, unless it has the shape of something that reads the same everywhere.
  if (PREFIXED_RE.test(token) || token.includes('://')) return false;
  if (!(UNSPACED_RE.test(token) ? UNSPACED_JOIN_RE : JOIN_RE).test(token)) return true;
  let end = token.length;
  while (end > 0 && SENTENCE_END.includes(token.charAt(end - 1))) end--;
  const word = token.slice(0, end);
  return ABBREVIATION_RE.test(word) || HYPHENATED_WORD_RE.test(word);
}

/** Exceptions for standalone UI choices only. A slash or hyphen alone is not sufficient:
    a button can just as easily contain a path, a repository name or a package identifier. */
const CONTROL_LABEL = /^(?:yes\/no|on\/off|true\/false|light\/dark|show\/hide|month\/year|am\/pm|sign-in|sign-out|opt-in|opt-out|read-only|auto-save|real-time|built-in|self-hosted|\d{1,3}-(?:day|hour|minute|week|month|year|step|click|factor)s?)$/i;

export function isControlLabel(text: string): boolean {
  return CONTROL_LABEL.test(text);
}

// These are meaningful control labels but individually indistinguishable
// from initials, parts of paths or state values in ordinary text.
const READER_LABEL = /^(?:[是否开关開關上下]|登录\/注册|注册\/登录|登入\/註冊|註冊\/登入|导入\/导出|匯入\/匯出|是\/否|开\/关|開\/關|import\/export|sign-up)$/i;

export function isReaderLabel(text: string): boolean {
  return READER_LABEL.test(text);
}

const fold = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

export function sameText(a: string, b: string): boolean {
  return a === b || fold(a) === fold(b);
}

export { changedQuantities } from './quantities';

function normalizeFigures(text: string): string {
  return text.replace(/[０-９％＄＋－，．：]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/** Only for ambiguous formatting or recovery. Ordinary translations may localize numbers. */
export function changedFigures(source: string, result: string): boolean {
  if (!/\p{Nd}/u.test(source + result)) return false;
  const signature = (s: string) =>
    normalizeFigures(s).match(/[\p{Sc}%‰]|[+\-−]?(?:\p{Nd}+(?:[.,:]\p{Nd}+)*)/gu)?.join('|') ?? '';
  return signature(source) !== signature(result);
}
