import { parseHeaders } from '../settings';
import { chatParams, IMAGE_SYSTEM_PROMPT, imageInstruction, type ChatFunction } from './llm';
import { count, dataUrl, ProviderError, requestJson, trimUrl, withoutThinking, type CallUsage, type ImageRequest, type ProviderCall } from './types';
import { t } from '../i18n';
import { requestChat, streamError, type ChatReply } from './chat-request';

export interface OpenAiUsage {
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

export const chatOpenAi: ChatFunction = sendOpenAi;

/** The text in an image, translated, from a model that takes images. */
export async function imageOpenAi(call: ProviderCall, { image, target }: ImageRequest): Promise<string> {
  const reply = await sendOpenAi(call, IMAGE_SYSTEM_PROMPT, [
    { type: 'text', text: imageInstruction(target) },
    { type: 'image_url', image_url: { url: dataUrl(image) } },
  ]);
  return withoutThinking(reply);
}

type OpenAiReply = { choices?: { message?: { content?: unknown } }[]; usage?: OpenAiUsage };
type OpenAiEvent = { choices?: { delta?: { content?: unknown } }[]; usage?: OpenAiUsage; error?: unknown };

/** The answer in a reply sent in one piece. */
export function openAiFromJson(data: unknown): ChatReply | null {
  const reply = data as OpenAiReply | null;
  const content = reply?.choices?.[0]?.message?.content;
  return typeof content === 'string' ? { text: content, usage: reply?.usage } : null;
}

/** The answer pieced together from a streamed reply; the usage comes in the last event, when the service sends it. */
export function openAiFromEvents(label: string, events: unknown[]): ChatReply | null {
  let text = '';
  let usage: OpenAiUsage | undefined;
  let recognised = false;
  for (const event of events as OpenAiEvent[]) {
    if (!event || typeof event !== 'object') continue;
    if (event.error) throw streamError(label, event.error);
    if (Array.isArray(event.choices)) {
      recognised = true;
      const piece = event.choices[0]?.delta?.content;
      if (typeof piece === 'string') text += piece;
    }
    if (event.usage) {
      recognised = true;
      usage = event.usage;
    }
  }
  return recognised ? { text, usage } : null;
}

async function sendOpenAi(call: ProviderCall, system: string, user: unknown): Promise<string> {
  const { temperature, topP, maxTokens, reasoning, extraBody } = chatParams(call);
  const label = call.provider.name;
  const reply = await requestChat({
    url: chatCompletionsUrl(call.provider.baseUrl),
    label,
    timeoutSec: call.provider.timeoutSec,
    gate: call.gate,
    init: (stream) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(call) },
      body: JSON.stringify({
        model: call.modelId,
        stream,
        ...(stream ? { stream_options: { include_usage: true } } : {}),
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
    }),
    fromJson: openAiFromJson,
    fromEvents: (events) => openAiFromEvents(label, events),
  });
  call.report?.(openAiUsage(reply.usage as OpenAiUsage | undefined));
  return reply.text;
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
