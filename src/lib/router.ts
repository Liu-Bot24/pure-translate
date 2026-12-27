import type { ModelConfig, PoolStrategy, ProviderConfig, Settings } from './settings';
import { canReadContext, isLlmProvider, poolName, providerName, readsImages } from './settings';
import { t } from './i18n';
import { digest } from './prompts';
import { ProviderError } from './providers/types';

export interface EngineTarget {
  provider: ProviderConfig;
  modelId: string;
  model: ModelConfig | null;
}

export interface Engine {
  /** Identity of the translations this engine produces, for the cache. */
  scope: string;
  strategy: PoolStrategy;
  targets: EngineTarget[];
  /** Takes prompts, so context and terminology apply. */
  usesPrompt: boolean;
  /**
   * A model that takes prompts is what a request normally reaches, so having the page read for
   * it is worth a call. In a pool that falls back to a model only when a plain translator
   * fails, a reading would nearly always be bought for nothing.
   */
  readsPage: boolean;
  maxChars: number;
  maxItems: number;
}

export function modelRef(providerId: string, modelId: string): string {
  return `model:${providerId}/${modelId}`;
}

/**
 * The model a provider uses when none is named: its default unless that one is switched off,
 * else its first enabled one. A model that is switched off is never used.
 */
export function defaultModelId(provider: ProviderConfig): string {
  const named = provider.models.find((model) => model.id === provider.defaultModel);
  if (provider.defaultModel && (!named || named.enabled)) return provider.defaultModel;
  return provider.models.find((model) => model.enabled)?.id ?? '';
}

/** What a reference names, whether or not it may be used. */
function lookUpTarget(settings: Settings, ref: string): EngineTarget | null {
  const separator = ref.indexOf(':');
  const type = ref.slice(0, separator);
  const value = ref.slice(separator + 1);
  const slash = type === 'model' ? value.indexOf('/') : -1;
  const providerId = slash === -1 ? value : value.slice(0, slash);
  const provider = settings.providers.find((item) => item.id === providerId);
  if (!provider) return null;
  const modelId = slash === -1 ? defaultModelId(provider) : value.slice(slash + 1);
  return { provider, modelId, model: provider.models.find((model) => model.id === modelId) ?? null };
}

function isSwitchedOff({ provider, model }: EngineTarget): boolean {
  return !provider.enabled || (!!model && !model.enabled);
}

/** A switched-off provider or model is not used, wherever it is still chosen: in a scene, a rule or a pool. */
function resolveTarget(settings: Settings, ref: string): EngineTarget | null {
  const target = lookUpTarget(settings, ref);
  if (!target || isSwitchedOff(target)) return null;
  if (target.provider.kind === 'bilibili' && !target.model) return null;
  if (isLlmProvider(target.provider) && !target.modelId) return null;
  return target;
}

function targetScope({ provider, modelId }: EngineTarget): string {
  if (provider.kind === 'google' || provider.kind === 'microsoft') return provider.kind;
  return `${provider.kind}:${provider.baseUrl}:${modelId}`;
}

export function resolveEngine(settings: Settings, ref: string): Engine {
  const pool = ref.startsWith('pool:') ? settings.pools.find((item) => `pool:${item.id}` === ref) : undefined;
  const targets = (pool ? pool.members : [ref])
    .map((member) => resolveTarget(settings, member))
    .filter((target) => target !== null);
  if (targets.length === 0) {
    throw new ProviderError(pool ? t('模型池“{name}”里没有可用的模型，请在设置里检查', { name: poolName(pool) }) : t('当前翻译服务不可用，请在设置页检查它是否已启用并选好模型'), false);
  }
  return {
    // A pool's translations are those of its members: with other models in it, they are other
    // translations. Two members may differ only in the provider they go through, so each is
    // named by that as well as by what it calls.
    scope: pool ? `pool:${pool.id}:${digest(targets.map((target) => `${targetId(target)} ${targetScope(target)}`).join('\n'))}` : targetScope(targets[0]!),
    strategy: pool?.strategy ?? 'failover',
    targets,
    usesPrompt: targets.some(({ provider }) => isLlmProvider(provider)),
    // Taking turns, every member has to be a model; backing each other up, the first one.
    readsPage: pool?.strategy === 'roundRobin' ? targets.every(({ provider }) => canReadContext(provider)) : canReadContext(targets[0]!.provider),
    maxChars: Math.min(...targets.map(({ provider }) => provider.maxChars)),
    maxItems: Math.min(...targets.map(({ provider }) => provider.maxItems)),
  };
}

/** Human name of an engine reference, for pickers and status lines. */
export function engineLabel(settings: Settings, ref: string): string {
  if (ref.startsWith('pool:')) {
    const pool = settings.pools.find((item) => `pool:${item.id}` === ref);
    return pool ? t('模型池：{name}', { name: poolName(pool) }) : t('已删除的模型池');
  }
  const target = lookUpTarget(settings, ref);
  if (!target) return t('不可用的服务');
  const name = target.modelId ? `${providerName(target.provider)} · ${target.modelId}` : providerName(target.provider);
  return isSwitchedOff(target) ? t('{name}（已停用）', { name }) : name;
}

