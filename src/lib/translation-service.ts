import { ContextService, type PageSample } from './context-service';
import { t } from './i18n';
import { loadImage } from './image';
import { getLanguage, type Language } from './languages';
import { PersistentCache, type CacheStats } from './persistent-cache';
import { hasMarkup, sameMarkers, stripMarkup } from './markup';
import { changedQuantities } from './text-filter';
import { digest, promptInstructions, termsIn, type PromptInput, type Term } from './prompts';
import { chat, listModels, translateBatch, translateImage } from './providers/registry';
import { CancelledError, IncompleteStreamError, ProviderError, ReplyFormatError, type CallUsage, type Gate, type ProviderCall } from './providers/types';
import { RateLimiter } from './rate-limit';
import { engineForScene, type EffectiveSettings } from './rules';
import { HealthTracker, isKeyFailure, keyId, resolveEngine, retryChoices, targetId, type EngineTarget } from './router';
import { canReadContext, readsImages, type ProviderConfig, type Scene } from './settings';
import { UsageLog, type UsageDelta, type UsageStage } from './usage-log';
import { providerName } from './settings';

/** Markup placeholders stand for local content. A response missing one may
 * still be useful to its original caller (e.g. a decorative icon), but must
 * not be reused for a different passage with the same placeholder layout. */
function reusablePageAnswer(text: string, answer: string): boolean {
  if (!hasMarkup(text)) return true;
  const atoms: number[] = [], returned: number[] = [];
  const from = stripMarkup(text, id => { atoms.push(id); return ''; });
  const to = stripMarkup(answer, id => { returned.push(id); return ''; });
  return atoms.sort().join() === returned.sort().join() &&
    (!/\p{Nd}/u.test(from) || !changedQuantities(from, to, sameMarkers(text, answer)));
}

const CACHE_LIMIT = 8000;
const IMAGE_CACHE_LIMIT = 50;

type Resolved = Awaited<ReturnType<TranslationService['resolve']>>;
const MAX_ATTEMPTS = 3;

export interface TranslateOptions {
  scene: Scene;
  /** Only live batches of page paragraphs allow display-only format recovery. */
  partial?: boolean;
  targetLang?: string;
  engine?: string;
  retryEngine?: string;
  /** Reading notes prepared for this page. */
  contextKey?: string;
  title?: string;
  before?: string[];
  around?: string;
}

/** Who counts what a request cost: calls that went out, and texts answered without one. */
export interface Meter {
  /** A request was sent to a provider; a retry is another one. */
  request(): void;
  /** A model was asked to read the page. */
  read(): void;
  /** Texts answered from what was already known, or from a request that was under way anyway. */
  reused(count: number): void;
}

/** What comes with a request besides its texts. */
export interface Control {
  /** Aborted once nobody wants the answer: what has not been sent by then is not sent. */
  signal?: AbortSignal;
  /** Recheck in the originating document after queuing and before each network attempt. */
  validate?: () => Promise<boolean>;
  meter?: Meter;
  /** Where the request comes from, for the usage log; one without is not logged. */
  stage?: UsageStage;
}

export interface EngineTestResult {
  text: string;
  ms: number;
  servedBy: string;
}

