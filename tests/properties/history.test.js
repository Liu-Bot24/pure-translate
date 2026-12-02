// The commit in each test name is the repair it guards. The same file runs against Git snapshots.
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import * as settings from '../../src/lib/settings';
import * as rules from '../../src/lib/rules';
import * as router from '../../src/lib/router';
import { parseLlmReply } from '../../src/lib/providers/llm';

const { DEFAULT_SETTINGS: defaults, normalizeSettings, createProvider, createModel } = settings;
const words = ['snow', '引号 " 与空格', '[]', 'русский', 'a\nb', '🧩', '\\'];
const sample = (patch) => normalizeSettings({ ...defaults, ...patch });
const model = (id, enabled = true) => ({ ...createProvider({ name: id, kind: 'openai', baseUrl: 'https://example.invalid' }),
  id, models: [{ ...createModel('m'), enabled }], defaultModel: 'm' });
const rule = (matches, action = 'always') => ({ id: 'r', name: 'r', enabled: true, matches, action, overrides: {}, include: '', exclude: '', css: '' });
afterEach(() => vi.unstubAllGlobals());

it('1292939 rejects arbitrary nonempty prose for one requested item', () => {
  for (const word of words) for (const prefix of ['Sorry, ', 'The answer might be ', 'Explanation: ']) {
    expect(parseLlmReply(prefix + word, 1)).toBeNull();
    expect(parseLlmReply(JSON.stringify([word]), 1)).toEqual([word]);
  }
});

it('69945da rejects a single-item array quoted inside an explanation', () => {
  for (const word of words) for (const tail of [' please.', '!', '']) {
    const answer = JSON.stringify([word]);
    expect(parseLlmReply('For example: ' + answer + tail, 1)).toBeNull();
    expect(parseLlmReply(answer, 1)).toEqual([word]);
  }
});

it('0b88e8d changing smart context keeps every other reading setting', () => {
  for (const enabled of [true, false]) for (const size of [100, 3000, 7000]) for (const engine of ['provider:a', 'pool:x']) {
    const s = sample({ smartContext: { enabled: !enabled, engine, neighbours: 4, maxChars: size } });
    const patch = rules.scopedPatch(s, 'https://a.test/', { smartContext: enabled });
    expect(patch.smartContext).toEqual({ ...s.smartContext, enabled });
  }
});

it('da657dd redacted exports omit every header and leave the original providers intact', () => {
  for (let count = 1; count <= 5; count++) {
    const providers = Array.from({ length: count }, (_, i) => ({ ...model('m' + i), headers: 'X-Example: ' + i, apiKeys: ['fixture-' + i] }));
    const s = sample({ providers });
    for (const p of settings.exportSettings(s, false).providers) expect([p.headers, p.apiKeys]).toEqual(['', []]);
    expect(settings.exportSettings(s, true).providers.slice(-count).map(p => p.headers)).toEqual(providers.map(p => p.headers));
  }
});

it('639230f a mixed round-robin pool never requests a page reading, in any member order', () => {
  for (const members of [['provider:google', 'model:mine/m'], ['model:mine/m', 'provider:google']]) {
    for (const strategy of ['roundRobin', 'failover']) {
      const s = sample({ providers: [model('mine')], pools: [{ id: 'p', name: '', strategy, members }] });
      expect(router.resolveEngine(s, 'pool:p').readsPage).toBe(strategy === 'failover' && members[0].startsWith('model:'));
    }
  }
});

it('d10df6f disabled models cannot be selected by direct refs or pool membership', () => {
  for (const enabled of [false, true]) for (const ref of ['model:mine/m', 'pool:p']) {
    const s = sample({ providers: [model('mine', enabled)], pools: [{ id: 'p', name: '', strategy: 'failover', members: ['model:mine/m'] }] });
    const resolve = () => router.resolveEngine(s, ref);
    if (enabled) expect(resolve().targets[0].modelId).toBe('m');
    else expect(resolve).toThrow();
  }
});

it('a9ef590 switching a pool member to another provider on the same endpoint changes the pool scope', () => {
  for (const suffix of ['one', 'two', 'three']) {
    const a = model('a' + suffix), b = model('b' + suffix);
    const scope = (id) => router.resolveEngine(sample({ providers: [a, b],
      pools: [{ id: 'p', name: '', strategy: 'failover', members: ['model:' + id + '/m'] }] }), 'pool:p').scope;
    expect(scope(a.id)).not.toBe(scope(b.id));
  }
});

