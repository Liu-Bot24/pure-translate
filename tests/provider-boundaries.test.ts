import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { parseNotes } from '../src/lib/context-service';
import { PersistentCache } from '../src/lib/persistent-cache';
import { getLanguage } from '../src/lib/languages';
import { chatAnthropic, imageAnthropic, listAnthropicModels } from '../src/lib/providers/anthropic';
import { forgetUnstreamable } from '../src/lib/providers/chat-request';
import { parseLlmReply } from '../src/lib/providers/llm';
import { chatOpenAi, imageOpenAi, modelsUrl } from '../src/lib/providers/openai';
import { CancelledError, IncompleteStreamError, providerUrl, publicError, redact } from '../src/lib/providers/types';
import { resolveSettings } from '../src/lib/rules';
import { createModel, createProvider, DEFAULT_SETTINGS, normalizeSettings } from '../src/lib/settings';
import { TranslationService } from '../src/lib/translation-service';

const source = 'A small town on the coast.';
const whole = '一座海边小镇。';
const piece = { choices: [{ delta: { content: whole } }] };
const done = { choices: [{ delta: {}, finish_reason: 'stop' }] };
const success = () => Response.json({ choices: [{ message: { content: JSON.stringify([whole]) } }] });

function stream(...events: unknown[]) {
  const body = events.map(e => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\n\n').join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function provider(kind: 'openai' | 'anthropic' = 'openai') {
  return {
    ...createProvider({ kind, name: 'simulated', baseUrl: 'https://loop.invalid/v1' }),
    id: 'fixture', models: [createModel('local')], defaultModel: 'local',
  };
}

function call(kind: 'openai' | 'anthropic' = 'openai') {
  return { provider: provider(kind), apiKey: 'dummy-test-credential', model: null, modelId: 'local' };
}

async function service(keys = ['local-fixture']) {
  const settings = resolveSettings(normalizeSettings({
    ...DEFAULT_SETTINGS, targetLang:'zh-CN', providers: [{ ...provider(), apiKeys: keys }], pageEngine:'provider:fixture',
  }), 'https://site.invalid');
  const cache = new PersistentCache();
  await cache.clear();
  return { settings, svc: new TranslationService(cache) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  forgetUnstreamable();
});

it('accepts either OpenAI end signal, and the native Anthropic stop event', async () => {
  for (const end of [done, '[DONE]']) {
    vi.stubGlobal('fetch', async () => stream(piece, end));
    expect(await chatOpenAi(call(), 'sys', source)).toBe(whole);
  }
  vi.stubGlobal('fetch', async () => stream(
    {type:'content_block_delta',delta:{type:'text_delta',text:whole}}, {type:'message_stop'}));
  expect(await chatAnthropic(call('anthropic'), 'sys', source)).toBe(whole);
});

it('rejects incomplete text, header-only replies and missing stream chunks', async () => {
  for (const parts of [[piece], [{choices:[{delta:{role:'assistant'}}]}], [piece, '{"choices":', done]]) {
    vi.stubGlobal('fetch', async () => stream(...parts));
    await expect(chatOpenAi(call(), 'sys', source)).rejects.toMatchObject({retryable:true});
  }
  vi.stubGlobal('fetch', async () => stream({type:'content_block_delta',delta:{type:'text_delta',text:'fragment'}}));
  await expect(chatAnthropic(call('anthropic'), 'sys', source)).rejects.toMatchObject({retryable:true});
});

it('redacts echoed authentication and header values in HTTP 200 error events before display', async () => {
  const c = call();
  c.provider.headers = 'X-Local-Test: header-for-local-test';
  vi.stubGlobal('fetch', async () => stream({error:{code:'401',message:'denied dummy-test-credential header-for-local-test'}}));
  const err = await chatOpenAi(c,'sys',source).catch(e=>e);
  expect(err.message).not.toContain('dummy-test-credential');
  expect(err.message).not.toContain('header-for-local-test');
  expect(err).toMatchObject({status:401,retryable:false});
  vi.stubGlobal('fetch', async () => stream({error:{code:'insufficient_quota',message:'account limit'}}));
  await expect(chatOpenAi(c,'sys',source)).rejects.toMatchObject({status:402,retryable:false});
  vi.stubGlobal('fetch',async()=>stream({type:'error',error:{type:'overloaded_error',message:'busy'}}));
  await expect(chatAnthropic(call('anthropic'),'sys',source)).rejects.toMatchObject({retryable:true,status:529});
});

it('does not pass even short authentication values or encoded queries through error diagnostics', () => {
  for (const small of ['q', 'ab123']) {
    expect(redact('rejected ' + small, 'http://localhost/test', {headers:{Authorization:'Bearer ' + small}})).not.toContain(small);
    expect(redact('rejected ' + small, 'http://localhost/test?auth=' + small, {})).not.toContain(small);
  }
});

it('keeps protocol metadata readable without leaking short credentials', async () => {
  const text='Returned 401: invalid=true; scope a. key q5';
  expect(redact(text, 'https://loop.invalid/?v=1&dt=t', {headers:{
    'anthropic-dangerous-direct-browser-access':'true', 'X-Env':'a', 'X-Scope':'*', 'X-API-Key':'q5',
  }})).toBe('Returned 401: invalid=true; scope a. key ***');
  expect(redact('not accepted: ab','https://loop.invalid/?token=ab',{})).not.toContain('ab');
  vi.stubGlobal('fetch',async()=>new Response('access denied', { status:401 }));
  const c=call();
  c.provider.baseUrl='https://loop.invalid/v1/chat/completions?v=1';
  await expect(chatOpenAi(c,'sys',source)).rejects.toThrow('401');
});

it('exposes a safe incomplete-image diagnostic and recovers streaming after a brief interruption',async()=>{
  const image = { image: { mime:'image/png',base64:'AA==' }, target:getLanguage('zh-CN') };
  vi.stubGlobal('fetch',async()=>Response.json({choices:[{message:{content:'private fragment'},finish_reason:'length'}]}));
  const err=await imageOpenAi(call(),image).catch(e=>e);
  expect(err).toBeInstanceOf(IncompleteStreamError);
  expect(publicError(err)).not.toContain('private fragment');
  expect(publicError(err)).toBe(publicError(new IncompleteStreamError('incomplete',false)));
  const clock=vi.spyOn(Date,'now');
  const attempts:boolean[]=[];
  try {
    clock.mockReturnValue(100);
    vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{
      attempts.push(!!JSON.parse(String(init.body)).stream);
      return attempts.length===1 ? stream(piece) : success();
    });
    await chatOpenAi(call(),'sys','A');
    clock.mockReturnValue(120_100);
    await chatOpenAi(call(),'sys','B');
    expect(attempts).toEqual([true,false,true]);
  } finally { clock.mockRestore(); }
});

