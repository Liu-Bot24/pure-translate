import { t } from '../i18n';
import { charCount, ProviderError, requestJson, type ProviderCall, type TranslateRequest } from './types';

const ENDPOINT = 'https://translate.googleapis.com/translate_a/t';

/** The keyless plain-text endpoint: texts go and come back exactly as they are, placeholders included. */
export async function translateGoogle(call: ProviderCall, { texts, target }: TranslateRequest): Promise<string[]> {
  if (!texts.length) return [];
  // Page text travels in the body only; URLSearchParams makes fetch send it urlencoded.
  const body = new URLSearchParams();
  for (const text of texts) body.append('q', text);
  const query = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: target.google });
  const reply = await requestJson(
    `${ENDPOINT}?${query}`,
    { method: 'POST', body, credentials: 'omit' },
    t('Google 翻译'),
    call.provider.timeoutSec,
    call.gate,
  );

  const translations: string[] = [];
  if (Array.isArray(reply) && reply.length === texts.length) {
    for (const item of reply as unknown[]) {
      if (!Array.isArray(item)) break;
      const [text, detected]: unknown[] = item;
      // Now and then a 200 holds `[""]`: no words and no detected language. That is not an answer.
      if (typeof text !== 'string' || (!text.trim() && !detected)) break;
      translations.push(text);
    }
  }
  if (translations.length !== texts.length) {
    call.report?.({ failed: 1 });
    throw new ProviderError(t('Google 翻译返回格式异常'), false);
  }
  call.report?.({ chars: charCount(texts) });
  return translations;
}
