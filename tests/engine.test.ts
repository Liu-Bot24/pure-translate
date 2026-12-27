import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextService, pageAddress, parseNotes } from '../src/lib/context-service';
import { getLanguage } from '../src/lib/languages';
import { PersistentCache } from '../src/lib/persistent-cache';
import { buildSystemPrompt, termsIn, type PromptInput } from '../src/lib/prompts';
import { translateWithChat, type ChatFunction } from '../src/lib/providers/llm';
import { isChatModel } from '../src/lib/providers/registry';
import { CancelledError, redact, type ProviderCall } from '../src/lib/providers/types';
import { RateLimiter } from '../src/lib/rate-limit';
import { autoTranslatePatch, dropEngines, resolveSettings, scopedPatch, startsByItself, urlMatches } from '../src/lib/rules';
import { engineChoices, HealthTracker, imageEngineChoices, imageTranslationOn, modelRef, resolveEngine, retryChoices } from '../src/lib/router';
import {
  BILIBILI_ID,
  BILIBILI_MODELS,
  createModel,
  createProvider,
  DEFAULT_SETTINGS,
  exportSettings,
  FREE_POOL_ENGINE,
  isOlderVersion,
  normalizeSettings,
  parseHeaders,
  parseJsonObject,
  type ProviderConfig,
  type Settings,
  type SiteRule,
} from '../src/lib/settings';
import { TranslationService } from '../src/lib/translation-service';

const URL_A = 'https://a.test/page';

function llm(id: string, patch: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    ...createProvider({ name: id, kind: 'openai', baseUrl: '' }),
    id,
    name: id,
    baseUrl: `https://${id}.test/v1`,
    apiKeys: ['key'],
    models: [createModel('m1'), createModel('m2')],
    defaultModel: 'm1',
    ...patch,
  };
}

function withProviders(providers: ProviderConfig[], patch: Partial<Settings> = {}): Settings {
  return normalizeSettings({ ...DEFAULT_SETTINGS, providers: [...DEFAULT_SETTINGS.providers, ...providers], ...patch });
}

function reply(items: string[]): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(items) } }] }), { status: 200 });
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: { model: string; messages: { content: string }[]; temperature?: number; enable_thinking?: boolean };
}

function stubFetch(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const call = { url, headers: init.headers as Record<string, string>, body: init.body instanceof URLSearchParams ? init.body : JSON.parse(init.body as string) };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal('fetch', fetch);
  return calls;
}

afterEach(async () => {
  await new PersistentCache().clear();
  vi.unstubAllGlobals();
});

describe('settings migration', () => {
  it('moves the old model slot into the provider list without losing the key', () => {
    const settings = normalizeSettings({
      provider: 'llm',
      targetLang: 'ja',
      alwaysSites: ['x.com'],
      llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-old', model: 'deepseek-chat', extraPrompt: 'keep LLM in English', concurrency: 5 },
    });
    const provider = settings.providers.find((item) => item.id === 'llm')!;
    expect(provider).toMatchObject({ name: 'api.deepseek.com', baseUrl: 'https://api.deepseek.com/v1', apiKeys: ['sk-old'], defaultModel: 'deepseek-chat', concurrency: 5 });
    expect(settings.pageEngine).toBe('provider:llm');
    expect(settings.extraPrompt).toBe('keep LLM in English');
    expect(settings.targetLang).toBe('ja');
    expect(settings.alwaysSites).toEqual(['x.com']);
    expect(settings.version).toBe(3);
  });

  it('keeps a Google user on Google and adds no empty model provider', () => {
    const settings = normalizeSettings({ provider: 'google', llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'x' } });
    expect(settings.pageEngine).toBe('provider:google');
    expect(settings.providers.map((item) => item.id)).toEqual(['google', 'microsoft', BILIBILI_ID]);
  });

  it('leaves current settings alone and always keeps the free translators', () => {
    const settings = normalizeSettings({ version: 2, providers: [llm('a')], pageEngine: 'provider:a' });
    expect(settings.providers.map((item) => item.id)).toEqual(['google', 'microsoft', BILIBILI_ID, 'a']);
    expect(settings.pageEngine).toBe('provider:a');
  });

  it('drops keys and request headers from a backup unless asked to keep them', () => {
    const settings = withProviders([llm('a', { headers: 'Authorization: Bearer token' })]);
    expect(exportSettings(settings, false).providers.find((p) => p.id === 'a')).toMatchObject({ apiKeys: [], headers: '' });
    expect(exportSettings(settings, true).providers.find((p) => p.id === 'a')).toMatchObject({ apiKeys: ['key'], headers: 'Authorization: Bearer token' });
  });

  it('compares version numbers part by part', () => {
    expect(isOlderVersion('0.3.0', '0.3.1')).toBe(true);
    expect(isOlderVersion('0.3.1', '0.3.1')).toBe(false);
    expect(isOlderVersion('0.10.0', '0.3.1')).toBe(false);
    expect(isOlderVersion('0.3', '0.3.1')).toBe(true);
  });

  it('parses headers and JSON', () => {
    expect(parseHeaders('X-A: 1\nnot a header\nX-B: a:b')).toEqual({ 'X-A': '1', 'X-B': 'a:b' });
    expect(parseJsonObject('')).toEqual({});
    expect(parseJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonObject('[1]')).toBeNull();
    expect(parseJsonObject('{bad')).toBeNull();
  });
});