it('fe8487c the reading picker offers exactly enabled models and pools with a usable model', () => {
  // Before the repair EngineSelect called engineChoices for this picker.
  const readingChoices = router.promptEngineChoices ?? router.engineChoices;
  for (const enabled of [true, false]) for (const members of [['provider:google'], ['model:mine/m'], ['model:mine/m', 'provider:google']]) {
    const s = sample({ providers: [model('mine', enabled)], pools: [{ id: 'p', name: '', strategy: 'failover', members }] });
    const refs = readingChoices(s).map(x => x.ref);
    expect(refs.includes('provider:google')).toBe(false);
    expect(refs.includes('model:mine/m')).toBe(enabled);
    expect(refs.includes('pool:p')).toBe(enabled && members.includes('model:mine/m'));
  }
});

it('312a1c2 changing one host leaves the other hosts covered by its rule alone', () => {
  for (let i = 0; i < 10; i++) {
    const here = 'n' + i + '.example.test', other = 'x' + i + '.other.test';
    const s = sample({ rules: [rule([here, other])] });
    const next = { ...s, ...rules.autoTranslatePatch(s, 'https://' + here, false) };
    expect(rules.startsByItself(rules.resolveSettings(next, 'https://' + other + '/news'), 'fr')).toBe(true);
    expect(rules.startsByItself(rules.resolveSettings(next, 'https://' + here), 'fr')).toBe(false);
  }
});

it('f4a4945 a host switch covers both schemes and all paths without starting subdomains', () => {
  for (const path of ['/one', '/two/x', '/']) for (const scheme of ['http', 'https']) {
    const s = sample({ autoLangs: [], alwaysSites: [], neverSites: [], rules: [] });
    const next = { ...s, ...rules.autoTranslatePatch(s, 'https://www.demo.test/entry', true) };
    expect(rules.startsByItself(rules.resolveSettings(next, scheme + '://demo.test' + path), 'fr')).toBe(true);
    expect(rules.startsByItself(rules.resolveSettings(next, scheme + '://news.demo.test' + path), 'fr')).toBe(false);
  }
});

it('ce89d48 dashboard quantities stay out of requests but quantities in prose still translate', async () => {
  const { isTranslatableText } = await import('../../src/lib/text-filter');
  for (const amount of [0, 1.5, 22, 1000]) for (const unit of ['MiB', 'GHz', 'Mbps', 'fps', 'kHz']) {
    expect(isTranslatableText(amount + ' ' + unit)).toBe(false);
    expect(isTranslatableText('Download at ' + amount + ' ' + unit)).toBe(true);
  }
});

it('0be1327 keeps supported uppercase entities, extended units and script variants distinct', async () => {
  const { decodeEntities } = await import('../../src/lib/providers/entities');
  const { isTranslatableText, scriptVerdict } = await import('../../src/lib/text-filter');
  for (const word of words) for (const [entity, char] of [['AMP','&'], ['GT','>'], ['LT','<'], ['QUOT','"']]) {
    expect(decodeEntities(word + '&' + entity + ';')).toBe(word + char);
  }
  for (const n of [1, 2, 900]) for (const unit of ['km', 'kg', 'mm', 'mL']) expect(isTranslatableText(n + ' ' + unit)).toBe(false);
  for (const copies of [1, 2, 3]) {
    expect(scriptVerdict('这个软件可以翻译网页'.repeat(copies), 'zh-TW')).toBe('foreign');
    expect(scriptVerdict('این صفحه را به زبان دیگری ترجمه کنید'.repeat(copies), 'ar')).toBe('foreign');
  }
});

it('3c4fbe1 the first offered non-English language is used for an English selection', async () => {
  const { alternateLanguage } = await import('../../src/lib/text-parts');
  for (const code of ['de', 'es', 'it', 'ja', 'ko']) for (const prefix of [[], ['en-US'], ['nl', 'en-GB']]) {
    expect(alternateLanguage('en', [...prefix, code, 'zh-CN'])).toBe(code);
  }
});

it('b0ceddf imported size equals the options clamp over and around the full interval', () => {
  for (let n = -400; n <= 500; n++) expect(sample({ fontScale: n }).fontScale).toBe(Math.min(160, Math.max(60, n)));
  for (const n of [null, '80', NaN, Infinity]) expect(sample({ fontScale: n }).fontScale).toBe(defaults.fontScale);
});

