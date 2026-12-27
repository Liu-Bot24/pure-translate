import { deeplCode } from '../languages';
import { escapeAroundMarkup } from '../markup';
import { parseHeaders } from '../settings';
import { decodeEntities } from './entities';
import { charCount, checkedEndpoint, ProviderError, requestJson, translateParts, providerUrl, type ProviderCall, type TranslateRequest } from './types';
import { t } from '../i18n';

export async function translateDeepl(call: ProviderCall, { texts, target }: TranslateRequest): Promise<string[]> {
  if (!call.apiKey) throw new ProviderError(t('尚未填写 {name} 的 API Key', { name: call.provider.name }), false);
  const data = (await requestJson(
    providerUrl(call.provider.baseUrl, '/translate'),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `DeepL-Auth-Key ${call.apiKey}`,
        ...parseHeaders(call.provider.headers),
      },
      body: JSON.stringify({ text: texts.map(escapeAroundMarkup), target_lang: deeplCode(target), tag_handling: 'xml' }),
    },
    call.provider.name,
    call.provider.timeoutSec,
    call.gate,
  )) as { translations?: { text?: unknown }[] };
  const items = data?.translations;
  if (!Array.isArray(items) || items.length !== texts.length ||
      !items.every((item): item is { text: string } => typeof item?.text === 'string')) {
    call.report?.({ failed: 1 });
    throw new ProviderError(t('{name} 返回格式异常', { name: call.provider.name }), false);
  }
  call.report?.({ chars: charCount(texts) });
  return items.map((item) => decodeEntities(item.text));
}

/** DeepLX takes one text per request. */
export async function translateDeeplx(call: ProviderCall, { texts, target, onPartial }: TranslateRequest): Promise<string[]> {
  return translateParts(texts.map((text) => [text]), async (group) => {
    const text = group[0]!;
    const data = (await requestJson(
      checkedEndpoint(call.provider.baseUrl).href,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(call.apiKey ? { Authorization: `Bearer ${call.apiKey}` } : {}),
          ...parseHeaders(call.provider.headers),
        },
        body: JSON.stringify({ text, source_lang: 'auto', target_lang: deeplCode(target).split('-')[0] }),
      },
      call.provider.name,
      call.provider.timeoutSec,
      call.gate,
    )) as { data?: unknown };
    if (typeof data?.data !== 'string') {
      call.report?.({ failed: 1 });
      throw new ProviderError(t('{name} 返回格式异常', { name: call.provider.name }), false);
    }
    call.report?.({ chars: charCount([text]) });
    return [data.data];
  }, onPartial);
}
