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