it('2466148 every subset of optional rule fields yields the same usable defaults', () => {
  const fields = { enabled: true, name: '', hideFloating: false, include: '', exclude: '', css: '', action: 'inherit', overrides: {} };
  const entries = Object.entries(fields);
  for (let mask = 0; mask < 2 ** entries.length; mask++) {
    const part = Object.fromEntries(entries.filter((_, i) => mask & (1 << i)));
    const stored = { id: 'r', matches: ['test.example'], ...part };
    const s = sample({ rules: [stored] });
    expect(s.rules[0]).toMatchObject(fields);
    expect(rules.resolveSettings(s, 'https://test.example').rule.id).toBe('r');
  }
});

it('2d64351 an empty unidentified Google row at any response position invalidates the batch', async () => {
  const { translateGoogle } = await import('../../src/lib/providers/google');
  const { getLanguage } = await import('../../src/lib/languages');
  const call = { provider: defaults.providers[0], model: null, modelId: '', apiKey: '' };
  for (const blank of ['', ' ', '\t']) for (let i = 0; i < 3; i++) {
    vi.stubGlobal('fetch', async () => Response.json(words.slice(0,3).map((word,j) => j === i ? [blank] : [word,'en'])));
    await expect(translateGoogle(call, { texts: ['one','two','three'], target: getLanguage('en'), prompt: {} })).rejects.toThrow();
  }
});

it('a892e93 bounded caches still prune when every worker only writes one entry', async () => {
  const { PersistentCache } = await import('../../src/lib/persistent-cache');
  for (const limit of [2, 3, 5]) {
    const worker = () => new PersistentCache(limit, limit - 1, 500);
    await worker().clear();
    for (let i = 0; i <= limit; i++) await worker().putMany([['e' + i, 'word']]);
    expect((await worker().stats()).translations).toBe(limit - 1);
  }
});

it('f7453d3 mixed Chinese/Latin technical text remains eligible for language detection', async () => {
  const { scriptVerdict } = await import('../../src/lib/text-filter');
  for (const name of ['TypeScript', 'JavaScript', 'PowerShell']) for (const term of ['content', 'service']) {
    expect(scriptVerdict('使用 ' + name + ' 和 React 开发 Chrome extension 的 ' + term + ' script', 'zh-CN')).toBe('unknown');
  }
});

function memoryStore() {
  const rows = new Map(), contexts = new Map();
  return {
    getMany: async keys => keys.map(k => rows.get(k)),
    putMany: async entries => { entries.forEach(([k,v]) => rows.set(k,v)); },
    getContext: async k => contexts.get(k),
    putContext: async (k,v) => { contexts.set(k,v); },
  };
}
const effective = () => rules.resolveSettings(sample({ providers: [model('p')], pageEngine: 'model:p/m' }), 'https://a.test/');
const pageSample = (i) => ({ url: 'https://a.test/p' + i, title: 'Page', description: '', text: ('Article number ' + i + ' and its subject ').repeat(50) });

it('625148a a title counter and ordinary anchor leave a page reading reusable', async () => {
  const { ContextService } = await import('../../src/lib/context-service');
  for (const i of [1, 7, 24, 99]) {
    const read = vi.fn(async () => '{"summary":"notes","domain":"science","terms":[]}');
    const service = new ContextService(memoryStore(), read);
    const page = pageSample(i);
    const original = await service.prepare(page, effective());
    for (const title of ['(1) Inbox', 'Mail (3)', 'News 14:30']) {
      const same = await service.prepare({ ...page, title, url: page.url + '#top', text: i + ':30 ' + page.text }, effective());
      expect(same.key).toBe(original.key);
    }
    expect(read).toHaveBeenCalledTimes(1);
  }
});

it('f3cb3ef a late cache miss cannot buy a second reading already finished by another caller', async () => {
  const { ContextService } = await import('../../src/lib/context-service');
  for (const waiters of [1, 2, 5]) {
    const store = memoryStore(), original = store.getContext;
    let waiting = 0, release;
    const held = new Promise(r => { release = r; });
    store.getContext = async k => { const v = await original(k); if (++waiting <= waiters) await held; return v; };
    const read = vi.fn(async () => '{"summary":"notes","domain":"","terms":[]}');
    const s = new ContextService(store, read);
    const slow = Array.from({ length: waiters }, () => s.prepare(pageSample(7), effective()));
    const fast = await s.prepare(pageSample(7), effective());
    release();
    for (const outcome of await Promise.all(slow)) expect(outcome.key).toBe(fast.key);
    expect(read).toHaveBeenCalledTimes(1);
  }
});

