import { t } from '../i18n';
import { escapeAroundMarkup } from '../markup';
import { decodeEntities } from './entities';
import { charCount, ProviderError, requestJson, type ProviderCall, type TranslateRequest } from './types';

const ENDPOINT = 'https://edge.microsoft.com/translate/translatetext';

function translatedText(item: unknown): string | undefined {
  const translations: unknown = (item as { translations?: unknown } | null)?.translations;
  const text: unknown = Array.isArray(translations) ? (translations[0] as { text?: unknown } | null)?.text : undefined;
  return typeof text === 'string' ? text : undefined;
}

/** The endpoint treats its input as HTML, so text is escaped around the placeholders and decoded on return. */
export async function translateMicrosoft(call: ProviderCall, { texts, target }: TranslateRequest): Promise<string[]> {
  if (!texts.length) return [];
  const query = new URLSearchParams({ from: '', to: target.microsoft, isEnterpriseClient: 'false' });
  const reply = await requestJson(
    `${ENDPOINT}?${query}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(texts.map(escapeAroundMarkup)),
      credentials: 'omit',
    },
    t('微软翻译'),
    call.provider.timeoutSec,
    call.gate,
  );

  const translations: string[] = [];
  if (Array.isArray(reply) && reply.length === texts.length) {
    for (const item of reply as unknown[]) {
      const text = translatedText(item);
      if (text === undefined) break;
      translations.push(decodeEntities(text));
    }
  }
  if (translations.length !== texts.length) {
    call.report?.({ failed: 1 });
    throw new ProviderError(t('微软翻译返回格式异常'), false);
  }
  call.report?.({ chars: charCount(texts) });
  return translations;
}