describe('site rules', () => {
  const rule = (patch: Partial<SiteRule>): SiteRule => ({
    id: 'r', name: 'r', enabled: true, matches: ['docs.example.com'], action: 'inherit', overrides: {}, include: '', exclude: '', css: '', hideFloating: false, ...patch,
  });

  it('matches domains, subdomains, paths and wildcards', () => {
    expect(urlMatches('https://www.example.com/a', 'example.com')).toBe(true);
    expect(urlMatches('https://a.b.example.com/', '*.example.com')).toBe(true);
    expect(urlMatches('https://notexample.com/', 'example.com')).toBe(false);
    expect(urlMatches('https://example.com/docs/intro', 'example.com/docs/*')).toBe(true);
    expect(urlMatches('https://example.com/blog', 'example.com/docs/*')).toBe(false);
    expect(urlMatches('https://example.com/docs/x', 'https://example.com/docs/*')).toBe(true);
    expect(urlMatches('http://example.com/docs/x', 'https://example.com/docs/*')).toBe(false);
    expect(urlMatches('http://localhost:3000/docs/x', 'localhost:3000')).toBe(true);
    expect(urlMatches('http://localhost:3001/docs/x', 'localhost:3000')).toBe(false);
    expect(urlMatches('https://example.com/docs?q=cat', 'example.com:443/docs?q=cat')).toBe(true);
    expect(urlMatches('https://example.com/docs?q=dog', 'example.com/docs?q=cat')).toBe(false);
    expect(urlMatches('https://example.com:444/docs?q=cat', 'example.com:443/docs?q=cat')).toBe(false);
    expect(urlMatches('https://www.example.com/docs?q=cat#top', 'example.com/docs?q=*')).toBe(true);
    expect(urlMatches('https://evil-example.com:80/', 'example.com:80')).toBe(false);
    expect(urlMatches('https://example.com:4012/search?project=private', 'example.com/search')).toBe(true);
    expect(urlMatches('https://example.com/?utm=1#/inbox?tab=1', 'example.com/#/inbox?tab=1')).toBe(true);
    expect(urlMatches('https://example.com/?utm=1#/inbox?tab=1', 'example.com/?utm=2#/inbox?tab=1')).toBe(false);
    expect(urlMatches('https://example.com/?utm=1#/inbox?tab=1', 'https://example.com/#/inbox?tab=1')).toBe(true);
    expect(urlMatches('http://localhost:3000/docs?q=a', 'http://localhost:3000/docs')).toBe(true);
    expect(urlMatches('http://localhost:3001/docs?q=a', 'http://localhost:3000/docs')).toBe(false);
    expect(urlMatches('https://example.com/docs?a=X#top', 'https://example.com/docs?a=x')).toBe(true);
  });

  it('applies an explicit HTTP(S) default port after browser URL normalization', () => {
    for (const [protocol, port] of [['https', '443'], ['http', '80']]) {
      const host = `${protocol}://scope.example`;
      const rule = `${host}:${port}/inbox`;
      expect(urlMatches(host + '/inbox?tab=1#private', rule)).toBe(true);
      expect(urlMatches(host + '/inbox?tab=1#private', rule + '#private')).toBe(true);
      expect(urlMatches(host + '/inbox?tab=1#private', rule + '?tab=*')).toBe(true);
      expect(urlMatches(host + '/inbox?tab=2', rule + '?tab=1')).toBe(false);
      expect(urlMatches(host + '/inbox', `${protocol}://*.example:${port}/*`)).toBe(true);
      expect(urlMatches(host + ':444/inbox', rule)).toBe(false);
      expect(urlMatches(host + '.other/inbox', rule)).toBe(false);
      expect(urlMatches(host + '/other', rule)).toBe(false);
    }
    expect(urlMatches('http://scope.example/inbox', 'https://scope.example:443/inbox')).toBe(false);
    expect(urlMatches('https://scope.example/inbox', 'https://scope.example:80/inbox')).toBe(false);
    expect(urlMatches('https://scope.example:445/inbox', 'https://scope.example:444/inbox')).toBe(false);
  });

  it('applies the first enabled match and only what it sets', () => {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      rules: [
        rule({ id: 'off', enabled: false, overrides: { targetLang: 'ko' } }),
        rule({ id: 'on', overrides: { targetLang: 'ja', displayMode: 'translationOnly', promptId: '', smartContext: false }, action: 'always', exclude: '.ad', css: 'a{}' }),
      ],
    });
    const effective = resolveSettings(settings, 'https://docs.example.com/x');
    expect(effective.rule?.id).toBe('on');
    expect(effective).toMatchObject({ targetLang: 'ja', displayMode: 'translationOnly', promptId: 'standard', autoAction: 'always', exclude: '.ad', extraCss: 'a{}' });
    expect(effective.smartContext.enabled).toBe(false);
    expect(resolveSettings(settings, 'https://other.test/').targetLang).toBe('zh-CN');
  });

  it('lets never beat always and a rule beat both lists', () => {
    const lists = normalizeSettings({ ...DEFAULT_SETTINGS, alwaysSites: ['a.test'], neverSites: ['a.test'] });
    expect(resolveSettings(lists, URL_A).autoAction).toBe('never');
    const ruled = { ...lists, rules: [rule({ matches: ['a.test'], action: 'always' as const })] };
    expect(resolveSettings(ruled, URL_A).autoAction).toBe('always');
    expect(resolveSettings(DEFAULT_SETTINGS, URL_A).autoAction).toBe('language');
  });

  it('sends a quick change to the rule only if the rule decides that value', () => {
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, rules: [rule({ overrides: { displayMode: 'translationOnly' } })] });
    const url = 'https://docs.example.com/';
    const patch = scopedPatch(settings, url, { displayMode: 'bilingual', targetLang: 'fr' });
    expect(patch.targetLang).toBe('fr');
    expect(patch.displayMode).toBeUndefined();
    expect(patch.rules?.[0]?.overrides.displayMode).toBe('bilingual');
    expect(scopedPatch(settings, URL_A, { displayMode: 'bilingual' })).toEqual({ displayMode: 'bilingual' });
  });

  it('switches smart context from a quick change and keeps its other options', () => {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      smartContext: { enabled: true, engine: 'model:a/fast', maxChars: 1500, neighbours: 5 },
      rules: [rule({ overrides: { displayMode: 'translationOnly' } })],
    });
    const apply = (from: typeof settings, url: string, enabled: boolean) =>
      normalizeSettings({ ...from, ...scopedPatch(from, url, { smartContext: enabled }) });

    const off = apply(settings, URL_A, false);
    expect(off.smartContext).toEqual({ ...settings.smartContext, enabled: false });
    expect(apply(off, URL_A, true).smartContext).toEqual(settings.smartContext);

    // A rule that says nothing about it leaves the choice global.
    const ruledUrl = 'https://docs.example.com/';
    const global = apply(settings, ruledUrl, false);
    expect(global.smartContext.enabled).toBe(false);
    expect(global.rules[0]?.overrides.smartContext).toBeUndefined();

    // A rule that decides it keeps deciding it, and the global setting stays as it was.
    const decided = normalizeSettings({ ...settings, rules: [rule({ overrides: { smartContext: true } })] });
    const changed = apply(decided, ruledUrl, false);
    expect(changed.rules[0]?.overrides.smartContext).toBe(false);
    expect(changed.smartContext.enabled).toBe(true);
    expect(resolveSettings(changed, ruledUrl).smartContext.enabled).toBe(false);
  });
});

describe('the switch for translating a site automatically', () => {
  const url = 'https://www.news.example.com/today';
  const starts = (settings: Settings, language = 'en', at = url) => startsByItself(resolveSettings(settings, at), language);
  const flip = (settings: Settings, on: boolean, at = url): Settings => ({ ...settings, ...autoTranslatePatch(settings, at, on) });
  const withLists = (patch: Partial<Settings>): Settings => normalizeSettings({ ...DEFAULT_SETTINGS, ...patch });

  it('is a plain on and off, leaving no list behind where nothing else would start a translation', () => {
    const on = flip(withLists({}), true);
    expect(starts(on)).toBe(true);
    expect(on.alwaysSites).toEqual(['=news.example.com']);
    const off = flip(on, false);
    expect(starts(off)).toBe(false);
    expect(off.alwaysSites).toEqual([]);
    expect(off.neverSites).toEqual([]);
  });

  it('turns a site off that its language would start, and on again', () => {
    const settings = withLists({ autoLangs: ['en'] });
    expect(starts(settings)).toBe(true);
    expect(starts(settings, 'fr')).toBe(false);
    const off = flip(settings, false);
    expect(starts(off)).toBe(false);
    expect(starts(off, 'en', 'https://other.test/')).toBe(true);
    expect(starts(flip(off, true))).toBe(true);
  });

  it('turns one subdomain off without touching the rest of the domain', () => {
    const off = flip(withLists({ alwaysSites: ['example.com'] }), false);
    expect(starts(off)).toBe(false);
    expect(starts(off, 'en', 'https://shop.example.com/')).toBe(true);
    const on = flip(off, true);
    expect(starts(on)).toBe(true);
    expect(on.alwaysSites).toEqual(['example.com']);
  });

  it('turns a site on that was never to be translated', () => {
    expect(starts(flip(withLists({ neverSites: ['example.com'] }), true))).toBe(true);
  });

  it('keeps an explicit off switch for rules with fragment and query delimiters', () => {
    for (const [match,address] of [
      ['news.example.com/today?source=https://example.org','https://news.example.com/today?source=https://example.org'],
      ['https://news.example.com#private','https://news.example.com/#private'],
      ['https://news.example.com?q=1','https://news.example.com/?q=1'],
    ] as const) {
      const rule={ id:'local',name:'local',matches:[match],action:'always',enabled:true,overrides:{},include:'',exclude:'',css:'',hideFloating:false };
      const settings=withLists({rules:[rule] as Settings['rules']});
      expect(starts(settings,'en',address)).toBe(true);
      const off=flip(settings,false,address);
      expect(off.neverSites).toEqual(['=news.example.com']);
      expect(starts(off,'en',address)).toBe(false);
    }
  });

  it('changes the rule where a rule decides', () => {
    const rule = { id: 'r', name: 'r', enabled: true, matches: ['news.example.com'], action: 'always', overrides: {}, include: '', exclude: '', css: '', hideFloating: false };
    const settings = withLists({ rules: [rule] as Settings['rules'] });
    expect(starts(settings)).toBe(true);
    const off = flip(settings, false);
    expect(starts(off)).toBe(false);
    // The rule keeps what it says; the site's own entry decides first, and goes when switched back.
    expect(off.rules).toEqual(settings.rules);
    expect(off.neverSites).toEqual(['=news.example.com']);
    expect(starts(flip(off, true))).toBe(true);
    expect(flip(off, true).neverSites).toEqual([]);
  });

  it('leaves the other sites of a shared rule as they were', () => {
    const rule = { id: 'r', name: 'r', enabled: true, matches: ['news.example.com', 'other.test'], action: 'always', overrides: { displayMode: 'translationOnly' }, include: 'main', exclude: '', css: '', hideFloating: false };
    for (const matches of [rule.matches, ['example.com', 'other.test']]) {
      const off = flip(withLists({ rules: [{ ...rule, matches }] as Settings['rules'] }), false);
      expect(starts(off)).toBe(false);
      expect(starts(off, 'en', 'https://other.test/')).toBe(true);
      if (matches[0] === 'example.com') expect(starts(off, 'en', 'https://shop.example.com/')).toBe(true);
      // What else the rule says still holds here.
      expect(resolveSettings(off, url)).toMatchObject({ displayMode: 'translationOnly', include: 'main' });
      const on = flip(off, true);
      expect(starts(on)).toBe(true);
      expect(on.rules).toHaveLength(off.rules.length);
    }
  });

  it('leaves the rest of a domain never translated', () => {
    const settings = withLists({ neverSites: ['example.com'], autoLangs: ['en'] });
    const on = flip(settings, true);
    expect(starts(on)).toBe(true);
    expect(starts(on, 'en', 'https://shop.example.com/')).toBe(false);
    const off = flip(on, false);
    expect(starts(off)).toBe(false);
    expect(starts(off, 'en', 'https://shop.example.com/')).toBe(false);
  });

  it('turns off every path of the site that a rule of its own starts', () => {
    const base = { enabled: true, action: 'always', overrides: {}, include: '', exclude: '', css: '', hideFloating: false };
    const rules = [{ ...base, id: 'a', name: 'a', matches: ['news.example.com/today'] }, { ...base, id: 'b', name: 'b', matches: ['news.example.com/docs/*'] }];
    const off = flip(withLists({ rules: rules as Settings['rules'] }), false);
    expect(starts(off)).toBe(false);
    expect(starts(off, 'en', 'https://news.example.com/docs/one')).toBe(false);
  });

  it('decides for the host alone, on each of its paths and schemes', () => {
    const base = { enabled: true, action: 'always', overrides: {}, include: '', exclude: '', css: '', hideFloating: false };
    for (const matches of [['news.example.com', 'other.test'], ['https://news.example.com/*']]) {
      const off = flip(withLists({ rules: [{ ...base, id: 'r', name: 'r', matches }] as Settings['rules'] }), false);
      expect(starts(off)).toBe(false);
      expect(starts(off, 'en', 'http://news.example.com/')).toBe(false);
      if (matches.length > 1) expect(starts(off, 'en', 'https://weekly.news.example.com/')).toBe(true);
    }
    const docs = withLists({ rules: [{ ...base, id: 'd', name: 'd', matches: ['news.example.com/docs/*'] }] as Settings['rules'] });
    expect(starts(flip(docs, false, 'https://news.example.com/'), 'en', 'https://news.example.com/docs/one')).toBe(false);
    const on = flip(withLists({}), true);
    expect(starts(on, 'en', 'http://news.example.com/other')).toBe(true);
    expect(starts(on, 'en', 'https://weekly.news.example.com/')).toBe(false);
  });

  it('has nothing to set where there is no site', () => {
    expect(autoTranslatePatch(withLists({}), 'about:blank', true)).toEqual({});
  });
});