it('a0a4d32 a remembered format failure is rendered in the current interface language', async () => {
  const { ContextService } = await import('../../src/lib/context-service');
  const { setUiLanguage } = await import('../../src/lib/i18n');
  for (const [from, to] of [['en','zh'], ['zh','en']]) {
    const s = new ContextService(memoryStore(), async () => 'invalid');
    setUiLanguage(from);
    const a = await s.prepare(pageSample(9), effective());
    setUiLanguage(to);
    const b = await s.prepare(pageSample(9), effective());
    expect(a.status).toBe('failed');
    expect(b.status).toBe('failed');
    expect(b.error).not.toBe(a.error);
  }
});

it('49c65e5 changing property insertion order alone cannot change the translation settings fingerprint', () => {
  // The old page translationKey used JSON.stringify directly.
  const fingerprint = settings.canonicalJson ?? JSON.stringify;
  for (const value of words) for (const order of [['a','b','c'], ['c','b','a'], ['b','c','a']]) {
    const record = Object.fromEntries(order.map(k => [k,k+value]));
    expect(fingerprint([record])).toBe(fingerprint([{a:'a'+value,b:'b'+value,c:'c'+value}]));
    expect(fingerprint([record, value])).not.toBe(fingerprint([value, record]));
  }
});

it('6b33a30 an editing key is left to the field on each supported modifier combination', async () => {
  const { shortcutProblem } = await import('../../src/lib/shortcut');
  for (const modifier of ['Ctrl', 'Meta', 'Ctrl+Shift', 'Shift+Meta']) for (const letter of ['B','I','U']) {
    expect(shortcutProblem(modifier + '+Key' + letter)).toBe('editing');
    expect(shortcutProblem(modifier + '+KeyQ', letter.toLowerCase())).toBe('editing');
  }
  for (const letter of ['F','H','K','N','P']) expect(shortcutProblem('Ctrl+Key' + letter,'',true)).toBe('editing');
});

it('4a92a71 fresh settings leave input translation off unless an explicit language was saved', () => {
  for (const theme of ['dark','light','auto']) for (const targetLang of ['zh-CN','en','de']) {
    expect(normalizeSettings({ version: 3, theme, targetLang }).inputLang).toBe('');
    expect(normalizeSettings({ version: 3, theme, inputLang: targetLang }).inputLang).toBe(targetLang);
  }
});

it('08e4793 cancelling queued work leaves every surviving task in order', async () => {
  const { RateLimiter } = await import('../../src/lib/rate-limit');
  for (const cancelled of [[0], [1,3], [0,2,4]]) {
    const limiter = new RateLimiter(1,0), ran = [];
    let release, ready;
    const started = new Promise(r => { ready = r; });
    const blocked = limiter.run(async () => { ready(); await new Promise(r => { release = r; }); });
    await started;
    const controls = Array.from({length: 5}, () => new AbortController());
    const work = controls.map((ctl,i) => limiter.run(async () => { ran.push(i); }, ctl.signal).catch(() => {}));
    cancelled.forEach(i => controls[i].abort());
    release();
    await Promise.all([blocked, ...work]);
    expect(ran).toEqual([0,1,2,3,4].filter(i => !cancelled.includes(i)));
  }
});

it('af96899 overlapping batches acquire each text once while preserving order and multiplicity', async () => {
  const { TranslationService } = await import('../../src/lib/translation-service');
  for (const parallel of [2,3,6]) {
    const svc = new TranslationService(memoryStore());
    const sent = [];
    vi.stubGlobal('fetch', async (_url,init) => {
      const input = JSON.parse(JSON.parse(init.body).messages[1].content);
      sent.push(...input);
      await new Promise(r => setTimeout(r,0));
      return Response.json({choices:[{message:{ content:JSON.stringify(input.map(t => 'T'+t)) }}]});
    });
    const calls = Array.from({length:parallel},(_,i) => ['shared','unique'+i,'shared']);
    const answers = await Promise.all(calls.map(texts => svc.translate(texts,effective(),{scene:'page'})));
    expect(answers).toEqual(calls.map(xs => xs.map(x => 'T'+x)));
    expect(sent.filter(x => x === 'shared')).toHaveLength(1);
  }
});

