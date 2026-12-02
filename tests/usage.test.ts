import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicUsage } from '../src/lib/providers/anthropic';
import { openAiUsage } from '../src/lib/providers/openai';
import { charCount } from '../src/lib/providers/types';
import { createModel, createProvider, DEFAULT_SETTINGS, normalizeSettings, type ProviderConfig, type Settings } from '../src/lib/settings';
import { TranslationService } from '../src/lib/translation-service';
import { dayBefore, localDay, UsageLog, type UsageRow } from '../src/lib/usage-log';
import { axisSteps, buildReport, compact, costOf, duration, money, OTHER_SERIES, seriesOrder } from '../src/lib/usage-report';
import { PersistentCache } from '../src/lib/persistent-cache';
import { resolveSettings } from '../src/lib/rules';

function llm(id: string, patch: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    ...createProvider({ name: id, kind: 'openai', baseUrl: '' }),
    id,
    name: id,
    baseUrl: `https://${id}.test/v1`,
    apiKeys: ['key'],
    models: [createModel('m1', { inputPrice: 2, cachedPrice: 0.5, outputPrice: 8 }), createModel('m2')],
    defaultModel: 'm1',
    ...patch,
  };
}

function withProviders(providers: ProviderConfig[], patch: Partial<Settings> = {}): Settings {
  return normalizeSettings({ ...DEFAULT_SETTINGS, providers: [...DEFAULT_SETTINGS.providers, ...providers], ...patch });
}

function row(patch: Partial<UsageRow>): UsageRow {
  return {
    day: '2026-11-20',
    hour: 9,
    stage: 'page',
    provider: 'p',
    providerName: 'p',
    model: 'm1',
    calls: 0,
    failed: 0,
    input: 0,
    cached: 0,
    output: 0,
    chars: 0,
    reused: 0,
    latency: 0,
    timed: 0,
    ...patch,
  };
}

afterEach(async () => {
  await new UsageLog().clear();
  await new PersistentCache().clear();
  vi.unstubAllGlobals();
});

describe('usage reported by providers', () => {
  it('reads OpenAI-style counts, cache hits under either name', () => {
    expect(openAiUsage({ prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 100 } })).toEqual({ input: 120, cached: 100, output: 30 });
    expect(openAiUsage({ prompt_tokens: 50, completion_tokens: 5, prompt_cache_hit_tokens: 40 })).toEqual({ input: 50, cached: 40, output: 5 });
    expect(openAiUsage(undefined)).toEqual({ input: 0, cached: 0, output: 0 });
    expect(openAiUsage({ prompt_tokens: 'many' })).toEqual({ input: 0, cached: 0, output: 0 });
  });

  it('counts Anthropic cache reads and writes as input', () => {
    expect(anthropicUsage({ input_tokens: 10, output_tokens: 7, cache_read_input_tokens: 90, cache_creation_input_tokens: 20 })).toEqual({ input: 120, cached: 90, output: 7 });
  });

  it('counts characters as a reader would, without formatting placeholders', () => {
    expect(charCount(['Read <g1>this</g1> <x2/>.', '中文'])).toBe('Read this .'.length + 2);
  });
});

