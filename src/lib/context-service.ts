import { getLanguage } from './languages';
import type { PersistentCache } from './persistent-cache';
import { digest } from './prompts';
import type { EffectiveSettings } from './rules';
import { CancelledError } from './providers/types';
import { resolveEngine } from './router';
import { canReadContext } from './settings';
import type { Control } from './translation-service';
import { t, type Text } from './i18n';

/** Kept as it is, and put in the interface's language each time it is shown. */
const FORMAT_ERROR: Text = '模型没有按要求返回页面摘要';
const inWords = (error: string) => (error === FORMAT_ERROR ? t(FORMAT_ERROR) : error);

/** What the model noted down after reading the page, ahead of translating it. */
export interface PageNotes {
  summary: string;
  domain: string;
  terms: { source: string; target: string }[];
}

export interface PageSample {
  url: string;
  /** Legacy callers may supply metadata. Neither field is sent to a provider. */
  title?: string;
  description?: string;
  text: string;
}

/** 'unread': a model could read this page but has not, and nobody has needed it to yet. */
export type ContextStatus = 'ready' | 'off' | 'failed' | 'unread';

export interface ContextResult {
  status: ContextStatus;
  key?: string;
  summary?: string;
  error?: string;
}

const MIN_SAMPLE_CHARS = 200;
const MAX_TERMS = 20;
/** A model that cannot produce notes for a page will not manage on the next try either. */
const FORMAT_FAILURE_MS = 10 * 60_000;
/** A failed request may be a passing network or quota problem. */
const REQUEST_FAILURE_MS = 60_000;

interface Failure {
  failedUntil: number;
  error: string;
}

/** The address that names a page. A fragment only counts where the site routes with it. */
export function pageAddress(url: string): string {
  const hash = url.indexOf('#');
  if (hash === -1) return url;
  return /^#[!/]/.test(url.slice(hash)) ? url : url.slice(0, hash);
}

function readingPrompt(targetLanguage: string): string {
  return `You prepare briefs for a translator who will translate a web page into ${targetLanguage}.
Read the page excerpt and reply with ONLY a JSON object:
{"summary": "<what the page is about, in 2-3 sentences, in ${targetLanguage}>", "domain": "<subject area in a few words>", "terms": [{"source": "<term as written on the page>", "target": "<recommended ${targetLanguage} translation>"}]}
List at most ${MAX_TERMS} terms: names, jargon and recurring phrases whose translation must stay consistent or is easy to get wrong. Leave out common words.`;
}

export function parseNotes(reply: string): PageNotes | null {
  const text = reply.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof parsed.summary !== 'string' || !parsed.summary.trim()) return null;
    const terms = Array.isArray(parsed.terms) ? parsed.terms : [];
    return {
      summary: parsed.summary.trim(),
      domain: typeof parsed.domain === 'string' ? parsed.domain.trim() : '',
      terms: terms
        .filter((term): term is { source: string; target: string } => typeof term?.source === 'string' && typeof term?.target === 'string')
        .slice(0, MAX_TERMS),
    };
  } catch {
    return null;
  }
}

type Complete = (settings: EffectiveSettings, ref: string, system: string, user: string, control: Control) => Promise<string>;

/** Reads a page once before translating it, so every batch knows what the page is about. */
export class ContextService {
  private memory = new Map<string, PageNotes>();
  private failures = new Map<string, Failure>();
  private pending = new Map<string, Promise<ContextResult>>();

