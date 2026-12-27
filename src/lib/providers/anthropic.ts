import { parseHeaders } from '../settings';
import { chatParams, IMAGE_SYSTEM_PROMPT, imageInstruction, type ChatFunction } from './llm';
import { count, ProviderError, requestJson, providerUrl, withoutThinking, type CallUsage, type ImageRequest, type ProviderCall } from './types';
import { t } from '../i18n';
import { requestChat, streamError, type ChatReply } from './chat-request';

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

export const chatAnthropic: ChatFunction = sendAnthropic;

/** The text in an image, translated, from a model that takes images. */
export async function imageAnthropic(call: ProviderCall, { image, target }: ImageRequest): Promise<string> {
  const reply = await sendAnthropic(call, IMAGE_SYSTEM_PROMPT, [
    { type: 'image', source: { type: 'base64', media_type: image.mime, data: image.base64 } },
    { type: 'text', text: imageInstruction(target) },
  ]);
  return withoutThinking(reply);
}

type AnthropicReply = { content?: { type?: string; text?: unknown }[]; usage?: AnthropicUsage };
type AnthropicEvent = {
  type?: string;
  message?: { usage?: AnthropicUsage };
  delta?: { type?: string; text?: unknown };
  usage?: AnthropicUsage;
  error?: unknown;
};

/** The answer in a reply sent in one piece. */
export function anthropicFromJson(data: unknown): ChatReply | null {
  const reply = data as AnthropicReply | null;
  const blocks = reply?.content;
  if (!Array.isArray(blocks)) return null;
  const text = blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('');
  return { text, usage: reply?.usage };
}

/** The answer pieced together from a streamed reply: input counts come first, the output count last. */
export function anthropicFromEvents(label: string, events: unknown[]): ChatReply | null {
  let text = '';
  let usage: AnthropicUsage = {};
  let recognised = false;
  for (const event of events as AnthropicEvent[]) {
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'error') throw streamError(label, event.error);
    if (event.type === 'message_start') {
      recognised = true;
      usage = { ...usage, ...event.message?.usage };
    } else if (event.type === 'content_block_delta') {
      recognised = true;
      if (event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') text += event.delta.text;
    } else if (event.type === 'message_delta') {
      recognised = true;
      usage = { ...usage, ...event.usage };
    }
  }
  return recognised ? { text, usage } : null;
}

async function sendAnthropic(call: ProviderCall, system: string, user: unknown): Promise<string> {
  const { temperature, topP, maxTokens, extraBody } = chatParams(call);
  const label = call.provider.name;
  const reply = await requestChat({
    url: providerUrl(call.provider.baseUrl, '/messages'),
    label,
    timeoutSec: call.provider.timeoutSec,
    image: Array.isArray(user),
    gate: call.gate,
    init: (stream) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers(call) },
      body: JSON.stringify({
        model: call.modelId,
        max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS,
        ...(stream ? { stream } : {}),
        system,
        messages: [{ role: 'user', content: user }],
        ...(temperature === null ? {} : { temperature }),
        ...(topP === null ? {} : { top_p: topP }),
        ...extraBody,
      }),
    }),
    fromJson: anthropicFromJson,
    fromEvents: (events) => anthropicFromEvents(label, events),
  });
  call.report?.(anthropicUsage(reply.usage as AnthropicUsage | undefined));
  return reply.text;
}

export async function listAnthropicModels(call: Pick<ProviderCall, 'apiKey' | 'provider'>): Promise<string[]> {
  const data = (await requestJson(
    providerUrl(call.provider.baseUrl, '/messages', true),
    { headers: headers(call) },
    call.provider.name,
    call.provider.timeoutSec,
  )) as { data?: { id?: unknown }[] };
  if (!Array.isArray(data?.data)) throw new ProviderError(t('{name} 没有返回模型列表，请手动添加', { name: call.provider.name }), false);
  return data.data.map((item) => item.id).filter((id): id is string => typeof id === 'string');
}