/** Every engine a user can pick: free translators, each enabled model, then the pools. */
export function engineChoices(settings: Settings): { ref: string; label: string }[] {
  const choices: { ref: string; label: string }[] = [];
  for (const provider of settings.providers) {
    if (!provider.enabled) continue;
    if (!isLlmProvider(provider)) {
      choices.push({ ref: `provider:${provider.id}`, label: providerName(provider) });
      continue;
    }
    for (const model of provider.models) {
      if (model.enabled) choices.push({ ref: modelRef(provider.id, model.id), label: `${providerName(provider)} · ${model.label || model.id}` });
    }
  }
  for (const pool of settings.pools) choices.push({ ref: `pool:${pool.id}`, label: t('模型池：{name}', { name: poolName(pool) }) });
  return choices;
}

/** A one-off choice names one destination. A pool can silently route the
 * paragraph to another provider. Omit the active model, including aliases. */
export function retryChoices(settings: Settings) {
  if (!settings.providers?.length) return [];
  const current = settings.pageEngine.startsWith('pool:') ? null : resolveTarget(settings, settings.pageEngine);
  // Put sibling models first, followed by other configured models and the
  // built-in translators. Keep the user's order within each group.
  const rank = (ref: string) => current && ref.startsWith(`model:${current.provider.id}/`) ? 0 :
    ref.startsWith('model:') ? 1 : 2;
  return engineChoices(settings).filter(({ ref }) => {
    if (ref.startsWith('pool:')) return false;
    const target = resolveTarget(settings, ref);
    return !!target && (!current || targetId(target) !== targetId(current));
  }).sort((a, b) => rank(a.ref) - rank(b.ref));
}

/** The models that can be sent an image: each one by itself, as a pool may hold others. */
export function imageEngineChoices(settings: Settings): { ref: string; label: string }[] {
  return engineChoices(settings).filter(({ ref }) => {
    const target = ref.startsWith('model:') ? lookUpTarget(settings, ref) : null;
    return !!target && readsImages(target.provider);
  });
}

/** Image translation is offered only while it is switched on and its chosen model can still be used. */
export function imageTranslationOn(settings: Settings): boolean {
  return settings.contextMenu.image && imageEngineChoices(settings).some(({ ref }) => ref === settings.imageEngine);
}

/** The choices that can be given a page to read: models, and pools holding one that can be used. */
export function promptEngineChoices(settings: Settings): { ref: string; label: string }[] {
  return engineChoices(settings).filter(({ ref }) => {
    try {
      return resolveEngine(settings, ref).targets.some(({ provider }) => canReadContext(provider));
    } catch {
      return false;
    }
  });
}

const AUTH_COOLDOWN_MS = 5 * 60_000;
const RATE_COOLDOWN_MS = 30_000;
const FAILURE_COOLDOWN_MS = 15_000;

function cooldownFor(error: unknown): number {
  const status = error instanceof ProviderError ? error.status : undefined;
  if (status === 401 || status === 402 || status === 403) return AUTH_COOLDOWN_MS;
  if (status === 429) return RATE_COOLDOWN_MS;
  return FAILURE_COOLDOWN_MS;
}

/** Remembers failing models and keys for a while, so each request does not rediscover them. */
export class HealthTracker {
  private until = new Map<string, number>();
  private cursors = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  penalize(id: string, error: unknown) {
    this.until.set(id, this.now() + cooldownFor(error));
  }

  private isHealthy(id: string): boolean {
    return (this.until.get(id) ?? 0) <= this.now();
  }

  /** Healthy entries first, then the cooling ones as a last resort. */
  order<T>(items: T[], idOf: (item: T) => string, strategy: PoolStrategy, cursorKey: string): T[] {
    let rotated = items;
    if (strategy === 'roundRobin' && items.length > 1) {
      const cursor = this.cursors.get(cursorKey) ?? 0;
      this.cursors.set(cursorKey, (cursor + 1) % items.length);
      rotated = [...items.slice(cursor), ...items.slice(0, cursor)];
    }
    const healthy = rotated.filter((item) => this.isHealthy(idOf(item)));
    return [...healthy, ...rotated.filter((item) => !healthy.includes(item))];
  }
}

export function keyId(provider: ProviderConfig, key: string): string {
  return `key:${provider.id}:${key}`;
}

export function targetId(target: EngineTarget): string {
  return `target:${target.provider.id}:${target.modelId}`;
}

/** Key failures worth moving to the next key for, rather than giving up on the provider. */
export function isKeyFailure(error: unknown): boolean {
  const status = error instanceof ProviderError ? error.status : undefined;
  return status === 401 || status === 402 || status === 403 || status === 429;
}