describe('usage log', () => {
  it('adds up counts by hour, stage and model, and keeps them across lives', async () => {
    let now = new Date(2026, 10, 20, 9, 15).getTime();
    const log = new UsageLog(() => now);
    log.add({ stage: 'page', provider: 'p', providerName: 'P', model: 'm1', calls: 1, input: 100, output: 10 });
    log.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1, failed: 1 });
    now += 30 * 60_000;
    log.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1, input: 50 });
    now += 60 * 60_000;
    log.add({ stage: 'context', provider: 'p', model: 'm1', calls: 1 });
    log.add({ stage: 'page', reused: 4 });
    await log.flush();
    log.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1 });
    await log.flush();

    const rows = await new UsageLog().since('2026-11-20');
    const page9 = rows.find((r) => r.hour === 9 && r.stage === 'page')!;
    expect(page9).toMatchObject({ day: '2026-11-20', providerName: 'P', calls: 3, failed: 1, input: 150, output: 10 });
    expect(rows.find((r) => r.hour === 10 && r.stage === 'page' && r.provider === 'p')!.calls).toBe(1);
    expect(rows.find((r) => r.stage === 'context')!.calls).toBe(1);
    expect(rows.find((r) => r.provider === '')!.reused).toBe(4);
    expect(await new UsageLog().since('2026-11-21')).toEqual([]);
  });

  it('includes what was counted and not written yet when asked', async () => {
    const log = new UsageLog();
    log.add({ stage: 'selection', provider: 'p', model: 'm1', calls: 2 });
    const rows = await log.since(localDay(Date.now()));
    expect(rows.map((r) => r.calls)).toEqual([2]);
  });

  it('drops counts older than it keeps', async () => {
    const today = new Date(2026, 10, 20, 12).getTime();
    const old = new UsageLog(() => new Date(2025, 0, 1, 12).getTime());
    old.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1 });
    await old.flush();
    const log = new UsageLog(() => today);
    log.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1 });
    await log.flush();
    const rows = await log.since('2000-01-01');
    expect(rows.map((r) => r.day)).toEqual(['2026-11-20']);
  });

  it('keeps counts it could not write and writes them on the next try', async () => {
    const log = new UsageLog();
    const open = indexedDB.open.bind(indexedDB);
    const spy = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
      throw new Error('blocked');
    });
    log.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1 });
    await log.flush();
    spy.mockImplementation(open);
    log.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1 });
    await log.flush();
    expect((await new UsageLog().since('2000-01-01')).map((r) => r.calls)).toEqual([2]);
    spy.mockRestore();
  });

  it('dates a count by the moment given, not by when it is added', async () => {
    const log = new UsageLog(() => new Date(2026, 10, 21, 0, 0, 5).getTime());
    log.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1, at: new Date(2026, 10, 20, 23, 59, 50).getTime() });
    const rows = await log.since('2000-01-01');
    expect(rows.map((r) => [r.day, r.hour])).toEqual([['2026-11-20', 23]]);
  });

  it('adds latency to hours stored before latency was kept', async () => {
    const day = '2026-11-20';
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('pure-translate-usage', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('hours', { keyPath: 'key' }).createIndex('day', 'day');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const old = { ...row({ day, calls: 3 }), key: [day, 9, 'page', 'p', 'm1'].join('\u0000') } as Record<string, unknown>;
    delete old.latency;
    delete old.timed;
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('hours', 'readwrite');
      transaction.objectStore('hours').put(old);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
    expect((await new UsageLog().since(day))[0]).toMatchObject({ calls: 3, latency: 0, timed: 0 });
    const log = new UsageLog(() => new Date(2026, 10, 20, 9, 30).getTime());
    log.add({ stage: 'page', provider: 'p', model: 'm1', calls: 1, latency: 900, timed: 1 });
    await log.flush();
    expect((await new UsageLog().since(day))[0]).toMatchObject({ calls: 4, latency: 900, timed: 1 });
  });

  it('steps back days across month ends', () => {
    expect(dayBefore('2026-03-01', 1)).toBe('2026-02-28');
    expect(dayBefore('2026-11-20', 0)).toBe('2026-11-20');
  });
});

