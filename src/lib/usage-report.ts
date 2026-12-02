/** Turns the hourly usage log into what the usage page shows. */
import { t, uiLanguage, uiLocale, type Text } from './i18n';
import { isBuiltInProvider, isLlmProvider, providerName, type Currency, type Settings } from './settings';
import { dayBefore, STAGE_LABELS, type UsageRow, type UsageStage } from './usage-log';

export type Metric = 'calls' | 'tokens' | 'chars';

export const METRIC_LABELS: Record<Metric, Text> = { calls: '调用', tokens: 'Token', chars: '字符' };

/** Series beyond this many fold into one. */
export const MAX_SERIES = 7;
export const OTHER_SERIES = '\u0000other';

export interface Counts {
  calls: number;
  failed: number;
  input: number;
  cached: number;
  output: number;
  chars: number;
  /** Milliseconds the answered requests took, and how many of them there were. */
  latency: number;
  timed: number;
}

export type Cost = Partial<Record<Currency, number>>;

export interface Series {
  key: string;
  label: string;
  /** Its place in the colour order: the same model keeps its colour whatever is picked. */
  slot: number;
}

export interface DetailRow extends Counts {
  stage: UsageStage;
  series: string;
  label: string;
  provider: string;
  cost: Cost;
  /** No price is set for it, so its cost is unknown rather than nothing. */
  unpriced: boolean;
}

export interface Report {
  days: string[];
  totals: Counts & { reused: number; activeDays: number };
  cost: Cost;
  /** Calls on models without a price, whose cost the estimate leaves out. */
  unpricedCalls: number;
  /** Calls whose cost is known, free ones included. */
  pricedCalls: number;
  series: Series[];
  /** By day, then series: the amount of the chosen metric. */
  daily: Map<string, Map<string, number>>;
  stages: { stage: UsageStage; label: string; values: Map<string, number> }[];
  /** Each model's answered requests in the range, quickest on average first. */
  latency: { series: Series; latency: number; timed: number }[];
  /** Calls by day and hour. */
  heat: Map<string, number[]>;
  detail: DetailRow[];
}

const NO_COUNTS: Counts = { calls: 0, failed: 0, input: 0, cached: 0, output: 0, chars: 0, latency: 0, timed: 0 };

function addCounts(into: Counts, row: Counts) {
  into.calls += row.calls;
  into.failed += row.failed;
  into.input += row.input;
  into.cached += row.cached;
  into.output += row.output;
  into.chars += row.chars;
  into.latency += row.latency;
  into.timed += row.timed;
}

/** The average time an answered request took, or null when none was timed. */
export function averageLatency(counts: Pick<Counts, 'latency' | 'timed'>): number | null {
  return counts.timed > 0 ? counts.latency / counts.timed : null;
}

/** A time in milliseconds below a second, then in seconds. */
export function duration(ms: number): string {
  if (ms < 1000) return t('{n} 毫秒', { n: Math.round(ms) });
  const seconds = ms / 1000;
  return t('{n} 秒', { n: seconds < 10 ? seconds.toFixed(1) : Math.round(seconds) });
}

export function metricOf(counts: Counts, metric: Metric): number {
  if (metric === 'calls') return counts.calls;
  if (metric === 'tokens') return counts.input + counts.output;
  return counts.chars;
}

const seriesKey = (row: Pick<UsageRow, 'provider' | 'model'>) => `${row.provider}/${row.model}`;

