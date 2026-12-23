import { t } from '../i18n';
import { ProviderError, redact, type Gate } from './types';

/** A model's whole answer and what the service said it used. */
export interface ChatReply {
  text: string;
  usage: unknown;
}

export interface ChatRequest {
  url: string;
  /** A stable service key when the request URL is single-use. */
  streamKey?: string;
  label: string;
  timeoutSec: number;
  gate?: Gate;
  /** The request, asking for the answer to come in pieces or in one. */
  init: (stream: boolean) => RequestInit;
  /** The answer from a reply sent in one piece. */
  fromJson: (data: unknown) => ChatReply | null;
  /** The answer from the events of a reply sent in pieces, or nothing when they are not recognisable. */
  fromEvents: (events: unknown[]) => ChatReply | null;
}

/**
 * Services found unable to send an answer in pieces, while the extension runs. Asking again
 * after a restart costs one refused request.
 */
const unstreamable = new Set<string>();

/** Refusals that may mean the service does not take a streamed request, rather than the request itself is wrong. */
const MAYBE_UNSTREAMABLE = new Set([400, 404, 405, 406, 415, 422, 501]);

/**
 * Sends a chat request and returns the whole answer. It asks for the answer in pieces, so a
 * gateway in between sees it arrive and does not cut off a long one, but hands it on only once
 * complete. A service that refuses that, or sends something unrecognisable, is asked again for
 * the answer in one piece, and only that way from then on.
 */
export async function requestChat(request: ChatRequest): Promise<ChatReply> {
  const key = request.streamKey ?? request.url;
  const send = async (): Promise<ChatReply> => {
    if (unstreamable.has(key)) return parse(request, await fetchText(request, false));
    let streamed: ChatReply | null = null;
    try {
      streamed = parse(request, await fetchText(request, true), true);
    } catch (error) {
      if (!(error instanceof ProviderError && error.status !== undefined && MAYBE_UNSTREAMABLE.has(error.status))) throw error;
    }
    if (streamed) return streamed;
    const whole = parse(request, await fetchText(request, false));
    unstreamable.add(key);
    return whole;
  };
  return request.gate ? request.gate(send) : send();
}

/** Forgets which services could not stream, for tests. */
export function forgetUnstreamable(): void {
  unstreamable.clear();
}

/** The reply's body, waiting at most the provider's timeout for each piece rather than for all of it. */
async function fetchText(request: ChatRequest, stream: boolean): Promise<string> {
  const { url, label, timeoutSec } = request;
  const init = request.init(stream);
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      // Ends a read the abort did not reach.
      void reader?.cancel().catch(() => undefined);
    }, Math.max(1, timeoutSec) * 1000);
  };
  const failed = (error: unknown) =>
    timedOut
      ? new ProviderError(t('{name} 请求超时（{n} 秒）', { name: label, n: timeoutSec }), false)
      : new ProviderError(t('{name} 网络请求失败：{error}', { name: label, error: (error as Error).message }), true);

  wait();
  try {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      throw failed(error);
    }
    wait();
    if (!response.ok) {
      // The message travels to the page that asked; a service that repeats the request back must
      // not have it carry the key there.
      const body = redact(await response.text().catch(() => ''), url, init).slice(0, 300);
      const retryable = response.status === 429 || response.status >= 500;
      throw new ProviderError(body
        ? t('{name} 返回 {status}：{body}', { name: label, status: response.status, body })
        : t('{name} 返回 {status}', { name: label, status: response.status }), retryable, response.status);
    }
    if (!response.body) return await response.text();
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (timedOut) throw new Error('timeout');
        if (done) break;
        wait();
        text += decoder.decode(value, { stream: true });
      }
    } catch (error) {
      throw failed(error);
    }
    return text + decoder.decode();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The answer in a reply body, whichever way it came: a service may ignore the wish for pieces.
 * Asked for pieces, an unrecognisable body gives nothing, so the request can be made again.
 */
function parse(request: ChatRequest, body: string): ChatReply;
function parse(request: ChatRequest, body: string, streamed: true): ChatReply | null;
function parse(request: ChatRequest, body: string, streamed = false): ChatReply | null {
  const trimmed = body.trim();
  if (trimmed.startsWith('{')) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      if (streamed) return null;
      throw new ProviderError(t('{name} 返回了无法解析的内容', { name: request.label }), false);
    }
    const reply = request.fromJson(data);
    if (reply) return reply;
    if (streamed) return null;
    throw new ProviderError(t('{name} 返回格式异常', { name: request.label }), false);
  }
  const events = serverEvents(trimmed);
  const reply = events.length > 0 ? request.fromEvents(events) : null;
  if (reply) return reply;
  if (streamed) return null;
  throw new ProviderError(t('{name} 返回了无法解析的内容', { name: request.label }), false);
}

/** The data of each server-sent event that carries JSON. */
export function serverEvents(body: string): unknown[] {
  const events: unknown[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data || data === '[DONE]') continue;
    try {
      events.push(JSON.parse(data));
    } catch {
      // Not an event this needs.
    }
  }
  return events;
}

/** The message of an error a service sends in the middle of a streamed answer. */
export function streamError(label: string, error: unknown): ProviderError {
  const message = typeof error === 'string' ? error
    : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string' ? (error as { message: string }).message
    : JSON.stringify(error);
  return new ProviderError(t('{name} 出错：{error}', { name: label, error: message.slice(0, 300) }), false);
}
