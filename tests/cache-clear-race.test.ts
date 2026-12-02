import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { TranslationService } from '../src/lib/translation-service';
import { ContextService } from '../src/lib/context-service';
import { PersistentCache } from '../src/lib/persistent-cache';
import { resolveSettings } from '../src/lib/rules';
import { DEFAULT_SETTINGS, createModel, createProvider } from '../src/lib/settings';

const p = { ...createProvider({ name: 'fixture', kind: 'openai', baseUrl: 'https://test.invalid' }), id: 'p',
  defaultModel: 'm', models: [createModel('m')] };
const settings = resolveSettings({ ...DEFAULT_SETTINGS, providers: [p], pageEngine: 'model:p/m' }, 'https://test.invalid');
const options = { scene: 'page' } as const;
const gate = () => {
  let open!: () => void;
  const ready = new Promise<void>(resolve => { open = resolve; });
  return { open, ready };
};

it('a clear separates concurrent translations with identical cache keys', async () => {
  try {
    for (const oldFirst of [true, false]) {
      const service = new TranslationService();
      await service.clearCache();
      const started = [gate(),gate()], finish = [gate(),gate()];
      let calls = 0;
      vi.stubGlobal('fetch', async () => {
        const i = calls++;
        started[i]!.open();
        await finish[i]!.ready;
        return Response.json({choices:[{message:{content:JSON.stringify(['v'+i])}}]});
      });
      const old = service.translate(['source'],settings,options);
      await started[0]!.ready;
      await service.clearCache();
      expect(await service.lookup(['source'],settings,options)).toEqual([null]);
      const fresh = service.translate(['source'],settings,options);
      if (oldFirst) { finish[0]!.open(); await old; }
      await started[1]!.ready;
      finish[1]!.open();
      expect(await fresh).toEqual(['v1']);
      finish[0]!.open();
      expect(await old).toEqual(['v0']);
      expect(await service.lookup(['source'],settings,options)).toEqual(['v1']);
      expect(await new TranslationService().lookup(['source'],settings,options)).toEqual(['v1']);
    }
  } finally { vi.unstubAllGlobals(); }
});

it('old successful and failed page readings cannot repopulate a cleared cache', async () => {
  for (const reply of ['{"summary":"old"}','not JSON']) {
    const started = gate(), finish = gate();
    const db = new PersistentCache();
    await db.clear();
    const s = new ContextService(db, async () => { started.open(); await finish.ready; return reply; });
    const page = {url:'https://test.invalid/',title:'T',description:'',text:'Hello world. '.repeat(100)};
    const old = s.prepare(page,settings);
    await started.ready;
    s.clear();
    await db.clear();
    finish.open();
    await old;
    expect((await s.prepare(page,settings,false)).status).toBe('unread');
    expect((await db.stats()).contexts).toBe(0);
  }
});
