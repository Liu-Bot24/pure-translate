import { t, type Text } from './i18n';
import type { Language } from './languages';
import type { PromptConfig, Settings } from './settings';
import { hasMarkup, stripMarkup } from './markup';

/** A word and the translation it must get. */
export interface Term {
  source: string;
  target: string;
}

/** Everything beyond the text itself that helps a model translate it. */
export interface PromptInput {
  /** Role and style instructions. */
  instructions: string;
  title?: string;
  summary?: string;
  domain?: string;
  /** Terminology suggested from reading the page. */
  pageTerms?: Term[];
  /** Text before this batch, for reference only. */
  before?: string[];
  /** The paragraph a selection was taken from. */
  around?: string;
}

const NATURAL_RULES = `Translate naturally and accurately, the way a skilled native writer of {{targetLanguage}} would.
Keep numbers, URLs, code, emoji, @mentions and #hashtags unchanged. Keep proper nouns that have no established translation.`;

export const BUILT_IN_PROMPTS: PromptConfig[] = [
  {
    id: 'standard',
    name: '标准',
    instructions: `You are a professional translator into {{targetLanguage}}.\n${NATURAL_RULES}`,
  },
  {
    id: 'rewrite',
    name: '意译润色',
    instructions: `You are an elite {{targetLanguage}} writer who treats translation as rewriting.
Grasp the meaning first, then rebuild each sentence the way a native writer would. Avoid translationese: no stiff passives, stacked nouns or word-for-word structure.
Never add, drop or distort information.
Keep numbers, URLs, code, emoji, @mentions and #hashtags unchanged.`,
  },
  {
    id: 'literal',
    name: '忠实直译',
    instructions: `You are a careful translator into {{targetLanguage}} who stays close to the source.
Preserve the structure, nuance and word choice of the original wherever the target language allows, for readers comparing against it.
Keep numbers, URLs, code, emoji, @mentions and #hashtags unchanged.`,
  },
  {
    id: 'tech',
    name: '技术文档',
    instructions: `You are a senior software engineer translating technical documentation into {{targetLanguage}}.
Use the terminology developers actually use. Keep API names, identifiers, commands, flags, product names and well-known English abbreviations in English.
Be concise and exact.`,
  },
  {
    id: 'academic',
    name: '学术论文',
    instructions: `You are an academic translator working into {{targetLanguage}}.
Use the formal register and established terminology of the field. Keep citations, formulas, variable names and abbreviations unchanged.
Preserve hedging and the exact strength of each claim.`,
  },
  {
    id: 'news',
    name: '新闻资讯',
    instructions: `You are an experienced news editor translating into {{targetLanguage}}.
Write clear, neutral, journalistic prose. Use the established {{targetLanguage}} names of people, places and organizations. Keep quotes faithful.`,
  },
  {
    id: 'finance',
    name: '财经商业',
    instructions: `You are a financial translator working into {{targetLanguage}}.
Use standard financial and business terminology. Keep tickers, figures, currencies and dates exact. Keep a professional tone.`,
  },
  {
    id: 'legal',
    name: '法律合同',
    instructions: `You are a legal translator working into {{targetLanguage}}.
Use precise legal terminology and keep the obligations, conditions and defined terms exact. Never paraphrase in a way that changes legal effect.`,
  },
  {
    id: 'medical',
    name: '医学健康',
    instructions: `You are a medical translator working into {{targetLanguage}}.
Use standard clinical terminology, and keep drug names, dosages, units and study figures exact.`,
  },
  {
    id: 'literary',
    name: '文学小说',
    instructions: `You are a literary translator working into {{targetLanguage}}.
Carry over voice, rhythm, imagery and subtext. Dialogue should sound like real speech, and narration should read as polished {{targetLanguage}} prose.`,
  },
  {
    id: 'social',
    name: '社交媒体',
    instructions: `You are a native {{targetLanguage}} internet user translating social media posts.
Keep the casual tone, humor and attitude, and use natural online wording rather than formal prose.
Keep emoji, @mentions, #hashtags and links unchanged.`,
  },
];

/** A built-in style goes by the interface's language, the user's own by the name it was given. */
export function promptName(prompt: PromptConfig): string {
  return BUILT_IN_PROMPTS.includes(prompt) ? t(prompt.name as Text) : prompt.name;
}

export function allPrompts(settings: Settings): PromptConfig[] {
  return [...BUILT_IN_PROMPTS, ...settings.prompts];
}

