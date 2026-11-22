import { afterEach, describe, expect, it, vi } from 'vitest';
import { languageForLocale } from '../src/lib/languages';

let browserSpeaks = 'en-US';
vi.mock('wxt/browser', () => ({ browser: { i18n: { getUILanguage: () => browserSpeaks } } }));

afterEach(() => vi.resetModules());

describe('the language translated into before one is chosen', () => {
  it.each([
    ['zh', 'zh-CN'], ['zh-CN', 'zh-CN'], ['zh-SG', 'zh-CN'], ['zh-Hans-HK', 'zh-CN'],
    ['zh-TW', 'zh-TW'], ['zh_TW', 'zh-TW'], ['zh-HK', 'zh-TW'], ['zh-MO', 'zh-TW'], ['zh-Hant', 'zh-TW'],
    ['en', 'en'], ['en-GB', 'en'], ['ja', 'ja'], ['pt-BR', 'pt'], ['es-419', 'es'], ['ar', 'ar'],
    ['nl', 'en'], ['fil', 'en'], ['', 'en'],
  ])('for a browser in %j it is %s', (locale, expected) => {
    expect(languageForLocale(locale)).toBe(expected);
  });

  it.each([['en-US', 'en'], ['ja', 'ja'], ['zh-TW', 'zh-TW']])('a clean install in %s translates into %s', async (locale, expected) => {
    browserSpeaks = locale;
    const { normalizeSettings } = await import('../src/lib/settings');
    expect(normalizeSettings(undefined).targetLang).toBe(expected);
    expect(normalizeSettings({ version: 3, targetLang: 'ko' }).targetLang).toBe('ko');
  });
});
