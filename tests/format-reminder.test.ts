import { expect, it } from 'vitest';
import { getLanguage } from '../src/lib/languages';
import { buildSystemPrompt, type PromptInput } from '../src/lib/prompts';
import { translateWithChat } from '../src/lib/providers/llm';
import type { ProviderCall } from '../src/lib/providers/types';

const reminder = '\n\nAn earlier reply was not a JSON array. Reply with ONLY a JSON array of strings and nothing else.';
const example = 'An invitation reads “Stay a little longer.”';
const reference = '“Lunch starts at noon.”';
const target = getLanguage('zh-CN');

async function attempt(source: string, context: Partial<PromptInput>, first: string) {
  const prompt = { instructions: 'Translate into {{targetLanguage}}.', ...context };
  const texts = [source];
  const systems: string[] = [];
  const second = source.includes('<') ? source : '请“再留一会儿”，谢谢。';
  const actual = await translateWithChat(async (_, system, user) => {
    expect(user).toBe(JSON.stringify(texts));
    systems.push(system);
    return systems.length === 1 ? first : JSON.stringify([second]);
  }, { provider: { name: 'Test' } } as ProviderCall, { texts, target, prompt });
  const original = buildSystemPrompt(prompt, target, texts);
  expect(systems[0]).toBe(original);
  expect(actual).toEqual([second]);
  expect(systems).toHaveLength(2);
  return { original, retry: systems[1] };
}

it('distinguishes quoted text from the array on a failed single reply with competing quotations', async () => {
  for (const context of [{ before: [reference] }, { summary: reference }]) {
    for (const bad of ['[“再留一会儿”是邀请函上的话。]', '“再留一会儿”是邀请函上的话。', reference]) {
      const { original, retry } = await attempt(example, context, bad);
      expect(retry).toBe(original + reminder + ' The output must start with [" and end with "]. Keep quotes in the sentence inside that string.');
    }
  }
});

it('keeps the existing retry where the extra hint can spoil a working answer', async () => {
  const quoted = { before: [reference] };
  const bad = '【他说“再来”。】';
  const cases: [string, Partial<PromptInput>, string][] = [
    [example, {}, bad], [example, { before: ['Unquoted reference'] }, bad],
    ['We stayed for tea.', quoted, bad], [example, quoted, 'invalid format'],
    ['<g1>“Stay”</g1>', quoted, bad], ['“Stay”<x1/>', quoted, bad],
  ];
  for (const [source, context, first] of cases) {
    const { original, retry } = await attempt(source, context, first);
    expect(retry).toBe(original + reminder);
  }
});
