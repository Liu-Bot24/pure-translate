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

const line = 'The night train stops at platform 2.\n\nNext train at 8:30.';
const multiline = '夜班列车停靠２号月台。\n\n下一班车在8:30发车。';
const notice = '夜班列车停靠2号月台。🚆\n\n下一班车在8:30发车。';
const badEnd = (body: string) => JSON.stringify([body]).slice(0, -2) + '”]';

it('recovers the lone curved end of a streamed JSON string without modifying its contents or caching it', async () => {
  const raw = badEnd(notice);
  const chunks = [raw.slice(0, 2), raw.slice(2, raw.indexOf('\\') + 1),
    raw.slice(raw.indexOf('\\') + 1, -2), raw.slice(-2)];
  const sse = () => new Response([
    ...chunks.map(content => ({ choices: [{ delta: { content } }] })),
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 44, completion_tokens: 25 } },
  ].map(obj => 'data: ' + JSON.stringify(obj) + '\n\n').join('') + 'data: [DONE]\n\n',
  { headers: { 'Content-Type': 'text/event-stream' } });
  const { service, settings, calls, store } = await setup(sse);
  const result = await service.translateSome([line], settings, page);
  expect(result.errors.map(Boolean)).toEqual([false]);
  expect(result.translations).toEqual([notice]);
  expect(result.temporary).toEqual([true]);
  expect(calls).toHaveLength(2);
  expect(await service.lookup([line], settings, page)).toEqual([null]);
  expect(await new TranslationService(store).lookup([line], settings, page)).toEqual([null]);
});

it('limits a mismatched end quote to a single corroborated page item after ordinary recovery fails', async () => {
  const text = 'The lanterns are lit.';
  const answer = '  路灯，亮了！  ';
  const malformed = badEnd(answer);
  const valid = '“路灯已点亮”，这是原文里的引号。';
  for (const success of [1, 2, 3, 0]) {
    const { service, settings, calls } = await setup((_, _model, n) => n === success
      ? JSON.stringify([valid]) : malformed, success === 3 ? ['small', 'deepseek'] : ['small']);
    const result = await service.translateSome([text], settings, page);
    expect(result.translations).toEqual([success ? valid : answer]);
    expect(calls).toHaveLength(success || 2);
    expect(result.temporary).toEqual(success ? undefined : [true]);
  }
  for (const scene of ['input', 'selection', 'page'] as const) {
    const { service, settings } = await setup(() => malformed);
    await expect(service.translate([text], settings, { scene })).rejects.toThrow('返回的译文格式不对');
  }
});

it('keeps malformed batch items separate and never reuses an unconfirmed split reply', async () => {
  const second = 'The market closes early.';
  const raw = badEnd('大门提前开放。');
  const { service, settings, calls } = await setup(input => {
    if (input.length === 2) return '["一个错误的结果。”]';
    return input[0] === source ? raw : '["市场提前关闭。"]';
  });
  const result = await service.translateSome([source, second], settings, page);
  expect(calls).toHaveLength(4);
  expect(result.translations).toEqual(['大门提前开放。', '市场提前关闭。']);
  expect(result.temporary).toEqual([true, false]);
  expect(await service.lookup([source, second], settings, page)).toEqual([null, '市场提前关闭。']);

  for (const prior of ['大门提前开放。', badEnd('大门今天关闭。'), '[“大门提前开放。”]']) {
    const isolated = await setup((_, _model, attempt) => attempt === 1 ? prior : raw);
    expect((await isolated.service.translateSome([source], isolated.settings, page)).errors[0]).toBeTruthy();
  }
});

it('never joins slots, guesses a quotation, or accepts damaged JSON escapes or conflicting replies', async () => {
  for (const raw of [
    '["甲","乙”]', '["甲”，"乙”]', '["甲”，“乙”]', '["甲”,”乙”]', '["甲”] ["乙”]',
    '["甲\\n\\q乙”]', '["甲\\”]', '["甲\n乙”]', '["\\udc00乙”]', '["她说“走吧。”]',
    '["她说\\u201c走吧。”]', '["前言”] ignored', '["<g1>内容</g1>”]', '["抱歉，我无法翻译。”]',
    '["参考文字”]', '["今天有3场活动。”]', '[“不对称"]', '[“甲\\n乙”]', '["甲”', '["甲” ] ]',
  ]) {
    const { service, settings } = await setup(() => raw);
    const result = await service.translateSome([source], settings, { ...page, before: ['参考文字'] });
    expect(result.errors[0], raw).toBeTruthy();
    expect(result.translations).toEqual(['']);
  }
  for (const quoted of ['“The lamp is lit.”', 'The <g1>lamp</g1> is lit.', 'The ticket costs $10.']) {
    const { service, settings } = await setup(() => badEnd('灯亮了。'));
    expect((await service.translateSome([quoted], settings, page)).errors[0]).toBeTruthy();
  }
  const { service, settings } = await setup((_, _model, n) => n === 1 ? badEnd(notice) : badEnd(multiline));
  expect((await service.translateSome([line], settings, page)).errors[0]).toBeTruthy();
});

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
