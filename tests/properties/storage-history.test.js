import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => {
  const data = new Map(), listeners = new Set();
  const get = vi.fn(async keys => Object.fromEntries([keys].flat().map(k => [k,structuredClone(data.get(k))])));
  const set = vi.fn(async values => Object.entries(values).forEach(([k,v]) => data.set(k,structuredClone(v))));
  return { data, listeners, get, set };
});
vi.mock('wxt/browser', () => ({browser:{i18n:{getUILanguage:()=>'en-US'},storage:{
  local:{get:io.get,set:io.set}, onChanged:{addListener:l=>io.listeners.add(l),removeListener:l=>io.listeners.delete(l)},
}}}));
const modules = import.meta.glob('../../src/lib/settings*.ts');
const settings = await modules['../../src/lib/settings.ts']();
const store = await modules['../../src/lib/settings-store.ts']?.();
const ownPage = await modules['../../src/lib/settings-full.ts']?.();
if (store && settings.setSettingsWriter) settings.setSettingsWriter({save:store.saveFromAnywhere,replace:store.replaceAll});
const raw = () => io.data.get('settings') ?? {};
const provider = (n) => ({...settings.createProvider({name:'Fixture',kind:'openai',baseUrl:'https://p'+n+'.invalid'}),id:'fixture',headers:'X-Revision: '+n});
const backup = async keys => (store?.takeBackup ?? ownPage.loadBackup)(keys);
const install = async version => {
  // Before 0b8fb87 the installation listener only rebuilt menus; there was no migration.
  const update = store?.keepEarlierDefaults ?? settings.keepEarlierDefaults;
  if (update) await update(version);
};
beforeEach(async () => { if(store) await store.replaceAll({}); io.data.clear(); });
afterEach(() => { io.listeners.clear(); });

it('0b8fb87 an old unconfigured install keeps input translation after the default switches off', async () => {
  for (const version of ['0.1.0','0.2.2','0.3.0']) {
    io.data.clear();
    await install(version);
    expect(settings.normalizeSettings(raw()).inputLang).toBe('en');
  }
});

it('bfc0a8a a never-configured installation keeps its free engine on upgrade', async () => {
  for (const version of ['0.3.1','0.3.2','0.3.3']) {
    io.data.clear();
    await install(version);
    expect(settings.normalizeSettings(raw()).pageEngine).toBe('provider:google');
  }
});

it('7f4cadc unrelated saves preserve the absence of a target and an explicit target remains sticky', async () => {
  for (const lang of [undefined,'ja','fr','zh-TW']) {
    io.data.set('settings',{version:3,...(lang && {targetLang:lang})});
    for (const theme of ['dark','light','auto']) {
      await store.saveFromAnywhere({theme},true);
      expect(raw().targetLang).toBe(lang);
    }
  }
});

it('32ce232 moving old provider details preserves the missing input default until the upgrade runs', async () => {
  for (let n=0;n<4;n++) {
    io.data.set('settings',{provider:'llm',llm:{baseUrl:'https://fixture.invalid',apiKey:'fixture'+n,model:'m'}});
    await store.moveSecretsOut();
    await install('0.3.0');
    expect(raw().inputLang).toBe('en');
  }
});

it('1dd0538 a backup queued behind a write sees that write in both stores', async () => {
  for (let n=1;n<=5;n++) {
    const write=store.saveFromAnywhere({theme:'dark',providers:[provider(n)]},true);
    const saved=await backup(true);
    await write;
    expect(saved.theme).toBe('dark');
    expect(saved.providers.find(p=>p.id==='fixture')?.headers).toBe('X-Revision: '+n);
  }
});

it('1955e22 a rejected settings write restores the matching provider revision', async () => {
  for (let n=0;n<4;n++) {
    await store.replaceAll({version:3,providers:[provider(n)]});
    io.set.mockRejectedValueOnce(new Error('fixture quota'));
    await expect(store.replaceAll({version:3,providers:[provider(n+1)]})).rejects.toThrow('fixture quota');
    expect((await store.fullSettings()).providers.find(p=>p.id==='fixture')).toMatchObject(provider(n));
  }
});

it('09c768e an export without credentials preserves local providers through address changes and omissions', async () => {
  for (const incoming of ['same','changed','absent']) for (const n of [2,7]) {
    await store.replaceAll({version:3,providers:[provider(n)]});
    const data=await backup(false);
    if(incoming==='changed') data.providers.find(p=>p.id==='fixture').baseUrl='https://other.invalid';
    if(incoming==='absent') data.providers=data.providers.filter(p=>p.id!=='fixture');
    await store.replaceAll(data);
    expect((await store.fullSettings()).providers.find(p=>p.id==='fixture')).toMatchObject(provider(n));
  }
});

it('e09d715 a pending older settings read cannot change the already-updated interface language', async () => {
  const { uiLanguage, setUiLanguage }=await import('../../src/lib/i18n');
  for(const [old,next] of [['en','zh'],['zh','en']]) {
    setUiLanguage(old);
    let release;
    io.get.mockImplementationOnce(async k => {
      await new Promise(r=>{release=r;});
      return {settings:{version:3,uiLanguage:old}};
    });
    const off=settings.onSettingsChanged(()=>{});
    const read=settings.loadSettings();
    io.listeners.forEach(l=>l({settings:{newValue:{version:3,uiLanguage:next}}},'local'));
    release();
    await read;
    expect(uiLanguage()).toBe(next);
    off();
  }
});

it('919689d settings read by a content script omit synthetic request headers and key labels', async () => {
  for (const revisions of [[1],[1,2,3]]) {
    const providers=revisions.map(n=>({...provider(n),id:'p'+n,apiKeys:['fixture-'+n]}));
    io.data.set('settings',{version:3,providers});
    const visible=await settings.loadSettings();
    for(const n of revisions) expect(JSON.stringify(visible)).not.toMatch(new RegExp('fixture-'+n+'|X-Revision: '+n));
  }
});
