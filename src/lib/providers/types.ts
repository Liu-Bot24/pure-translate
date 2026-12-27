import { t } from '../i18n';
import type { Language } from '../languages';
import { stripMarkup } from '../markup';
import type { PromptInput } from '../prompts';
import type { ModelConfig, ProviderConfig } from '../settings';

/**
 * Every request to a provider passes through here on its way out: it waits its turn under the
 * provider's limits, is tried again after a passing failure, and is not sent at all once
 * nobody wants its answer any more. A request already sent is let finish: its answer is
 * paid for either way, and goes to the cache.
 */
export type Gate = <T>(send: () => Promise<T>) => Promise<T>;

/** One request to one provider, with the key and model already chosen. */
export interface ProviderCall {
  provider: ProviderConfig;
  modelId: string;
  model: ModelConfig | null;
  apiKey: string;
  gate?: Gate;
  /** Told what an answered request used, as far as the service says. */
  report?: (usage: CallUsage) => void;
}

/** What one answered request used: tokens as the service counts them, or characters sent. */
export interface CallUsage {
  /** Input tokens, those answered from the service's cache included. */
  input?: number;
  cached?: number;
  output?: number;
  chars?: number;
  /** The service answered, but not with anything usable. */
  failed?: number;
}

/** Characters of the texts as written, formatting placeholders left out: what a reader would count. */
export function charCount(texts: string[]): number {
  return texts.reduce((sum, text) => sum + [...stripMarkup(text)].length, 0);
}

/** A count from a reply, or nothing when it is not a sensible number. */
export function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export interface TranslateRequest {
  texts: string[];
  target: Language;
  prompt: PromptInput;
  /** Keep a finished subrequest if one of its siblings fails. */
  onPartial?: (source: string, translation: string) => void;
  /** Last-resort evidence only. A regular answer from any target still wins. */
  onCandidate?: (source: string, translation: string) => void;
}

export async function translateParts(
  groups: string[][], translate: (group: string[], index: number) => Promise<string[]>, onPartial: TranslateRequest['onPartial'],
): Promise<string[]> {
  const results = await Promise.allSettled(groups.map(translate));
  const failure = results.find((result) => result.status === 'rejected');
  const translations: string[] = [];
  results.forEach((result, i) => {
    if (result.status !== 'fulfilled') return;
    result.value.forEach((value, j) => {
      if (failure) onPartial?.(groups[i]![j]!, value);
      else translations.push(value);
    });
  });
  if (failure) throw failure.reason;
  return translations;
}

/** An image ready to send: its bytes in base64 and their type. */
export interface ImagePayload {
  mime: string;
  base64: string;
}

export interface ImageRequest {
  image: ImagePayload;
  target: Language;
}

export function dataUrl(image: ImagePayload): string {
  return `data:${image.mime};base64,${image.base64}`;
}

/** A model's answer without the thinking some put before it. */
export function withoutThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
}

/** Some gateways supply only the closing reasoning delimiter. A literal
 * tag inside a valid JSON translation must remain the user's text. */
