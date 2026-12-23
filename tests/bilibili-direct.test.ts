import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLanguage } from '../src/lib/languages';
import { BILIBILI_ENGINE, BILIBILI_ID, BILIBILI_MODELS, DEFAULT_SETTINGS, createProvider } from '../src/lib/settings';
import { resolveEngine } from '../src/lib/router';
import { chat, listModels, translateBatch, translateImage } from '../src/lib/providers/registry';
import { CancelledError, type ProviderCall } from '../src/lib/providers/types';
import { forgetUnstreamable } from '../src/lib/providers/chat-request';

const api = vi.hoisted(() => ({
  updateSessionRules: vi.fn(),
  extension: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
}));
vi.mock('wxt/browser', () => ({ browser: {
  declarativeNetRequest: { updateSessionRules: api.updateSessionRules },
  tabs: { TAB_ID_NONE: -1 }, runtime: { id: api.extension },
} }));

type Rule = {
  id: number;
  condition: { urlFilter: string };
  action: { requestHeaders: {header: string; operation: string; value?: string}[] };
};
const rules = new Map<number, Rule>();
const official = 'https://index-translate.bilibili.com/v1/chat/completions';
const target = getLanguage('zh-CN');
const request = {
  texts: ['The harbour opens at dawn.'], target, prompt: {
    instructions:'Only translate into {{targetLanguage}}.',
    title:'TitleProbe', summary:'BriefProbe', before:['BeforeProbe'], around:'AroundProbe',
    pageTerms:[{source:'harbour', target:'TermsProbe'}],
  },
};
const initial = resolveEngine(DEFAULT_SETTINGS,BILIBILI_ENGINE).targets[0]!;
const call: ProviderCall = {...initial, apiKey:''};
const ok = () => Response.json({choices:[{message:{content:'["港口在黎明开放。"]'}}]});

