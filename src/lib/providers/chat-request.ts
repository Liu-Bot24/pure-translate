import { t } from '../i18n';
import { httpFailure, IncompleteStreamError, ProviderError, redact, type Gate } from './types';

/** A model's whole answer and what the service said it used. */
export interface ChatReply {
  text: string;
  usage: unknown;
}

export interface ChatRequest {
  url: string;
  /** A stable service key when the request URL is single-use. */
  streamKey?: string;
  image?: boolean;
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

// A gateway can decline streaming temporarily. Do not pin the entire
// session to a refusal, and keep the number of remembered routes bounded.
const unstreamable = new Map<string, number>();
const REFUSAL_TTL = 30 * 60_000;
const MAYBE_UNSTREAMABLE = new Set([400, 404, 405, 406, 415, 422, 501]);

/** Each physical request, including a fallback, goes through the same
 * permission, cancellation, rate and usage checks. Never nest gates. */
export async function requestChat(request: ChatRequest): Promise<ChatReply> {
  const key = request.streamKey ?? request.url;
  const gate: Gate = request.gate ?? (send => send());
  let refusalTtl = REFUSAL_TTL;
  const attempt = async (stream: boolean) => {
    const init = request.init(stream);
    let received = false;
    try {
      const body = await fetchText(request, init);
      received = true;
      const parsed = stream ? parse(request, body, true) : parse(request, body);
      // A broken reply can be transient. Only an explicit refusal
      // warrants bypassing streaming for the longer interval.
      if (stream && !parsed) refusalTtl = 60_000;
      return parsed;
    } catch (error) {
      if (error instanceof ProviderError) {
        // A streaming error can echo credentials just like an HTTP error.
        // Redact before shortening to avoid disclosing part of a value.
        // HTTP failures already scrubbed the body before adding the status.
        if (received || error.status === undefined) {
          error.message = redact(error.message, request.url, init).slice(0, 360);
        }
        if (stream && error.status !== undefined && MAYBE_UNSTREAMABLE.has(error.status)) return null;
      }
      throw error;
    }
  };
  const probe = (unstreamable.get(key) ?? 0) <= Date.now();
  if (probe) {
    const streamed = await gate(() => attempt(true));
    if (streamed) return streamed;
  }
  const whole = await gate(() => attempt(false));
  if (!whole) throw new ProviderError(t('{name} 返回格式异常', { name: request.label }), false);
  if (probe) {
    if (unstreamable.size >= 128) unstreamable.delete(unstreamable.keys().next().value!);
    unstreamable.set(key, Date.now() + refusalTtl);
  }
  return whole;
}

/** Forgets which services could not stream, for tests. */
export function forgetUnstreamable(): void {
  unstreamable.clear();
}

/** The reply's body, waiting at most the provider's timeout for each piece rather than for all of it. */
async function fetchText(request: ChatRequest, init: RequestInit): Promise<string> {
  const { url, label, timeoutSec } = request;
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
    if (!response.ok) throw await httpFailure(response, url, init, label);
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
    if (data && typeof data === 'object' && 'error' in data && data.error) throw streamError(request.label, data.error);
    const reply = request.fromJson(data);
    if (reply) return checkLength(request, reply, [data]);
    if (streamed) return null;
    throw new ProviderError(t('{name} 返回格式异常', { name: request.label }), false);
  }
  const { events, done, malformed } = serverEvents(trimmed);
  // Provider errors have precedence over a missing final marker.
  const reply = events.length ? request.fromEvents(events) : null;
  if (reply) {
    const ended = done || events.some(event => {
      const e = event as { type?: string; choices?: {finish_reason?: unknown}[] };
      return e?.type === 'message_stop' || !!e?.choices?.[0]?.finish_reason;
    });
    if (!ended || malformed) {
      // Never use or cache a prefix. Retry through the normal gate once
      // without streaming, including when the provider ignores that flag.
      if (streamed) return null;
      throw new IncompleteStreamError(t('{name} 返回的数据流不完整', { name: request.label }), true);
    }
    return checkLength(request, reply, events);
  }
  if (streamed) return null;
  throw new ProviderError(t('{name} 返回了无法解析的内容', { name: request.label }), false);
}

function checkLength(request: ChatRequest, reply: ChatReply, events: unknown[]): ChatReply {
  for (const part of events) {
    const e = part as { choices?: { finish_reason?: string }[]; delta?: { stop_reason?: string }; stop_reason?: string };
    const reason = e?.choices?.[0]?.finish_reason ?? e?.delta?.stop_reason ?? e?.stop_reason;
    if (reason !== 'length' && reason !== 'max_tokens') continue;
    // A partial image is indistinguishable from an ordinary caption.
    // For text, let the existing array validator split a long batch.
    if (request.image) throw new IncompleteStreamError(t('{name} 返回的数据流不完整', { name: request.label }), false);
    return { text: '', usage: reply.usage };
  }
  return reply;
}

function serverEvents(body: string) {
  const events: unknown[] = [];
  let done = false;
  let malformed = false;
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n').trim();
    if (!data) continue;
    if (data === '[DONE]') {
      done = true;
      continue;
    }
    try {
      events.push(JSON.parse(data));
    } catch {
      // Non-JSON heartbeats are fine, but never splice two good fragments
      // around a corrupted JSON event and present it as an intact answer.
      if (data.startsWith('{') || data.startsWith('[')) malformed = true;
    }
  }
  return { events, done, malformed };
}

const ERROR_STATUS = new Map<string, number>([
  ['invalid_api_key', 401], ['authentication_error', 401], ['insufficient_quota', 402], ['permission_error', 403],
  ['rate_limit_error', 429], ['rate_limit_exceeded', 429], ['overloaded_error', 529],
]);

/** Interpreted inside requestChat so diagnostics use the same redaction
 * and key rotation as the equivalent HTTP response. */
export function streamError(label: string, error: unknown): ProviderError {
  const obj = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const message = typeof error === 'string' ? error : typeof obj.message === 'string' ? obj.message : 'error';
  let status: number | undefined;
  for (const value of [obj.status, obj.status_code, obj.code, obj.type]) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const code = String(value).toLowerCase();
    status = /^[45]\d\d$/.test(code) ? Number(code) : ERROR_STATUS.get(code);
    if (status) break;
  }
  return new ProviderError(t('{name} 出错：{error}', { name: label, error: message }),
    status === 429 || (status !== undefined && status >= 500), status);
}
