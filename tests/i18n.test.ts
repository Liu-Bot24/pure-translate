import { beforeEach, describe, expect, it, vi } from 'vitest';

let browserSpeaks = 'zh-CN';
vi.mock('wxt/browser', () => ({ browser: { i18n: { getUILanguage: () => browserSpeaks } } }));

const { EN } = await import('../src/lib/i18n-en');
const { setUiLanguage, t, uiLanguage } = await import('../src/lib/i18n');
const { createProvider, DEFAULT_SETTINGS, FREE_POOL, normalizeSettings, poolName, providerName } = await import('../src/lib/settings');
const { compact } = await import('../src/lib/usage-report');

/** Auto is worked out when chosen, so each test chooses it anew. */
function browserIn(language: string) {
  browserSpeaks = language;
  setUiLanguage('zh');
  setUiLanguage('auto');
}

beforeEach(() => setUiLanguage('zh'));

describe('the interface language', () => {
  it.each([
    ['zh', 'zh'], ['zh-CN', 'zh'], ['zh-TW', 'zh'], ['ZH-hk', 'zh'],
    ['en', 'en'], ['en-GB', 'en'], ['ja', 'en'], ['de', 'en'], ['', 'en'],
  ])('a browser in %j reads %s', (language, expected) => {
    browserIn(language);
    expect(uiLanguage()).toBe(expected);
  });

  it('a chosen language holds whatever the browser speaks', () => {
    browserIn('en-US');
    setUiLanguage('zh');
    expect(t('常用设置')).toBe('常用设置');
    browserIn('zh-CN');
    setUiLanguage('en');
    expect(t('常用设置')).toBe('General');
  });

  it('follows the browser until one is chosen, and takes nothing else for a choice', () => {
    expect(DEFAULT_SETTINGS.uiLanguage).toBe('auto');
    expect(normalizeSettings(undefined).uiLanguage).toBe('auto');
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, uiLanguage: 'fr' }).uiLanguage).toBe('auto');
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, uiLanguage: 'en' }).uiLanguage).toBe('en');
  });

  it('what tells two uses of a word apart is never shown', () => {
    expect(t('关闭^close')).toBe('关闭');
    setUiLanguage('en');
    expect([t('关闭'), t('关闭^close')]).toEqual(['Off', 'Close']);
  });

  it('fills in values, as they are', () => {
    expect(t('已单独翻译 {n} 段', { n: 2 })).toBe('已单独翻译 2 段');
    expect(t('删除 {name}', { name: '$& {name}' })).toBe('删除 $& {name}');
    setUiLanguage('en');
    expect(t('已单独翻译 {n} 段', { n: 1 })).toBe('1 paragraph translated');
    expect(t('已单独翻译 {n} 段', { n: 0 })).toBe('0 paragraphs translated');
  });

  it('every English wording takes the same values and has no Chinese left', () => {
    const names = (text: string) => [...new Set([...text.matchAll(/\{(\w+)/g)].map((found) => found[1]))].sort();
    for (const [key, english] of Object.entries(EN)) {
      expect(names(english), key).toEqual(names(key));
      expect(english, key).not.toMatch(/[\p{Script=Han}（）：，。、]/u);
    }
  });

  it('counts are shortened the way the language does', () => {
    expect(compact(15_870_000)).toBe('1587万');
    setUiLanguage('en');
    expect(compact(15_870_000)).toMatch(/^15\.\d+M$/);
    expect(compact(999_999)).toBe('1M');
    expect(compact(999_500_000)).toBe('1B');
    expect(compact(2_000_000_000)).toBe('2B');
  });

  it('only what still has its default name is translated', () => {
    const google = normalizeSettings(undefined).providers.find((provider) => provider.id === 'google')!;
    setUiLanguage('en');
    expect(providerName(google)).toBe('Google Translate');
    expect(providerName({ ...google, name: '我的谷歌' })).toBe('我的谷歌');
    expect(providerName(createProvider({ name: '微软翻译', kind: 'openai', baseUrl: '' }))).toBe('微软翻译');
    expect(poolName(FREE_POOL)).toBe('Free translation');
    expect(poolName({ ...FREE_POOL, name: '备用' })).toBe('备用');
  });
});
