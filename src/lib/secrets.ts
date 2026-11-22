/**
 * API keys and custom request headers, kept apart from the settings. The settings are read by
 * the script running in every web page; these live in the extension's own database, which only
 * the background and the extension's pages can open. A web page's process never holds them.
 */
const DB_NAME = 'pure-translate-secrets';
const DB_VERSION = 1;
const STORE = 'providers';

export interface ProviderSecret {
  id: string;
  apiKeys: string[];
  headers: string;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readSecrets(): Promise<Map<string, ProviderSecret>> {
  const db = await open();
  try {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    const all = await new Promise<ProviderSecret[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result as ProviderSecret[]);
      request.onerror = () => reject(request.error);
    });
    return new Map(all.map((secret) => [secret.id, secret]));
  } finally {
    db.close();
  }
}

/** Replaces everything stored: a provider left out has no secrets any more. */
export async function writeSecrets(secrets: Map<string, ProviderSecret>): Promise<void> {
  const db = await open();
  try {
    const transaction = db.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    store.clear();
    for (const secret of secrets.values()) if (secret.apiKeys.length > 0 || secret.headers) store.put(secret);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}
