import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const local = new Map<string, unknown>();
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys])
          .filter(key => local.has(key)).map(key => [key, structuredClone(local.get(key))])),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) local.set(key, structuredClone(value));
        },
      },
    },
  },
}));

const { DEFAULT_INPUT_SHORTCUT } = await import('../src/lib/shortcut');
const { readSecrets, writeSecrets } = await import('../src/lib/secrets');
const settings = await import('../src/lib/settings');
const store = await import('../src/lib/settings-store');
const { createModel, createProvider, DEFAULT_SETTINGS, FREE_POOL, FREE_POOL_ENGINE, GOOGLE_ENGINE, normalizeSettings, setSettingsWriter } = settings;
const { keepEarlierDefaults } = store;

// As in the background: writes go straight to the store.
setSettingsWriter({ save: store.saveFromAnywhere, replace: store.replaceAll });

const KEY = 'settings';
const stored = () => local.get(KEY) as Record<string, unknown>;
const llm = (apiKeys: string[]) => ({ ...createProvider({ name: 'My LLM', kind: 'openai', baseUrl: 'https://llm.test/v1' }), id: 'mine', apiKeys, headers: 'X-Token: h1', models: [createModel('m1')], defaultModel: 'm1' });

beforeEach(async () => {
  local.clear();
  await writeSecrets(new Map());
});

