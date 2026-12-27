import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PersistentCache } from '../src/lib/persistent-cache';
import { resolveSettings } from '../src/lib/rules';
import { createModel, createProvider, DEFAULT_SETTINGS, GOOGLE_ENGINE, normalizeSettings } from '../src/lib/settings';
import { TranslationService } from '../src/lib/translation-service';

afterEach(async () => {
  await new PersistentCache().clear();
  vi.unstubAllGlobals();
});

describe('persistent cache', () => {
  it('stores, reads back and clears', async () => {
    const cache = new PersistentCache();
    await cache.putMany([['a', '甲'], ['b', '乙']]);
    // A fresh instance reads the same database, as after a service worker restart.
    expect(await new PersistentCache().getMany(['a', 'missing', 'b'])).toEqual(['甲', undefined, '乙']);
    await cache.clear();
    expect(await cache.getMany(['a'])).toEqual([undefined]);
  });

  it('evicts the oldest writes once over the limit', async () => {
    const cache = new PersistentCache(10, 6, 1);
    vi.spyOn(Date, 'now').mockReturnValueOnce(1).mockReturnValueOnce(2);
    await cache.putMany(Array.from({ length: 6 }, (_, i): [string, string] => [`old${i}`, 'x']));
    await cache.putMany(Array.from({ length: 6 }, (_, i): [string, string] => [`new${i}`, 'y']));
    vi.restoreAllMocks();
    expect((await cache.stats()).translations).toBe(6);
    expect(await cache.getMany(['old0', 'old5'])).toEqual([undefined, undefined]);
    expect(await cache.getMany(['new0', 'new5'])).toEqual(['y', 'y']);
  });

  it('holds the limit when each life of the worker writes only a little', async () => {
    // The worker is shut down after half a minute idle and starts counting writes from zero.
    for (let life = 0; life < 4; life++) {
      const cache = new PersistentCache(10, 6, 500);
      await cache.putMany(Array.from({ length: 6 }, (_, i): [string, string] => [`life${life}-${i}`, 'x']));
    }
    expect((await new PersistentCache().stats()).translations).toBeLessThanOrEqual(10);
  });
});