describe('usage of the translation service', () => {
  it('logs each request that went out, by stage and model, with its tokens and failures', async () => {
    let attempt = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        attempt++;
        if (attempt === 1) return new Response('busy', { status: 503 });
        const texts = JSON.parse(JSON.parse(init.body as string).messages[1].content) as string[];
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(texts.map((t) => `译${t}`)) } }], usage: { prompt_tokens: 40, completion_tokens: 9 } }),
          { status: 200 },
        );
      }),
    );
    const log = new UsageLog();
    const service = new TranslationService(new PersistentCache(), log);
    const settings = resolveSettings(withProviders([llm('p')], { pageEngine: 'model:p/m1' }), 'https://a.test/');
    await service.translate(['Hello there'], settings, { scene: 'page' });
    await service.translate(['Hello there'], settings, { scene: 'selection' });
    const rows = await log.since('2000-01-01');
    const page = rows.find((r) => r.stage === 'page' && r.provider === 'p')!;
    // One refused try and the one that answered.
    expect(page).toMatchObject({ model: 'm1', providerName: 'p', calls: 2, failed: 1, input: 40, output: 9 });
    // The second asked nothing: the cache answered it.
    expect(rows.find((r) => r.stage === 'selection' && r.provider === '')!.reused).toBe(1);
    expect(rows.some((r) => r.stage === 'selection' && r.provider === 'p')).toBe(false);
  });

  it('times each answered request from sending to the reply, and leaves failed tries untimed', async () => {
    let now = new Date(2026, 10, 20, 9).getTime();
    let attempt = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        attempt++;
        if (attempt === 1) {
          now += 5_000;
          return new Response('busy', { status: 503 });
        }
        now += 800;
        const texts = JSON.parse(JSON.parse(init.body as string).messages[1].content) as string[];
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(texts.map((t) => `译${t}`)) } }] }), { status: 200 });
      }),
    );
    const log = new UsageLog(() => now);
    const service = new TranslationService(new PersistentCache(), log);
    const settings = resolveSettings(withProviders([llm('p')], { pageEngine: 'model:p/m1' }), 'https://a.test/');
    await service.translate(['Hello there'], settings, { scene: 'page' });
    const page = (await log.since('2000-01-01')).find((r) => r.stage === 'page' && r.provider === 'p')!;
    expect(page).toMatchObject({ calls: 2, failed: 1, latency: 800, timed: 1 });
  });

  it('counts a reply that was not a translation as a failed call, and a shared failure as no cache answer', async () => {
    let reply = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        reply++;
        await new Promise((resolve) => setTimeout(resolve, 30));
        return new Response(JSON.stringify({ choices: [{ message: { content: reply <= 2 ? 'Sorry, I cannot.' : '["好"]' } }] }), { status: 200 });
      }),
    );
    const log = new UsageLog();
    const service = new TranslationService(new PersistentCache(), log);
    const settings = resolveSettings(withProviders([llm('p')], { pageEngine: 'model:p/m1' }), 'https://a.test/');
    // Two asking at once: one sends, the other waits for that answer, which fails.
    const results = await Promise.allSettled([
      service.translate(['Good'], settings, { scene: 'page' }),
      service.translate(['Good'], settings, { scene: 'page' }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    const rows = await log.since('2000-01-01');
    expect(rows.find((r) => r.provider === 'p')).toMatchObject({ calls: 2, failed: 2 });
    expect(rows.some((r) => r.reused > 0)).toBe(false);
  });

  it('logs a test as a test and a model list not at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/models')
          ? new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200 })
          : new Response(JSON.stringify({ choices: [{ message: { content: '["你好"]' } }] }), { status: 200 }),
      ),
    );
    const log = new UsageLog();
    const service = new TranslationService(new PersistentCache(), log);
    const settings = resolveSettings(withProviders([llm('p')]), '');
    await service.test('model:p/m1', settings);
    await service.models(settings.providers.find((p) => p.id === 'p')!);
    const rows = await log.since('2000-01-01');
    expect(rows.map((r) => [r.stage, r.calls])).toEqual([['test', 1]]);
  });
});

