import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatAnthropic } from '../src/lib/providers/anthropic';
import { forgetUnstreamable } from '../src/lib/providers/chat-request';
import { chatOpenAi } from '../src/lib/providers/openai';
import type { CallUsage, ProviderCall } from '../src/lib/providers/types';
import { createProvider, type ProviderConfig } from '../src/lib/settings';

function call(kind: 'openai' | 'anthropic', patch: Partial<ProviderConfig> = {}): { call: ProviderCall; usage: CallUsage[] } {
  const usage: CallUsage[] = [];
  const provider = { ...createProvider({ name: 'S', kind, baseUrl: 'https://s.test/v1' }), timeoutSec: 30, ...patch };
  return { call: { provider, modelId: 'm', model: null, apiKey: 'key', report: (used) => usage.push(used) }, usage };
}

/** A reply streamed as server-sent events, each piece sent after the given pause. */
function streamed(events: unknown[], pauseMs = 0): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of [...events.map((item) => JSON.stringify(item)), '[DONE]']) {
        if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
        controller.enqueue(encoder.encode(`data: ${event}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const pieces = (...texts: string[]) => texts.map((content) => ({ choices: [{ delta: { content } }] }));

function stubFetch(handler: (body: Record<string, unknown>) => Response) {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    bodies.push(body);
    return handler(body);
  }));
  return bodies;
}

afterEach(() => {
  vi.unstubAllGlobals();
  forgetUnstreamable();
});

describe('streamed chat answers', () => {
  it('asks for pieces and hands on the whole answer with its usage', async () => {
    const bodies = stubFetch(() => streamed([...pieces('你', '好'), { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } }]));
    const { call: c, usage } = call('openai');
    expect(await chatOpenAi(c, 'sys', 'Hello')).toBe('你好');
    expect(bodies[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(usage).toEqual([{ input: 9, cached: 0, output: 2 }]);
  });

  it('takes a reply in one piece from a service that ignores the wish for pieces', async () => {
    const bodies = stubFetch(() => new Response(JSON.stringify({ choices: [{ message: { content: '甲' } }] }), { status: 200 }));
    const { call: c } = call('openai');
    expect(await chatOpenAi(c, 'sys', 'A')).toBe('甲');
    expect(await chatOpenAi(c, 'sys', 'B')).toBe('甲');
    expect(bodies.map((body) => body.stream)).toEqual([true, true]);
  });

  it('asks a service that refuses streaming for the answer in one piece, and only that way after', async () => {
    const bodies = stubFetch((body) =>
      body.stream ? new Response('stream is not supported', { status: 400 }) : new Response(JSON.stringify({ choices: [{ message: { content: '乙' } }] }), { status: 200 }),
    );
    const { call: c } = call('openai');
    expect(await chatOpenAi(c, 'sys', 'A')).toBe('乙');
    expect(await chatOpenAi(c, 'sys', 'B')).toBe('乙');
    expect(bodies.map((body) => body.stream)).toEqual([true, false, false]);
  });

  it('falls back when a streamed reply cannot be read', async () => {
    const bodies = stubFetch((body) =>
      body.stream ? new Response('data: nonsense\n\n', { status: 200 }) : new Response(JSON.stringify({ choices: [{ message: { content: '丙' } }] }), { status: 200 }),
    );
    expect(await chatOpenAi(call('openai').call, 'sys', 'A')).toBe('丙');
    expect(bodies.map((body) => body.stream)).toEqual([true, false]);
  });

  it('keeps streaming when the request itself was wrong', async () => {
    const bodies = stubFetch(() => new Response('bad model', { status: 400 }));
    const { call: c } = call('openai');
    await expect(chatOpenAi(c, 'sys', 'A')).rejects.toThrow('400');
    await expect(chatOpenAi(c, 'sys', 'B')).rejects.toThrow('400');
    expect(bodies.map((body) => body.stream)).toEqual([true, false, true, false]);
  });

  it('does not retry a rejected key without streaming', async () => {
    const bodies = stubFetch(() => new Response('denied', { status: 401 }));
    await expect(chatOpenAi(call('openai').call, 'sys', 'A')).rejects.toThrow('401');
    expect(bodies).toHaveLength(1);
  });

  it('reports an error sent in the middle of the answer', async () => {
    stubFetch(() => streamed([...pieces('半'), { error: { message: 'overloaded' } }]));
    await expect(chatOpenAi(call('openai').call, 'sys', 'A')).rejects.toThrow('overloaded');
  });

  it('times out only when the answer stops arriving, not when it takes long', async () => {
    stubFetch(() => streamed(pieces('一', '二', '三', '四'), 400));
    expect(await chatOpenAi(call('openai', { timeoutSec: 1 }).call, 'sys', 'A')).toBe('一二三四');
    stubFetch(() => streamed(pieces('一'), 1300));
    await expect(chatOpenAi(call('openai', { timeoutSec: 1 }).call, 'sys', 'A')).rejects.toThrow(/超时|timed out/);
  });

  it('pieces together a streamed Anthropic answer and its usage', async () => {
    const bodies = stubFetch(() => streamed([
      { type: 'message_start', message: { usage: { input_tokens: 5, cache_read_input_tokens: 3, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '丁' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '戊' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
      { type: 'message_stop' },
    ]));
    const { call: c, usage } = call('anthropic');
    expect(await chatAnthropic(c, 'sys', 'A')).toBe('丁戊');
    expect(bodies[0]).toMatchObject({ stream: true });
    expect(usage).toEqual([{ input: 8, cached: 3, output: 4 }]);
  });
});