it('tries an available alternative immediately, but backs off on the last key', async () => {
  const {settings,svc}=await service(['first-boundary','last-boundary']);
  const used:string[]=[];
  const times:number[]=[];
  vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{
    times.push(performance.now());
    used.push(new Headers(init.headers).get('Authorization')!);
    return used.length<3 ? new Response('busy',{status:429,headers:{'Retry-After':'1'}}) : success();
  });
  expect(await svc.translate([source],settings,{scene:'page'})).toEqual([whole]);
  expect(used).toHaveLength(3);
  expect(used[0]).not.toBe(used[1]);
  expect(used[1]).toBe(used[2]);
  expect(times[2]!-times[1]!).toBeGreaterThanOrEqual(920);
});

it('respects Retry-After for ordinary JSON services including DeepL', async () => {
  const {settings,svc}=await service();
  settings.providers.find(p=>p.id==='fixture')!.kind='deepl';
  const fetcher=vi.fn(async()=>new Response('busy',{status:429,headers:{'Retry-After':'60'}}));
  vi.stubGlobal('fetch',fetcher);
  await expect(svc.translate([source],settings,{scene:'page'})).rejects.toMatchObject({status:429});
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('tries a whole answer once after a gateway omits its stream terminator', async () => {
  const {settings,svc}=await service();
  const modes:boolean[]=[];
  vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{
    const asked=!!JSON.parse(String(init.body)).stream;
    modes.push(asked);
    return asked ? stream({choices:[{delta:{content:'["半句"]'}}]}) : success();
  });
  expect(await svc.translate([source],settings,{scene:'page'})).toEqual([whole]);
  expect(modes).toEqual([true,false]);
});

it('never combines malformed fragments into a result or retries the same broken stream', async () => {
  const {settings,svc}=await service();
  const modes:boolean[]=[];
  vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{
    modes.push(!!JSON.parse(String(init.body)).stream);
    return stream(piece, '{"choices":', done);
  });
  await expect(svc.translate([source],settings,{scene:'page'})).rejects.toBeTruthy();
  expect(modes).toEqual([true,false]);
});