describe('updating from an earlier version', () => {
  it('an install that never saved anything keeps translating with Google, and is offered the free pool', async () => {
    await keepEarlierDefaults('0.3.1');
    const after = normalizeSettings(stored());
    expect(after.pageEngine).toBe(GOOGLE_ENGINE);
    expect(after.pools.some((pool) => pool.id === FREE_POOL.id)).toBe(true);
  });

  it('an engine the user picked is left alone', async () => {
    local.set(KEY, { ...DEFAULT_SETTINGS, pageEngine: 'provider:microsoft', pools: [] });
    await keepEarlierDefaults('0.3.1');
    const after = normalizeSettings(stored());
    expect(after.pageEngine).toBe('provider:microsoft');
    expect(after.pools.map((pool) => pool.id)).toEqual([FREE_POOL.id]);
  });

  it('an install from before 0.3.1 that never saved anything gets all its old defaults in one write', async () => {
    const writes: unknown[] = [];
    const { browser } = await import('wxt/browser');
    const set = vi.spyOn(browser.storage.local, 'set').mockImplementation(async (items: Record<string, unknown>) => {
      writes.push(structuredClone(items.settings));
      for (const [key, value] of Object.entries(items)) local.set(key, structuredClone(value));
    });
    await keepEarlierDefaults('0.3.0');
    set.mockRestore();
    expect(writes).toHaveLength(1);
    const after = normalizeSettings(writes[0]);
    expect(after.pageEngine).toBe(GOOGLE_ENGINE);
    expect(after.inputLang).toBe('en');
    expect(after.inputShortcut).toBe(DEFAULT_INPUT_SHORTCUT);
  });

  it('whatever 0.5.0 stored for starting input translation gives way to the shortcut', async () => {
    local.set(KEY, { ...DEFAULT_SETTINGS, inputLang: 'ja', inputShortcut: undefined, inputTrigger: 'spaces' });
    await keepEarlierDefaults('0.4.0');
    const after = normalizeSettings(stored());
    expect(after.inputShortcut).toBe(DEFAULT_INPUT_SHORTCUT);
    expect(after).not.toHaveProperty('inputTrigger');
    await store.saveFromAnywhere({ targetLang: 'ja' }, false);
    expect(stored()).not.toHaveProperty('inputTrigger');
  });

  it('a shortcut the user chose is kept, and one that cannot work is not', () => {
    expect(normalizeSettings({ version: 3, inputShortcut: 'Alt+Digit1' }).inputShortcut).toBe('Alt+Digit1');
    for (const inputShortcut of ['KeyA', 'Ctrl+KeyZ', 7, null]) {
      expect(normalizeSettings({ version: 3, inputShortcut }).inputShortcut).toBe(DEFAULT_INPUT_SHORTCUT);
    }
  });

  it('an install from before the target followed the browser keeps translating into Chinese', async () => {
    await keepEarlierDefaults('0.4.9');
    expect(stored().targetLang).toBe('zh-CN');
    local.set(KEY, { ...DEFAULT_SETTINGS, targetLang: 'ja' });
    await keepEarlierDefaults('0.4.9');
    expect(stored().targetLang).toBe('ja');
    local.clear();
    await keepEarlierDefaults('0.5.0');
    expect(local.has(KEY)).toBe(false);
  });

  it('a target nobody chose is not written, so it goes on following the browser', async () => {
    await store.saveFromAnywhere({ theme: 'dark' }, true);
    expect(stored()).not.toHaveProperty('targetLang');
    await store.replaceAll({});
    expect(stored()).not.toHaveProperty('targetLang');
    await store.saveFromAnywhere({ targetLang: 'ja' }, true);
    await store.saveFromAnywhere({ theme: 'light' }, true);
    expect(stored().targetLang).toBe('ja');
  });

  it('keys moving out of older settings leave the target for the update to fill in', async () => {
    local.set(KEY, { version: 3, providers: [...DEFAULT_SETTINGS.providers, llm(['sk-early'])] });
    await store.moveSecretsOut();
    expect(stored()).not.toHaveProperty('targetLang');
    await keepEarlierDefaults('0.4.9');
    expect(stored().targetLang).toBe('zh-CN');
  });

  it('keys moving out of the first format leave typed text its old default as well', async () => {
    local.set(KEY, { provider: 'llm', llm: { baseUrl: 'https://llm.test/v1', apiKey: 'sk-first', model: 'm1' } });
    await store.moveSecretsOut();
    await keepEarlierDefaults('0.3.0');
    expect(stored().inputLang).toBe('en');
    expect(stored().targetLang).toBe('zh-CN');
    expect((await readSecrets()).get('llm')?.apiKeys).toEqual(['sk-first']);
  });

  it('a target chosen while the update is on its way is not overwritten', async () => {
    const chosen = store.saveFromAnywhere({ targetLang: 'ja' }, true);
    const kept = keepEarlierDefaults('0.4.9');
    await Promise.all([chosen, kept]);
    expect(stored().targetLang).toBe('ja');
  });

  it('an upgrade from 1.1.5 does not change the recipient, even with no settings saved', async () => {
    await keepEarlierDefaults('1.1.5');
    expect((await store.fullSettings()).pageEngine).toBe(FREE_POOL_ENGINE);
    expect(await store.takeBackup(false)).toMatchObject({ pageEngine: FREE_POOL_ENGINE });
    expect(local.has(KEY)).toBe(false);
    await store.saveFromAnywhere({ pageEngine: 'provider:microsoft', selectionEngine: GOOGLE_ENGINE }, true);
    await keepEarlierDefaults('1.1.5');
    expect(stored()).toMatchObject({ pageEngine: 'provider:microsoft', selectionEngine: GOOGLE_ENGINE });
  });

  it('keeps translation and editor choices across an update from 1.1.6', async () => {
    await store.initializeInstall();
    await keepEarlierDefaults('1.1.6');
    expect(await store.fullSettings()).toMatchObject({
      pageEngine: settings.BILIBILI_ENGINE, imageEngine: settings.BILIBILI_IMAGE_ENGINE, inputLang: '',
    });

    const choices = {
      pageEngine: GOOGLE_ENGINE, imageEngine: '', inputLang: 'ja', inputShortcut: 'Alt+KeyJ',
      displayMode: 'translationOnly' as const,
    };
    await store.saveFromAnywhere(choices, true);
    await keepEarlierDefaults('1.1.6');
    expect(await store.fullSettings()).toMatchObject(choices);
  });

  it('applies Index 2B on a confirmed installation or reset but never to an existing choice', async () => {
    expect(normalizeSettings({}).pageEngine).toBe(FREE_POOL_ENGINE);
    await store.initializeInstall();
    expect(local.has(KEY)).toBe(false);
    expect((await store.fullSettings()).pageEngine).toBe(settings.BILIBILI_ENGINE);
    expect((await store.takeBackup(false)).pageEngine).toBe(settings.BILIBILI_ENGINE);
    expect(await store.takeBackup(false)).not.toHaveProperty('targetLang');
    expect((await store.fullSettings()).inputShortcut).toBe(DEFAULT_INPUT_SHORTCUT);
    await store.saveFromAnywhere({ pageEngine: 'provider:microsoft' }, true);
    await store.initializeInstall();
    expect(stored().pageEngine).toBe('provider:microsoft');
    await store.replaceAll({});
    expect(stored().pageEngine).toBe(settings.BILIBILI_ENGINE);
  });

  it('a late install notification never replaces a concurrent settings write', async () => {
    const { browser } = await import('wxt/browser');
    const chosen = { version: 3, pageEngine: 'provider:microsoft', displayMode: 'translationOnly' };
    const set = vi.spyOn(browser.storage.local, 'set').mockImplementationOnce(async (items) => {
      local.set(KEY, chosen);
      for (const [key, value] of Object.entries(items)) local.set(key, structuredClone(value));
    });
    try {
      await store.initializeInstall();
      expect(stored()).toEqual(chosen);
      expect(await store.fullSettings()).toMatchObject(chosen);
    } finally { set.mockRestore(); }
  });
});