  constructor(
    private readonly store: PersistentCache,
    private readonly complete: Complete,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * What is known about a page. With read, a page nothing is known of is read by a model, which
   * costs a call; without, the answer for such a page is 'unread' and nothing is spent. Reading
   * is for the moment a paragraph is about to go to a model, not for when a page is opened.
   */
  async prepare(sample: PageSample, settings: EffectiveSettings, read = true, control: Control = {}): Promise<ContextResult> {
    const pending = this.pending;
    const options = settings.smartContext;
    if (!options.enabled) return { status: 'off' };
    const ref = options.engine || settings.pageEngine;
    let scope: string;
    try {
      const engine = resolveEngine(settings, ref);
      if (!engine.targets.some(({ provider }) => canReadContext(provider)) ||
          !resolveEngine(settings, settings.pageEngine).readsPage) return { status: 'off' };
      scope = engine.scope;
    } catch {
      return { status: 'off' };
    }
    // The surrounding UI often contributes a leading clock or a counter
    // after the final sentence. Exclude these from the brief itself, never
    // from actual translations, so the key and the provider see identical text.
    const text = sample.text.slice(0, options.maxChars).trim()
      .replace(/^\d{1,2}:\d{2}(?::\d{2})?\s+/, '')
      .replace(/([.!?。！？])\s+\d+$/, '$1');
    if (text.length < MIN_SAMPLE_CHARS) return { status: 'off' };

    // Scope a brief to exactly what was sent. Mail, bills and account pages often
    // share a long opening or differ only in a number. Never reuse earlier keys.
    const address = /^https?:/.test(sample.url) ? pageAddress(sample.url) : '';
    const key = digest(JSON.stringify(['scoped-v2', address, text,
      settings.targetLang, settings.range, settings.include, settings.exclude, settings.skipLangs, settings.noCache, scope]));
    const known = await this.get(key);
    if (pending !== this.pending) return { status: 'unread' };
    if (known) return { status: 'ready', key, summary: known.summary };
    const failure = this.failures.get(key);
    if (failure && failure.failedUntil > this.now()) return { status: 'failed', error: inWords(failure.error) };
    if (!read) return { status: 'unread' };

    let running = pending.get(key);
    if (!running) {
      running = this.read(key, text, settings, ref, control).finally(() => pending.delete(key));
      pending.set(key, running);
    }
    return running;
  }

  private async read(key: string, text: string, settings: EffectiveSettings, ref: string, control: Control): Promise<ContextResult> {
    const pending = this.pending;
    const target = getLanguage(settings.targetLang);
    const user = `Excerpt:\n${text}`;
    // A reading counts once it is actually sent, not while it waits in line and may be called off.
    const { meter } = control;
    let sent = false;
    const counted: Control = meter
      ? {
          ...control,
          meter: {
            ...meter,
            request: () => {
              meter.request();
              if (!sent) meter.read();
              sent = true;
            },
          },
        }
      : control;
    try {
      const reply = await this.complete(settings, ref, readingPrompt(target.english), user, counted);
      if (pending !== this.pending) return { status: 'unread' };
      const notes = parseNotes(reply);
      if (!notes) return this.fail(key, FORMAT_ERROR, FORMAT_FAILURE_MS, settings.noCache);
      this.memory.set(key, notes);
      this.failures.delete(key);
      // What a page is about says as much as the page itself; a site kept off the disk keeps this off too.
      if (!settings.noCache) void this.store.putContext(key, JSON.stringify(notes));
      return { status: 'ready', key, summary: notes.summary };
    } catch (error) {
      // Nobody waits for this reading any more; it was never sent, so nothing failed.
      if (pending !== this.pending || error instanceof CancelledError) return { status: 'unread' };
      return this.fail(key, (error as Error).message, REQUEST_FAILURE_MS, settings.noCache);
    }
  }

  /** Remembers the failure, so the page is not read, and waited for, on every later visit. */
  private async fail(key: string, error: string, forMs: number, inMemory = false): Promise<ContextResult> {
    const failure: Failure = { failedUntil: this.now() + forMs, error };
    this.failures.set(key, failure);
    // Kept before answering, so a worker that is shut down right after still remembers.
    if (!inMemory) await this.store.putContext(key, JSON.stringify(failure));
    return { status: 'failed', error: inWords(error) };
  }

  async get(key: string): Promise<PageNotes | null> {
    const pending = this.pending;
    const known = this.memory.get(key);
    if (known) return known;
    const stored = await this.store.getContext(key);
    if (pending !== this.pending) return null;
    // While the store was being read, a reading may have finished: what it left is newer.
    const fresher = this.memory.get(key);
    if (fresher) return fresher;
    if (!stored) return null;
    const value = JSON.parse(stored) as Partial<PageNotes & Failure>;
    if (typeof value.summary !== 'string') {
      const failedUntil = typeof value.failedUntil === 'number' ? value.failedUntil : 0;
      if (failedUntil > (this.failures.get(key)?.failedUntil ?? 0)) this.failures.set(key, { failedUntil, error: value.error ?? '' });
      return null;
    }
    this.memory.set(key, value as PageNotes);
    return value as PageNotes;
  }

  clear() {
    this.pending = new Map();
    this.memory.clear();
    this.failures.clear();
  }
}
