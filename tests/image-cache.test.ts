import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { TranslationService } from '../src/lib/translation-service';
import { DEFAULT_SETTINGS, createProvider, createModel } from '../src/lib/settings';
import { resolveSettings } from '../src/lib/rules';
import { CancelledError } from '../src/lib/providers/types';
import { loadImage } from '../src/lib/image';

const pixels = vi.hoisted(() => ({ data: 'AA==' }));
vi.mock('../src/lib/image', () => ({
  loadImage: vi.fn(async () => ({ mime: 'image/png', base64: pixels.data })),
}));

it('rejects a stale card engine before reading any pixels when images are off', async () => {
  const service = new TranslationService();
  const settings = resolveSettings({ ...DEFAULT_SETTINGS, imageEngine: '' }, 'https://page.invalid');
  vi.mocked(loadImage).mockClear();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  try {
    await expect(service.translateImage('https://page.invalid/no.png', settings, {
      engine: DEFAULT_SETTINGS.imageEngine,
    })).rejects.toBeInstanceOf(CancelledError);
    expect(loadImage).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('reuses the same image bytes and refetches changed content at a stable address', async () => {
  const service = new TranslationService();
  const provider = {
    ...createProvider({ kind: 'openai', name: 'fixture', baseUrl: 'https://test.invalid' }),
    id: 'p', models: [createModel('m')], defaultModel: 'm',
  };
  const settings = resolveSettings({ ...DEFAULT_SETTINGS, providers: [provider], imageEngine: 'model:p/m' }, 'https://page.invalid');
  const received: string[] = [];
  const image = () => service.translateImage('https://page.invalid/today.png', settings, {});
  try {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const parts = JSON.parse(String(init.body)).messages[1].content as { image_url?: { url: string } }[];
      received.push(parts.find(part => part.image_url)?.image_url?.url ?? '');
      return Response.json({ choices: [{ message: { content: 'v' + received.length } }] });
    });
    expect(await image()).toBe('v1');
    expect(await image()).toBe('v1');
    pixels.data = 'AQ==';
    expect(await image()).toBe('v2');
    pixels.data = 'AA==';
    expect(await image()).toBe('v1');
    await service.clearCache();
    expect(await image()).toBe('v3');
    expect(received).toEqual(['AA==', 'AQ==', 'AA=='].map(bytes => 'data:image/png;base64,' + bytes));
  } finally {
    vi.unstubAllGlobals();
  }
});