export function structuredReply(reply: string): string {
  if (!/<\/think>/i.test(reply)) return reply.trim();
  // A preface can end at a closing tag, while a later identical tag
  // is literal text in the answer. Only accept a complete JSON suffix.
  const starts = [0];
  for (const end of reply.matchAll(/<\/think>\s*(?=(?:```[a-z]*\s*)?[\[{])/gi)) {
    // Bound the number of full parses even for pathological output.
    if (starts.length === 5) starts.splice(1, 1);
    starts.push(end.index + end[0].length);
  }
  for (const at of starts) {
    const candidate = reply.slice(at);
    const text = candidate.trim().replace(/^```[a-z]*\s*|\s*```$/gi, '');
    if (!/^[\[{]/.test(text)) continue;
    try {
      JSON.parse(text);
      return text;
    } catch { /* A reasoning prefix may itself contain an example. */ }
  }
  return withoutThinking(reply);
}

export class ProviderError extends Error {
  constructor(
    message: string,
    /** Worth trying again with the same key. */
    readonly retryable: boolean,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export class ReplyFormatError extends ProviderError {}

/** The second attempt already asked for an ordinary reply. Repeating the
 * same broken stream would spend more without recovering any trustworthy text. */
export class IncompleteStreamError extends ProviderError {}

/** Diagnostics in a content script are readable by the page, including
 * titles, tooltips and open shadow roots. Never embed a server's reply. */
export function publicError(error: unknown): string {
  if (error instanceof CancelledError) return t('已取消');
  if (error instanceof ReplyFormatError) return t('{name} 返回的译文格式不对', { name: t('翻译服务') });
  if (error instanceof IncompleteStreamError) return t('{name} 返回的数据流不完整', { name: t('翻译服务') });
  if (error instanceof ProviderError && error.status && error.status >= 400 && error.status < 600) {
    return t('{name} 返回 {status}', { name: t('翻译服务'), status: error.status });
  }
  return t('翻译服务未能完成请求，请检查设置或稍后再试');
}

/** The answer is no longer wanted, so the request was never sent. Not a failure of anything. */
export class CancelledError extends Error {
  constructor() {
    super(t('已取消'));
  }
}

export async function httpFailure(response: Response, url: string, init: RequestInit, label: string): Promise<ProviderError> {
  const body = redact(await response.text().catch(() => ''), url, init).slice(0, 300);
  const { status } = response;
  const after = response.headers?.get('retry-after')?.trim();
  const delay = after ? (/^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now()) : 0;
  return new ProviderError(body
    ? t('{name} 返回 {status}：{body}', { name: label, status, body })
    : t('{name} 返回 {status}', { name: label, status }),
    status === 429 || status >= 500, status, delay > 0 ? delay : undefined);
}

const direct: Gate = (send) => send();

export async function requestJson(url: string, init: RequestInit, label: string, timeoutSec = 60, gate: Gate = direct): Promise<unknown> {
  return gate(async () => {
    const timeout = AbortSignal.timeout(Math.max(1, timeoutSec) * 1000);
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: timeout });
    } catch (error) {
      if (timeout.aborted) throw new ProviderError(t('{name} 请求超时（{n} 秒）', { name: label, n: timeoutSec }), false);
      throw new ProviderError(t('{name} 网络请求失败：{error}', { name: label, error: redact((error as Error).message, url, init) }), true);
    }
    if (!response.ok) throw await httpFailure(response, url, init, label);
    try {
      return await response.json();
    } catch {
      throw new ProviderError(t('{name} 返回了无法解析的内容', { name: label }), false);
    }
  });
}

/** The text with every credential the request carried, in its headers or its address, blanked out. */
export function redact(text: string, url: string, init: RequestInit): string {
  const secrets: string[] = [];
  // Do not erase status codes or ordinary diagnostic words due to a
  // known version, flag or scope. Unknown values remain private even
  // when only one character long.
  const shortOption = (name: string, value: string) =>
    value.length < 6 && /^(v|version|api-version|dt|format|lang|stream|limit|page|timeout)$/i.test(name);
  try {
    new Headers(init.headers).forEach((value, name) => {
      if (/^(content-type|accept)$/i.test(name) ||
          (name === 'anthropic-dangerous-direct-browser-access' && /^(true|false)$/i.test(value)) ||
          (/^x-(env|scope)$/i.test(name) && value.length < 6)) return;
      secrets.push(value.trim(), value.replace(/^\s*(bearer|basic|token|deepl-auth-key)\s+/i, '').trim());
    });
    const address = new URL(url);
    for (const pair of address.search.slice(1).split('&')) {
      if (!pair.includes('=')) continue;
      const raw = pair.slice(pair.indexOf('=') + 1);
      new URLSearchParams(pair).forEach((value, name) => {
        if (!shortOption(name, value)) secrets.push(value.trim(), raw);
      });
    }
  } catch {
    // Invalid headers can throw a diagnostic containing the value itself.
    return '***';
  }
  let clean = text;
  for (const secret of [...new Set(secrets)].filter(Boolean).sort((a, b) => b.length - a.length)) {
    clean = clean.split(secret).join('***');
  }
  return clean;
}

export function checkedEndpoint(base: string): URL {
  let url: URL;
  try {
    url = new URL(base.trim());
  } catch {
    throw new ProviderError(t('接口地址无效'), false);
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new ProviderError(t('接口地址无效'), false);
  return url;
}

/** Operate on the path only. A private gateway may carry query parameters
 * or have a single-label hostname that happens to match part of the path. */
export function providerUrl(base: string, route: '/chat/completions' | '/messages' | '/translate', models = false): string {
  const url = checkedEndpoint(base);
  const path = url.pathname.replace(/\/+$/, '');
  const root = path.endsWith(route) ? path.slice(0, -route.length) : path;
  url.pathname = root + (models ? '/models' : route);
  if (models && route === '/messages' && !url.searchParams.has('limit')) {
    url.search += (url.search ? '&' : '?') + 'limit=1000';
  }
  return url.href;
}