describe('prompts', () => {
  const target = getLanguage('zh-CN');
  const input: PromptInput = { instructions: 'Translate into {{targetLanguage}}.' };

  it('fills the language and always carries the output contract', () => {
    const prompt = buildSystemPrompt(input, target, ['Hello']);
    expect(prompt).toContain('Translate into Simplified Chinese.');
    expect(prompt).toContain('JSON array');
    expect(prompt).not.toContain('placeholder tags');
    expect(prompt).not.toContain('Background');
  });

  it('leaves out a title that repeats a text being translated, and keeps one that explains a short label', () => {
    const post = 'I’m guessing some internal  infra system limitations';
    const title = 'Someone on X: “@a @b I’m guessing some internal infra system limitations” / X';
    expect(buildSystemPrompt({ ...input, title }, target, [post])).not.toContain('Page title');
    expect(buildSystemPrompt({ ...input, title }, target, ['Other words', `<g1>${post}</g1>`])).not.toContain('Page title');
    expect(buildSystemPrompt({ ...input, title, summary: 'S' }, target, [post])).toContain('Page summary: S');
    // A title cut short still repeats the start of a long text.
    const long = 'This is not a good recommendation. The plugin is outdated. The author itself calls it deprecated.';
    expect(buildSystemPrompt({ ...input, title: `Olaf on X: “${long.slice(0, 70)}…”` }, target, [long])).not.toContain('Page title');
    expect(buildSystemPrompt({ ...input, title }, target, ['Why is the reset always on the dot?'])).toContain('Page title');
    expect(buildSystemPrompt({ ...input, title: 'Mercury - NASA Science' }, target, ['Mercury'])).toContain('Page title: Mercury - NASA Science');
  });

  it('explains placeholders only when the batch has them', () => {
    expect(buildSystemPrompt(input, target, ['See <g1>this</g1>'])).toContain('placeholder tags');
  });

  it('adds context, terms and neighbouring text, one translation for a word', () => {
    const prompt = buildSystemPrompt(
      {
        ...input,
        title: 'T',
        summary: 'S',
        domain: 'D',
        pageTerms: [{ source: 'agent', target: '智能体' }, { source: 'Agent', target: '代理' }, { source: 'Token', target: '令牌' }],
        before: ['Earlier text'],
      },
      target,
      ['Hi'],
    );
    expect(prompt).toContain('Page summary: S');
    expect(prompt).toContain('agent → 智能体');
    expect(prompt).not.toContain('代理');
    expect(prompt).toContain('Token → 令牌');
    expect(prompt).toContain('Earlier text');
  });

  it('matches whole words for ASCII terms and substrings for others, one term for a word', () => {
    const cat = { source: 'cat', target: '猫' };
    const kitten = { source: '猫', target: 'cat' };
    const terms = [cat, { source: 'Cat', target: '喵' }, kitten];
    expect(termsIn(terms, 'A Cat sat')).toEqual([cat]);
    expect(termsIn(terms, 'concatenate')).toEqual([]);
    expect(termsIn(terms, '小猫咪')).toEqual([kitten]);
  });

  it('reads page notes from a fenced reply and rejects junk', () => {
    expect(parseNotes('```json\n{"summary":"S","domain":"D","terms":[{"source":"a","target":"b"},{"x":1}]}\n```')).toEqual({
      summary: 'S',
      domain: 'D',
      terms: [{ source: 'a', target: 'b' }],
    });
    expect(parseNotes('no json here')).toBeNull();
    expect(parseNotes('{"summary":""}')).toBeNull();
  });
});

describe('a one-off retry of a failed page passage', () => {
  it('offers enabled alternatives with sibling models first and no aliases or pools', () => {
    const settings = withProviders([llm('a'), llm('off', { enabled: false })], { pageEngine: 'provider:a' });
    const choices = retryChoices(settings).map(c => c.ref);
    expect(choices[0]).toBe('model:a/m2');
    expect(choices).not.toContain('model:a/m1');
    expect(choices.some(ref => ref.includes('off/') || ref.startsWith('pool:'))).toBe(false);
    expect(retryChoices({ ...settings, providers: [llm('a', { models: [createModel('m1')] })] })).toEqual([]);
    const index = retryChoices(DEFAULT_SETTINGS).map(c => c.ref);
    expect(index[0]).toBe(modelRef(BILIBILI_ID, 'Index-Translate-9B'));
    expect(index).not.toContain(DEFAULT_SETTINGS.pageEngine);
  });

  it('uses the site rule and target language but shares no cached result or surrounding content', async () => {
    const settings = resolveSettings(withProviders([llm('a')], { pageEngine: 'model:a/m1', targetLang: 'ja',
      rules: [{ id: 'r', name: 'example', enabled: true, matches: ['a.test'], action: 'inherit',
        overrides: { pageEngine: 'model:a/m2' }, include: '', exclude: '', css: '', hideFloating: false }],
    }), URL_A);
    expect(settings.pageEngine).toBe('model:a/m2');
    const service = new TranslationService();
    let count = 0;
    const calls = stubFetch(() => reply(['旅行案内' + (++count)]));
    const ask = (engine?: string) => service.translate(['Travel tips'], settings, {
      scene: 'page', retryEngine: engine, before: ['HiddenNeighbour'], title: 'HiddenTitle', around: 'HiddenParagraph',
    });
    expect(await ask()).toEqual(['旅行案内1']);
    expect(await ask('model:a/m1')).toEqual(['旅行案内2']);
    expect(await ask('model:a/m1')).toEqual(['旅行案内3']);
    expect(await ask()).toEqual(['旅行案内1']);
    expect(calls.map(c => c.body.model)).toEqual(['m2','m1','m1']);
    expect(JSON.stringify(calls[1]!.body.messages)).not.toMatch(/HiddenNeighbour|HiddenTitle|HiddenParagraph/);
    expect(JSON.stringify(calls[1]!.body.messages)).toContain('Japanese');
    expect((await service.lookup(['Travel tips'], { ...settings, pageEngine: 'model:a/m1' }, { scene: 'page' }))).toEqual([null]);
  });

  it('does not fall back silently to another service for an invalid destination', async () => {
    const settings = resolveSettings(withProviders([llm('a')], { pageEngine: 'provider:a' }), URL_A);
    const service = new TranslationService();
    const calls = stubFetch(() => reply(['不应发送']));
    for (const engine of ['', 'model:a/removed', 'model:a/m1', 'provider:a', FREE_POOL_ENGINE]) {
      await expect(service.translate(['Sample'], settings, { scene: 'page', retryEngine: engine })).rejects.toBeInstanceOf(CancelledError);
    }
    await expect(service.translate(['First', 'Second'], settings, {
      scene: 'page', retryEngine: 'model:a/m2',
    })).rejects.toBeInstanceOf(CancelledError);
    await expect(service.translate(['Input'], settings, {
      scene: 'input', retryEngine: 'model:a/m2',
    })).rejects.toBeInstanceOf(CancelledError);
    expect(calls).toHaveLength(0);
  });
});

