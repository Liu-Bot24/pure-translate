import { parseHeaders } from '../settings';
import { chatParams, IMAGE_SYSTEM_PROMPT, imageInstruction } from './llm';
import { count, ProviderError, requestJson, trimUrl, withoutThinking, type CallUsage, type ImageRequest, type ProviderCall } from './types';
import { t } from '../i18n';

interface AnthropicUsage {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
}

/** Input tokens there leave out the cached ones and those written to the cache; counted together here. */
export function anthropicUsage(usage: AnthropicUsage | undefined): CallUsage {
  const cached = count(usage?.cache_read_input_tokens);
  return {
    input: count(usage?.input_tokens) + cached + count(usage?.cache_creation_input_tokens),
    cached,
    output: count(usage?.output_tokens),
  };
}

const API_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 8192;

function headers(call: Pick<ProviderCall, 'apiKey' | 'provider'>): Record<string, string> {
  return {
    'x-api-key': call.apiKey,
    'anthropic-version': API_VERSION,
    // The API refuses requests carrying a browser Origin without this.
    'anthropic-dangerous-direct-browser-access': 'true',
    ...parseHeaders(call.provider.headers),
  };
}

export async function chatAnthropic(call: ProviderCall, system: string, user: string): Promise<string> {
  return sendAnthropic(call, system, user);
}

/** The text in an image, translated, from a model that takes images. */
export async function imageAnthropic(call: ProviderCall, { image, target }: ImageRequest): Promise<string> {
  const reply = await sendAnthropic(call, IMAGE_SYSTEM_PROMPT, [
    { type: 'image', source: { type: 'base64', media_type: image.mime, data: image.base64 } },
    { type: 'text', text: imageInstruction(target) },
  ]);
  return withoutThinking(reply);
}

async function sendAnthropic(call: ProviderCall, system: string, user: unknown): Promise<string> {
  const { temperature, topP, maxTokens, extraBody } = chatParams(call);
  const data = (await requestJson(
    `${trimUrl(call.provider.baseUrl)}/messages`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers(call) },
      body: JSON.stringify({
        model: call.modelId,
        max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS,
        system,
        messages: [{ role: 'user', content: user }],
        ...(temperature === null ? {} : { temperature }),
        ...(topP === null ? {} : { top_p: topP }),
        ...extraBody,
      }),
    },
    call.provider.name,
    call.provider.timeoutSec,
    call.gate,
  )) as { content?: { type?: string; text?: unknown }[]; usage?: AnthropicUsage };
  call.report?.(anthropicUsage(data?.usage));
  const blocks = data?.content;
  if (!Array.isArray(blocks)) throw new ProviderError(t('{name} 返回格式异常', { name: call.provider.name }), false);
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('');
}

export async function listAnthropicModels(call: Pick<ProviderCall, 'apiKey' | 'provider'>): Promise<string[]> {
  const data = (await requestJson(
    `${trimUrl(call.provider.baseUrl)}/models?limit=1000`,
    { headers: headers(call) },
    call.provider.name,
    call.provider.timeoutSec,
  )) as { data?: { id?: unknown }[] };
  if (!Array.isArray(data?.data)) throw new ProviderError(t('{name} 没有返回模型列表，请手动添加', { name: call.provider.name }), false);
  return data.data.map((item) => item.id).filter((id): id is string => typeof id === 'string');
}
