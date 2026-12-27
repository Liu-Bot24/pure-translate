import { browser } from 'wxt/browser';
import { t } from '../i18n';
import { BILIBILI_BASE, BILIBILI_ID, BILIBILI_MODELS, providerName } from '../settings';
import { requestChat } from './chat-request';
import { imageInstruction, type ChatFunction } from './llm';
import { openAiFromEvents, openAiFromJson, openAiUsage, type OpenAiUsage } from './openai';
import { dataUrl, ProviderError, withoutThinking, type ImageRequest, type ProviderCall } from './types';

const ENDPOINT = BILIBILI_BASE + '/chat/completions';
// Session rule IDs are local to the extension. Reuse idle slots, including any
// left behind by a worker that was terminated before its finally block ran.
const occupied = new Set<number>();
const FIRST_RULE = 860001;

function unavailable() {
  return new ProviderError(t('无法启用哔哩哔哩直连，请检查扩展权限或切换翻译服务。'), false);
}

async function withIndexRoute<T>(send: (url: string) => Promise<T>): Promise<T> {
  const network = browser.declarativeNetRequest;
  if (!network?.updateSessionRules || !browser.runtime.id) throw unavailable();
  let id = FIRST_RULE;
  while (occupied.has(id)) id++;
  // Even another provider calling this same endpoint must not match the rule.
  // This value is never stored or reused across translations.
  const url = ENDPOINT + '?pt=' + crypto.randomUUID();
  occupied.add(id);
  try {
    try {
      await network.updateSessionRules({
        removeRuleIds: [id],
        addRules: [{
          id, priority: 1,
          condition: {
            initiatorDomains: [browser.runtime.id], tabIds: [browser.tabs.TAB_ID_NONE],
            requestMethods: ['post'], resourceTypes: ['xmlhttprequest'],
            urlFilter: '|' + url + '|', isUrlFilterCaseSensitive: true,
          },
          action: {
            type: 'modifyHeaders', requestHeaders: [
              { header: 'User-Agent', operation: 'set', value: 'Index-Translate-Client/1.0' },
              { header: 'Origin', operation: 'remove' },
              { header: 'Referer', operation: 'remove' },
              { header: 'Cookie', operation: 'remove' },
            ],
          },
        }],
      });
    } catch {
      throw unavailable();
    }
    try {
      return await send(url);
    } finally {
      // Retry the local cleanup alone. Even a shutdown here must not repeat a
      // translation. This one-use URL retires and the slot is cleared on reuse.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await network.updateSessionRules({ removeRuleIds: [id] });
          break;
        } catch {
          // An invalidated extension context can no longer manage its rules.
        }
      }
    }
  } finally {
    occupied.delete(id);
  }
}

/** Only the built-in translator reaches this code. No provider secrets, model
 * overrides, additional request parameters, or redirects are accepted. */
async function sendIndex(call: ProviderCall, messages: { role: 'system' | 'user'; content: unknown }[]): Promise<string> {
  const { provider, modelId } = call;
  if (provider.id !== BILIBILI_ID || provider.kind !== 'bilibili' ||
      !BILIBILI_MODELS.some(id => id === modelId)) throw unavailable();
  const label = providerName(provider);
  // The normal gate runs after the asynchronous rule update, so a page that
  // changed in the meantime still has to authorize the actual network call.
  const reply = await withIndexRoute(url => requestChat({
    url, streamKey: 'builtin:index-translate', label, timeoutSec: provider.timeoutSec, gate: call.gate,
    image: Array.isArray(messages.at(-1)?.content),
    init: stream => ({
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelId, stream,
        ...(stream ? { stream_options: { include_usage: true } } : {}),
        temperature: 0, chat_template_kwargs: { enable_thinking: false },
        messages,
      }),
    }),
    fromJson: openAiFromJson,
    fromEvents: events => openAiFromEvents(label, events),
  }));
  call.report?.(openAiUsage(reply.usage as OpenAiUsage | undefined));
  return reply.text;
}

export const chatBilibili: ChatFunction = (call, system, user) =>
  sendIndex(call, [{ role: 'system', content: system }, { role: 'user', content: user }]);

export async function imageBilibili(call: ProviderCall, { image, target }: ImageRequest): Promise<string> {
  const reply = await sendIndex(call, [{ role: 'user', content: [
    { type: 'text', text: imageInstruction(target) },
    { type: 'image_url', image_url: { url: dataUrl(image) } },
  ] }]);
  return withoutThinking(reply);
}
