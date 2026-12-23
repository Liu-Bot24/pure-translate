import { describe, expect, it } from 'vitest';
import {
  BILIBILI_ENGINE, BILIBILI_IMAGE_ENGINE, BILIBILI_ID, BILIBILI_MODELS, DEFAULT_SETTINGS, FREE_POOL_ENGINE,
  createModel, createProvider, earlierDefaults, isBuiltInProvider, normalizeSettings, withSecrets,
} from '../src/lib/settings';
import { engineChoices, imageEngineChoices, imageTranslationOn, modelRef, promptEngineChoices, resolveEngine } from '../src/lib/router';

describe('built-in Index translation', () => {
  it('starts on 2B for text and 9B for explicit image translation, with no page briefs', () => {
    for (const s of [DEFAULT_SETTINGS, normalizeSettings(DEFAULT_SETTINGS)]) {
      expect(s.pageEngine).toBe(BILIBILI_ENGINE);
      expect(BILIBILI_MODELS).toEqual(['Index-Translate-2B', 'Index-Translate-9B', 'Index-Translate-35B-A3B']);
      const engine = resolveEngine(s, s.pageEngine);
      expect(engine.targets.map(t => t.modelId)).toEqual(['Index-Translate-2B']);
      expect(engine.usesPrompt).toBe(true);
      expect(engine.readsPage).toBe(false);
      expect(isBuiltInProvider(engine.targets[0]!.provider)).toBe(true);
      expect(engineChoices(s).filter(c => c.ref.startsWith('model:' + BILIBILI_ID + '/')).map(c => c.ref))
        .toEqual(BILIBILI_MODELS.map(id => 'model:' + BILIBILI_ID + '/' + id));
      expect(imageEngineChoices(s).map(c => c.ref)).toEqual(BILIBILI_MODELS.map(id => modelRef(BILIBILI_ID, id)));
      expect(s.imageEngine).toBe(modelRef(BILIBILI_ID, 'Index-Translate-9B'));
      expect(imageTranslationOn(s)).toBe(true);
      expect(resolveEngine(s, s.imageEngine).targets[0]!.modelId).toBe('Index-Translate-9B');
      expect(promptEngineChoices(s)).toEqual([]);
      expect(resolveEngine(s, FREE_POOL_ENGINE).targets.map(t => t.provider.id)).toEqual(['google','microsoft']);
      expect(s.alwaysSites).toEqual([]);
      expect(s.autoLangs).toEqual([]);
    }
  });

  it('honours independent image and text choices, explicit off and per-model switches after reload', () => {
    const [small, medium, large] = BILIBILI_MODELS;
    const ref = (id: string) => modelRef(BILIBILI_ID, id);
    expect(normalizeSettings(undefined).imageEngine).toBe(ref(medium));
    const index = DEFAULT_SETTINGS.providers.find(p => p.kind === 'bilibili')!;
    const saved = {
      ...DEFAULT_SETTINGS, pageEngine: ref(large), imageEngine: ref(small),
      providers: [{ ...index, defaultModel: large, models: index.models.map(m => ({ ...m, enabled: m.id !== medium })) }],
    };
    const next = normalizeSettings(JSON.parse(JSON.stringify(normalizeSettings(saved))));
    expect(next.pageEngine).toBe(ref(large));
    expect(next.imageEngine).toBe(ref(small));
    expect(resolveEngine(next, 'provider:' + BILIBILI_ID).targets[0]?.modelId).toBe(large);
    expect(imageEngineChoices(next).map(c => c.ref)).toEqual([ref(small), ref(large)]);
    expect(() => resolveEngine(next, ref(medium))).toThrow();
    expect(imageTranslationOn({ ...next, imageEngine: BILIBILI_IMAGE_ENGINE })).toBe(false);
    for (const imageEngine of ['', 'model:custom/not-installed', ref(small), ref(large)]) {
      expect(normalizeSettings({ ...saved, imageEngine }).imageEngine).toBe(imageEngine);
    }
    expect(imageTranslationOn(normalizeSettings({ ...saved, imageEngine: '' }))).toBe(false);
    expect(imageTranslationOn(normalizeSettings({ ...saved, contextMenu: { image: false } }))).toBe(false);
  });

  it('keeps the previous destination through upgrades, incomplete backups, legacy settings and name collisions', () => {
    const custom = { ...createProvider({ name:'Bilibili', kind:'openai', baseUrl:'https://custom.invalid' }),
      id:'bilibili', models:[createModel('my-model')], defaultModel:'my-model' };
    const saved = {version:3,providers:[custom],pageEngine:'provider:bilibili',pools:[],alwaysSites:['fixtures.invalid']};
    expect(normalizeSettings(undefined).pageEngine).toBe(FREE_POOL_ENGINE);
    expect(earlierDefaults('1.1.5', {})).toEqual({});
    expect(earlierDefaults('1.1.6', {})).toEqual({});
    expect(earlierDefaults('1.1.5',saved)).toEqual({});
    expect(normalizeSettings({version:3,alwaysSites:['fixtures.invalid']}).pageEngine).toBe(FREE_POOL_ENGINE);
    expect(normalizeSettings({provider:'microsoft'}).pageEngine).toBe('provider:microsoft');
    for (const id of [custom.id, BILIBILI_ID]) {
      const s = normalizeSettings({...saved,providers:[{...custom,id}],pageEngine:'provider:'+id});
      expect(s.providers.filter(p=>p.id===id)).toHaveLength(1);
      expect(resolveEngine(s,s.pageEngine).targets[0]?.provider.baseUrl).toBe(custom.baseUrl);
      expect(s.alwaysSites).toEqual(saved.alwaysSites);
      expect(s.pools).toEqual([]);
    }
  });

  it('only accepts supported models at the fixed endpoint, even from an edited backup', () => {
    const injected = { id:BILIBILI_ID,kind:'bilibili',enabled:true,baseUrl:'https://elsewhere.invalid',headers:'X-Fixture: fake',
      apiKeys:['synthetic'],body:'{"model":"wrong"}',models:[createModel('wrong')],defaultModel:'wrong',maxItems:0,concurrency:0 };
    const s = normalizeSettings({version:3,providers:[injected,{...injected,id:'clone'}]});
    const restored = withSecrets(s,new Map([[BILIBILI_ID,{id:BILIBILI_ID,apiKeys:['synthetic'],headers:'X-Fixture: fake'}]]));
    for (const value of [s,restored]) {
      expect(value.providers.filter(p=>p.kind==='bilibili')).toHaveLength(1);
      const t = resolveEngine(value,BILIBILI_ENGINE).targets[0]!;
      expect(t.provider).toMatchObject({baseUrl:'https://index-translate.bilibili.com/v1',apiKeys:[],headers:'',body:''});
      expect(t.provider.maxItems).toBeGreaterThan(0);
      expect(t.provider.concurrency).toBeGreaterThan(0);
      expect(() => resolveEngine(value,'model:'+BILIBILI_ID+'/unknown')).toThrow();
      expect(() => resolveEngine(value,'model:clone/'+BILIBILI_MODELS[0])).toThrow();
    }
    const disabled=normalizeSettings({version:3,providers:[{...injected,enabled:false}]});
    expect(()=>resolveEngine(disabled,BILIBILI_ENGINE)).toThrow();
  });
});
