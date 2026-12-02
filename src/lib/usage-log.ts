/**
 * What was spent on providers, hour by hour: calls, tokens and characters, by where the request
 * came from and which model answered it. Only counts are kept, never text or addresses, in a
 * database of their own that clearing the translation cache leaves alone.
 */
import { done, openDatabase, requestValue } from './idb';
import { t, type Text } from './i18n';
import type { Scene } from './settings';

const DB_NAME = 'pure-translate-usage';
const DB_VERSION = 1;
const STORE = 'hours';
const BY_DAY = 'day';
/** Counts older than this go when the log is next written. */
const KEEP_DAYS = 400;
const FLUSH_MS = 500;
const RETRY_MS = 5_000;

/** Where a request came from. */
export type UsageStage = Scene | 'image' | 'context' | 'test';

export const STAGE_LABELS: Record<UsageStage, Text> = {
  page: '网页翻译',
  selection: '划词浮窗',
  input: '输入框翻译',
  image: '图片翻译',
  context: '读页面',
  test: '测试^stage',
};

/** One hour of one stage on one model. A row without a provider counts texts the cache answered. */
export interface UsageRow {
  /** Local date, YYYY-MM-DD. */
  day: string;
  /** Local hour, 0–23. */
  hour: number;
  stage: UsageStage;
  provider: string;
  /** As the provider was named then: it may have been renamed or removed since. */
  providerName: string;
  model: string;
  calls: number;
  failed: number;
  /** Input tokens, those the service answered from its own cache included. */
  input: number;
  cached: number;
  output: number;
  /** Characters sent to a machine translator. */
  chars: number;
  /** Texts answered without a request of their own. */
  reused: number;
  /** Milliseconds the answered requests took, from going out to the reply. */
  latency: number;
  /** Answered requests whose time is in `latency`. */
  timed: number;
}

/** What one request, or one answer, adds. */
export interface UsageDelta {
  stage: UsageStage;
  /** When it happened, if not now: a request is dated by when it went out, not by when it came back. */
  at?: number;
  provider?: string;
  providerName?: string;
  model?: string;
  calls?: number;
  failed?: number;
  input?: number;
  cached?: number;
  output?: number;
  chars?: number;
  reused?: number;
  latency?: number;
  timed?: number;
}

const COUNTS = ['calls', 'failed', 'input', 'cached', 'output', 'chars', 'reused', 'latency', 'timed'] as const;

interface Stored extends UsageRow {
  key: string;
}

export function localDay(time: number): string {
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The day a number of days before the given one. */
export function dayBefore(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return localDay(new Date(year!, month! - 1, date! - days, 12).getTime());
}

function keyOf(row: Pick<UsageRow, 'day' | 'hour' | 'stage' | 'provider' | 'model'>): string {
  return [row.day, row.hour, row.stage, row.provider, row.model].join('\u0000');
}

export class UsageLog {
  private db: Promise<IDBDatabase | null> | null = null;
  private unwritten = new Map<string, UsageRow>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writing: Promise<void> = Promise.resolve();
  /** Whether this life has dropped the counts too old to keep. */
  private pruned = false;

  constructor(readonly now: () => number = Date.now) {}

  private open(): Promise<IDBDatabase | null> {
    this.db ??= openDatabase(DB_NAME, DB_VERSION, (db) => {
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' }).createIndex(BY_DAY, 'day');
    }).catch(() => null);
    // Not opened this time, it is tried again on the next write rather than never.
    const opening = this.db;
    void opening.then((db) => {
      if (!db && this.db === opening) this.db = null;
    });
    return opening;
  }

  /** Counts something, written shortly after with whatever else came meanwhile. */
  add(delta: UsageDelta): void {
    const time = delta.at ?? this.now();
    const base = { day: localDay(time), hour: new Date(time).getHours(), stage: delta.stage, provider: delta.provider ?? '', model: delta.model ?? '' };
    const key = keyOf(base);
    let row = this.unwritten.get(key);
    if (!row) {
      row = { ...base, providerName: '', calls: 0, failed: 0, input: 0, cached: 0, output: 0, chars: 0, reused: 0, latency: 0, timed: 0 };
      this.unwritten.set(key, row);
    }
    if (delta.providerName) row.providerName = delta.providerName;
    for (const name of COUNTS) row[name] += Math.max(0, delta[name] ?? 0);
    this.timer ??= setTimeout(() => void this.flush(), FLUSH_MS);
  }

  /** Puts counts that could not be written back in line for the next write. */
  private requeue(rows: Iterable<UsageRow>, pending: Map<string, UsageRow>) {
    for (const row of rows) {
      const key = keyOf(row);
      const waiting = pending.get(key);
      if (!waiting) {
        pending.set(key, row);
        continue;
      }
      for (const name of COUNTS) waiting[name] += row[name];
      waiting.providerName ||= row.providerName;
    }
  }

  /** Adds what was counted to what is stored, one write after another. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const pending = this.unwritten;
    const rows = [...pending.values()];
    pending.clear();
    if (rows.length === 0) return this.writing;
    this.writing = this.writing
      .then(async () => {
        const db = await this.open();
        if (!db) throw new Error(t('无法打开用量统计'));
        const transaction = db.transaction(STORE, 'readwrite');
        const store = transaction.objectStore(STORE);
        for (const row of rows) {
          const key = keyOf(row);
          const request = store.get(key);
          request.onsuccess = () => {
            const stored = request.result as Stored | undefined;
            const next: Stored = stored ? { ...stored } : { ...row, key };
            // Hours stored before latency was kept have no time of their own.
            if (stored) for (const name of COUNTS) next[name] = (stored[name] ?? 0) + row[name];
            if (row.providerName) next.providerName = row.providerName;
            store.put(next);
          };
        }
        const pruning = !this.pruned;
        if (pruning) {
          const old = store.index(BY_DAY).openKeyCursor(IDBKeyRange.upperBound(dayBefore(localDay(this.now()), KEEP_DAYS), true));
          old.onsuccess = () => {
            const cursor = old.result;
            if (!cursor) return;
            store.delete(cursor.primaryKey);
            cursor.continue();
          };
        }
        await done(transaction);
        if (pruning) this.pruned = true;
      })
      .catch((error) => {
        console.warn('[纯净翻译] 写入用量统计失败', error);
        // Kept for the next try: a count that was paid for is not dropped on one failed write.
        this.requeue(rows, pending);
        if (pending === this.unwritten) this.timer ??= setTimeout(() => void this.flush(), RETRY_MS);
      });
    return this.writing;
  }

  /** Every hour counted from that day on, what has not been written yet included. */
  async since(day: string): Promise<UsageRow[]> {
    await this.flush();
    const db = await this.open();
    if (!db) return [];
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).index(BY_DAY).getAll(IDBKeyRange.lowerBound(day));
    const rows = (await requestValue(request)) as Stored[];
    return rows.map(({ key: _key, ...row }) => ({ ...row, latency: row.latency ?? 0, timed: row.timed ?? 0 }));
  }

  clear(): Promise<void> {
    const previous = this.unwritten;
    const next = new Map<string, UsageRow>();
    this.unwritten = next;
    const clearing = this.writing.then(async () => {
      const db = await this.open();
      if (!db) throw new Error(t('无法打开用量统计'));
      const transaction = db.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).clear();
      await done(transaction);
    });
    // A failed old write requeues into its own map. Keep it only if this clear also failed.
    this.writing = clearing.catch(() => {
      this.requeue(previous.values(), next);
      if (next === this.unwritten && next.size) this.timer ??= setTimeout(() => void this.flush(), RETRY_MS);
    });
    return clearing;
  }
}