export function findPrompt(settings: Settings, id: string): PromptConfig {
  return allPrompts(settings).find((prompt) => prompt.id === id) ?? BUILT_IN_PROMPTS[0]!;
}

/** The instructions of the active prompt with the user's standing request appended. */
export function promptInstructions(settings: Settings): string {
  const extra = settings.extraPrompt.trim();
  const base = findPrompt(settings, settings.promptId).instructions;
  return extra ? `${base}\n${extra}` : base;
}

function fill(template: string, target: Language): string {
  return template.replaceAll('{{targetLanguage}}', target.english);
}

const OUTPUT_RULES = `Output format (mandatory):
The user sends a JSON array of strings. Reply with ONLY a JSON array of translated strings: same length, same order, one translation per input item.
If an item is already in {{targetLanguage}}, return it unchanged. Never add notes or explanations, and never merge or split items.`;

const MARKUP_RULES = `Some items contain placeholder tags such as <g1>text</g1> and <x2/>.
Keep every tag exactly once, with its number unchanged. Translate the text inside <g> tags. You may move a tag to fit the word order. Never translate or remove the tags.`;

export function buildSystemPrompt(input: PromptInput, target: Language, texts: string[]): string {
  const sections = [fill(input.instructions, target), fill(OUTPUT_RULES, target)];
  if (texts.some(hasMarkup)) sections.push(MARKUP_RULES);

  const context: string[] = [];
  if (input.title && !repeatsText(input.title, texts)) context.push(`Page title: ${input.title}`);
  if (input.domain) context.push(`Subject area: ${input.domain}`);
  if (input.summary) context.push(`Page summary: ${input.summary}`);
  if (context.length > 0) {
    sections.push(`Background, for your understanding only. Never translate or mention it:\n${context.join('\n')}`);
  }

  const seen = new Set<string>();
  const lines: string[] = [];
  for (const term of input.pageTerms ?? []) {
    const key = term.source.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`- ${term.source} → ${term.target}`);
  }
  if (lines.length > 0) sections.push(`Use these translations for the following terms:\n${lines.join('\n')}`);

  if (input.before?.length) {
    sections.push(`The text just before this batch, for reference only. Do not translate it:\n${input.before.join('\n')}`);
  }
  if (input.around) {
    sections.push(`The paragraph this text was taken from, for reference only. Do not translate it:\n${input.around}`);
  }
  return sections.join('\n\n');
}

/** Text shorter than this is a label or a name, which the title may well explain. */
const REPEAT_MIN = 20;
/** How much of a longer text the title has to repeat, word for word, to count as a copy of it. */
const REPEAT_SPAN = 60;

const plain = (text: string): string => stripMarkup(text).replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Whether the title holds one of the texts being translated, as a page whose title is the post it shows does. It
 * then tells nothing the text does not, and only puts a second, differently quoted copy of it before the model.
 */
function repeatsText(title: string, texts: string[]): boolean {
  const heading = plain(title);
  return texts.some((text) => {
    const words = plain(text);
    return words.length >= REPEAT_MIN && heading.includes(words.slice(0, REPEAT_SPAN));
  });
}

const WORD_BEFORE = /[\p{L}\p{N}]$/u;
const WORD_AFTER = /^[\p{L}\p{N}]/u;

/** The terms that occur in a text read without its formatting placeholders, one for a word; ASCII terms match whole words only. */
export function termsIn(terms: Term[], text: string): Term[] {
  const seen = new Set<string>();
  const haystack = text.toLowerCase();
  return terms.filter((term) => {
    const needle = term.source.trim().toLowerCase();
    if (!needle || seen.has(needle)) return false;
    const isAscii = /^[\x00-\x7f]+$/.test(needle);
    let from = 0;
    for (;;) {
      const index = haystack.indexOf(needle, from);
      if (index === -1) return false;
      // One Unicode letter can occupy two UTF-16 code units.
      const end = index + needle.length;
      const bounded = !isAscii || (!WORD_BEFORE.test(haystack.slice(Math.max(0, index - 2), index)) &&
                                   !WORD_AFTER.test(haystack.slice(end, end + 2)));
      if (bounded) {
        seen.add(needle);
        return true;
      }
      from = index + 1;
    }
  });
}

/** Short stable digest, used to tell apart cached results made under different prompts. */
export function digest(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