describe('engine resolution', () => {
  it('resolves a provider, a model and a pool', () => {
    const settings = withProviders([llm('a'), llm('b')], {
      pools: [{ id: 'p', name: 'P', strategy: 'roundRobin', members: [modelRef('a', 'm2'), 'provider:b', 'provider:google'] }],
    });
    expect(resolveEngine(settings, 'provider:a').targets[0]!.modelId).toBe('m1');
    expect(resolveEngine(settings, modelRef('a', 'm2')).targets[0]!.modelId).toBe('m2');
    const pool = resolveEngine(settings, 'pool:p');
    expect(pool.targets.map((t) => `${t.provider.id}:${t.modelId}`)).toEqual(['a:m2', 'b:m1', 'google:']);
    expect(pool).toMatchObject({ strategy: 'roundRobin', usesPrompt: true, maxItems: 30 });
    expect(pool.scope).toMatch(/^pool:p:/);
    expect(resolveEngine(settings, 'provider:google').usesPrompt).toBe(false);
  });

  it('keys a pool by its members, so other models do not answer from the old ones\' cache', () => {
    const pool = (members: string[]) => withProviders([llm('a'), llm('b')], { pools: [{ id: 'p', name: 'P', strategy: 'failover', members }] });
    const before = resolveEngine(pool(['provider:a']), 'pool:p').scope;
    expect(resolveEngine(pool(['provider:a']), 'pool:p').scope).toBe(before);
    expect(resolveEngine(pool(['provider:b']), 'pool:p').scope).not.toBe(before);
    expect(resolveEngine(pool(['provider:a', 'provider:b']), 'pool:p').scope).not.toBe(before);
  });

  it('has a page read only where a model is what a request normally reaches', () => {
    const pool = (strategy: 'failover' | 'roundRobin', members: string[]) =>
      resolveEngine(withProviders([llm('a')], { pools: [{ id: 'p', name: 'P', strategy, members }] }), 'pool:p');
    expect(resolveEngine(withProviders([llm('a')]), 'provider:a').readsPage).toBe(true);
    expect(resolveEngine(withProviders([llm('a')]), 'provider:google').readsPage).toBe(false);
    // A model kept as a fallback behind a plain translator is hardly ever reached.
    expect(pool('failover', ['provider:google', 'provider:a']).readsPage).toBe(false);
    expect(pool('failover', ['provider:a', 'provider:google']).readsPage).toBe(true);
    // Taking turns with a plain translator, half the requests would not use what was read.
    expect(pool('roundRobin', ['provider:google', 'provider:a']).readsPage).toBe(false);
    expect(pool('roundRobin', ['provider:a']).readsPage).toBe(true);
  });

  it('takes a removed engine out of every place that names it', () => {
    const settings = withProviders([llm('a'), llm('b')], {
      pageEngine: modelRef('a', 'm2'),
      selectionEngine: 'provider:a',
      inputEngine: 'provider:b',
      smartContext: { ...DEFAULT_SETTINGS.smartContext, engine: modelRef('a', 'm1') },
      pools: [{ id: 'p', name: 'P', strategy: 'failover', members: ['provider:a', 'provider:b'] }],
      rules: [
        { id: 'r', name: 'R', enabled: true, matches: ['x.com'], action: 'inherit', overrides: { pageEngine: 'provider:a', targetLang: 'ja' }, include: '', exclude: '', css: '', hideFloating: false },
      ],
    });
    const patch = dropEngines(settings, (ref) => ref === 'provider:a' || ref.startsWith('model:a/'));
    expect(patch).toMatchObject({ pageEngine: 'provider:google', selectionEngine: '', inputEngine: 'provider:b' });
    expect(patch.smartContext!.engine).toBe('');
    expect(patch.pools![0]!.members).toEqual(['provider:b']);
    expect(patch.rules![0]!.overrides).toEqual({ targetLang: 'ja' });
  });

  it('keeps model names that contain slashes', () => {
    const settings = withProviders([llm('a', { models: [createModel('deepseek-ai/DeepSeek-V3.2')] })]);
    expect(resolveEngine(settings, modelRef('a', 'deepseek-ai/DeepSeek-V3.2')).targets[0]!.modelId).toBe('deepseek-ai/DeepSeek-V3.2');
  });

  it('refuses disabled providers and empty pools with a readable error', () => {
    const settings = withProviders([llm('a', { enabled: false })], { pools: [{ id: 'p', name: 'P', strategy: 'failover', members: ['provider:a'] }] });
    expect(() => resolveEngine(settings, 'provider:a')).toThrow('不可用');
    expect(() => resolveEngine(settings, 'pool:p')).toThrow('模型池“P”');
  });

  it('lists enabled models and pools, not disabled ones', () => {
    const settings = withProviders([llm('a', { models: [createModel('m1'), createModel('off', { enabled: false })] })], {
      pools: [{ id: 'p', name: 'P', strategy: 'failover', members: [] }],
    });
    expect(engineChoices(settings).map((choice) => choice.ref)).toEqual([
      'provider:google', 'provider:microsoft', ...BILIBILI_MODELS.map(id => modelRef(BILIBILI_ID, id)), 'model:a/m1', 'pool:p',
    ]);
  });

  it('offers image translation only while switched on with a usable model', () => {
    expect(imageTranslationOn(DEFAULT_SETTINGS)).toBe(true);
    expect(imageTranslationOn({ ...DEFAULT_SETTINGS, imageEngine: '' })).toBe(false);
    expect(imageTranslationOn(withProviders([llm('a')], { imageEngine: '' }))).toBe(false);
    const on = withProviders([llm('a')], { imageEngine: 'model:a/m1' });
    expect(imageEngineChoices(on).map((choice) => choice.ref)).not.toContain('provider:google');
    expect(imageTranslationOn(on)).toBe(true);
    expect(imageTranslationOn({ ...on, contextMenu: { ...on.contextMenu, image: false } })).toBe(false);
    expect(imageTranslationOn(withProviders([llm('a', { enabled: false })], { imageEngine: 'model:a/m1' }))).toBe(false);
    expect(imageTranslationOn(withProviders([llm('a')], { imageEngine: 'model:a/gone' }))).toBe(false);
  });

  it('rotates and puts cooling entries last', () => {
    let now = 0;
    const health = new HealthTracker(() => now);
    const order = () => health.order(['a', 'b', 'c'], (x) => x, 'roundRobin', 'k');
    expect(order()).toEqual(['a', 'b', 'c']);
    expect(order()).toEqual(['b', 'c', 'a']);
    health.penalize('c', new Error('boom'));
    expect(order()).toEqual(['a', 'b', 'c']);
    now = 60_000;
    expect(order()).toEqual(['a', 'b', 'c']);
    expect(order()).toEqual(['b', 'c', 'a']);
  });

  it('hides speech and embedding models', () => {
    expect(isChatModel('deepseek-chat')).toBe(true);
    expect(isChatModel('text-embedding-3-small')).toBe(false);
    expect(isChatModel('whisper-1')).toBe(false);
  });
});

describe('free translators', () => {
  it('ask Google without a key, with the text in the body and as it is', async () => {
    const calls = stubFetch(() => new Response(JSON.stringify([['一\n\n二 <g1>链接</g1> <x2/> & <三>', 'en'], ['四', 'fr']]), { status: 200 }));
    const settings = resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: 'provider:google' }, URL_A);
    const texts = ['One\n\ntwo <g1>link</g1> <x2/> & <three>', 'Quatre'];
    expect(await new TranslationService().translate(texts, settings, { scene: 'page' })).toEqual(['一\n\n二 <g1>链接</g1> <x2/> & <三>', '四']);
    const [call] = calls;
    expect([...new URL(call!.url).searchParams].sort()).toEqual([['client', 'gtx'], ['sl', 'auto'], ['tl', settings.targetLang]]);
    expect((call!.body as unknown as URLSearchParams).getAll('q')).toEqual(texts);
    expect(call!.headers).toBeUndefined();
  });

  it('back each other up in the existing free pool', async () => {
    const calls = stubFetch(({ url }) =>
      url.includes('googleapis') ? new Response('gone', { status: 404 }) : new Response(JSON.stringify([{ translations: [{ text: '你好' }] }]), { status: 200 }),
    );
    const settings = resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: FREE_POOL_ENGINE }, URL_A);
    expect(await new TranslationService().translate(['Hello'], settings, { scene: 'page' })).toEqual(['你好']);
    expect(calls.map((call) => new URL(call.url).hostname)).toEqual(['translate.googleapis.com', 'edge.microsoft.com']);
  });

  it('take a reply with no words and no language for a failure, not for a translation', async () => {
    const calls = stubFetch(({ url }) =>
      new Response(JSON.stringify(url.includes('googleapis') ? [['']] : [{ translations: [{ text: '你好' }] }]), { status: 200 }),
    );
    const pool = resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: FREE_POOL_ENGINE }, URL_A);
    expect(await new TranslationService().translate(['Hello'], pool, { scene: 'page' })).toEqual(['你好']);
    expect(calls.map((call) => new URL(call.url).hostname)).toEqual(['translate.googleapis.com', 'edge.microsoft.com']);
    const googleOnly = resolveSettings({ ...DEFAULT_SETTINGS, pageEngine: 'provider:google' }, URL_A);
    await expect(new TranslationService().translate(['Hello'], googleOnly, { scene: 'page' })).rejects.toThrow('返回格式异常');
  });
});

