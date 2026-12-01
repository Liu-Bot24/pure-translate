import { parseHeaders } from '../settings';
import { chatParams, IMAGE_SYSTEM_PROMPT, imageInstruction } from './llm';
import { count, dataUrl, ProviderError, requestJson, trimUrl, withoutThinking, type CallUsage, type ImageRequest, type ProviderCall } from './types';
import { t } from '../i18n';

interface OpenAiUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  prompt_tokens_details?: { cached_tokens?: unknown };
  /** How some compatible services report their cache instead. */
  prompt_cache_hit_tokens?: unknown;
}

/** Prompt tokens include the cached ones, completion tokens any reasoning. */
export function openAiUsage(usage: OpenAiUsage | undefined): CallUsage {
  return {
    input: count(usage?.prompt_tokens),
    cached: count(usage?.prompt_tokens_details?.cached_tokens) || count(usage?.prompt_cache_hit_tokens),
    output: count(usage?.completion_tokens),
  };
}

export function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = trimUrl(baseUrl);
  return trimmed.endsWith('/chat/completions') ? trimmed : `${trimmed}/chat/completions`;
}

export function modelsUrl(baseUrl: string): string {
  return `${trimUrl(baseUrl).replace(/\/chat\/completions$/, '')}/models`;
}

function authHeaders(call: Pick<ProviderCall, 'apiKey' | 'provider'>): Record<string, string> {
  return {
    ...(call.apiKey ? { Authorization: `Bearer ${call.apiKey}` } : {}),
    ...parseHeaders(call.provider.headers),
  };
}

export async function chatOpenAi(call: ProviderCall, system: string, user: string): Promise<string> {
  return sendOpenAi(call, system, user);
}

/** The text in an image, translated, from a model that takes images. */
export async function imageOpenAi(call: ProviderCall, { image, target }: ImageRequest): Promise<string> {
  const reply = await sendOpenAi(call, IMAGE_SYSTEM_PROMPT, [
    { type: 'text', text: imageInstruction(target) },
    { type: 'image_url', image_url: { url: dataUrl(image) } },
  ]);
  return withoutThinking(reply);
}

async function sendOpenAi(call: ProviderCall, system: string, user: unknown): Promise<string> {
  const { temperature, topP, maxTokens, reasoning, extraBody } = chatParams(call);
  const data = (await requestJson(
    chatCompletionsUrl(call.provider.baseUrl),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(call) },
      body: JSON.stringify({
        model: call.modelId,
        stream: false,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        ...(temperature === null ? {} : { temperature }),
        ...(topP === null ? {} : { top_p: topP }),
        ...(maxTokens === null ? {} : { max_tokens: maxTokens }),
        ...(reasoning ? { reasoning_effort: reasoning } : {}),
        ...extraBody,
      }),
    },
    call.provider.name,
    call.provider.timeoutSec,
    call.gate,
  )) as { choices?: { message?: { content?: unknown } }[]; usage?: OpenAiUsage };
  call.report?.(openAiUsage(data?.usage));
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new ProviderError(t('{name} 返回格式异常', { name: call.provider.name }), false);
  return content;
}

export async function listOpenAiModels(call: Pick<ProviderCall, 'apiKey' | 'provider'>): Promise<string[]> {
  const data = (await requestJson(
    modelsUrl(call.provider.baseUrl),
    { headers: authHeaders(call) },
    call.provider.name,
    call.provider.timeoutSec,
  )) as { data?: { id?: unknown }[]; models?: { id?: unknown; name?: unknown }[] };
  const items = data?.data ?? data?.models;
  if (!Array.isArray(items)) throw new ProviderError(t('{name} 没有返回模型列表，请手动添加', { name: call.provider.name }), false);
  return items.map((item) => item.id).filter((id): id is string => typeof id === 'string');
}
