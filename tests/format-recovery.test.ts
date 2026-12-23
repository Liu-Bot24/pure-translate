import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { PersistentCache } from '../src/lib/persistent-cache';
import { resolveSettings } from '../src/lib/rules';
import { createModel, createProvider, DEFAULT_SETTINGS, normalizeSettings } from '../src/lib/settings';
import { TranslationService } from '../src/lib/translation-service';

afterEach(() => vi.unstubAllGlobals());

const page = { scene: 'page', partial: true } as const;
const source = 'The gates open early.';
const response = '[“大门，提前开放。”]';

async function setup(
  reply: (input: string[], model: string, attempt: number) => string | Response | Promise<string>,
  models = ['small'], kind: 'openai' | 'anthropic' = 'openai',
) {
  const providers = models.map(id => ({
    ...createProvider({ kind, name: id, baseUrl: 'https://' + id + '.invalid' }),
    id, models: [createModel(id)], defaultModel: id, maxItems: 8,
  }));
  const settings = resolveSettings(normalizeSettings({
    ...DEFAULT_SETTINGS, providers, pageEngine: 'pool:group',
    pools: [{ id: 'group', name: 'group', strategy: 'failover', members: models.map(id => 'provider:' + id) }],
  }), 'https://fixture.invalid');
  const store = new PersistentCache();
  await store.clear();
  const service = new TranslationService(store);
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const input: string[] = JSON.parse(body.messages.at(-1).content);
    calls.push(body.model);
    const content = await reply(input, body.model, calls.length);
    if (content instanceof Response) return content;
    return Response.json(kind === 'openai'
      ? { choices: [{ message: { content } }] }
      : { content: [{ type: 'text', text: content }] });
  });
  return { service, settings, calls, store };
}

it('only displays matching punctuation-only answers after both attempts; never caches them', async () => {
  for (const kind of ['openai', 'anthropic'] as const) {
    const { service, settings, calls, store } = await setup(() => response, ['small'], kind);
    const result = await service.translateSome([source, source], settings, page);
    expect(result.translations).toEqual(['大门，提前开放。', '大门，提前开放。']);
    expect(result.errors).toEqual([null, null]);
    expect(result.temporary).toEqual([true, true]);
    expect(calls).toHaveLength(2);
    expect(await service.lookup([source], settings, page)).toEqual([null]);
    expect(await new TranslationService(store).lookup([source], settings, page)).toEqual([null]);
  }
});

it('keeps valid JSON, legitimate retries and fallback models ahead of any repair', async () => {
  for (const pass of [1, 2, 3]) {
    const body = '“好”，她说。［甲，乙］\n＂Ａ＂ "B" \\';
    const { service, settings, calls } = await setup((_, _model, n) => n === pass ? JSON.stringify([body]) : response,
      ['small', 'deepseek']);
    const result = await service.translateSome([source], settings, page);
    expect(result.translations).toEqual([body]);
    expect(result.temporary).toBeUndefined();
    expect(calls).toEqual(['small', 'small', 'deepseek'].slice(0, pass));
    expect(await service.lookup([source], settings, page)).toEqual([body]);
  }
});

it('checks array commas against the split replies without using a batch to guess item order', async () => {
  const texts = ['First stop', 'Final stop', 'Closed'];
  const seen = new Set<string>();
  const { service, settings, calls } = await setup((items) => {
    if (items.length === 3) return 'invalid';
    if (items.length === 2) return '［"起点，西站"，"末站，东站"］';
    if (items[0] === 'Closed') return '["已结束"]';
    // Both items produce the same isolates; only one agrees with its position in the batch.
    if (seen.has(items[0]!)) return '［"起点，西站"］';
    seen.add(items[0]!);
    return '起点，西站';
  });
  const result = await service.translateSome(texts, settings, page);
  expect(calls).toHaveLength(7);
  expect(result.translations).toEqual(['起点，西站', '', '已结束']);
  expect(result.errors.map(Boolean)).toEqual([false, true, false]);
  expect(result.temporary).toEqual([true, false, false]);
  expect(await service.lookup(texts, settings, page)).toEqual([null, null, '已结束']);
});

it('does not recover bare text, wrong counts, altered quotations, tags, reference echoes or conflicting output', async () => {
  const rejected = [
    '早开门。', '“早开门。”', '【早开门。】', '[早开门。]', '["甲"，"乙"]', '[“甲”，“乙”]', '[“甲”,"乙"]',
    '{"answer":"开门"}', '["走吧",]', '[1]', '[“”]', '［" "］', '[“未闭合]', '[“开门"]', '［"开门"]',
    '说明：[“开门”]', '[“开门”] after', '[“早开门。”他们说，“欢迎。”]', '[“无法翻译这段文字”]',
    '[“Sorry, I cannot translate that.”]', '[“译文：早开门”]', '[“<g1>开门</g1>”]', '[“<script>bad</script>”]',
    '[“参考文字”]', '[“' + source + '”]', '[“甲\\n乙”]', '［"\\uD800"］', '<think>abc</think>[“开门”]',
  ];
  for (const raw of rejected) {
    const { service, settings } = await setup(() => raw);
    const result = await service.translateSome([source], settings, { ...page, before: ['参考文字'] });
    expect(result.errors[0]?.message, raw).toContain('返回的译文格式不对');
    expect(result.translations).toEqual(['']);
  }
  for (const text of ['“The gate”', '"The gate"', 'The <g1>gate</g1>', 'The gate <x1/>']) {
    const { service, settings } = await setup(() => response);
    expect((await service.translateSome([text], settings, page)).errors[0]).toBeTruthy();
  }
  for (const other of ['[“另一条译文”]', '大门，提前开放。', 'I cannot help.', '["甲","乙"]']) {
    const { service, settings } = await setup((_, _model, n) => n === 1 ? response : other);
    expect((await service.translateSome([source], settings, page)).errors[0]).toBeTruthy();
  }
});

