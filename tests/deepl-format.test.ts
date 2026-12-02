import { expect, it, vi } from 'vitest';
import { getLanguage } from '../src/lib/languages';
import { createProvider } from '../src/lib/settings';
import { translateDeepl } from '../src/lib/providers/deepl';
import { ProviderError } from '../src/lib/providers/types';

it('rejects every malformed position in an otherwise correctly sized DeepL reply', async () => {
  const report = vi.fn();
  const call = { provider: createProvider({ kind: 'deepl', name: 'fixture', baseUrl: 'https://example.invalid' }),
    apiKey: 'fixture', modelId: '', model: null, report };
  const request = { texts: ['a', 'b', 'c'], target: getLanguage('en'), prompt: { instructions: '' } };
  try {
    for (const broken of [undefined, null, { text: 4 }, {}]) for (let i = 0; i < request.texts.length; i++) {
      const translations = request.texts.map((text, j) => j === i ? broken : { text });
      vi.stubGlobal('fetch', async () => Response.json({ translations }));
      report.mockClear();
      await expect(translateDeepl(call, request)).rejects.toBeInstanceOf(ProviderError);
      expect(report).toHaveBeenCalledWith({ failed: 1 });
    }
    vi.stubGlobal('fetch', async () => Response.json({ translations: request.texts.map(text => ({ text })) }));
    await expect(translateDeepl(call, request)).resolves.toEqual(request.texts);
  } finally { vi.unstubAllGlobals(); }
});
