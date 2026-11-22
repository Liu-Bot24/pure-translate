/**
 * Translations kept in IndexedDB, so they survive the service worker going to sleep and
 * browser restarts. When it holds more than the limit, the oldest writes are evicted.
 * If IndexedDB is unavailable the cache silently stays empty and translation still works.
 */
const DB_NAME = 'pure-translate';
const DB_VERSION = 2;
const STORE = 'translations';
const CONTEXTS = 'contexts';
const BY_TIME = 'at';
const MAX_ENTRIES = 50_000;
/** Eviction trims below the limit so it does not run on every later write. */
const PRUNE_TO = 45_000;
const PRUNE_EVERY_WRITES = 500;
const MAX_CONTEXTS = 2_000;

interface Entry {
  key: string;
  value: string;
  at: number;
}

export interface CacheStats {
  translations: number;
  contexts: number;
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });
}

export class PersistentCache {
  private db: Promise<IDBDatabase | null> | null = null;
  private writes = 0;
  /** Whether this life has looked at the size of the store yet. */
  private checked = false;

  constructor(
    private readonly maxEntries = MAX_ENTRIES,
    private readonly pruneTo = PRUNE_TO,
    private readonly pruneEvery = PRUNE_EVERY_WRITES,
  ) {}

  private open(): Promise<IDBDatabase | null> {
    this.db ??= new Promise((resolve) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (error) {
        console.warn('[纯净翻译] 无法打开翻译缓存', error);
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of [STORE, CONTEXTS]) {
          if (db.objectStoreNames.contains(name)) continue;
          db.createObjectStore(name, { keyPath: 'key' }).createIndex(BY_TIME, 'at');
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        console.warn('[纯净翻译] 无法打开翻译缓存', request.error);
        resolve(null);
      };
    });
    return this.db;
  }

  async getMany(keys: string[]): Promise<(string | undefined)[]> {
    const db = await this.open();
    if (!db || keys.length === 0) return keys.map(() => undefined);
    try {
      const store = db.transaction(STORE, 'readonly').objectStore(STORE);
      return await Promise.all(
        keys.map(
          (key) =>
            new Promise<string | undefined>((resolve, reject) => {
              const request = store.get(key);
              request.onsuccess = () => resolve((request.result as Entry | undefined)?.value);
              request.onerror = () => reject(request.error);
            }),
        ),
      );
    } catch (error) {
      console.warn('[纯净翻译] 读取翻译缓存失败', error);
      return keys.map(() => undefined);
    }
  }

  async putMany(entries: [key: string, value: string][]): Promise<void> {
    const db = await this.open();
    if (!db || entries.length === 0) return;
    try {
      const transaction = db.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      const at = Date.now();
      for (const [key, value] of entries) store.put({ key, value, at } satisfies Entry);
      await done(transaction);
      this.writes += entries.length;
      // The first write of each life looks too: the worker is shut down after half a minute
      // idle, and a count that starts from zero every time might never reach the mark.
      if (!this.checked || this.writes >= this.pruneEvery) {
        this.checked = true;
        this.writes = 0;
        await this.prune(db, STORE, this.maxEntries, this.pruneTo);
      }
    } catch (error) {
      console.warn('[纯净翻译] 写入翻译缓存失败', error);
    }
  }

  /** A page's reading notes, one JSON string per page. */
  async getContext(key: string): Promise<string | undefined> {
    const db = await this.open();
    if (!db) return undefined;
    try {
      const request = db.transaction(CONTEXTS, 'readonly').objectStore(CONTEXTS).get(key);
      return await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve((request.result as Entry | undefined)?.value);
        request.onerror = () => reject(request.error);
      });
    } catch (error) {
      console.warn('[纯净翻译] 读取上下文缓存失败', error);
      return undefined;
    }
  }

  async putContext(key: string, value: string): Promise<void> {
    const db = await this.open();
    if (!db) return;
    try {
      const transaction = db.transaction(CONTEXTS, 'readwrite');
      transaction.objectStore(CONTEXTS).put({ key, value, at: Date.now() } satisfies Entry);
      await done(transaction);
      await this.prune(db, CONTEXTS, MAX_CONTEXTS, MAX_CONTEXTS);
    } catch (error) {
      console.warn('[纯净翻译] 写入上下文缓存失败', error);
    }
  }

  async clear(): Promise<void> {
    const db = await this.open();
    if (!db) return;
    const transaction = db.transaction([STORE, CONTEXTS], 'readwrite');
    transaction.objectStore(STORE).clear();
    transaction.objectStore(CONTEXTS).clear();
    await done(transaction);
  }

  async stats(): Promise<CacheStats> {
    const db = await this.open();
    if (!db) return { translations: 0, contexts: 0 };
    const transaction = db.transaction([STORE, CONTEXTS], 'readonly');
    const translations = transaction.objectStore(STORE).count();
    const contexts = transaction.objectStore(CONTEXTS).count();
    await done(transaction);
    return { translations: translations.result, contexts: contexts.result };
  }

  private async prune(db: IDBDatabase, name: string, limit: number, target: number) {
    const transaction = db.transaction(name, 'readwrite');
    const store = transaction.objectStore(name);
    const counting = store.count();
    counting.onsuccess = () => {
      let excess = counting.result > limit ? counting.result - target : 0;
      if (excess <= 0) return;
      const cursor = store.index(BY_TIME).openKeyCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current || excess <= 0) return;
        store.delete(current.primaryKey);
        excess--;
        current.continue();
      };
    };
    await done(transaction);
  }
}
