export interface Language {
  /** Canonical code used in settings. */
  code: string;
  /** Name shown in the UI. */
  label: string;
  /** English name given to LLMs. */
  english: string;
  google: string;
  microsoft: string;
  rtl?: boolean;
}

export const LANGUAGES: Language[] = [
  { code: 'zh-CN', label: '简体中文', english: 'Simplified Chinese', google: 'zh-CN', microsoft: 'zh-Hans' },
  { code: 'zh-TW', label: '繁體中文', english: 'Traditional Chinese', google: 'zh-TW', microsoft: 'zh-Hant' },
  { code: 'en', label: 'English', english: 'English', google: 'en', microsoft: 'en' },
  { code: 'ja', label: '日本語', english: 'Japanese', google: 'ja', microsoft: 'ja' },
  { code: 'ko', label: '한국어', english: 'Korean', google: 'ko', microsoft: 'ko' },
  { code: 'fr', label: 'Français', english: 'French', google: 'fr', microsoft: 'fr' },
  { code: 'de', label: 'Deutsch', english: 'German', google: 'de', microsoft: 'de' },
  { code: 'es', label: 'Español', english: 'Spanish', google: 'es', microsoft: 'es' },
  { code: 'pt', label: 'Português', english: 'Portuguese', google: 'pt', microsoft: 'pt' },
  { code: 'it', label: 'Italiano', english: 'Italian', google: 'it', microsoft: 'it' },
  { code: 'ru', label: 'Русский', english: 'Russian', google: 'ru', microsoft: 'ru' },
  { code: 'vi', label: 'Tiếng Việt', english: 'Vietnamese', google: 'vi', microsoft: 'vi' },
  { code: 'th', label: 'ไทย', english: 'Thai', google: 'th', microsoft: 'th' },
  { code: 'id', label: 'Bahasa Indonesia', english: 'Indonesian', google: 'id', microsoft: 'id' },
  { code: 'tr', label: 'Türkçe', english: 'Turkish', google: 'tr', microsoft: 'tr' },
  { code: 'ar', label: 'العربية', english: 'Arabic', google: 'ar', microsoft: 'ar', rtl: true },
];

/** The language to translate into for a browser speaking the given one; English when that is not offered. */
export function languageForLocale(locale: string): string {
  const [primary, ...rest] = locale.toLowerCase().split(/[-_]/);
  if (primary === 'zh') {
    const traditional = rest.includes('hant') || (!rest.includes('hans') && rest.some((part) => ['tw', 'hk', 'mo'].includes(part)));
    return traditional ? 'zh-TW' : 'zh-CN';
  }
  return LANGUAGES.find((language) => language.code === primary)?.code ?? 'en';
}

const DEEPL_CODES: Record<string, string> = { 'zh-CN': 'ZH-HANS', 'zh-TW': 'ZH-HANT', en: 'EN-US', pt: 'PT-BR' };

export function deeplCode(language: Language): string {
  return DEEPL_CODES[language.code] ?? language.code.toUpperCase();
}

export function getLanguage(code: string): Language {
  return LANGUAGES.find((lang) => lang.code === code) ?? LANGUAGES[0]!;
}