/** What a row cost by the prices set now, or null where no price is set for what it used. */
export function costOf(row: Counts & Pick<UsageRow, 'provider' | 'model'>, settings: Settings): Cost | null {
  const provider = settings.providers.find((item) => item.id === row.provider);
  if (!provider) return null;
  if (isBuiltInProvider(provider)) return {};
  const perMillion = (amount: number, price: number | null) => (price === null ? 0 : (amount * price) / 1_000_000);
  if (isLlmProvider(provider)) {
    const model = provider.models.find((item) => item.id === row.model);
    if (!model) return null;
    const fresh = Math.max(0, row.input - row.cached);
    const cachedPrice = model.cachedPrice ?? model.inputPrice;
    // Every kind of token it used needs a price; one without would be counted as free.
    const parts: [number, number | null][] = [[fresh, model.inputPrice], [row.cached, cachedPrice], [row.output, model.outputPrice]];
    if (parts.some(([amount, price]) => amount > 0 && price === null)) return null;
    if (parts.every(([amount]) => amount === 0) && model.inputPrice === null && cachedPrice === null && model.outputPrice === null) return null;
    return { [provider.currency]: parts.reduce((total, [amount, price]) => total + perMillion(amount, price), 0) };
  }
  if (provider.charPrice === null) return null;
  return { [provider.currency]: perMillion(row.chars, provider.charPrice) };
}

function addCost(into: Cost, cost: Cost) {
  for (const [currency, amount] of Object.entries(cost) as [Currency, number][]) into[currency] = (into[currency] ?? 0) + amount;
}

/** The days from the first to the last, oldest first. */
export function dayRange(last: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => dayBefore(last, count - 1 - i));
}

/**
 * Colours go by how much each model was called over everything loaded, so narrowing the range
 * or changing the measure never repaints one.
 */
export function seriesOrder(rows: UsageRow[], settings: Settings): Series[] {
  const calls = new Map<string, { calls: number; row: UsageRow }>();
  for (const row of rows) {
    if (!row.provider) continue;
    const key = seriesKey(row);
    const entry = calls.get(key) ?? { calls: 0, row };
    entry.calls += row.calls;
    calls.set(key, entry);
  }
  const sorted = [...calls.entries()].sort(([a, x], [b, y]) => y.calls - x.calls || (a < b ? -1 : 1));
  const named = sorted.map(([key, { row }]) => {
    const provider = settings.providers.find((item) => item.id === row.provider);
    const model = provider?.models.find((item) => item.id === row.model);
    const name = (provider && providerName(provider)) || row.providerName || row.provider;
    return { key, model: row.model ? model?.label || row.model : '', name };
  });
  // A model name that two providers share says which provider it is.
  const shared = new Set(named.map((item) => item.model).filter((name, i, all) => name && all.indexOf(name) !== i));
  return named.map(({ key, model, name }, slot) => ({
    key,
    label: !model ? name : shared.has(model) ? `${model} · ${name}` : model,
    slot,
  }));
}