beforeEach(() => {
  forgetUnstreamable();
  rules.clear();
  api.updateSessionRules.mockReset().mockImplementation(async ({removeRuleIds=[],addRules=[]}) => {
    for (const id of removeRuleIds) rules.delete(id);
    for (const rule of addRules) {
      expect(rules.has(rule.id)).toBe(false);
      rules.set(rule.id,rule);
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('direct Index-Translate', () => {
  it('uses an exact, single-use worker URL and fixed model settings without keys, headers or page context', async () => {
    const captured: {url:string; init:RequestInit; rule?:Rule}[] = [];
    vi.stubGlobal('fetch', async (url:string, init:RequestInit) => {
      captured.push({url,init,rule:[...rules.values()].find(r=>r.condition.urlFilter==='|'+url+'|')});
      return ok();
    });
    for (const modelId of BILIBILI_MODELS) {
      const dirty = {...call, modelId, apiKey:'fake', provider:{...call.provider, headers:'X-Fixture: fake',
        apiKeys:['fake'], body:'{"model":"other","extra":"bad"}', baseUrl:'https://other.invalid'}};
      expect(await translateBatch(dirty,request)).toEqual(['港口在黎明开放。']);
      expect(rules.size).toBe(0);
    }
    expect(captured).toHaveLength(3);
    expect(new Set(captured.map(x=>x.url)).size).toBe(3);
    captured.forEach(({url, init, rule},i) => {
      expect(url.split('?')[0]).toBe(official);
      expect(url.substring(official.length)).toMatch(/^\?pt=[0-9a-f-]{36}$/);
      expect(rule?.condition).toEqual({
        initiatorDomains:[api.extension], tabIds:[-1], resourceTypes:['xmlhttprequest'], requestMethods:['post'],
        isUrlFilterCaseSensitive:true,urlFilter:'|'+url+'|',
      });
      expect(rule?.action).toEqual({type:'modifyHeaders',requestHeaders:[
        {header:'User-Agent',operation:'set',value:'Index-Translate-Client/1.0'},
        {header:'Origin',operation:'remove'},{header:'Referer',operation:'remove'},{header:'Cookie',operation:'remove'},
      ]});
      expect(init).toMatchObject({method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
      expect(init.headers).toEqual({'Content-Type':'application/json'});
      const body=JSON.parse(String(init.body));
      expect(body.model).toBe(BILIBILI_MODELS[i]);
      expect(body.messages[1].content).toBe(JSON.stringify(request.texts));
      expect(body.chat_template_kwargs).toEqual({enable_thinking:false});
      expect(body.temperature).toBe(0);
      expect(String(init.body)).not.toMatch(/Probe|fake|wrong|extra"|response_format/);
    });
  });

  it('isolates simultaneous translations, custom calls to the same host and unrelated models', async () => {
    const visited:string[]=[];
    let release!:()=>void;
    const hold=new Promise<void>(r=>{release=r});
    vi.stubGlobal('fetch',async(url:string) => { visited.push(url); if(url.includes('?pt=')) await hold; return ok(); });
    const work = [translateBatch(call,request),translateBatch(call,request)];
    try {
      await vi.waitFor(()=>expect(visited).toHaveLength(2));
      expect(rules.size).toBe(2);
      expect(visited[0]).not.toBe(visited[1]);
      for (const baseUrl of ['https://index-translate.bilibili.com/v1','https://provider.invalid/v1']) {
        const provider=createProvider({name:'custom',kind:'openai',baseUrl});
        await translateBatch({provider,modelId:'deepseek-chat',model:null,apiKey:''},request);
        expect(visited.at(-1)).toBe(baseUrl+'/chat/completions');
        expect([...rules.values()].some(r=>r.condition.urlFilter==='|'+visited.at(-1)+'|')).toBe(false);
      }
    } finally {
      release();
      await Promise.all(work);
    }
    expect(rules.size).toBe(0);
    expect(api.updateSessionRules).toHaveBeenCalledTimes(4);
  });

  it('does not send anything if the model is invalid, rules are unavailable or the request was revoked', async () => {
    const send=vi.fn();
    vi.stubGlobal('fetch',send);
    await expect(translateBatch({...call,modelId:'other'},request)).rejects.toThrow();
    await expect(translateBatch({...call,provider:{...call.provider,id:'copy'}},request)).rejects.toThrow();
    await expect(translateImage({...call,modelId:'other'},{image:{mime:'image/png',base64:'AA=='},target})).rejects.toThrow();
    await expect(chat(call,'not a translation','other')).rejects.toThrow();
    await expect(listModels(call.provider,'')).rejects.toThrow();
    expect(api.updateSessionRules).not.toHaveBeenCalled();
    api.updateSessionRules.mockRejectedValueOnce(new Error('no permission'));
    await expect(translateBatch(call,request)).rejects.toThrow('无法启用哔哩哔哩直连');
    await expect(translateBatch({...call,gate:async()=>{throw new CancelledError()}},request)).rejects.toBeInstanceOf(CancelledError);
    expect(send).not.toHaveBeenCalled();
    expect(rules.size).toBe(0);
  });

  it('removes rules on 412, transport errors and repeated bad replies', async () => {
    for (const send of [()=>new Response('',{status:412}),()=>{throw new Error('offline')},
      ()=>Response.json({choices:[{message:{content:'unwrapped'}}]})]) {
      vi.stubGlobal('fetch',send);
      await expect(translateBatch(call,request)).rejects.toThrow();
      expect(rules.size).toBe(0);
    }
    expect(call.provider.id).toBe(BILIBILI_ID);
  });

  it('removes a rule after a transient cleanup error without repeating the translation', async () => {
    const apply = api.updateSessionRules.getMockImplementation()!;
    api.updateSessionRules.mockImplementationOnce(apply).mockRejectedValueOnce(new Error('temporary failure'));
    const send = vi.fn(ok);
    vi.stubGlobal('fetch',send);
    expect(await translateBatch(call,request)).toEqual(['港口在黎明开放。']);
    expect(send).toHaveBeenCalledTimes(1);
    expect(rules.size).toBe(0);
  });

  it('sends only the selected image and target instruction, using the chosen model and one scoped rule', async () => {
    const image = { mime: 'image/png', base64: 'QUJD' };
    const calls: {url: string; init: RequestInit; matched: boolean}[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({url, init, matched: [...rules.values()].some(r => r.condition.urlFilter === '|' + url + '|')});
      return Response.json({ choices: [{ message: { content: '<think></think>公园开放' } }] });
    });
    for (const modelId of BILIBILI_MODELS) {
      expect(await translateImage({ ...call, modelId, apiKey: 'dummy-credential' }, { image, target })).toBe('公园开放');
      const { url, init, matched } = calls.at(-1)!;
      expect(matched).toBe(true);
      expect(url.split('?')[0]).toBe(official);
      expect(init.credentials).toBe('omit');
      expect(init.redirect).toBe('error');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
      const body = JSON.parse(String(init.body));
      expect(body.model).toBe(modelId);
      expect(body.messages).toEqual([{ role: 'user', content: [
        { type: 'text', text: expect.stringContaining(target.english) },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
      ] }]);
      expect(rules.size).toBe(0);
    }
    expect(calls).toHaveLength(3);
  });

  it('keeps the streaming preference local to the built-in provider, including after a stream refusal', async () => {
    const streamFlags: boolean[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      streamFlags.push(JSON.parse(String(init.body)).stream);
      return streamFlags.length === 1 ? new Response('',{status: 400}) : ok();
    });
    await translateBatch(call,request);
    await translateBatch(call,request);
    const provider = createProvider({name:'other',kind:'openai',baseUrl:official});
    await translateBatch({provider,modelId:'deepseek-chat',model:null,apiKey:''},request);
    expect(streamFlags).toEqual([true,false,false,true]);
    expect(rules.size).toBe(0);
  });
});