it('revalidates the source before falling back and counts each actual network call', async () => {
  const { settings,svc } = await service();
  let allowed=true;
  const fetcher=vi.fn(async () => {
    allowed=false;
    return new Response('No stream',{status:400});
  });
  vi.stubGlobal('fetch',fetcher);
  await expect(svc.translate([source],settings,{scene:'page'},{validate:async()=>allowed})).rejects.toBeInstanceOf(CancelledError);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const request=vi.fn();
  const second=vi.fn(async (_url:string,init: RequestInit)=>JSON.parse(String(init.body)).stream
    ? new Response('Unsupported stream',{status:422}) : success());
  vi.stubGlobal('fetch',second);
  expect(await svc.translate([source],settings,{scene:'page'},
    {validate:async()=>true,meter:{request,read:vi.fn(),reused:vi.fn()}})).toEqual([whole]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenCalledTimes(2);
});

it('rotates a rate-limited key before retrying the same one', async () => {
  const keys=['first-local-only','second-local-only'];
  const {settings,svc}=await service(keys);
  const used:string[]=[];
  vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{
    const value=new Headers(init.headers).get('Authorization')!;
    used.push(value);
    return value.includes(keys[0]!)?new Response('busy',{status:429}):success();
  });
  expect(await svc.translate([source],settings,{scene:'page'})).toEqual([whole]);
  expect(used).toEqual(keys.map(key=>'Bearer '+key));
});

it('handles a standalone reasoning end tag without removing tags in a valid translation', () => {
  expect(parseLlmReply('draft output </think>\n["小镇"]',1)).toEqual(['小镇']);
  expect(parseNotes('draft {"summary":"first"} </think>\n{"summary":"second"}')?.summary).toBe('second');
  expect(parseLlmReply('["A literal </think> tag"]',1)).toEqual(['A literal </think> tag']);
  expect(parseLlmReply('example </think> ["draft"] </think> ["Literal </think> here"]',1))
    .toEqual(['Literal </think> here']);
  expect(parseLlmReply('["<think>literal</think>"]',1)).toEqual(['<think>literal</think>']);
  expect(parseLlmReply('notes </think>\n["Literal </think> here"]',1)).toEqual(['Literal </think> here']);
  expect(parseNotes('<think>notes</think>\n{"summary":"A literal </think> tag"}')?.summary).toBe('A literal </think> tag');
});

it('does not mistake an endpoint-like hostname for the path or consume query data as a suffix', async () => {
  expect(modelsUrl('https://chat/completions')).toBe('https://chat/completions/models');
  expect(providerUrl('http://messages:8080/v1/?limit=10', '/messages', true)).toBe('http://messages:8080/v1/models?limit=10');
  expect(providerUrl('https://translate/v2/translate?mode=test', '/translate')).toBe('https://translate/v2/translate?mode=test');
  expect(providerUrl('http://[::1]:3000/v2/', '/translate')).toBe('http://[::1]:3000/v2/translate');
  expect(() => providerUrl('invalid address', '/messages')).toThrow();
  expect(() => providerUrl('file:///unavailable', '/messages')).toThrow();
  const c = call('anthropic');
  c.provider.baseUrl='https://loop.invalid/v1/messages/?example=fixture%2Fparam#view';
  const seen:string[]=[];
  vi.stubGlobal('fetch',async(url:string)=>{
    seen.push(url);
    return url.includes('/models?') ? Response.json({data:[{id:'sample'}]}) :
      new Response('Both fixture%2Fparam and fixture/param',{status:401});
  });
  const error=await chatAnthropic(c,'system','local').catch(e=>e);
  expect(seen[0]).toBe('https://loop.invalid/v1/messages?example=fixture%2Fparam#view');
  expect(error.message).not.toContain('fixture');
  expect(await listAnthropicModels(c)).toEqual(['sample']);
  expect(seen[1]).toBe('https://loop.invalid/v1/models?example=fixture%2Fparam&limit=1000#view');
});