export function buildReport(rows: UsageRow[], settings: Settings, today: string, dayCount: number, metric: Metric, order: Series[]): Report {
  const days = dayRange(today, dayCount);
  const inRange = new Set(days);
  const picked = rows.filter((row) => inRange.has(row.day));

  const shown = order.slice(0, MAX_SERIES);
  const folded = order.length > MAX_SERIES;
  const seriesOf = (row: UsageRow) => {
    const key = seriesKey(row);
    return shown.some((item) => item.key === key) ? key : OTHER_SERIES;
  };
  const series: Series[] = [...shown];
  if (folded) series.push({ key: OTHER_SERIES, label: t('其余 {n} 个', { n: order.length - MAX_SERIES }), slot: MAX_SERIES });

  const totals = { ...NO_COUNTS, reused: 0, activeDays: 0 };
  const cost: Cost = {};
  let unpricedCalls = 0;
  let pricedCalls = 0;
  const daily = new Map(days.map((day) => [day, new Map<string, number>()]));
  const stageValues = new Map<UsageStage, Map<string, number>>();
  const heat = new Map(days.map((day) => [day, new Array<number>(24).fill(0)]));
  const detail = new Map<string, DetailRow>();
  const timing = new Map<string, { latency: number; timed: number }>();
  const active = new Set<string>();
  const labels = new Map(order.map((item) => [item.key, item.label]));

  for (const row of picked) {
    totals.reused += row.reused;
    if (!row.provider) continue;
    addCounts(totals, row);
    if (row.calls > 0) active.add(row.day);
    const key = seriesOf(row);
    const amount = metricOf(row, metric);
    const day = daily.get(row.day)!;
    day.set(key, (day.get(key) ?? 0) + amount);
    let stage = stageValues.get(row.stage);
    if (!stage) {
      stage = new Map();
      stageValues.set(row.stage, stage);
    }
    stage.set(key, (stage.get(key) ?? 0) + amount);
    const hours = heat.get(row.day)!;
    hours[row.hour] = (hours[row.hour] ?? 0) + row.calls;
    if (row.timed > 0) {
      const time = timing.get(key) ?? { latency: 0, timed: 0 };
      time.latency += row.latency;
      time.timed += row.timed;
      timing.set(key, time);
    }

    const priced = costOf(row, settings);
    if (priced) {
      addCost(cost, priced);
      pricedCalls += row.calls;
    } else unpricedCalls += row.calls;
    const detailKey = `${row.stage}\u0000${seriesKey(row)}`;
    let line = detail.get(detailKey);
    if (!line) {
      const provider = settings.providers.find((item) => item.id === row.provider);
      line = {
        ...NO_COUNTS,
        stage: row.stage,
        series: seriesKey(row),
        label: labels.get(seriesKey(row)) ?? row.model,
        provider: (provider && providerName(provider)) || row.providerName || row.provider,
        cost: {},
        unpriced: false,
      };
      detail.set(detailKey, line);
    }
    addCounts(line, row);
    if (priced) addCost(line.cost, priced);
    else line.unpriced = true;
  }
  totals.activeDays = active.size;

  const stageOrder = Object.keys(STAGE_LABELS) as UsageStage[];
  const stages = stageOrder
    .filter((stage) => stageValues.has(stage))
    .map((stage) => ({ stage, label: t(STAGE_LABELS[stage]), values: stageValues.get(stage)! }))
    .sort((a, b) => sum(b.values) - sum(a.values));
  const latency = series
    .filter((item) => timing.has(item.key))
    .map((item) => ({ series: item, ...timing.get(item.key)! }))
    .sort((a, b) => a.latency / a.timed - b.latency / b.timed);
  return { days, totals, cost, unpricedCalls, pricedCalls, series, daily, stages, latency, heat, detail: [...detail.values()] };
}

export function sum(values: Map<string, number>): number {
  let total = 0;
  for (const value of values.values()) total += value;
  return total;
}

/** A count in full below ten thousand, then in 万 and 亿, or in K, M and B. */
export function compact(value: number): string {
  const trim = (n: number) => (n >= 100 ? Math.round(n).toString() : n.toFixed(1).replace(/\.0$/, ''));
  if (uiLanguage() === 'en') {
    // Each before it would round to a thousand of the one below.
    if (value >= 999_500_000) return `${trim(value / 1e9)}B`;
    if (value >= 999_500) return `${trim(value / 1e6)}M`;
    if (value >= 1e4) return `${trim(value / 1e3)}K`;
  } else {
    if (value >= 1e8) return `${trim(value / 1e8)}亿`;
    if (value >= 1e4) return `${trim(value / 1e4)}万`;
  }
  return Math.round(value).toLocaleString(uiLocale());
}

const SYMBOLS: Record<Currency, string> = { USD: '$', CNY: '¥' };

export function money(cost: Cost): string {
  const parts = (Object.entries(cost) as [Currency, number][])
    .filter(([currency, amount]) => currency in SYMBOLS && Number.isFinite(amount))
    .map(([currency, amount]) => `${SYMBOLS[currency]}${amount > 0 && amount < 0.01 ? amount.toFixed(4) : amount.toFixed(2)}`);
  // Only free services: nothing to pay, in any currency.
  return parts.length > 0 ? parts.join(' + ') : '0';
}

/** Steps of a value axis that end at a round number at or above the largest value. */
export function axisSteps(max: number, count = 4): number[] {
  if (!(max > 0) || !Number.isFinite(max)) return [0, 1];
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  // Counts are whole: a step below one would print the same number twice.
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= raw)!);
  const steps: number[] = [];
  for (let value = 0; value < max + step; value += step) steps.push(value);
  return steps;
}
