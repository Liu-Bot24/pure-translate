import { browser } from 'wxt/browser';
import { EN } from './i18n-en';

export type UiLanguage = 'auto' | 'zh' | 'en';
/** A piece of interface wording, named by its Chinese. */
export type Text = keyof typeof EN;

/** The browser's own language, as it names it. */
export function browserLocale(): string {
  try {
    return browser.i18n.getUILanguage();
  } catch {
    // No extension around it, as in the tests, or it has just been reloaded under a page.
    return 'zh-CN';
  }
}

/** Chinese of any kind reads Chinese, everything else English. */
function browserLanguage(): 'zh' | 'en' {
  return browserLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

let chosen: UiLanguage | undefined;
let shown: 'zh' | 'en' | undefined;

/** Each place the extension runs in keeps its own, set whenever it reads the settings. */
export function setUiLanguage(language: UiLanguage): void {
  if (language === chosen) return;
  chosen = language;
  shown = language === 'auto' ? browserLanguage() : language;
}

export function uiLanguage(): 'zh' | 'en' {
  return (shown ??= browserLanguage());
}

export function uiLocale(): string {
  return uiLanguage() === 'zh' ? 'zh-CN' : 'en-US';
}

const PLACEHOLDER = /\{(\w+)(?::([^|}]*)\|([^}]*))?\}/g;

export function t(text: Text, values?: Record<string, string | number>): string {
  const wording: string = uiLanguage() === 'en' ? EN[text] : text.replace(/\^\w+$/, '');
  if (!values) return wording;
  return wording.replace(PLACEHOLDER, (whole, name: string, one?: string, other?: string) => {
    if (!Object.hasOwn(values, name)) return whole;
    const value = String(values[name]);
    if (one === undefined) return value;
    return value === '1' ? one : other!;
  });
}

/** The choices of a picker in the interface's language. */
export function options<T extends string>(choices: readonly (readonly [T, Text])[]): (readonly [T, string])[] {
  return choices.map(([value, text]) => [value, t(text)] as const);
}

export function labelOptions<T extends string>(labels: Record<T, Text>): (readonly [T, string])[] {
  return (Object.keys(labels) as T[]).map((value) => [value, t(labels[value])] as const);
}