it('isolates input, selection, page title and other models from recovered answers', async () => {
  const { service, settings } = await setup(() => response);
  for (const scene of ['input', 'selection', 'page'] as const) {
    await expect(service.translate([source], settings, { scene, engine: 'pool:group' })).rejects.toThrow('返回的译文格式不对');
  }
  for (const failure of [() => 'invalid', () => new Response('bad', { status: 403 })]) {
    const { service, settings } = await setup((_, model) => model === 'small' ? response : failure(), ['small', 'backup']);
    const result = await service.translateSome([source], settings, page);
    expect(result.errors[0]).toBeTruthy();
    expect(result.translations).toEqual(['']);
  }
});

it('preserves punctuation, escapes, whitespace, and emoji within each string verbatim', async () => {
  const body = '  她说：“你好，海风。”\n下站是［Ａ］，"甲"，\\乙。🛶  ';
  for (const [input, raw, expected] of [
    ['She said “Hello, sea breeze.”', '［' + JSON.stringify(body) + '］', body],
    ['Tomorrow, at ３ PM.', '  ［ ＂明天，下午３点。＂ ］  ', '明天，下午３点。'],
    ['Stop １, riverside.', '[“第１站，河边。”]', '第１站，河边。'],
  ] as const) {
    const { service, settings } = await setup(() => raw);
    expect((await service.translateSome([input], settings, page)).translations).toEqual([expected]);
  }
});

it('does not promote role messages, fragments, control characters or hidden text to translations', async () => {
  for (const raw of [
    '[“As an AI language model, I am unable to assist.”]', '[“I’m sorry, I can’t do this.”]',
    '[“Here is my translation: 文字”]', '[“我无法提供该翻译。”]', '[“这是翻译：很早开门。”]',
    '[“【参考文字】可用”]', '[“\u200b”]', '[“\u202e开门”]', '[“...”]', '[“123”]',
    '[“{\\\"translation\\\": \"hello\"}”]', '[“[开门]”]', '[“\\x22”]', '[“甲”] [“乙”]',
  ]) {
    const { service, settings } = await setup(() => raw);
    const result = await service.translateSome([source], settings, { ...page, before: ['【参考文字】可用。'] });
    expect(result.errors[0], raw).toBeTruthy();
  }
});

it('does not deliver a repaired answer after cancellation or to an unrelated in-flight consumer', async () => {
  const aborted = new AbortController();
  const cancelled = await setup((_, _model, n) => {
    if (n === 2) aborted.abort();
    return response;
  });
  await expect(cancelled.service.translateSome([source], cancelled.settings, page, { signal: aborted.signal }))
    .rejects.toThrow('已取消');

  let release!: (value: string) => void;
  const delayed = new Promise<string>(resolve => { release = resolve; });
  const { service, settings, calls } = await setup((_, _model, n) => n === 1 ? delayed : response);
  const visible = service.translateSome([source], settings, page);
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  const during = service.translateSome([source], settings, { scene: 'input', engine: 'pool:group', targetLang: settings.targetLang });
  await new Promise(resolve => setTimeout(resolve, 15));
  release(response);
  const [a, b] = await Promise.all([visible, during]);
  expect(a.translations).toEqual(['大门，提前开放。']);
  expect(b.errors[0]?.message).toContain('返回的译文格式不对');
  expect(b.translations).toEqual(['']);
  expect(calls).toHaveLength(2);
});

it('withholds a repair when it would drop a quote, change an amount, invent a number or erase a sign', async () => {
  for (const [text, raw] of [
    ['‘Open’', '[“开门”]'], ["'The last stop'", '[“终点”]'], ['‹River›', '[“河流”]'],
    ['The fare is $15.00.', '[“票价是$150.00。”]'], ['Discount: 10%', '[“折扣为10。”]'],
    ['It is -5 degrees outside.', '[“室外温度为5度。”]'], [source, '[“请在下午３点开门。”]'],
  ] as const) {
    const { service, settings } = await setup(() => raw);
    const result = await service.translateSome([text], settings, page);
    expect(result.errors[0]?.message, text).toContain('返回的译文格式不对');
    expect(result.translations).toEqual(['']);
  }
  const { service, settings } = await setup(() => '[“票价是$15.00，周末不变。”]');
  expect((await service.translateSome(['The fare is $15.00, even on weekends.'], settings, page))
    .translations).toEqual(['票价是$15.00，周末不变。']);
});

it('does not reinterpret malformed text as a normal response for other target languages', async () => {
  for (const [input, raw, targetLang, expected] of [
    ['今天天晴。', '[“It is sunny today.”]', 'en', 'It is sunny today.'],
    ['今日有雨。', '[“I’m sorry, I cannot translate this.”]', 'en', ''],
    ['今天天晴。', '[“今日は晴れです。”]', 'ja', '今日は晴れです。'],
    ['The weather is fine.', '[“As an AI, I am unable to assist.”]', 'en', ''],
    ['Clouds over the hill.', '[“Las nubes están sobre la colina.”]', 'zh-CN', ''],
  ] as const) {
    const { service, settings } = await setup(() => raw);
    const result = await service.translateSome([input], settings, { ...page, targetLang });
    expect(result.translations).toEqual([expected]);
    expect(Boolean(result.errors[0])).toBe(!expected);
  }
});
