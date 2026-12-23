import type { Language } from '../languages';
import { hasMarkup } from '../markup';
import { buildSystemPrompt } from '../prompts';
import { parseJsonObject } from '../settings';
import { ReplyFormatError, translateParts, type ProviderCall, type TranslateRequest } from './types';
import { confirmedTranslation, punctuatedStrings } from './array-punctuation';
import { t } from '../i18n';

export type ChatFunction = (call: ProviderCall, system: string, user: string) => Promise<string>;

export const IMAGE_SYSTEM_PROMPT = 'You translate the text that appears in images. Reply with the translation only: no notes, no description of the image.';

export function imageInstruction(target: Language): string {
  return `Translate all text in this image into ${target.english}, in reading order, keeping its line breaks. If the image contains no text, reply with nothing.`;
}

/** Request parameters after model overrides on top of the provider's own. */
export function chatParams(call: ProviderCall) {
  const { provider, model } = call;
  return {
    temperature: model?.temperature ?? provider.temperature,
    topP: provider.topP,
    maxTokens: model?.maxTokens ?? provider.maxTokens,
    reasoning: model?.reasoning || provider.reasoning,
    extraBody: { ...parseJsonObject(provider.body), ...parseJsonObject(model?.body ?? '') },
  };
}

/** Extracts the translated array from a model reply; null when it does not match the request. */
export function parseLlmReply(reply: string, expected: number): string[] | null {
  const text = reply
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^```[a-z]*\s*|\s*```$/gi, '');
  // Several items coming back in the right number are a strong sign of an answer, so words
  // around the array are let pass. For one item an array quoted inside an apology would count
  // just as well, so there the reply must be the array and nothing else.
  const whole = text.startsWith('[') && text.endsWith(']');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start !== -1 && end > start && (expected > 1 || whole)) {
    try {
      const parsed: unknown = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(parsed) && parsed.length === expected && parsed.every((item) => typeof item === 'string')) {
        return parsed as string[];
      }
    } catch {
      // fall through
    }
  }
  // Anything else is not a translation: a reply in prose may be a preface, an apology or a refusal.
  return null;
}

const FORMAT_REMINDER = '\n\nAn earlier reply was not a JSON array. Reply with ONLY a JSON array of strings and nothing else.';
const QUOTE_HINT = ' The output must start with [" and end with "]. Keep quotes in the sentence inside that string.';

// With quotations in both the source and its background, a model may copy the
// background or use the sentence's quotation marks as delimiters. An unconditional
// hint can spoil working retries, so require that signal in the failed reply too.
function formatReminder({ texts, prompt }: TranslateRequest, reply: string): string {
  const source = texts[0]!;
  const quoted = (text: string) => text.includes('“') && text.includes('”');
  const confused = quoted(reply) && quoted(source) && !hasMarkup(source)
    && (quoted(prompt.summary ?? '') || prompt.before?.some(quoted));
  return confused ? FORMAT_REMINDER + QUOTE_HINT : FORMAT_REMINDER;
}

async function requestItems(chat: ChatFunction, call: ProviderCall, request: TranslateRequest, reminder = '', batch?: string[]): Promise<string[]> {
  const { texts, target, prompt } = request;
  const system = buildSystemPrompt(prompt, target, texts) + reminder;
  const user = JSON.stringify(texts);
  const reply = await chat(call, system, user);
  const result = parseLlmReply(reply, texts.length);
  if (result) return result;
  call.report?.({ failed: 1 });
  if (texts.length === 1) {
    // One more chance to answer in the agreed format; prose is never shown or cached as a translation.
    const retry = await chat(call, system + formatReminder(request, reply), user);
    const second = parseLlmReply(retry, 1);
    if (second) return second;
    call.report?.({ failed: 1 });
    if (request.onCandidate) {
      const value = confirmedTranslation(request, reply, retry, batch?.[0]);
      if (value !== undefined) request.onCandidate(texts[0]!, value);
    }
    throw new ReplyFormatError(t('{name} 返回的译文格式不对', { name: call.provider.name }), false);
  }
  // Always bisect as before. An unambiguous slot can only corroborate a
  // later failed retry, never stand in for a successful split translation.
  const middle = Math.ceil(texts.length / 2);
  const slots = request.onCandidate ? punctuatedStrings(reply, texts) ?? batch : undefined;
  return translateParts([texts.slice(0, middle), texts.slice(middle)], (part, index) => {
    const half = index === 0 ? slots?.slice(0, middle) : slots?.slice(middle);
    return requestItems(chat, call, { ...request, texts: part }, reminder, half);
  }, request.onPartial);
}

const TAG_REMINDER = '\n\nAn earlier attempt dropped some <g> tags from these items. Every <g> tag must be in the translation.';

/** A lost atom can be put back afterwards, but a lost group takes its link or emphasis with it. */
function keepsGroups(source: string, translation: string): boolean {
  return [...source.matchAll(/<g\d+>/g)].every(([tag]) => translation.includes(tag));
}

export async function translateWithChat(chat: ChatFunction, call: ProviderCall, request: TranslateRequest): Promise<string[]> {
  const { texts } = request;
  const result = await requestItems(chat, call, request);
  const lost = texts.flatMap((text, index) => (keepsGroups(text, result[index]!) ? [] : [index]));
  if (lost.length === 0) return result;
  try {
    const second = await requestItems(chat, call, {
      ...request, texts: lost.map((index) => texts[index]!), onPartial: undefined, onCandidate: undefined,
    }, TAG_REMINDER);
    lost.forEach((index, position) => {
      if (keepsGroups(texts[index]!, second[position]!)) result[index] = second[position]!;
    });
  } catch {
    // The first answer is a complete translation, only less formatted.
  }
  return result;
}