describe('switched-off models', () => {
  it('are not used where they are still chosen', () => {
    const provider = llm('a', { models: [createModel('m1', { enabled: false }), createModel('m2')], defaultModel: 'm1' });
    const settings = withProviders([provider], {
      pageEngine: modelRef('a', 'm1'),
      pools: [{ id: 'p', name: 'P', strategy: 'failover', members: [modelRef('a', 'm1'), modelRef('a', 'm2')] }],
    });
    expect(() => resolveEngine(settings, modelRef('a', 'm1'))).toThrow();
    expect(resolveEngine(settings, 'pool:p').targets.map((target) => target.modelId)).toEqual(['m2']);
    // The provider's own default is switched off: its first enabled model stands in.
    expect(resolveEngine(settings, 'provider:a').targets[0]!.modelId).toBe('m2');
  });
});

describe('translation routing', () => {
  it('falls over to the next pool member and remembers the failure', async () => {
    const calls = stubFetch(({ url }) => (url.includes('a.test') ? new Response('nope', { status: 400 }) : reply(['甲'])));
    const settings = withProviders([llm('a'), llm('b')], {
      pools: [{ id: 'p', name: 'P', strategy: 'failover', members: ['provider:a', 'provider:b'] }],
      pageEngine: 'pool:p',
    });
    const service = new TranslationService();
    const effective = resolveSettings(settings, URL_A);
    expect(await service.translate(['Hello'], effective, { scene: 'page' })).toEqual(['甲']);
    // Refused when streamed, a is asked once more for its answer in one piece before b.
    expect(calls.map((call) => new URL(call.url).host)).toEqual(['a.test', 'a.test', 'b.test']);
    calls.length = 0;
    await service.translate(['Other'], effective, { scene: 'page' });
    expect(calls.map((call) => new URL(call.url).host)).toEqual(['b.test']);
  });

  it('moves to the next key when one is rejected', async () => {
    const calls = stubFetch(({ headers }) =>
      headers.Authorization === 'Bearer bad' ? new Response('denied', { status: 401 }) : reply(['甲']),
    );
    const settings = withProviders([llm('a', { apiKeys: ['bad', 'good'] })], { pageEngine: 'provider:a' });
    expect(await new TranslationService().translate(['Hello'], resolveSettings(settings, URL_A), { scene: 'page' })).toEqual(['甲']);
    expect(calls.map((call) => call.headers.Authorization)).toEqual(['Bearer bad', 'Bearer good']);
  });

  it('shares the load between keys round robin', async () => {
    const calls = stubFetch(() => reply(['甲']));
    const settings = withProviders([llm('a', { apiKeys: ['k1', 'k2'], keyStrategy: 'roundRobin' })], { pageEngine: 'provider:a' });
    const service = new TranslationService();
    const effective = resolveSettings(settings, URL_A);
    await service.translate(['One'], effective, { scene: 'page' });
    await service.translate(['Two'], effective, { scene: 'page' });
    expect(calls.map((call) => call.headers.Authorization)).toEqual(['Bearer k1', 'Bearer k2']);
  });

  it('calls a service without a key when none is set', async () => {
    const calls = stubFetch(() => reply(['甲']));
    const settings = withProviders([llm('a', { apiKeys: [] })], { pageEngine: 'provider:a' });
    await new TranslationService().translate(['Hi'], resolveSettings(settings, URL_A), { scene: 'page' });
    expect(calls[0]!.headers.Authorization).toBeUndefined();
  });

  it('turns the floating ball and selection bar off once for older settings', () => {
    const older = normalizeSettings({ version: 2, floatingButton: true, selectionMode: 'button' });
    expect(older).toMatchObject({ floatingButton: false, selectionMode: 'off' });
    const chosen = normalizeSettings({ version: 3, floatingButton: true, selectionMode: 'button' });
    expect(chosen).toMatchObject({ floatingButton: true, selectionMode: 'button' });
  });

  it('keeps the two hold times within what the options offer', () => {
    expect(normalizeSettings({ version: 3 })).toMatchObject({ selectionHoldMs: 500, paragraphHoldMs: 350 });
    expect(normalizeSettings({ version: 3, selectionHoldMs: 100, paragraphHoldMs: 0 })).toMatchObject({ selectionHoldMs: 500, paragraphHoldMs: 300 });
    expect(normalizeSettings({ version: 3, selectionHoldMs: 99999, paragraphHoldMs: 1200.4 })).toMatchObject({ selectionHoldMs: 3000, paragraphHoldMs: 1200 });
    expect(normalizeSettings({ version: 3, selectionHoldMs: '800', paragraphHoldMs: null })).toMatchObject({ selectionHoldMs: 500, paragraphHoldMs: 350 });
    expect(normalizeSettings({ version: 3, selectionMode: 'hold', selectionHoldMs: 750 })).toMatchObject({ selectionMode: 'hold', selectionHoldMs: 750 });
  });

  it('applies model overrides over provider parameters and merges extra body', async () => {
    const calls = stubFetch(() => reply(['甲']));
    const provider = llm('a', {
      temperature: 0.5,
      body: '{"enable_thinking":false}',
      models: [createModel('m1', { temperature: 0.1 })],
    });
    const settings = withProviders([provider], { pageEngine: 'provider:a' });
    await new TranslationService().translate(['Hi'], resolveSettings(settings, URL_A), { scene: 'page' });
    expect(calls[0]!.body).toMatchObject({ model: 'm1', temperature: 0.1, enable_thinking: false });
  });

  it('uses a different model for each kind of translation', async () => {
    const calls = stubFetch(() => reply(['甲']));
    const settings = withProviders([llm('a')], { pageEngine: modelRef('a', 'm1'), selectionEngine: modelRef('a', 'm2') });
    const service = new TranslationService();
    const effective = resolveSettings(settings, URL_A);
    await service.translate(['One'], effective, { scene: 'page' });
    await service.translate(['Two'], effective, { scene: 'selection' });
    await service.translate(['Three'], effective, { scene: 'input' });
    expect(calls.map((call) => call.body.model)).toEqual(['m1', 'm2', 'm1']);
  });

  it('caches per prompt', async () => {
    const calls = stubFetch(({ body }) => reply((JSON.parse(body.messages[1]!.content) as string[]).map((text) => `译:${text}`)));
    const base = withProviders([llm('a')], { pageEngine: 'provider:a' });
    const service = new TranslationService();
    const options = { scene: 'page' as const };
    await service.translate(['plain text'], resolveSettings(base, URL_A), options);
    await service.translate(['plain text'], resolveSettings(base, URL_A), options);
    expect(calls).toHaveLength(1);
    await service.translate(['plain text'], resolveSettings({ ...base, promptId: 'tech' }, URL_A), options);
    expect(calls).toHaveLength(2);
  });

  it('finds a term across formatting but not across paragraphs, and tells a batch only its own terms', async () => {
    const calls = stubFetch(({ body }) =>
      body.messages[0]!.content.includes('prepare briefs')
        ? new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"讲城市","domain":"","terms":[{"source":"New York","target":"纽约"}]}' } }] }), { status: 200 })
        : reply((JSON.parse(body.messages[1]!.content) as string[]).map((text) => `译:${text}`)),
    );
    // What an earlier version stored as a glossary no longer reaches the model.
    const stored = normalizeSettings({ ...withProviders([llm('a')], { pageEngine: 'provider:a' }), glossaryEnabled: true, glossary: [{ source: 'town', target: '小镇' }] });
    const settings = resolveSettings(stored, URL_A);
    const service = new TranslationService();
    const context = await service.prepareContext({ url: URL_A, title: 'Cities', description: '', text: 'New York '.repeat(80) }, settings);
    const options = { scene: 'page' as const, contextKey: context.key };
    calls.length = 0;
    await service.translate(['New <g1>York</g1> is big'], settings, options);
    expect(calls[0]!.body.messages[0]!.content).toContain('New York → 纽约');
    // The space may sit inside the formatting.
    await service.translate(['Old New <g1> York</g1> town'], settings, options);
    expect(calls[1]!.body.messages[0]!.content).toContain('New York → 纽约');
    expect(calls[1]!.body.messages[0]!.content).not.toContain('小镇');
    calls.length = 0;
    // Two paragraphs that only spell the term when put end to end do not carry it.
    await service.translate(['Something New', 'York was founded later'], settings, options);
    expect(calls[0]!.body.messages[0]!.content).not.toContain('纽约');
  });

  it('does not let a stale stored failure hide a newer one', async () => {
    let now = 1_000_000;
    const read = vi.fn(async () => 'sorry, no json here');
    const effective = resolveSettings(withProviders([llm('a')], { pageEngine: 'provider:a' }), URL_A);
    const sample = { url: URL_A, title: 'T', description: '', text: 'x y z '.repeat(100) };
    const store = new PersistentCache();
    const contexts = new ContextService(store, read, () => now);
    await contexts.prepare(sample, effective);
    now += 11 * 60_000;
    // Two frames ask at once after the cool-down: one reading, and its failure holds for both.
    const [first, second] = await Promise.all([contexts.prepare(sample, effective), contexts.prepare(sample, effective)]);
    expect([first.status, second.status]).toEqual(['failed', 'failed']);
    expect(read).toHaveBeenCalledTimes(2);
    await contexts.prepare(sample, effective);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('does not read a page twice when a lookup returns after the reading has finished', async () => {
    const store = new PersistentCache();
    // The first lookup of the store answers only after the reading started by the second caller is done.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const original = store.getContext.bind(store);
    let lookups = 0;
    store.getContext = async (key: string) => {
      const value = await original(key);
      if (++lookups === 1) await held;
      return value;
    };
    const read = vi.fn(async () => '{"summary":"摘要","domain":"","terms":[]}');
    const effective = resolveSettings(withProviders([llm('a')], { pageEngine: 'provider:a' }), URL_A);
    const sample = { url: URL_A, title: 'T', description: '', text: 'x y z '.repeat(100) };
    const contexts = new ContextService(store, read);
    const slow = contexts.prepare(sample, effective);
    const fast = await contexts.prepare(sample, effective);
    release();
    expect(fast.status).toBe('ready');
    expect(await slow).toMatchObject({ status: 'ready', key: fast.key });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads a page once, reuses the notes and sends them with each batch', async () => {
    const calls = stubFetch(({ body }) =>
      body.messages[0]!.content.includes('prepare briefs')
        ? new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"讲量子计算","domain":"物理","terms":[{"source":"qubit","target":"量子比特"}]}' } }] }), { status: 200 })
        : reply(['甲']),
    );
    const settings = withProviders([llm('a')], { pageEngine: 'provider:a' });
    const effective = resolveSettings(settings, URL_A);
    const service = new TranslationService();
    const sample = { url: URL_A, title: 'Qubits', description: '', text: 'qubit '.repeat(100) };
    const first = await service.prepareContext(sample, effective);
    expect(first).toMatchObject({ status: 'ready', summary: '讲量子计算' });
    expect((await service.prepareContext(sample, effective)).key).toBe(first.key);
    expect(calls).toHaveLength(1);

    await service.translate(['Each qubit flips'], effective, { scene: 'page', contextKey: first.key, title: 'Qubits' });
    const system = calls[1]!.body.messages[0]!.content;
    expect(system).toContain('讲量子计算');
    expect(system).toContain('qubit → 量子比特');
    expect(system).toContain('Page title: Qubits');
  });

  it('spends nothing until a translation really needs a model', async () => {
    const calls = stubFetch(({ body }) =>
      body.messages[0]!.content.includes('prepare briefs')
        ? new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"讲量子计算","domain":"物理","terms":[]}' } }] }), { status: 200 })
        : reply((JSON.parse(body.messages[1]!.content) as string[]).map((text) => `译:${text}`)),
    );
    const effective = resolveSettings(withProviders([llm('a')], { pageEngine: 'provider:a' }), 'https://lazy.test/page');
    const service = new TranslationService();
    const sample = { url: 'https://lazy.test/page', title: 'Lazy', description: '', text: 'entangled '.repeat(60) };

    // Opening a page only asks what is known of it, and asking what the cache holds calls no one.
    expect(await service.prepareContext(sample, effective, false)).toEqual({ status: 'unread' });
    expect(await service.lookup(['Entangled pairs stay linked'], effective, { scene: 'page' })).toEqual([null]);
    expect(calls).toHaveLength(0);

    // A paragraph has to be translated: now the page is read, and then the paragraph is sent.
    const read = await service.prepareContext(sample, effective, true);
    expect(read.status).toBe('ready');
    await service.translate(['Entangled pairs stay linked'], effective, { scene: 'page', contextKey: read.key });
    expect(calls).toHaveLength(2);

    // The next visit finds both without a call.
    expect(await service.prepareContext(sample, effective, false)).toMatchObject({ status: 'ready', key: read.key });
    expect(await service.lookup(['Entangled pairs stay linked'], effective, { scene: 'page', contextKey: read.key })).toEqual(['译:Entangled pairs stay linked']);
    expect(calls).toHaveLength(2);
  });

  it('keeps a translation made before the page was read, unless a page term occurs in it', async () => {
    const calls = stubFetch(({ body }) =>
      body.messages[0]!.content.includes('prepare briefs')
        ? new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"讲量子计算","domain":"物理","terms":[{"source":"qubit","target":"量子比特"}]}' } }] }), { status: 200 })
        : reply((JSON.parse(body.messages[1]!.content) as string[]).map((text) => `译:${text}`)),
    );
    const effective = resolveSettings(withProviders([llm('a')], { pageEngine: 'provider:a' }), URL_A);
    const service = new TranslationService();
    const texts = ['A plain opening paragraph.', 'Each qubit flips'];
    // The first screen went out before the reading came back.
    await service.translate(texts, effective, { scene: 'page' });
    const context = await service.prepareContext({ url: URL_A, title: 'Qubits', description: '', text: 'qubit '.repeat(100) }, effective);
    calls.length = 0;
    // Next visit: the notes are there from the start.
    await service.translate(texts, effective, { scene: 'page', contextKey: context.key });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body.messages[1]!.content)).toEqual(['Each qubit flips']);
    expect(calls[0]!.body.messages[0]!.content).toContain('qubit → 量子比特');

    calls.length = 0;
    await service.translate(['Nothing technical here.'], effective, { scene: 'page', contextKey: context.key });
    expect(calls[0]!.body.messages[0]!.content).toContain('讲量子计算');
    expect(calls[0]!.body.messages[0]!.content).not.toContain('qubit →');
  });

  it('knows a page by its address and what it says, not by its title', async () => {
    const notes = '{"summary":"摘要","domain":"","terms":[]}';
    const read = vi.fn(async () => notes);
    const effective = resolveSettings(withProviders([llm('a')], { pageEngine: 'provider:a' }), URL_A);
    const contexts = new ContextService(new PersistentCache(), read);
    const feed = { url: 'https://x.test/home', title: '(1) Home / X', description: '', text: 'First post of the day. '.repeat(20) };
    const first = await contexts.prepare(feed, effective);
    // An unread counter in the title, a jump to an anchor and a clock in the text are the same page.
    expect((await contexts.prepare({ ...feed, title: '(2) Home / X' }, effective)).key).toBe(first.key);
    expect((await contexts.prepare({ ...feed, url: `${feed.url}#replies` }, effective)).key).toBe(first.key);
    expect((await contexts.prepare({ ...feed, text: `12:05 ${feed.text} 3` }, effective)).key).toBe(first.key);
    expect(read).toHaveBeenCalledTimes(1);
    // The feed moved on: what was read before no longer describes it.
    const later = await contexts.prepare({ ...feed, text: 'Something else entirely now. '.repeat(20) }, effective);
    expect(later.key).not.toBe(first.key);
    expect(read).toHaveBeenCalledTimes(2);
    // A site that routes with the fragment has a page per fragment.
    await contexts.prepare({ ...feed, url: 'https://x.test/#/inbox' }, effective);
    expect(read).toHaveBeenCalledTimes(3);
    expect(pageAddress('https://x.test/a?b=1#top')).toBe('https://x.test/a?b=1');
    expect(pageAddress('https://x.test/#/inbox')).toBe('https://x.test/#/inbox');
  });

  it('never carries notes between different endings or amounts in the same page excerpt', async () => {
    const reader = vi.fn(async () => '{"summary":"One account","domain":"","terms":[]}');
    const settings = resolveSettings(withProviders([llm('a')], { pageEngine: 'provider:a' }), URL_A);
    const contexts = new ContextService(new PersistentCache(), reader);
    const prefix = 'The monthly statement starts on this page. '.repeat(18);
    const prepare = (tail: string) => contexts.prepare({ url: URL_A, title: '', description: '', text: prefix + tail }, settings);
    const first = await prepare('North account 100');
    expect((await prepare('North account 100')).key).toBe(first.key);
    expect((await prepare('South account 100')).key).not.toBe(first.key);
    expect((await prepare('North account 101')).key).not.toBe(first.key);
    expect(reader).toHaveBeenCalledTimes(3);
  });

  it('remembers that a page could not be read, across restarts, and tries again later', async () => {
    let now = 1_000_000;
    const read = vi.fn(async () => 'sorry, no json here');
    const effective = resolveSettings(withProviders([llm('a')], { pageEngine: 'provider:a' }), URL_A);
    const sample = { url: URL_A, title: 'T', description: '', text: 'x y z '.repeat(100) };
    const store = new PersistentCache();
    const contexts = new ContextService(store, read, () => now);
    expect((await contexts.prepare(sample, effective)).status).toBe('failed');
    expect((await contexts.prepare(sample, effective)).status).toBe('failed');
    expect(read).toHaveBeenCalledTimes(1);
    // The service worker was shut down right after answering and came back.
    const revived = new ContextService(store, read, () => now);
    expect(await revived.prepare(sample, effective)).toMatchObject({ status: 'failed', error: '模型没有按要求返回页面摘要' });
    expect(read).toHaveBeenCalledTimes(1);
    now += 11 * 60_000;
    await revived.prepare(sample, effective);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('skips reading the page for machine translators and when the switch is off', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const sample = { url: URL_A, title: 'T', description: '', text: 'x'.repeat(500) };
    const service = new TranslationService();
    expect(await service.prepareContext(sample, resolveSettings(DEFAULT_SETTINGS, URL_A))).toEqual({ status: 'off' });
    const settings = withProviders([llm('a')], { pageEngine: 'provider:a', smartContext: { ...DEFAULT_SETTINGS.smartContext, enabled: false } });
    expect(await service.prepareContext(sample, resolveSettings(settings, URL_A))).toEqual({ status: 'off' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('translates without notes when reading the page fails', async () => {
    stubFetch(() => new Response('{"error":"bad"}', { status: 400 }));
    const settings = withProviders([llm('a')], { pageEngine: 'provider:a' });
    const service = new TranslationService();
    const sample = { url: URL_A, title: 'T', description: '', text: 'x'.repeat(500) };
    expect((await service.prepareContext(sample, resolveSettings(settings, URL_A))).status).toBe('failed');
  });

  it('reports which model answered a test', async () => {
    stubFetch(({ url }) => (url.includes('a.test') ? new Response('x', { status: 400 }) : reply(['你好'])));
    const settings = withProviders([llm('a'), llm('b')], { pools: [{ id: 'p', name: 'P', strategy: 'failover', members: ['provider:a', 'provider:b'] }] });
    const result = await new TranslationService().test('pool:p', resolveSettings(settings, URL_A));
    expect(result).toMatchObject({ text: '你好', servedBy: 'b · m1' });
  });

  it('lists models with the provider key and adds the auth header', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'z' }, { id: 'a' }, { id: 'a' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    expect(await new TranslationService().models(llm('a'))).toEqual(['a', 'z']);
    expect(fetch.mock.calls[0]).toMatchObject(['https://a.test/v1/models', { headers: { Authorization: 'Bearer key' } }]);
  });

  it('speaks the Anthropic protocol', async () => {
    const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
      return new Response(JSON.stringify({ content: [{ type: 'text', text: '["甲"]' }] }), { status: 200 });
    });
    const provider = { ...llm('c', { kind: 'anthropic', baseUrl: 'https://c.test/v1' }) };
    const settings = withProviders([provider], { pageEngine: 'provider:c' });
    expect(await new TranslationService().translate(['Hi'], resolveSettings(settings, URL_A), { scene: 'page' })).toEqual(['甲']);
    expect(calls[0]!.url).toBe('https://c.test/v1/messages');
    expect(calls[0]!.headers).toMatchObject({ 'x-api-key': 'key', 'anthropic-dangerous-direct-browser-access': 'true' });
    expect(calls[0]!.body).toMatchObject({ model: 'm1', max_tokens: 8192 });
    expect(typeof calls[0]!.body.system).toBe('string');
  });
});