describe('translation service with stored translations', () => {
  it('keeps a reply in prose out of the store', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "I'm sorry, but I can't help with that request." } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const provider = { ...createProvider({ name: 'a', kind: 'openai', baseUrl: 'https://a.test/v1' }), id: 'a', models: [createModel('m1')], defaultModel: 'm1' };
    const settings = resolveSettings(normalizeSettings({ ...DEFAULT_SETTINGS, providers: [...DEFAULT_SETTINGS.providers, provider], pageEngine: 'provider:a' }), 'https://a.test/page');
    const store = new PersistentCache();
    await expect(new TranslationService(store).translate(['A single selected paragraph.'], settings, { scene: 'page' })).rejects.toThrow('返回的译文格式不对');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await store.stats()).translations).toBe(0);
  });

  it('answers from the persistent store without a network request', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('network should not be used')));
    vi.stubGlobal('fetch', fetch);
    const keyOf = (text: string) => `google\u0000zh-CN\u0000${text}`;
    await new PersistentCache().putMany([[keyOf('Hello'), '你好']]);
    const service = new TranslationService();
    expect(await service.translate(['Hello', 'Hello'], resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: GOOGLE_ENGINE }, 'https://a.test/'), { scene: 'page' }))
      .toEqual(['你好', '你好']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('only persists a corrected answer after an invalid placeholder or count', async () => {
    const input = ['Run <x1/> here', 'There are <g1>26 tickets.</g1>'];
    const invalid = ['请执行', '还剩<g1>50张票。</g1>'];
    const correct = ['请执行<x1/>', '还剩<g1>26张票。</g1>'];
    let reply = invalid;
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
    vi.stubGlobal('fetch', fetch);
    const provider = { ...createProvider({ name: 'a', kind: 'openai', baseUrl: 'https://a.test/v1' }), id: 'a', models: [createModel('m1')], defaultModel: 'm1' };
    const settings = resolveSettings(normalizeSettings({ ...DEFAULT_SETTINGS, providers: [...DEFAULT_SETTINGS.providers, provider], pageEngine: 'provider:a' }), 'https://a.test/page');
    const options = { scene: 'page' } as const;
    const service = new TranslationService();
    // The caller can still explain the missing code. Nothing is retried in the background.
    expect(await service.translate(input, settings, options)).toEqual(invalid);
    expect(await service.lookup(input, settings, options)).toEqual([null, null]);
    reply = correct;
    expect(await service.translate(input, settings, options)).toEqual(correct);
    await vi.waitFor(async () => expect(await new TranslationService().lookup(input, settings, options)).toEqual(correct));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('skips stale markup entries without clearing healthy siblings or asking a service during lookup', async () => {
    const texts = ['Use <x1/> here', 'Read <x2/> now', 'Press <x3/> now', '<g1>26 tickets</g1> left', 'Open <x4/> now'];
    const values = ['请使用', '请读<x2/>和<x2/>', '按<x5/>', '<g1>50张票</g1>', '打开<x4/>'];
    const settings = resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: GOOGLE_ENGINE }, 'https://a.test/');
    const store = new PersistentCache();
    await store.putMany(texts.map((text, i) => ['google\u0000zh-CN\u0000' + text, values[i]!]));
    const fetch = vi.fn(() => Promise.reject(new Error('unexpected request')));
    vi.stubGlobal('fetch', fetch);
    const service = new TranslationService(store);
    // A non-page request can share the storage key, but cannot make a bad page answer reusable.
    expect(await service.lookup(texts, settings, { scene: 'selection', engine: GOOGLE_ENGINE })).toEqual(values);
    expect(await service.lookup(texts, settings, { scene: 'page' })).toEqual([null, null, null, null, values[4]]);
    expect(await new TranslationService().lookup(texts, settings, { scene: 'page' })).toEqual([null, null, null, null, values[4]]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('revalidates old marked quantities without clearing the cache or disclosing local commands', async () => {
    const settings = resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: GOOGLE_ENGINE }, 'https://a.test/');
    const store = new PersistentCache();
    const texts = ['Bridge <g1>1.234 km</g1>', 'Hours <g1>3 pm</g1>',
      'Pages <g1>10-200</g1>', 'Press <x1/> 3 times in 2026.', 'Weekend'];
    const stored = ['大桥<g1>1234公里</g1>', '时间<g1>下午3点</g1>',
      '页码<g1>10200</g1>', '2026年按<x1></x1>三次。', '周末'];
    await store.putMany(texts.map((s,i) => ['google\u0000zh-CN\u0000' + s, stored[i]!]));
    const service = new TranslationService(store);
    const fetch = vi.fn(() => Promise.reject(new Error('unexpected request')));
    vi.stubGlobal('fetch', fetch);
    expect(await service.lookup(texts, settings, { scene: 'page' })).toEqual(
      [null, stored[1], null, stored[3], stored[4]]);
    expect(await service.lookup(texts, settings, { scene: 'input', engine: GOOGLE_ENGINE })).toEqual(stored);
    expect(await service.lookup(texts, settings, { scene: 'page' })).toEqual(
      [null, stored[1], null, stored[3], stored[4]]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('persists fresh translations but not empty ones', async () => {
    const fetch = vi.fn(async () =>
      new Response(JSON.stringify([['世界', 'en'], ['', 'en']]), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetch);
    const settings = resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: GOOGLE_ENGINE }, 'https://a.test/');
    expect(await new TranslationService().translate(['World', 'Blank'], settings, { scene: 'page' })).toEqual(['世界', '']);
    expect(fetch).toHaveBeenCalledTimes(1);
    // The write is fire-and-forget; give it a moment to land.
    await vi.waitFor(async () => {
      const stored = await new PersistentCache().getMany(['google\u0000zh-CN\u0000World', 'google\u0000zh-CN\u0000Blank']);
      expect(stored).toEqual(['世界', undefined]);
    });
  });
  it('writes nothing to disk for a site that asks for it', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify([['邮件正文', 'en']]), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const rule = { id: 'r', name: 'mail', enabled: true, matches: ['mail.test'], action: 'inherit' as const, overrides: {}, include: '', exclude: '', css: '', hideFloating: false, noCache: true };
    const settings = resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: GOOGLE_ENGINE, rules: [rule] }, 'https://mail.test/inbox');
    const store = new PersistentCache();
    const service = new TranslationService(store);
    expect(await service.translate(['Mail body'], settings, { scene: 'page' })).toEqual(['邮件正文']);
    // Still known for the rest of this run, without asking again.
    expect(await service.translate(['Mail body'], settings, { scene: 'page' })).toEqual(['邮件正文']);
    expect(fetch).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await store.stats()).translations).toBe(0);
  });
});
