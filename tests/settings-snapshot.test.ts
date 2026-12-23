import { expect, it, vi } from 'vitest';
import type { ProviderSecret } from '../src/lib/secrets';

const local = new Map<string, unknown>();
let records = new Map<string, ProviderSecret>();
const snapshot = (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys])
  .map(key => [key, structuredClone(local.get(key))]));
const get = vi.fn(async (keys: string | string[]) => snapshot(keys));
vi.mock('wxt/browser', () => ({
  browser: { storage: { local: { get: (keys: string | string[]) => get(keys), set: async (items: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(items)) local.set(key, structuredClone(value));
  } } } },
}));
vi.mock('../src/lib/secrets', () => ({
  readSecrets: async () => records,
  writeSecrets: async (next: Map<string, ProviderSecret>) => { records = structuredClone(next); },
}));

const { createProvider, DEFAULT_SETTINGS } = await import('../src/lib/settings');
const { fullSettings, replaceAll, takeBackup } = await import('../src/lib/settings-store');

it('pairs both halves of a settings revision even if a replacement starts during the read', async () => {
  const revision = (i: number) => ({ ...DEFAULT_SETTINGS, providers: [{
    ...createProvider({ kind: 'openai', name: 'Example', baseUrl: `https://v${i}.example.invalid` }),
    id: 'example', headers: `X-Revision: ${i}`,
  }] });
  for (let i = 0; i < 8; i++) {
    await replaceAll(revision(i));
    let write: Promise<unknown>;
    get.mockImplementationOnce(async (keys) => {
      const value = snapshot(keys);
      write = replaceAll(revision(i + 1));
      // Let an unqueued writer finish all its (in-memory) promises before releasing the read.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return value;
    });
    const before = await fullSettings();
    await write!;
    expect(before.providers.find((p) => p.id === 'example')).toMatchObject(revision(i).providers[0]!);
    expect((await fullSettings()).providers.find((p) => p.id === 'example')).toMatchObject(revision(i + 1).providers[0]!);
  }
});

it('derives the language and its presence from one settings record per backup', async () => {
  for (const targetLang of [undefined, 'ja', 'fr', 'zh-TW']) {
    local.set('settings', { version: 3, ...(targetLang && { targetLang }) });
    get.mockClear();
    const backup = await takeBackup(false);
    expect(get).toHaveBeenCalledTimes(1);
    expect(backup.targetLang).toBe(targetLang);
  }
});