describe('rate limiter', () => {
  it('spaces requests to the budget', async () => {
    let now = 0;
    const slept: number[] = [];
    const limiter = new RateLimiter(5, 60, () => now, async (ms) => {
      slept.push(ms);
    });
    await Promise.all([1, 2, 3].map(() => limiter.run(async () => undefined)));
    expect(slept).toEqual([1000, 2000]);
  });

  it('never runs more than the allowed tasks at once', async () => {
    const limiter = new RateLimiter(2, 0);
    let running = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        limiter.run(async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((resolve) => setTimeout(resolve, 2));
          running--;
        }),
      ),
    );
    expect(peak).toBe(2);
  });
});

describe('requests that are no longer wanted', () => {
  it('leaves the line without running once stopped', async () => {
    const limiter = new RateLimiter(1, 0);
    let release = () => undefined as void;
    const first = limiter.run(() => new Promise<void>((resolve) => (release = resolve)));
    const controller = new AbortController();
    const ran = vi.fn(async () => undefined);
    const second = limiter.run(ran, controller.signal);
    controller.abort();
    await expect(second).rejects.toBeInstanceOf(CancelledError);
    release();
    await first;
    expect(ran).not.toHaveBeenCalled();
  });

  it('sends nothing for a request called off before it went out', async () => {
    const calls = stubFetch(() => reply(['甲']));
    const settings = withProviders([llm('a')], { pageEngine: modelRef('a', 'm1') });
    const controller = new AbortController();
    controller.abort();
    await expect(
      new TranslationService().translate(['Hi'], resolveSettings(settings, URL_A), { scene: 'page' }, { signal: controller.signal }),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(calls).toHaveLength(0);
  });

  it('revalidates every attempt and does not bill a revoked retry', async () => {
    const calls = stubFetch(() => new Response('busy', { status: 503 }));
    const settings = withProviders([llm('a')], { pageEngine: modelRef('a', 'm1') });
    const request = vi.fn();
    const validate = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const control = { validate, meter: { request, read: vi.fn(), reused: vi.fn() } };
    await expect(
      new TranslationService().translate(['Daily statement'], resolveSettings(settings, URL_A), { scene: 'page' }, control),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(validate).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
  });

  it('retries a failed request by itself, not the whole batch', async () => {
    let failedOnce = false;
    const calls = stubFetch(({ body }) => {
      const texts = JSON.parse(body.messages[1]!.content) as string[];
      // The first answer has an item too few, so the batch is split in two.
      if (texts.length === 4) return reply(['x', 'y', 'z']);
      if (texts[0] === 'c' && !failedOnce) {
        failedOnce = true;
        return new Response('busy', { status: 503 });
      }
      return reply(texts.map((text) => `译:${text}`));
    });
    const settings = withProviders([llm('a')], { pageEngine: modelRef('a', 'm1'), smartContext: { ...DEFAULT_SETTINGS.smartContext, enabled: false } });
    const counted = { requests: 0 };
    const meter = { request: () => counted.requests++, read: () => undefined, reused: () => undefined };
    const result = await new TranslationService().translate(['a', 'b', 'c', 'd'], resolveSettings(settings, URL_A), { scene: 'page' }, { meter });
    expect(result).toEqual(['译:a', '译:b', '译:c', '译:d']);
    // The whole batch, its two halves, and the one half again.
    expect(calls).toHaveLength(4);
    expect(counted.requests).toBe(4);
  });

  it('a try again keeps to the requests-per-minute budget', async () => {
    const at: number[] = [];
    stubFetch(() => {
      at.push(Date.now());
      return at.length === 1 ? new Response('busy', { status: 503 }) : reply(['甲']);
    });
    // One request a second; the pause before a try again is shorter than that.
    const settings = withProviders([llm('a', { rpm: 60 })], { pageEngine: modelRef('a', 'm1'), smartContext: { ...DEFAULT_SETTINGS.smartContext, enabled: false } });
    expect(await new TranslationService().translate(['Hi'], resolveSettings(settings, URL_A), { scene: 'page' })).toEqual(['甲']);
    expect(at).toHaveLength(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(950);
  });

  it('a request waiting for its moment under the budget leaves at once when called off', async () => {
    const limiter = new RateLimiter(1, 1);
    await limiter.run(async () => undefined);
    const controller = new AbortController();
    const ran = vi.fn(async () => undefined);
    const waiting = limiter.run(ran, controller.signal);
    const started = Date.now();
    setTimeout(() => controller.abort(), 20);
    await expect(waiting).rejects.toBeInstanceOf(CancelledError);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(ran).not.toHaveBeenCalled();
  });

  it('a call-off while waiting under the budget gives the moment back', async () => {
    let clock = 0;
    const limiter = new RateLimiter(1, 1, () => clock, () => new Promise(() => undefined));
    await limiter.run(async () => undefined); // books 0 .. 60 s
    const controller = new AbortController();
    const waiting = limiter.run(async () => undefined, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(waiting).rejects.toBeInstanceOf(CancelledError);
    // The next one waits for 60 s, not 120 s.
    clock = 60_000;
    await expect(limiter.run(async () => 'went')).resolves.toBe('went');
  });

  it('blanks a DeepL key in an error, with or without its prefix', () => {
    const init = { headers: { Authorization: 'DeepL-Auth-Key abc123-secret:fx' } };
    expect(redact('echo: DeepL-Auth-Key abc123-secret:fx / abc123-secret:fx', 'https://api.test/v2', init)).not.toContain('abc123-secret');
  });

  it('an error a service sends back does not carry the key to the page', async () => {
    stubFetch(({ headers }) => new Response(`bad credentials: ${headers.Authorization ?? ''}`, { status: 401 }));
    const settings = withProviders([llm('a', { apiKeys: ['sk-secret-value-123'] })], { pageEngine: modelRef('a', 'm1'), smartContext: { ...DEFAULT_SETTINGS.smartContext, enabled: false } });
    const error = await new TranslationService().translate(['Hi'], resolveSettings(settings, URL_A), { scene: 'page' }).catch((caught: Error) => caught);
    expect(String((error as Error).message)).toContain('401');
    expect(String((error as Error).message)).not.toContain('sk-secret-value-123');
  });
});

describe('requests for the same text', () => {
  const plain = (providers: ProviderConfig[], patch: Partial<Settings> = {}) =>
    resolveSettings(withProviders(providers, { pageEngine: modelRef('a', 'm1'), smartContext: { ...DEFAULT_SETTINGS.smartContext, enabled: false }, ...patch }), URL_A);

  it('waits for the one under way instead of asking twice', async () => {
    const calls = stubFetch(({ body }) => reply((JSON.parse(body.messages[1]!.content) as string[]).map((text) => `译:${text}`)));
    const service = new TranslationService();
    const settings = plain([llm('a')]);
    const [first, second] = await Promise.all([
      service.translate(['Same words'], settings, { scene: 'page' }),
      service.translate(['Same words', 'Other words'], settings, { scene: 'page' }),
    ]);
    expect(first).toEqual(['译:Same words']);
    expect(second).toEqual(['译:Same words', '译:Other words']);
    expect(calls.flatMap((call) => JSON.parse(call.body.messages[1]!.content) as string[]).filter((text) => text === 'Same words')).toHaveLength(1);
  });

  it('asks itself when the request it waited for was called off', async () => {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const calls: string[][] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const texts = JSON.parse((JSON.parse(init.body as string) as Call['body']).messages[1]!.content) as string[];
      calls.push(texts);
      if (texts[0] === 'Blocker') await held;
      return reply(['甲']);
    });
    const service = new TranslationService();
    const settings = plain([llm('a', { concurrency: 1 })]);
    // Holds the only slot, so the next request waits in line.
    const blocker = service.translate(['Blocker'], settings, { scene: 'page' });
    const controller = new AbortController();
    const leaving = service.translate(['Wanted'], settings, { scene: 'page' }, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const staying = service.translate(['Wanted'], settings, { scene: 'page' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(leaving).rejects.toBeInstanceOf(CancelledError);
    release();
    expect(await staying).toEqual(['甲']);
    await blocker;
    expect(calls).toEqual([['Blocker'], ['Wanted']]);
  });

  it('asks only once again when several waited for the request that was called off', async () => {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const calls: string[][] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const texts = JSON.parse((JSON.parse(init.body as string) as Call['body']).messages[1]!.content) as string[];
      calls.push(texts);
      if (texts[0] === 'Blocker') await held;
      return reply(['甲']);
    });
    const service = new TranslationService();
    const settings = plain([llm('a', { concurrency: 1 })]);
    const blocker = service.translate(['Blocker'], settings, { scene: 'page' });
    const controller = new AbortController();
    const leaving = service.translate(['Wanted'], settings, { scene: 'page' }, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const one = service.translate(['Wanted'], settings, { scene: 'page' });
    const two = service.translate(['Wanted'], settings, { scene: 'page' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(leaving).rejects.toBeInstanceOf(CancelledError);
    release();
    expect(await Promise.all([one, two])).toEqual([['甲'], ['甲']]);
    await blocker;
    expect(calls).toEqual([['Blocker'], ['Wanted']]);
  });

  it('a request called off while it waits for another one gets no empty answer', async () => {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const texts = JSON.parse((JSON.parse(init.body as string) as Call['body']).messages[1]!.content) as string[];
      if (texts[0] === 'Blocker') await held;
      return reply(['甲']);
    });
    const service = new TranslationService();
    const settings = plain([llm('a', { concurrency: 1 })]);
    const blocker = service.translate(['Blocker'], settings, { scene: 'page' });
    const first = new AbortController();
    const second = new AbortController();
    const asking = service.translate(['Wanted'], settings, { scene: 'page' }, { signal: first.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const waiting = service.translateSome(['Wanted'], settings, { scene: 'page' }, { signal: second.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    second.abort();
    first.abort();
    await expect(asking).rejects.toBeInstanceOf(CancelledError);
    await expect(waiting).rejects.toBeInstanceOf(CancelledError);
    release();
    await blocker;
  });

  it('keeps the batches that came back when another one failed', async () => {
    stubFetch(({ body }) => {
      const [text] = JSON.parse(body.messages[1]!.content) as string[];
      return text === 'Bad' ? new Response('no', { status: 400 }) : reply([`译:${text}`]);
    });
    const service = new TranslationService();
    const settings = plain([llm('a', { maxItems: 1 })]);
    const { translations, errors } = await service.translateSome(['Good', 'Bad'], settings, { scene: 'page' });
    expect(translations[0]).toBe('译:Good');
    expect(errors[0]).toBeNull();
    expect(errors[1]?.message).toContain('400');
    await expect(service.translate(['Bad'], settings, { scene: 'page' })).rejects.toThrow('400');
  });
});

describe('placeholder repair', () => {
  const call = { provider: { name: 'Test' } } as ProviderCall;
  const request = (texts: string[]) => ({ texts, target: getLanguage('zh-CN'), prompt: { instructions: 'x' } });
  const chatting = (...replies: (string[] | Error)[]) => {
    const seen: { system: string; user: string }[] = [];
    const chat: ChatFunction = async (_, system, user) => {
      seen.push({ system, user });
      const reply = replies.shift()!;
      if (reply instanceof Error) throw reply;
      return JSON.stringify(reply);
    };
    return { chat, seen };
  };

  it('asks again only for the items that lost a group', async () => {
    const { chat, seen } = chatting(['甲', '<g1>乙</g1>', '丙'], ['<g1>甲</g1>']);
    const result = await translateWithChat(chat, call, request(['<g1>a</g1>', '<g1>b</g1>', 'c']));
    expect(result).toEqual(['<g1>甲</g1>', '<g1>乙</g1>', '丙']);
    expect(seen).toHaveLength(2);
    expect(JSON.parse(seen[1]!.user)).toEqual(['<g1>a</g1>']);
    expect(seen[1]!.system).toContain('dropped');
  });

  it('makes no extra call when only an atom is missing', async () => {
    const { chat, seen } = chatting(['甲']);
    expect(await translateWithChat(chat, call, request(['a <x1/>']))).toEqual(['甲']);
    expect(seen).toHaveLength(1);
  });

  it('asks a single item again when the reply is prose, and gives up rather than show it', async () => {
    const seen: string[] = [];
    const replies = ['Sure! Here is the translation: 你好', '["你好"]'];
    const recovering: ChatFunction = async (_, system) => {
      seen.push(system);
      return replies.shift()!;
    };
    expect(await translateWithChat(recovering, call, request(['Hello']))).toEqual(['你好']);
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toContain('not a JSON array');
    expect(seen[1]).toContain('not a JSON array');

    let asked = 0;
    const refusing: ChatFunction = async () => {
      asked++;
      return "I'm sorry, but I can't help with that request.";
    };
    await expect(translateWithChat(refusing, call, request(['Hello']))).rejects.toThrow('返回的译文格式不对');
    expect(asked).toBe(2);
  });

  it('keeps the first answer when the second try fails or is no better', async () => {
    const failed = chatting(['甲'], new Error('rate limited'));
    expect(await translateWithChat(failed.chat, call, request(['<g1>a</g1>']))).toEqual(['甲']);
    const same = chatting(['甲'], ['乙']);
    expect(await translateWithChat(same.chat, call, request(['<g1>a</g1>']))).toEqual(['甲']);
  });
});