it('withholds sensitive diagnostics even if the headers or address could not be parsed', () => {
  expect(redact('bad local-header-value', 'https://local.invalid/', {headers:{'X-Local':'local-header-value\ninvalid'}}))
    .not.toContain('local-header-value');
  expect(redact('echo fixture%2Fvalue fixture/value', 'https://local.invalid/?auth=fixture%2Fvalue', {}))
    .not.toContain('fixture');
});

it('does not accept incomplete images even when the last event is well-formed', async () => {
  const image = { image: { mime:'image/png',base64:'AA==' }, target:getLanguage('zh-CN') };
  for (const response of [() => stream(piece, {choices:[{finish_reason:'length'}]}, '[DONE]'),
      () => Response.json({choices:[{message:{content:'cut short'},finish_reason:'length'}]})]) {
    vi.stubGlobal('fetch',async()=>response());
    await expect(imageOpenAi(call(),image)).rejects.toMatchObject({retryable:false});
  }
  vi.stubGlobal('fetch',async()=>stream({type:'content_block_delta',delta:{type:'text_delta',text:'cut short'}},
    {type:'message_delta',delta:{stop_reason:'max_tokens'}},{type:'message_stop'}));
  await expect(imageAnthropic(call('anthropic'),image)).rejects.toMatchObject({retryable:false});
});

it('retains split recovery for a token-limited text batch and counts both subcalls', async () => {
  const {settings,svc}=await service();
  const batches:number[]=[];
  vi.stubGlobal('fetch', async (_url:string,init: RequestInit)=>{
    const count=JSON.parse(JSON.parse(String(init.body)).messages[1].content).length;
    batches.push(count);
    return count===2 ? stream(piece, {choices:[{finish_reason:'length'}]}, '[DONE]') : success();
  });
  expect(await svc.translate([source,'Flowers are blooming.'],settings,{scene:'page'})).toEqual([whole,whole]);
  expect(batches).toEqual([2,1,1]);
});

it('honours a long Retry-After without making early requests, and interrupts a pending retry', async () => {
  const {settings,svc}=await service();
  const fetcher = vi.fn(async () => new Response('busy',{status:429, headers:{'Retry-After':'65'}}));
  vi.stubGlobal('fetch',fetcher);
  await expect(svc.translate([source],settings,{scene:'page'})).rejects.toMatchObject({status:429});
  expect(fetcher).toHaveBeenCalledTimes(1);
  const other = await service();
  const abort = new AbortController();
  const calls = vi.fn(async () => new Response('temporary',{status:503}));
  vi.stubGlobal('fetch',calls);
  const job=other.svc.translate([source],other.settings,{scene:'page'},{signal:abort.signal});
  await vi.waitFor(()=>expect(calls).toHaveBeenCalledTimes(1));
  abort.abort();
  await expect(Promise.race([job, new Promise(resolve=>setTimeout(()=>resolve(null),300))])).rejects.toBeInstanceOf(CancelledError);
  expect(calls).toHaveBeenCalledTimes(1);
});

it('restores streaming after a temporary refusal and does not expose an embedded query value', async () => {
  const clock=vi.spyOn(Date,'now');
  const attempt:boolean[]=[];
  try {
    clock.mockReturnValue(100);
    vi.stubGlobal('fetch',async (_url:string,init:RequestInit)=>{
      attempt.push(!!JSON.parse(String(init.body)).stream);
      return attempt.length===1 ? new Response('unavailable',{status:422}):success();
    });
    const c=call();
    await chatOpenAi(c,'sys','A');
    await chatOpenAi(c,'sys','B');
    clock.mockReturnValue(100+3600_000);
    await chatOpenAi(c,'sys','C');
    expect(attempt).toEqual([true,false,false,true]);
    c.provider.baseUrl='https://loop.invalid/v1/chat/completions?example=fixture-param';
    vi.stubGlobal('fetch',async()=>stream({error:{message:'denied fixture-param',status:401}}));
    const error=await chatOpenAi(c,'sys','D').catch(e=>e);
    expect(error.message).not.toContain('fixture-param');
  } finally {
    clock.mockRestore();
  }
});
