import { providerName, type ProviderConfig } from '../settings';
import { chatAnthropic, imageAnthropic, listAnthropicModels } from './anthropic';
import { chatBilibili, imageBilibili } from './bilibili';
import { translateDeepl, translateDeeplx } from './deepl';
import { translateGoogle } from './google';
import { translateWithChat, type ChatFunction } from './llm';
import { translateMicrosoft } from './microsoft';
import { chatOpenAi, imageOpenAi, listOpenAiModels } from './openai';
import { ProviderError, type ImageRequest, type ProviderCall, type TranslateRequest } from './types';
import { t } from '../i18n';

function chatFunction(provider: ProviderConfig): ChatFunction | null {
  if (provider.kind === 'openai') return chatOpenAi;
  if (provider.kind === 'anthropic') return chatAnthropic;
  return null;
}

export async function translateBatch(call: ProviderCall, request: TranslateRequest): Promise<string[]> {
  switch (call.provider.kind) {
    case 'bilibili':
      // The public translator gets only the requested strings and style.
      return translateWithChat(chatBilibili, call, { ...request, prompt: { instructions: request.prompt.instructions } });
    case 'google':
      return translateGoogle(call, request);
    case 'microsoft':
      return translateMicrosoft(call, request);
    case 'deepl':
      return translateDeepl(call, request);
    case 'deeplx':
      return translateDeeplx(call, request);
    default:
      return translateWithChat(chatFunction(call.provider)!, call, request);
  }
}

/** A free-form model call, for work other than translating text items. */
export async function chat(call: ProviderCall, system: string, user: string): Promise<string> {
  const run = chatFunction(call.provider);
  if (!run) throw new ProviderError(t('{name} 不是大模型', { name: call.provider.name }), false);
  return run(call, system, user);
}

/** The text in an image, translated; empty when the image holds none. */
export async function translateImage(call: ProviderCall, request: ImageRequest): Promise<string> {
  switch (call.provider.kind) {
    case 'bilibili':
      return imageBilibili(call, request);
    case 'openai':
      return imageOpenAi(call, request);
    case 'anthropic':
      return imageAnthropic(call, request);
    default:
      throw new ProviderError(t('{name} 不能翻译图片', { name: providerName(call.provider) }), false);
  }
}

/** Speech, image and embedding models cannot translate, so pickers hide them by default. */
const NON_CHAT_MODEL_RE = /embed|whisper|tts|dall-?e|image|moderation|rerank|audio|speech|asr|ocr|sora|stable-diffusion|flux|bge-|realtime/i;

export function isChatModel(id: string): boolean {
  return !NON_CHAT_MODEL_RE.test(id);
}

export async function listModels(provider: ProviderConfig, apiKey: string): Promise<string[]> {
  const call = { provider, apiKey };
  const ids =
    provider.kind === 'openai'
      ? await listOpenAiModels(call)
      : provider.kind === 'anthropic'
        ? await listAnthropicModels(call)
        : null;
  if (!ids) throw new ProviderError(t('{name} 不提供模型列表', { name: provider.name }), false);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}