describe('a backup edited by hand', () => {
  it('a rule with fields left out gets them filled in', () => {
    const [rule] = normalizeSettings({ version: 3, rules: [{ id: 'r', matches: ['news.test'] }] }).rules;
    expect(rule).toMatchObject({ id: 'r', enabled: true, matches: ['news.test'], action: 'inherit', overrides: {}, include: '', exclude: '', css: '', hideFloating: false });
  });
});

describe('keys kept apart', () => {
  it('keys stored with the settings by an earlier version move out, and the options page still sees them', async () => {
    local.set(KEY, { ...DEFAULT_SETTINGS, providers: [...DEFAULT_SETTINGS.providers, llm(['sk-one', 'sk-two'])] });
    await store.moveSecretsOut();
    const raw = JSON.stringify(stored());
    expect(raw).not.toContain('sk-one');
    expect(raw).not.toContain('X-Token');
    const secrets = await readSecrets();
    expect(secrets.get('mine')).toMatchObject({ apiKeys: ['sk-one', 'sk-two'], headers: 'X-Token: h1' });
    const full = await store.fullSettings();
    expect(full.providers.find((provider) => provider.id === 'mine')?.apiKeys).toEqual(['sk-one', 'sk-two']);
  });

  it('a change from a web page cannot touch providers or keys', async () => {
    await store.saveFromAnywhere({ providers: [...DEFAULT_SETTINGS.providers, llm(['sk-own'])] }, true);
    await store.saveFromAnywhere({ providers: [...DEFAULT_SETTINGS.providers], targetLang: 'ja' }, false);
    const full = await store.fullSettings();
    expect(full.targetLang).toBe('ja');
    expect(full.providers.find((provider) => provider.id === 'mine')?.apiKeys).toEqual(['sk-own']);
    expect(JSON.stringify(stored())).not.toContain('sk-own');
  });

  it('keys an earlier version left with the settings are not lost when moving them fails', async () => {
    local.set(KEY, { ...DEFAULT_SETTINGS, providers: [...DEFAULT_SETTINGS.providers, llm(['sk-old'])] });
    // A worker just started: nothing read from the store yet.
    vi.resetModules();
    const started = await import('../src/lib/settings-store');
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('no room');
    });
    try {
      await expect(started.moveSecretsOut()).rejects.toThrow('no room');
      await expect(started.saveFromAnywhere({ targetLang: 'ja' }, false)).rejects.toThrow('no room');
      expect(JSON.stringify(stored())).toContain('sk-old');
    } finally {
      open.mockRestore();
    }
    // Next time the store can be written, they move.
    await started.saveFromAnywhere({ targetLang: 'ja' }, false);
    expect(JSON.stringify(stored())).not.toContain('sk-old');
    expect((await readSecrets()).get('mine')?.apiKeys).toEqual(['sk-old']);
  });

  it('a backup taken during a write holds all of that write, keys only when asked for', async () => {
    local.set(KEY, { version: 3, theme: 'dark' });
    const write = store.saveFromAnywhere({ theme: 'light', providers: [...DEFAULT_SETTINGS.providers, llm(['sk-new'])] }, true);
    const [withKeys, without] = await Promise.all([store.takeBackup(true), store.takeBackup(false), write]);
    expect(withKeys.theme).toBe('light');
    expect(withKeys.providers?.find((provider) => provider.id === 'mine')?.apiKeys).toEqual(['sk-new']);
    expect(JSON.stringify(without)).not.toContain('sk-new');
    expect(without).not.toHaveProperty('targetLang');
    await store.saveFromAnywhere({ targetLang: 'ja' }, true);
    expect((await store.takeBackup(false)).targetLang).toBe('ja');
  });

  it('settings that cannot be written take their new keys back with them', async () => {
    const at = (baseUrl: string, key: string) => ({ ...DEFAULT_SETTINGS, providers: [...DEFAULT_SETTINGS.providers, { ...llm([key]), baseUrl }] });
    await store.replaceAll(at('https://old.test/v1', 'sk-for-old'));
    const { browser } = await import('wxt/browser');
    const set = vi.spyOn(browser.storage.local, 'set').mockImplementationOnce(async () => {
      throw new Error('quota');
    });
    try {
      await expect(store.replaceAll(at('https://new.test/v1', 'sk-for-new'))).rejects.toThrow('quota');
    } finally {
      set.mockRestore();
    }
    const held = (await store.fullSettings()).providers.find((provider) => provider.id === 'mine');
    expect(held).toMatchObject({ baseUrl: 'https://old.test/v1', apiKeys: ['sk-for-old'] });
    expect((await readSecrets()).get('mine')?.apiKeys).toEqual(['sk-for-old']);
  });

  it('a backup without keys leaves the keys held here, each with its own address', async () => {
    const held = async () => (await store.fullSettings()).providers.find((provider) => provider.id === 'mine');
    await store.saveFromAnywhere({ theme: 'dark', providers: [...DEFAULT_SETTINGS.providers, llm(['sk-held'])] }, true);
    const backup = await store.takeBackup(false);

    await store.replaceAll({ ...backup, theme: 'light' });
    expect(stored().theme).toBe('light');
    expect(await held()).toMatchObject({ apiKeys: ['sk-held'], headers: 'X-Token: h1' });

    await store.replaceAll({ ...backup, providers: backup.providers!.map((provider) => (provider.id === 'mine' ? { ...provider, baseUrl: 'https://other.test/v1' } : provider)) });
    expect(await held()).toMatchObject({ baseUrl: 'https://llm.test/v1', apiKeys: ['sk-held'] });

    await store.replaceAll({ ...backup, providers: DEFAULT_SETTINGS.providers });
    expect(await held()).toMatchObject({ baseUrl: 'https://llm.test/v1', apiKeys: ['sk-held'] });

    await store.replaceAll({ ...backup, providers: [...DEFAULT_SETTINGS.providers, { ...llm(['sk-backup']), headers: '' }] });
    expect(await held()).toMatchObject({ apiKeys: ['sk-backup'], headers: '' });

    await store.replaceAll({});
    expect(await held()).toBeUndefined();
    expect((await readSecrets()).size).toBe(0);
  });

  it('two changes at the same moment both stay', async () => {
    await Promise.all([store.saveFromAnywhere({ targetLang: 'ja' }, false), store.saveFromAnywhere({ translateTitle: false }, false)]);
    const after = normalizeSettings(stored());
    expect(after.targetLang).toBe('ja');
    expect(after.translateTitle).toBe(false);
  });
});
