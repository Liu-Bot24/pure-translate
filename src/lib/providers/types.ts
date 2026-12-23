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

export class ProviderError extends Error {
  constructor(
    message: string,
    /** Worth trying again with the same key. */
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
  }
}

export class ReplyFormatError extends ProviderError {}

/** The answer is no longer wanted, so the request was never sent. Not a failure of anything. */
export class CancelledError extends Error {
  constructor() {
    super(t('已取消'));
  }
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
      throw new ProviderError(t('{name} 网络请求失败：{error}', { name: label, error: (error as Error).message }), true);
    }
    if (!response.ok) {
      // The message travels to the page that asked; a service that repeats the request back must
      // not have it carry the key there.
      const body = redact(await response.text().catch(() => ''), url, init).slice(0, 300);
      const retryable = response.status === 429 || response.status >= 500;
      throw new ProviderError(body
        ? t('{name} 返回 {status}：{body}', { name: label, status: response.status, body })
        : t('{name} 返回 {status}', { name: label, status: response.status }), retryable, response.status);
    }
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
  new Headers(init.headers).forEach((value, name) => {
    if (/^(content-type|accept)$/i.test(name)) return;
    secrets.push(value.trim(), value.replace(/^\s*(bearer|basic|token|deepl-auth-key)\s+/i, '').trim());
  });
  try {
    new URL(url).searchParams.forEach((value) => secrets.push(value.trim()));
  } catch {
    // Not an address that could carry anything.
  }
  let clean = text;
  for (const secret of [...new Set(secrets)].filter((value) => value.length >= 6).sort((a, b) => b.length - a.length)) {
    clean = clean.split(secret).join('***');
  }
  return clean;
}

export function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}