/** Splits texts into request-sized batches, keeping their original indexes. */
export function chunkTexts(texts: string[], maxChars: number, maxItems: number): number[][] {
  const batches: number[][] = [];
  let current: number[] = [];
  let chars = 0;
  texts.forEach((text, index) => {
    if (current.length > 0 && (current.length >= maxItems || chars + text.length > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(index);
    chars += text.length;
  });
  if (current.length > 0) batches.push(current);
  return batches;
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const cancel = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

/** One request, tried again after a passing failure. Each try waits for its own turn. */
async function withRetry<T>(tryOnce: () => Promise<T>, signal?: AbortSignal, canSwitchKey = false): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if (signal?.aborted) throw new CancelledError();
    try {
      return await tryOnce();
    } catch (error) {
      if (!(error instanceof ProviderError) || error instanceof IncompleteStreamError || !error.retryable ||
          attempt >= MAX_ATTEMPTS) throw error;
      if (error.status === 429 && canSwitchKey) throw error;
      // Respect short backoffs. Surface longer limits rather than keeping
      // a stale page in the queue or sending before Retry-After allows it.
      if ((error.retryAfterMs ?? 0) > 30_000) throw error;
      await sleep(Math.max(800 * attempt, error.retryAfterMs ?? 0), signal);
    }
  }
}

function usableKeys(provider: ProviderConfig): string[] {
  const keys = provider.apiKeys.map((key) => key.trim()).filter(Boolean);
  // Self-hosted services often run without a key; one that wants a key says so itself.
  return keys.length > 0 ? keys : [''];
}

export class TranslationService {
  /** Fast in-memory layer in front of the persistent store. */
  private cache = new Map<string, string>();
  private limiters = new Map<string, RateLimiter>();
  private health = new HealthTracker();
  /** Answers being fetched right now, by cache key. */
  private inflight = new Map<string, Promise<string>>();
  readonly contexts: ContextService;

  constructor(
    private readonly store = new PersistentCache(),
    readonly usage = new UsageLog(),
  ) {
    this.contexts = new ContextService(store, (settings, ref, system, user, control) =>
      this.complete(settings, ref, system, user, { ...control, stage: 'context' }),
    );
  }

  private limiter(provider: ProviderConfig): RateLimiter {
    let limiter = this.limiters.get(provider.id);
    if (!limiter) {
      limiter = new RateLimiter(provider.concurrency, provider.rpm);
      this.limiters.set(provider.id, limiter);
    } else {
      limiter.configure(provider.concurrency, provider.rpm);
    }
    return limiter;
  }

  private remember(cache: Map<string, string>, key: string, value: string) {
    if (cache.size >= CACHE_LIMIT) {
      // Map keeps insertion order, so the first key is the oldest.
      cache.delete(cache.keys().next().value!);
    }
    cache.set(key, value);
  }

  /**
   * Runs one piece of work on a target, moving through its API keys when one is refused or
   * exhausted. The work may take several requests (a model asked again in another format, a
   * batch split in two); each of them waits its turn and is retried by itself, so a passing
   * failure of one never sends again what the others already got back.
   */
  private async onTarget<T>(target: EngineTarget, run: (call: ProviderCall) => Promise<T>, control: Control = {}): Promise<T> {
    const { provider, modelId, model } = target;
    const keys = this.health.order(usableKeys(provider), (key) => keyId(provider, key), provider.keyStrategy, provider.id);
    const limiter = this.limiter(provider);
    const { stage } = control;
    const log = (delta: Omit<UsageDelta, 'stage'>) => {
      if (stage) this.usage.add({ stage, provider: provider.id, providerName: provider.name, model: modelId, ...delta });
    };
    // What a reply used is put with the request that brought it, dated by when that went out.
    let sentAt: number | undefined;
    // A try again waits its turn like any other request, so it keeps to the provider's limits
    // and holds no place in line while it waits to be made. Counted when it actually goes.
    const gateFor = (canSwitchKey: boolean): Gate => (send) =>
      withRetry(
        () =>
          limiter.run(async () => {
            if (control.validate && !(await control.validate())) throw new CancelledError();
            if (control.signal?.aborted) throw new CancelledError();
            control.meter?.request();
            const at = this.usage.now();
            sentAt = at;
            try {
              const answer = await send();
              log({ calls: 1, at, latency: this.usage.now() - at, timed: 1 });
              return answer;
            } catch (error) {
              log({ calls: 1, failed: 1, at });
              throw error;
            }
          }, control.signal),
        control.signal,
        canSwitchKey,
      );
    const report = (used: CallUsage) => log({ ...used, at: sentAt });
    let lastError: unknown;
    for (const [index, apiKey] of keys.entries()) {
      try {
        const gate = gateFor(index + 1 < keys.length);
        return await run({ provider, modelId, model, apiKey, gate, report });
      } catch (error) {
        lastError = error;
        if (error instanceof CancelledError || !isKeyFailure(error)) throw error;
        this.health.penalize(keyId(provider, apiKey), error);
      }
    }
    throw lastError;
  }

  /** Walks the engine's targets in order until one answers. */
  private async onEngine<T>(ref: string, targets: EngineTarget[], strategy: 'failover' | 'roundRobin', run: (target: EngineTarget) => Promise<T>): Promise<T> {
    const order = this.health.order(targets, targetId, strategy, ref);
    let lastError: unknown;
    for (const target of order) {
      try {
        return await run(target);
      } catch (error) {
        // Not wanted any more is not a fault of this target, and no other one is asked instead.
        if (error instanceof CancelledError) throw error;
        lastError = error;
        this.health.penalize(targetId(target), error);
      }
    }
    throw lastError;
  }

  /** A free-form call to the first model of an engine that answers. */
  private async complete(settings: EffectiveSettings, ref: string, system: string, user: string, control: Control = {}): Promise<string> {
    const engine = resolveEngine(settings, ref);
    const targets = engine.targets.filter(({ provider }) => canReadContext(provider));
    return this.onEngine(ref, targets, engine.strategy, (target) =>
      this.onTarget(target, (call) => chat(call, system, user), control),
    );
  }

  private async promptBase(options: TranslateOptions, settings: EffectiveSettings, usesPrompt: boolean): Promise<PromptInput> {
    if (!usesPrompt) return { instructions: '' };
    const notes = options.contextKey ? await this.contexts.get(options.contextKey) : null;
    return {
      instructions: promptInstructions(settings),
      title: options.title,
      summary: notes?.summary,
      domain: notes?.domain,
      pageTerms: notes?.terms,
      before: options.before,
      around: options.around,
    };
  }

  /**
   * What is already known for these texts, without asking any provider: null where a provider
   * would have to be called. Lets a caller find out whether a request will cost anything
   * before it spends on getting ready for it.
   */
  async lookup(texts: string[], settings: EffectiveSettings, options: TranslateOptions): Promise<(string | null)[]> {
    const { found } = await this.resolve(texts, settings, options);
    // An empty answer remembered from this session counts as known, exactly as translate would
    // take it: called a miss here, it would have the caller get ready for a request never made.
    return texts.map((text) => found.get(text) ?? null);
  }

  /** All of them or an error: for a caller that shows one answer made of every text. */
  async translate(texts: string[], settings: EffectiveSettings, options: TranslateOptions, control: Control = {}): Promise<string[]> {
    const { translations, errors } = await this.translateSome(texts, settings, options, control);
    const failed = errors.find((error) => error !== null);
    if (failed) throw failed;
    return translations;
  }

  /**
   * Translates what can be translated. A text whose part of the work failed comes back with its
   * error, while the others keep the answers already paid for. A text another request is
   * fetching right now is not asked for twice: this one waits for that answer.
   */
  async translateSome(texts: string[], settings: EffectiveSettings, options: TranslateOptions, given: Control = {}) {
    const control: Control = { ...given, stage: options.scene };
    const resolved = await this.resolve(texts, settings, options);
    const failures = new Map<string, Error>();
    const asked = new Set<string>();
    await this.share(resolved.missing, resolved, failures, control, asked);
    // Answered without asking: known already, or brought by a request someone else made. One
    // that came back with an error was not answered at all.
    this.countReused(options.scene, [...new Set(texts)].filter((text) => resolved.found.has(text) && !asked.has(text)).length, control);
    // Called off, the whole request is: no part of an answer goes back to a page that left.
    if (control.signal?.aborted && (failures.size > 0 || resolved.temporary?.size)) throw new CancelledError();
    return {
      translations: texts.map((text) => resolved.found.get(text) ?? ''),
      errors: texts.map((text) => failures.get(text) ?? null),
      temporary: resolved.temporary?.size ? texts.map(text => resolved.temporary!.has(text)) : undefined,
    };
  }

  /**
   * Gets the missing texts: each one either rides along with a request already fetching it or
   * is asked for here. The texts this request asked for itself go into asked.
   */
  private async share(missing: string[], resolved: Resolved, failures: Map<string, Error>, control: Control, asked: Set<string>): Promise<void> {
    const { keyOf, found } = resolved;
    const own: string[] = [];
    const elsewhere: [string, Promise<string>][] = [];
    for (const text of missing) {
      // Answered by another request while the store was being read.
      const answered = resolved.cached(text);
      const running = resolved.inflight.get(keyOf(text));
      if (answered !== undefined) found.set(text, answered);
      else if (running) elsewhere.push([text, running]);
      else own.push(text);
    }
    for (const text of own) asked.add(text);
    const leftOver: string[] = [];
    await Promise.all([
      this.fetch(own, resolved, failures, control),
      ...elsewhere.map(async ([text, running]) => {
        try {
          found.set(text, await running);
        } catch (error) {
          // The request it waited for was called off by whoever made it; this one still wants it.
          if (error instanceof CancelledError) leftOver.push(text);
          else failures.set(text, error as Error);
        }
      }),
    ]);
    // Another one left waiting on the same call-off may already have asked again: looked at anew.
    if (leftOver.length === 0) return;
    if (control.signal?.aborted) {
      for (const text of leftOver) failures.set(text, new CancelledError());
      return;
    }
    await this.share(leftOver, resolved, failures, control, asked);
  }

  /** Asks the engine for texts nobody is fetching yet, in request-sized batches. */
  private async fetch(texts: string[], resolved: Resolved, failures: Map<string, Error>, control: Control): Promise<void> {
    const { target, ref, engine, base, termsOf, keyOf, found, keep, cache, inflight } = resolved;
    await Promise.all(
      chunkTexts(texts, engine.maxChars, engine.maxItems).map(async (batch) => {
        const batchTexts = batch.map((index) => texts[index]!);
        // Others asking for the same texts meanwhile wait for this batch.
        const answers = new Map<string, { resolve: (value: string) => void; reject: (error: unknown) => void }>();
        for (const text of batchTexts) {
          const key = keyOf(text);
          const answer = new Promise<string>((resolve, reject) => answers.set(text, { resolve, reject }));
          inflight.set(key, answer);
          const settle = () => {
            if (inflight.get(key) === answer) inflight.delete(key);
          };
          // Nobody may be waiting; a failure is reported through the batch, not as a stray rejection.
          answer.then(settle, settle);
        }
        // The batch is told exactly the terms its paragraphs were keyed by, each once.
        const terms = new Map<string, Term>();
        for (const text of batchTexts) for (const term of termsOf(text)) if (!terms.has(term.source.toLowerCase())) terms.set(term.source.toLowerCase(), term);
        const prompt: PromptInput = { ...base, pageTerms: [...terms.values()] };
        const fresh: [string, string][] = [];
        const keepAnswer = (text: string, value: string) => {
          found.set(text, value);
          const key = keyOf(text);
          answers.get(text)!.resolve(value);
          if (!resolved.reusable(text, value)) return;
          this.remember(cache, key, value);
          if (value.trim()) fresh.push([key, value]);
        };
        const candidates = resolved.temporary && new Map<string, string>();
        try {
          await this.onEngine(ref, engine.targets, engine.strategy, (engineTarget) =>
            this.onTarget(engineTarget, async (call) => {
              const missing = batchTexts.filter((text) => !found.has(text));
              candidates?.clear();
              const values = await translateBatch(call, {
                texts: missing, target, prompt, onPartial: keepAnswer,
                onCandidate: candidates && ((text, value) => candidates.set(text, value)),
              });
              missing.forEach((text, i) => keepAnswer(text, values[i]!));
            }, control),
          );
        } catch (error) {
          for (const text of batchTexts) {
            if (found.has(text)) continue;
            // Preserve the failure for anyone sharing this request. Only this
            // page may display a candidate from the final target. Never cache it.
            answers.get(text)!.reject(error);
            const value = candidates?.get(text);
            if (value !== undefined && error instanceof ReplyFormatError && !control.signal?.aborted) {
              found.set(text, value);
              resolved.temporary!.add(text);
            } else failures.set(text, error as Error);
          }
        }
        if (keep && cache === this.cache) void this.store.putMany(fresh);
      }),
    );
  }

  /** Works out how each text is known to the cache and which of them it already holds. */
  private async resolve(texts: string[], settings: EffectiveSettings, options: TranslateOptions) {
    // Requests begun before a clear can finish for their callers, using their retired maps.
    // A manual fallback is distinct from a normal explicit engine override.
    // It never shares context, in-flight work or cached translations.
    const oneOff = options.retryEngine !== undefined;
    if (oneOff && (options.scene !== 'page' || texts.length !== 1 ||
        !retryChoices(settings).some(choice => choice.ref === options.retryEngine))) {
      throw new CancelledError();
    }
    const cache = oneOff ? new Map<string, string>() : this.cache;
    const inflight = oneOff ? new Map<string, Promise<string>>() : this.inflight;
    const target = getLanguage(options.targetLang ?? settings.targetLang);
    const ref = options.retryEngine || options.engine || engineForScene(settings, options.scene);
    const engine = resolveEngine(settings, ref);
    const base = await this.promptBase(oneOff ? { scene: 'page' } : options, settings, engine.usesPrompt);

    const pageTerms = base.pageTerms ?? [];
    // A result is known by what decides its wording: the instructions and the terms that occur
    // in the paragraph. The page summary and the neighbouring text only help the model along;
    // they vary with when the page was read and how paragraphs batch, and would defeat the cache.
    const promptDigest = engine.usesPrompt ? digest(JSON.stringify([base.instructions, base.around])) : '';
    const termsByText = new Map<string, Term[]>();
    const termsOf = (text: string) => {
      let terms = termsByText.get(text);
      if (!terms) {
        // A term is looked for in the words as they read, not across a formatting placeholder.
        terms = engine.usesPrompt ? termsIn(pageTerms, stripMarkup(text).replace(/\s+/g, ' ')) : [];
        termsByText.set(text, terms);
      }
      return terms;
    };
    const keyOf = (text: string) => {
      // The empty third field is part of every key already on disk.
      const terms = termsOf(text).map(({ source, target: translation }) => [source, translation, '']);
      const scope = promptDigest ? `${engine.scope}:${promptDigest}:${terms.length ? digest(JSON.stringify(terms)) : ''}` : engine.scope;
      return `${scope}\u0000${target.code}\u0000${text}`;
    };

    // Validate old entries too. A normal successful retry can replace a
    // rejected entry without ever clearing another service's cache.
    const reusable = (text: string, value: string) => options.scene !== 'page' || reusablePageAnswer(text, value);
    const cached = (text: string) => {
      const value = cache.get(keyOf(text));
      return value !== undefined && reusable(text, value) ? value : undefined;
    };
    const found = new Map<string, string>();
    for (const text of texts) {
      const value = cached(text);
      if (value !== undefined) found.set(text, value);
    }
    const unseen = [...new Set(texts.filter((text) => !found.has(text)))];
    const stored = oneOff ? [] : await this.store.getMany(unseen.map(keyOf));
    unseen.forEach((text, i) => {
      const value = stored[i];
      if (value === undefined || !reusable(text, value)) return;
      found.set(text, value);
      this.remember(cache, keyOf(text), value);
    });
    const missing = unseen.filter((text) => !found.has(text));
    // A site may ask for nothing of it to be written to disk; the cache is still read.
    const keep = !oneOff && !settings.noCache;
    const temporary = engine.usesPrompt && options.scene === 'page' && options.partial ? new Set<string>() : undefined;
    return { target, ref, engine, base, termsOf, keyOf, found, missing, keep, cache, cached, reusable, inflight, temporary };
  }

  /** Texts answered without a request of their own: for the page's count and the usage log. */
  countReused(scene: Scene, count: number, control: Control = {}): void {
    if (count <= 0) return;
    control.meter?.reused(count);
    this.usage.add({ stage: scene, reused: count });
  }

  prepareContext(sample: PageSample, settings: EffectiveSettings, read = true, control: Control = {}) {
    return this.contexts.prepare(sample, settings, read, control);
  }

  async clearCache(): Promise<void> {
    this.cache = new Map();
    this.inflight = new Map();
    this.images = new Map();
    this.contexts.clear();
    await this.store.clear();
  }

  cacheStats(): Promise<CacheStats> {
    return this.store.stats();
  }

  /** Sends a sample straight to an engine, bypassing the cache, and reports who answered. */
  async test(ref: string, settings: EffectiveSettings): Promise<EngineTestResult> {
    const target: Language = getLanguage(settings.targetLang);
    const sample = target.code.startsWith('zh') ? 'Hello, world! This is a translation test.' : '你好，世界！这是一次翻译测试。';
    const engine = resolveEngine(settings, ref);
    const prompt: PromptInput = { instructions: promptInstructions(settings) };
    const started = performance.now();
    let servedBy = '';
    const [text] = await this.onEngine(ref, engine.targets, engine.strategy, (engineTarget) => {
      servedBy = engineTarget.modelId ? `${providerName(engineTarget.provider)} · ${engineTarget.modelId}` : providerName(engineTarget.provider);
      return this.onTarget(engineTarget, (call) => translateBatch(call, { texts: [sample], target, prompt }), { stage: 'test' });
    });
    return { text: text ?? '', ms: Math.round(performance.now() - started), servedBy };
  }

  /** Images read this session, by model, language and image, so going back to one costs nothing. */
  private images = new Map<string, string>();

  /** The text in an image, translated by the model chosen for images; empty when there is none. */
  async translateImage(src: string, settings: EffectiveSettings, options: { targetLang?: string; engine?: string }, given: Control = {}): Promise<string> {
    if (!settings.imageEngine) throw new CancelledError();
    const images = this.images;
    const control: Control = { ...given, stage: 'image' };
    const target = getLanguage(options.targetLang ?? settings.targetLang);
    const ref = options.engine || settings.imageEngine;
    const engine = resolveEngine(settings, ref);
    const targets = engine.targets.filter(({ provider }) => readsImages(provider));
    if (targets.length === 0) throw new ProviderError(t('这个翻译服务不能翻译图片，请在设置里换一个'), false);
    // A URL may require a credentialed read. Check the originating
    // frame and image before fetching it, not only before model dispatch.
    if (control.signal?.aborted || (control.validate && !await control.validate())) throw new CancelledError();
    // An HTTP address can serve different pixels. A data URL already identifies its bytes.
    const loaded = src.startsWith('data:') ? null : await loadImage(src, control.signal);
    const identity = loaded ? loaded.mime + ',' + loaded.base64 : src;
    const key = `${engine.scope}\u0000${target.code}\u0000${digest(identity)}`;
    const known = images.get(key);
    if (known !== undefined) {
      control.meter?.reused(1);
      return known;
    }
    const image = loaded ?? await loadImage(src, control.signal);
    const translation = await this.onEngine(ref, targets, engine.strategy, (engineTarget) =>
      this.onTarget(engineTarget, (call) => translateImage(call, { image, target }), control),
    );
    if (control.signal?.aborted || (control.validate && !await control.validate())) throw new CancelledError();
    if (images.size >= IMAGE_CACHE_LIMIT) images.delete(images.keys().next().value!);
    images.set(key, translation);
    return translation;
  }

  /** Asks a provider what it offers, trying each key until one works. */
  async models(provider: ProviderConfig): Promise<string[]> {
    return this.onTarget({ provider, modelId: '', model: null }, (call) => listModels(provider, call.apiKey));
  }
}
