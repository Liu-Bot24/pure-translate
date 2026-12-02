import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { createModel, createProvider, DEFAULT_SETTINGS, normalizeSettings } from '../src/lib/settings';
import { resolveSettings } from '../src/lib/rules';
import { PersistentCache } from '../src/lib/persistent-cache';
import { TranslationService } from '../src/lib/translation-service';

it('keeps finished subrequests and sends only outstanding items on provider fallback', async () => {
  for (const kind of ['openai', 'deeplx'] as const) for (const fallback of [true, false]) for (const bad of [0, 1, 3]) {
    const store = new PersistentCache();
    await store.clear();
    const service = new TranslationService(store);
    const providers = ['first', 'next'].map((id) => ({ ...createProvider({ kind, name: id, baseUrl: 'https://' + id + '.invalid' }),
      id, models: [createModel('m')], defaultModel: 'm', maxItems: 8 }));
    const settings = resolveSettings(normalizeSettings({ ...DEFAULT_SETTINGS, providers, pageEngine: 'pool:p',
      pools: [{ id: 'p', name: 'pool', strategy: 'failover', members: (fallback ? providers : providers.slice(0, 1)).map(p => 'provider:' + p.id) }],
    }), 'https://fixture.invalid');
    const texts = ['first paragraph', 'second paragraph', 'third paragraph', 'fourth paragraph'];
    const nextCalls: string[][] = [];
    try {
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        const input: string[] = kind === 'openai' ? JSON.parse(body.messages[1].content) : [body.text];
        const first = url.includes('first.invalid');
        if (!first) nextCalls.push(input);
        const fails = first && input.includes(texts[bad]!);
        const output = input.map(t => 'result: ' + t);
        return Response.json(kind === 'openai'
          ? { choices: [{ message: { content: fails ? 'invalid format' : JSON.stringify(output) } }] }
          : { data: fails ? null : output[0] });
      });
      const result = await service.translateSome(texts, settings, { scene: 'page' });
      const expected = texts.map((t, i) => !fallback && i === bad ? null : 'result: ' + t);
      expect(result.errors.map(Boolean)).toEqual(expected.map(v => v === null));
      expect(result.translations.map((v, i) => result.errors[i] ? null : v)).toEqual(expected);
      expect(await service.lookup(texts, settings, { scene: 'page' })).toEqual(expected);
      expect(nextCalls.flat()).toEqual(fallback ? [texts[bad]] : []);
    } finally { vi.unstubAllGlobals(); }
  }
});