it('035382a a newly opened worker sees failed page readings before their expiry', async () => {
  const { ContextService } = await import('../../src/lib/context-service');
  for (const n of [1,3,7]) {
    const saved = new Map(), pending = [];
    const store = {getContext:async k=>saved.get(k),putContext:async(k,v)=>{
      await new Promise(resolve=>setTimeout(resolve,0)); saved.set(k,v);
    }};
    const read = vi.fn(async () => 'bad format');
    for (let i=0;i<n+1;i++) {
      const fresh=new ContextService(store,read,()=>1000);
      pending.push(await fresh.prepare(pageSample(n),effective()));
    }
    expect(pending.every(r=>r.status==='failed')).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  }
});

it('5845af8 a new page summary alone does not cause translation of cached text to be billed again', async () => {
  const { TranslationService } = await import('../../src/lib/translation-service');
  for (const word of ['Harbour','Bridge','Telescope']) {
    const svc = new TranslationService(memoryStore()), calls=[];
    vi.stubGlobal('fetch', async (_url,init) => {
      const m=JSON.parse(init.body).messages, reading=m[0].content.includes('prepare briefs');
      if (!reading) calls.push(...JSON.parse(m[1].content));
      return Response.json({choices:[{message:{content: reading?'{"summary":"Outline","domain":"","terms":[]}':JSON.stringify(['T'+word])}}]});
    });
    const s=effective(), opts={scene:'page'};
    await svc.translate([word],s,opts);
    const ctx=await svc.prepareContext(pageSample(3),s);
    expect(ctx.status).toBe('ready');
    expect(await svc.translate([word],s,{...opts,contextKey:ctx.key})).toEqual(['T'+word]);
    expect(calls).toEqual([word]);
  }
});

for (const [fix, gap] of [['6555c64',''], ['bd570d2','  ']]) {
  it(fix+' a term split by formatting is present in the actual outgoing translation prompt', async () => {
    const { TranslationService } = await import('../../src/lib/translation-service');
    for (const city of ['New York', 'West Lake', 'Blue River']) {
      const [first,last]=city.split(' '), svc=new TranslationService(memoryStore());
      let prompt='';
      vi.stubGlobal('fetch', async (_url,init) => {
        const m=JSON.parse(init.body).messages, reading=m[0].content.includes('prepare briefs');
        if (!reading) prompt=m[0].content;
        const content=reading?JSON.stringify({summary:'Outline',domain:'',terms:[{source:city,target:'translated'}]}):'["word"]';
        return Response.json({choices:[{message:{content}}]});
      });
      const s=effective(), ctx=await svc.prepareContext(pageSample(5),s);
      await svc.translate([first+' <g1>'+gap+last+'</g1>'],s,{scene:'page',contextKey:ctx.key});
      expect(prompt).toContain(city+' → translated');
    }
  });
}


it('e1f805b English totals use the next unit before they could round to 1000M', async () => {
  const {setUiLanguage}=await import('../../src/lib/i18n');
  const {compact}=await import('../../src/lib/usage-report');
  setUiLanguage('en');
  for(let n=999500000;n<1000000000;n+=3929) expect(compact(n)).toBe('1B');
});

it('33b52a0 redundant auth prefixes are removed from error text along with their synthetic value', async () => {
  const {requestJson}=await import('../../src/lib/providers/types');
  for (const id of ['record-alpha','record-beta','long-example:fx']) {
    vi.stubGlobal('fetch',async()=>new Response('fixture label: '+id,{status:401}));
    const err=await requestJson('https://fixture.invalid',{headers:{Authorization:'DeepL-Auth-Key '+id}},'fixture',20).catch(e=>e);
    expect(err.message).toContain('401');
    expect(err.message).not.toContain(id);
  }
});

it('58380e1 provider error messages keep transport status without echoing synthetic header values', async () => {
  const {requestJson}=await import('../../src/lib/providers/types');
  for(const prefix of ['Bearer','Basic','Token']) for(const value of ['revision-one','revision-two']){
    vi.stubGlobal('fetch',async()=>new Response('fixture label: '+value,{status:401}));
    const err=await requestJson('https://fixture.invalid',{headers:{Authorization:prefix+' '+value}},'fixture',20).catch(e=>e);
    expect(err.message).toContain('401');
    expect(err.message).not.toContain(value);
  }
});