describe('usage report', () => {
  const settings = withProviders([
    llm('p'),
    { ...createProvider({ name: 'DeepL', kind: 'deepl', baseUrl: 'https://deepl.test/v2' }), id: 'd', currency: 'CNY', charPrice: 100 },
  ]);

  it('averages each model latency over the chosen days only, quickest first', () => {
    const rows = [
      row({ day: '2026-11-19', model: 'm1', calls: 2, latency: 4_000, timed: 2 }),
      row({ day: '2026-11-20', model: 'm1', calls: 3, latency: 3_000, timed: 3 }),
      row({ day: '2026-11-20', model: 'm2', calls: 2, latency: 400, timed: 2 }),
      // Counted before latency was kept: no time, and nothing to average.
      row({ day: '2026-11-20', provider: 'd', model: '', calls: 5 }),
    ];
    const order = seriesOrder(rows, settings);
    const week = buildReport(rows, settings, '2026-11-20', 7, 'calls', order);
    expect(week.latency.map((item) => [item.series.key, item.latency / item.timed])).toEqual([['p/m2', 200], ['p/m1', 1400]]);
    const yesterday = buildReport(rows, settings, '2026-11-19', 1, 'calls', order);
    expect(yesterday.latency.map((item) => [item.series.key, item.latency / item.timed])).toEqual([['p/m1', 2000]]);
    expect(yesterday.days).toEqual(['2026-11-19']);
    const detail = week.detail.find((line) => line.series === 'p/m1')!;
    expect(detail).toMatchObject({ latency: 7_000, timed: 5 });
    expect(duration(850)).toBe('850 毫秒');
    expect(duration(1400)).toBe('1.4 秒');
    expect(duration(12_345)).toBe('12 秒');
  });

  it('estimates cost from the prices set, cache hits at their own price', () => {
    expect(costOf(row({ input: 1_000_000, cached: 500_000, output: 100_000 }), settings)).toEqual({ USD: 1 + 0.25 + 0.8 });
    expect(costOf(row({ model: 'm2', input: 1000 }), settings)).toBeNull();
    expect(costOf(row({ provider: 'd', model: '', chars: 20_000 }), settings)).toEqual({ CNY: 2 });
    expect(costOf(row({ provider: 'google', model: '', chars: 9 }), settings)).toEqual({});
    expect(costOf(row({ provider: 'gone' }), settings)).toBeNull();
    expect(money({ USD: 2.05, CNY: 2 })).toBe('$2.05 + ¥2.00');
    expect(money({ CNY: 0 })).toBe('¥0.00');
    expect(money({})).toBe('0');
  });

  it('calls a cost unknown when a kind of token it used has no price, and known when every used kind has one', () => {
    const partial = withProviders([llm('p', { models: [createModel('m1', { inputPrice: 2 }), createModel('c', { cachedPrice: 1 })] })]);
    expect(costOf(row({ input: 1000, output: 10 }), partial)).toBeNull();
    expect(costOf(row({ input: 1_000_000 }), partial)).toEqual({ USD: 2 });
    expect(costOf(row({ model: 'c', input: 1_000_000, cached: 1_000_000 }), partial)).toEqual({ USD: 1 });
  });

  it('takes no price or currency from a backup that is not one', () => {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      providers: [...DEFAULT_SETTINGS.providers, { ...llm('p'), currency: 'EUR', charPrice: -1, models: [{ ...createModel('m1'), inputPrice: 'unknown', outputPrice: 3 }] }],
    });
    const provider = settings.providers.find((p) => p.id === 'p')!;
    expect([provider.currency, provider.charPrice, provider.models[0]!.inputPrice, provider.models[0]!.outputPrice]).toEqual(['USD', null, null, 3]);
  });

  it('sums the chosen days, by series and stage, and folds the smallest models', () => {
    const rows = [
      row({ day: '2026-11-19', calls: 3, failed: 1, input: 300, output: 30 }),
      row({ day: '2026-11-20', hour: 14, stage: 'context', calls: 1, input: 1000, output: 100 }),
      row({ day: '2026-11-20', model: 'm2', calls: 2, input: 10 }),
      row({ day: '2026-11-20', provider: '', model: '', reused: 5 }),
      row({ day: '2026-11-01', calls: 50 }),
      ...Array.from({ length: 8 }, (_, i) => row({ day: '2026-11-20', provider: `x${i}`, providerName: `X${i}`, model: '', calls: 1, chars: 10 })),
    ];
    const order = seriesOrder(rows, settings);
    const report = buildReport(rows, settings, '2026-11-20', 7, 'tokens', order);
    expect(report.days).toEqual(['2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20']);
    expect(report.totals).toMatchObject({ calls: 14, failed: 1, input: 1310, output: 130, chars: 80, reused: 5, activeDays: 2 });
    expect(report.daily.get('2026-11-19')!.get('p/m1')).toBe(330);
    expect(report.daily.get('2026-11-20')!.get('p/m1')).toBe(1100);
    expect(report.series).toHaveLength(8);
    expect(report.series[7]).toMatchObject({ key: OTHER_SERIES, label: '其余 3 个' });
    expect(report.heat.get('2026-11-20')![14]).toBe(1);
    expect(report.stages.map((s) => s.stage)).toEqual(['context', 'page']);
    const unpriced = report.detail.find((d) => d.series === 'p/m2')!;
    expect(unpriced.unpriced).toBe(true);
    expect(report.unpricedCalls).toBe(10);
    expect(report.cost.USD).toBeCloseTo((1300 * 2 + 130 * 8) / 1e6);
  });

  it('names a model that two providers share by its provider too', () => {
    const order = seriesOrder([row({ calls: 2 }), row({ provider: 'q', providerName: 'Q', calls: 1 })], withProviders([llm('p'), llm('q', { name: 'Q' })]));
    expect(order.map((s) => s.label)).toEqual(['m1 · p', 'm1 · Q']);
  });

  it('formats counts and axes in round numbers', () => {
    expect(compact(9876)).toBe('9,876');
    expect(compact(15_870_000)).toBe('1587万');
    expect(compact(130_000_000)).toBe('1.3亿');
    expect(axisSteps(1996)).toEqual([0, 500, 1000, 1500, 2000]);
    expect(axisSteps(0)).toEqual([0, 1]);
    expect(axisSteps(1)).toEqual([0, 1]);
    expect(axisSteps(3)).toEqual([0, 1, 2, 3]);
  });
});
