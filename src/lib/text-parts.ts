import { LANGUAGES } from './languages';

/**
 * Splits text at its line breaks so each paragraph is translated on its own: a long
 * selection then fits provider limits, and repeated lines hit the cache.
 */
export function splitLines(text: string): { parts: string[]; lines: string[] } {
  const parts = text.split(/(\n+)/);
  const lines = [...new Set(parts.filter((part, i) => i % 2 === 0 && /\p{L}/u.test(part)))];
  return { parts, lines };
}

/** Rebuilds the text with each line translated; separators and symbol-only lines stay as they are. */
export function joinLines(parts: string[], lines: string[], translations: string[]): string {
  const byLine = new Map(lines.map((line, i) => [line, translations[i] ?? line]));
  return parts.map((part, i) => (i % 2 === 0 ? (byLine.get(part) ?? part) : part)).join('');
}

/** Language offered when the text is already in the target language, so a click still does something. */
export function alternateLanguage(target: string, preferred: readonly string[] = navigator.languages): string {
  if (target.split('-')[0] !== 'en') return 'en';
  // From English it goes into the first other language the reader's browser asks for; with none, it stays English.
  for (const wanted of preferred) {
    const [base, ...rest] = wanted.toLowerCase().split('-');
    if (base === 'zh') return rest.some((part) => ['tw', 'hk', 'mo', 'hant'].includes(part)) ? 'zh-TW' : 'zh-CN';
    if (base !== 'en' && LANGUAGES.some(({ code }) => code === base)) return base!;
  }
  return target;
}
