import { browser } from 'wxt/browser';
import { browserLocale, setUiLanguage, t, type Text, type UiLanguage } from './i18n';
import { languageForLocale } from './languages';
import type { ProviderSecret } from './secrets';
import { DEFAULT_INPUT_SHORTCUT, isShortcut } from './shortcut';

export type ProviderKind = 'google' | 'microsoft' | 'bilibili' | 'deepl' | 'deeplx' | 'openai' | 'anthropic';
export type KeyStrategy = 'failover' | 'roundRobin';
export type PoolStrategy = 'failover' | 'roundRobin';
export type Reasoning = '' | 'none' | 'minimal' | 'low' | 'medium' | 'high';
export type DisplayStyle =
  | 'plain' | 'faded' | 'underline' | 'dashed' | 'wavy' | 'border' | 'highlight' | 'card' | 'blur' | 'italic' | 'bold';
export type DisplayMode = 'bilingual' | 'translationOnly';
export type SelectionMode = 'button' | 'hold' | 'auto' | 'off';
export type ParagraphKey = 'off' | 'Control' | 'Alt' | 'Shift';
export type TranslateRange = 'main' | 'all';
export type Theme = 'auto' | 'light' | 'dark';
export type FloatingSide = 'left' | 'right';
export type Scene = 'page' | 'selection' | 'input';
export type Currency = 'USD' | 'CNY';

export interface ModelConfig {
  /** Name sent to the API. */
  id: string;
  label: string;
  /** Offered in model pickers. */
  enabled: boolean;
  /** Added by hand, so refreshing the list keeps it. */
  custom: boolean;
  temperature: number | null;
  maxTokens: number | null;
  reasoning: Reasoning;
  /** Extra JSON merged into each request to this model. */
  body: string;
  /** Prices per million tokens, in the provider's currency, for the usage page's estimate; null is not set. */
  inputPrice: number | null;
  /** Input the service answers from its cache; not set, it costs as other input. */
  cachedPrice: number | null;
  outputPrice: number | null;
}

export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  baseUrl: string;
  /** Several keys share the load or back each other up. */
  apiKeys: string[];
  keyStrategy: KeyStrategy;
  models: ModelConfig[];
  defaultModel: string;
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  reasoning: Reasoning;
  /** One `Name: value` per line. */
  headers: string;
  /** Extra JSON merged into each request. */
  body: string;
  timeoutSec: number;
  concurrency: number;
  /** Requests per minute; 0 means no limit. */
  rpm: number;
  maxChars: number;
  maxItems: number;
  /** What its prices are given in. */
  currency: Currency;
  /** A translation service's price per million characters; null is not set. */
  charPrice: number | null;
}

/** Several models used as one: either backing each other up or sharing the work. */
export interface PoolConfig {
  id: string;
  name: string;
  strategy: PoolStrategy;
  members: string[];
}

export interface PromptConfig {
  id: string;
  name: string;
  instructions: string;
}

/** What a site rule may change for the sites it matches. */
export interface SiteOverrides {
  targetLang?: string;
  pageEngine?: string;
  promptId?: string;
  displayMode?: DisplayMode;
  displayStyle?: DisplayStyle;
  range?: TranslateRange;
  smartContext?: boolean;
}

export type SiteAction = 'inherit' | 'always' | 'never';

export interface SiteRule {
  id: string;
  name: string;
  enabled: boolean;
  /** `example.com`, `*.example.com`, `example.com/docs/*` or a full URL with wildcards. */
  matches: string[];
  action: SiteAction;
  overrides: SiteOverrides;
  /** CSS selectors: translate only inside / never inside. */
  include: string;
  exclude: string;
  css: string;
  hideFloating: boolean;
  /** Translations and page notes of these sites are kept only while the extension runs, never written to disk. */
  noCache?: boolean;
}

export interface SmartContextSettings {
  enabled: boolean;
  /** Model that reads the page; empty uses the page translation model. */
  engine: string;
  /** How much of the page it reads. */
  maxChars: number;
  /** Earlier paragraphs sent along for reference with each batch. */
  neighbours: number;
}

export interface ContextMenuSettings {
  page: boolean;
  selection: boolean;
  display: boolean;
  image: boolean;
}

export interface Settings {
  version: number;
  targetLang: string;
  providers: ProviderConfig[];
  pools: PoolConfig[];
  /** Which model each kind of translation uses. */
  pageEngine: string;
  selectionEngine: string;
  inputEngine: string;
  /** The model that reads the text in an image. Empty until one is chosen, and image translation is offered only then. */
  imageEngine: string;

  promptId: string;
  prompts: PromptConfig[];
  /** Appended to every model prompt, e.g. term preferences. */
  extraPrompt: string;
  smartContext: SmartContextSettings;

  displayMode: DisplayMode;
  displayStyle: DisplayStyle;
  /** Translation text color; empty inherits the page's. */
  translationColor: string;
  /** Translation size in percent of the source. */
  fontScale: number;
  customCss: string;

  range: TranslateRange;
  /** Paragraphs shorter than this are left alone. */
  minChars: number;
  translateTitle: boolean;
  /** Start translating this many pixels before a paragraph scrolls into view. */
  preloadPx: number;

  /** Hostnames translated automatically on load; a domain also covers its subdomains. */
  alwaysSites: string[];
  neverSites: string[];
  /** Pages in these languages translate on load. */
  autoLangs: string[];
  /** Paragraphs in these languages are left alone, like the target language. */
  skipLangs: string[];
  rules: SiteRule[];

  /** What selecting text does: show the translate button, wait for the left button held on it, translate at once, or nothing. */
  selectionMode: SelectionMode;
  /** How long the left button is held on the selection before it is translated, in milliseconds. */
  selectionHoldMs: number;
  /** Key held over a paragraph to translate just that paragraph. */
  paragraphKey: ParagraphKey;
  /** How long that key is held before the paragraph is translated, in milliseconds. */
  paragraphHoldMs: number;
  floatingButton: boolean;
  /** Vertical position of the floating button, as a share of the viewport height. */
  floatingButtonTop: number;
  floatingButtonSide: FloatingSide;
  /** Hosts where the floating button was dismissed. */
  floatingHiddenSites: string[];
  /** Language typed text is translated into; empty turns it off. */
  inputLang: string;
  /** Replaces typed text with its translation, as `pressedShortcut` writes it. */
  inputShortcut: string;
  contextMenu: ContextMenuSettings;
  theme: Theme;
  /** The interface's language; auto follows the browser's. */
  uiLanguage: UiLanguage;
}

export const SETTINGS_VERSION = 3;
export const GOOGLE_ENGINE = 'provider:google';
export const MICROSOFT_ENGINE = 'provider:microsoft';
export const BILIBILI_ID = 'builtin-index-translate';
export const BILIBILI_BASE = 'https://index-translate.bilibili.com/v1';
export const BILIBILI_MODELS = ['Index-Translate-2B', 'Index-Translate-9B', 'Index-Translate-35B-A3B'] as const;
export const BILIBILI_ENGINE = `model:${BILIBILI_ID}/${BILIBILI_MODELS[0]}`;
export const BILIBILI_IMAGE_ENGINE = `model:${BILIBILI_ID}/Index-Translate-9B`;

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function createModel(id: string, patch: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id,
    label: '',
    enabled: true,
    custom: false,
    temperature: null,
    maxTokens: null,
    reasoning: '',
    body: '',
    inputPrice: null,
    cachedPrice: null,
    outputPrice: null,
    ...patch,
  };
}

const BASE_PROVIDER: Omit<ProviderConfig, 'id' | 'name' | 'kind'> = {
  enabled: true,
  baseUrl: '',
  apiKeys: [],
  keyStrategy: 'failover',
  models: [],
  defaultModel: '',
  temperature: null,
  topP: null,
  maxTokens: null,
  reasoning: '',
  headers: '',
  body: '',
  timeoutSec: 60,
  concurrency: 3,
  rpm: 0,
  maxChars: 2500,
  maxItems: 30,
  currency: 'USD',
  charPrice: null,
};

const INDEX_TRANSLATE: ProviderConfig = {
  ...BASE_PROVIDER, id: BILIBILI_ID, name: '哔哩哔哩', kind: 'bilibili', baseUrl: BILIBILI_BASE,
  models: BILIBILI_MODELS.map(id => createModel(id, { label: id.replace('Index-Translate-', 'Index ') })),
  defaultModel: BILIBILI_MODELS[0], concurrency: 2, maxChars: 1800, maxItems: 8,
};

const FREE_PROVIDERS: ProviderConfig[] = [
  { ...BASE_PROVIDER, id: 'google', name: 'Google 翻译', kind: 'google', timeoutSec: 30, concurrency: 6, maxChars: 4500, maxItems: 64 },
  { ...BASE_PROVIDER, id: 'microsoft', name: '微软翻译', kind: 'microsoft', timeoutSec: 30, concurrency: 6, maxChars: 9000, maxItems: 100 },
  INDEX_TRANSLATE,
];

/**
 * The two free translators back each other up: both are unofficial endpoints that may change
 * without notice, and with only one of them a change would stop every translation.
 */
export const FREE_POOL: PoolConfig = { id: 'free', name: '免费翻译', strategy: 'failover', members: [GOOGLE_ENGINE, MICROSOFT_ENGINE] };
export const FREE_POOL_ENGINE = `pool:${FREE_POOL.id}`;

export function isBuiltInProvider(provider: ProviderConfig): boolean {
  return provider.kind === 'google' || provider.kind === 'microsoft' || provider.kind === 'bilibili';
}

/** Index is a text translation endpoint, not a general-purpose chat service. */
export function canReadContext(provider: ProviderConfig): boolean {
  return provider.kind === 'openai' || provider.kind === 'anthropic';
}

/**
 * What can be sent an image to translate the text in it: the model providers. Whether a given
 * model takes images is not something a provider says, so the user picks one that does.
 */
export function readsImages(provider: ProviderConfig): boolean {
  return isLlmProvider(provider);
}

/** What can be added by hand, by the protocol the service speaks. */
export const PROVIDER_KIND_LABELS = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic 兼容',
  deepl: 'DeepL',
  deeplx: 'DeepLX',
} as const satisfies Record<string, Text>;

/** The free translators and their pool go by the interface's language until they are renamed. */
export function providerName(provider: Pick<ProviderConfig, 'id' | 'name'>): string {
  const free = FREE_PROVIDERS.find((item) => item.id === provider.id);
  return free && provider.name === free.name ? t(free.name as Text) : provider.name;
}

export function poolName(pool: Pick<PoolConfig, 'id' | 'name'>): string {
  return pool.id === FREE_POOL.id && pool.name === FREE_POOL.name ? t('免费翻译') : pool.name;
}

export function isLlmProvider(provider: ProviderConfig): boolean {
  return provider.kind === 'bilibili' || canReadContext(provider);
}

export function createProvider(fields: Pick<ProviderConfig, 'name' | 'kind' | 'baseUrl'>): ProviderConfig {
  const isMachine = fields.kind === 'deepl' || fields.kind === 'deeplx';
  return {
    ...BASE_PROVIDER,
    ...fields,
    id: newId('provider'),
    concurrency: isMachine ? 4 : BASE_PROVIDER.concurrency,
    maxChars: isMachine ? 8000 : BASE_PROVIDER.maxChars,
    maxItems: isMachine ? 50 : BASE_PROVIDER.maxItems,
  };
}

export const DEFAULT_SETTINGS: Settings = {
  version: SETTINGS_VERSION,
  // The browser's language, until one is chosen.
  targetLang: languageForLocale(browserLocale()),
  providers: FREE_PROVIDERS,
  pools: [FREE_POOL],
  pageEngine: BILIBILI_ENGINE,
  selectionEngine: '',
  inputEngine: '',
  imageEngine: BILIBILI_IMAGE_ENGINE,
  promptId: 'standard',
  prompts: [],
  extraPrompt: '',
  smartContext: { enabled: true, engine: '', maxChars: 4000, neighbours: 2 },
  displayMode: 'bilingual',
  displayStyle: 'plain',
  translationColor: '',
  fontScale: 100,
  customCss: '',
  range: 'main',
  minChars: 0,
  translateTitle: false,
  preloadPx: 600,
  alwaysSites: [],
  neverSites: [],
  autoLangs: [],
  skipLangs: [],
  rules: [],
  selectionMode: 'off',
  selectionHoldMs: 500,
  paragraphKey: 'off',
  // Long enough that Ctrl+C or Ctrl+click never counts as holding the key.
  paragraphHoldMs: 350,
  floatingButton: false,
  floatingButtonTop: 0.6,
  floatingButtonSide: 'right',
  floatingHiddenSites: [],
  // Off until asked for: it replaces what is in the field.
  inputLang: '',
  inputShortcut: DEFAULT_INPUT_SHORTCUT,
  contextMenu: { page: true, selection: true, display: false, image: true },
  theme: 'auto',
  uiLanguage: 'auto',
};

export const DISPLAY_STYLE_LABELS: Record<DisplayStyle, Text> = {
  plain: '默认',
  faded: '淡化',
  underline: '下划线',
  dashed: '虚线下划线',
  wavy: '波浪线',
  border: '左侧竖线',
  highlight: '背景高亮',
  card: '卡片',
  blur: '模糊（悬停显示）',
  italic: '斜体',
  bold: '加粗',
};

export const DISPLAY_MODE_LABELS: Record<DisplayMode, Text> = {
  bilingual: '双语对照',
  translationOnly: '仅显示译文',
};

export const SELECTION_MODE_LABELS: Record<SelectionMode, Text> = {
  button: '选中后显示“译”按钮',
  hold: '选中后按住鼠标左键',
  auto: '选中后直接翻译',
  off: '关闭',
};

/** What the options offer for the two hold times, in milliseconds. */
export const SELECTION_HOLD_RANGE = { min: 500, max: 3000 } as const;
export const PARAGRAPH_HOLD_RANGE = { min: 300, max: 3000 } as const;

function holdMs(value: unknown, range: { min: number; max: number }, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(range.max, Math.max(range.min, value))) : fallback;
}

export const PARAGRAPH_KEY_LABELS: Record<ParagraphKey, Text> = {
  off: '关闭',
  Control: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
};

export const RANGE_LABELS: Record<TranslateRange, Text> = {
  main: '智能识别正文',
  all: '整个页面',
};

const STORAGE_KEY = 'settings';
export const INSTALL_ENGINE_KEY = 'initialPageEngine';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A price as stored, or not set when it is not a price. */
function price(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeModel(raw: unknown): ModelConfig | null {
  const value = record(raw);
  if (typeof value.id !== 'string' || !value.id.trim()) return null;
  return {
    ...createModel(value.id),
    ...value,
    inputPrice: price(value.inputPrice),
    cachedPrice: price(value.cachedPrice),
    outputPrice: price(value.outputPrice),
  } as ModelConfig;
}

function normalizeProvider(raw: unknown): ProviderConfig | null {
  const value = record(raw);
  if (typeof value.id !== 'string' || typeof value.kind !== 'string') return null;
  if (value.kind === 'bilibili') {
    if (value.id !== BILIBILI_ID) return null;
    // Keep the user's choices, but never import endpoints, headers or arbitrary
    // request parameters into the built-in connection.
    const saved = Array.isArray(value.models) ? value.models.map(record) : [];
    const models = INDEX_TRANSLATE.models.map(model => {
      const entry = saved.find(item => item.id === model.id);
      return { ...model, enabled: entry?.enabled !== false };
    });
    const preferred = models.find(model => model.id === value.defaultModel);
    const limit = (field: 'concurrency' | 'rpm' | 'maxItems' | 'maxChars' | 'timeoutSec') => {
      const n = value[field];
      return typeof n === 'number' && Number.isSafeInteger(n) && n >= (field === 'rpm' ? 0 : 1) ? n : INDEX_TRANSLATE[field];
    };
    return {
      ...INDEX_TRANSLATE, enabled: value.enabled !== false,
      models, defaultModel: preferred?.id ?? INDEX_TRANSLATE.defaultModel,
      name: typeof value.name === 'string' && value.name.trim() ? value.name : INDEX_TRANSLATE.name,
      concurrency: limit('concurrency'), rpm: limit('rpm'), maxItems: limit('maxItems'),
      maxChars: limit('maxChars'), timeoutSec: limit('timeoutSec'),
    };
  }
  const models = (Array.isArray(value.models) ? value.models : []).map(normalizeModel).filter((m) => m !== null);
  const apiKeys = (Array.isArray(value.apiKeys) ? value.apiKeys : []).filter((key): key is string => typeof key === 'string');
  const currency = value.currency === 'CNY' ? 'CNY' : 'USD';
  return { ...BASE_PROVIDER, name: value.id, ...value, models, apiKeys, currency, charPrice: price(value.charPrice) } as ProviderConfig;
}

/** A rule as stored, with what it does not name filled in: a backup edited by hand may leave fields out. */
function normalizeRule(raw: unknown, index: number): SiteRule {
  const value = record(raw);
  const text = (field: unknown) => (typeof field === 'string' ? field : '');
  return {
    ...value,
    id: text(value.id) || `rule-${index}`,
    name: text(value.name),
    enabled: value.enabled === undefined ? true : !!value.enabled,
    matches: Array.isArray(value.matches) ? value.matches.filter((match): match is string => typeof match === 'string') : [],
    action: value.action === 'always' || value.action === 'never' ? value.action : 'inherit',
    overrides: record(value.overrides) as SiteOverrides,
    include: text(value.include),
    exclude: text(value.exclude),
    css: text(value.css),
    hideFloating: !!value.hideFloating,
  };
}

/** Settings stored before providers became a list: one model endpoint, chosen by a flag. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function migrateV1(value: Record<string, unknown>): Record<string, unknown> {
  const { llm: rawLlm, provider: rawProvider, ...rest } = value;
  const llm = record(rawLlm);
  const baseUrl = typeof llm.baseUrl === 'string' ? llm.baseUrl : '';
  const apiKey = typeof llm.apiKey === 'string' ? llm.apiKey.trim() : '';
  const model = typeof llm.model === 'string' ? llm.model.trim() : '';
  const providers = [...FREE_PROVIDERS];
  const usedLlm = rawProvider === 'llm';
  if (apiKey || usedLlm) {
    providers.push({
      ...createProvider({ name: hostOf(baseUrl) || '大模型', kind: 'openai', baseUrl }),
      id: 'llm',
      apiKeys: apiKey ? [apiKey] : [],
      models: model ? [createModel(model)] : [],
      defaultModel: model,
      concurrency: typeof llm.concurrency === 'number' ? llm.concurrency : BASE_PROVIDER.concurrency,
    });
  }
  return {
    ...rest,
    providers,
    pageEngine: usedLlm ? 'provider:llm' : rawProvider === 'microsoft' ? MICROSOFT_ENGINE : GOOGLE_ENGINE,
    extraPrompt: typeof llm.extraPrompt === 'string' ? llm.extraPrompt : '',
  };
}

export function normalizeSettings(raw: unknown): Settings {
  let value = record(raw);
  if (Object.keys(value).length > 0 && value.version === undefined) value = migrateV1(value);
  if (typeof value.version !== 'number' || value.version < 3) {
    // Nothing shows up on the page by itself any more, whatever an older version had stored.
    const { floatingButton: _ball, selectionMode: _bar, ...rest } = value;
    value = rest;
  }

  // A choice 0.5.0 stored; the shortcut is all there is now.
  const { inputTrigger: _removed, ...current } = value;
  value = current;

  const stored = (Array.isArray(value.providers) ? value.providers : []).map(normalizeProvider).filter((p) => p !== null);
  // A hand-edited legacy backup may already have a custom provider under the
  // new ID. Keep its destination instead of reinterpreting its saved references.
  const collision = stored.some(p => p.id === BILIBILI_ID && p.kind !== 'bilibili');
  const providers = [
    ...FREE_PROVIDERS.filter(free => !collision || free.kind !== 'bilibili')
      .map((free) => stored.find((p) => p.id === free.id) ?? free),
    ...stored.filter((p) => !isBuiltInProvider(p)),
  ];
  const strings = (list: unknown): string[] => Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
  const pools = Array.isArray(value.pools) ? value.pools.flatMap((raw): PoolConfig[] => {
    const pool = record(raw);
    if (typeof pool.id !== 'string' || !pool.id) return [];
    return [{ id: pool.id, name: typeof pool.name === 'string' ? pool.name : pool.id,
      strategy: pool.strategy === 'roundRobin' ? 'roundRobin' : 'failover', members: strings(pool.members) }];
  }) : DEFAULT_SETTINGS.pools;
  const prompts = Array.isArray(value.prompts) ? value.prompts.filter((raw): raw is PromptConfig => {
    const p = record(raw);
    return typeof p.id === 'string' && typeof p.name === 'string' && typeof p.instructions === 'string';
  }) : DEFAULT_SETTINGS.prompts;
  return {
    ...DEFAULT_SETTINGS,
    ...value,
    version: SETTINGS_VERSION,
    providers,
    // Empty storage can be an upgraded installation that never saved settings.
    // Only an actual install event or a deliberate reset selects the new default.
    pageEngine: typeof value.pageEngine === 'string' ? value.pageEngine : FREE_POOL_ENGINE,
    pools, prompts,
    alwaysSites: strings(value.alwaysSites), neverSites: strings(value.neverSites),
    floatingHiddenSites: strings(value.floatingHiddenSites),
    autoLangs: strings(value.autoLangs), skipLangs: strings(value.skipLangs),
    rules: Array.isArray(value.rules) ? value.rules.map(normalizeRule) : DEFAULT_SETTINGS.rules,
    // The options offer this much; a backup may name anything.
    fontScale: Number.isFinite(value.fontScale) ? Math.min(160, Math.max(60, value.fontScale as number)) : DEFAULT_SETTINGS.fontScale,
    selectionHoldMs: holdMs(value.selectionHoldMs, SELECTION_HOLD_RANGE, DEFAULT_SETTINGS.selectionHoldMs),
    paragraphHoldMs: holdMs(value.paragraphHoldMs, PARAGRAPH_HOLD_RANGE, DEFAULT_SETTINGS.paragraphHoldMs),
    smartContext: { ...DEFAULT_SETTINGS.smartContext, ...record(value.smartContext) },
    contextMenu: { ...DEFAULT_SETTINGS.contextMenu, ...record(value.contextMenu) },
    imageEngine: typeof value.imageEngine === 'string' ? value.imageEngine : collision ? '' : DEFAULT_SETTINGS.imageEngine,
    uiLanguage: value.uiLanguage === 'zh' || value.uiLanguage === 'en' ? value.uiLanguage : 'auto',
    inputShortcut: isShortcut(value.inputShortcut) ? value.inputShortcut : DEFAULT_INPUT_SHORTCUT,
  } as Settings;
}

/** Changes whenever API keys or request headers are saved, which the settings themselves do not show. */
export const SECRETS_STAMP_KEY = 'secretsStamp';

/** Settings without API keys or request headers: what a web page's script may hold. */
/**
 * JSON with every object's keys in one order, for telling whether settings changed: an object
 * read back from storage may list its keys in another order than the one it was written in.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

export function stripSecrets(settings: Settings): Settings {
  if (settings.providers.every((provider) => provider.apiKeys.length === 0 && !provider.headers)) return settings;
  return { ...settings, providers: settings.providers.map((provider) => ({ ...provider, apiKeys: [], headers: '' })) };
}

/** Settings with each provider's keys and headers put back. One with nothing stored keeps what it carries. */
export function withSecrets(settings: Settings, secrets: Map<string, ProviderSecret>): Settings {
  return {
    ...settings,
    providers: settings.providers.map((provider) => {
      if (provider.kind === 'bilibili') return provider;
      const secret = secrets.get(provider.id);
      return secret ? { ...provider, apiKeys: secret.apiKeys, headers: secret.headers } : provider;
    }),
  };
}

export function secretsOf(settings: Settings): Map<string, ProviderSecret> {
  return new Map(settings.providers.map((provider) => [provider.id, { id: provider.id, apiKeys: provider.apiKeys, headers: provider.headers }]));
}

let changesHeard = 0;

/** For a listener that reads the change itself: any read begun before it is out of date. */
export function noteSettingsChange(): void {
  changesHeard++;
}

/** Read both fields in one snapshot. An explicit settings record always wins,
 * even if an installation notification arrived later than the user's choice. */
export async function readStoredRecord(): Promise<Record<string, unknown>> {
  const stored = await browser.storage.local.get([STORAGE_KEY, INSTALL_ENGINE_KEY]);
  if (stored[STORAGE_KEY] === undefined && stored[INSTALL_ENGINE_KEY] === BILIBILI_ENGINE) {
    return { version: SETTINGS_VERSION, pageEngine: BILIBILI_ENGINE };
  }
  return record(stored[STORAGE_KEY]);
}

/** The stored settings as they are, keys left from before they moved out included. */
export async function readStoredSettings(): Promise<Settings> {
  const changesBefore = changesHeard;
  const settings = normalizeSettings(await readStoredRecord());
  // A change heard while this was being read is the newer word on the language.
  if (changesBefore === changesHeard) setUiLanguage(settings.uiLanguage);
  return settings;
}

/** The settings without credentials, anywhere. */
export async function loadSettings(): Promise<Settings> {
  return stripSecrets(await readStoredSettings());
}

type Writer = {
  save(patch: Partial<Settings>, trusted: boolean): Promise<Settings>;
  replace(settings: unknown): Promise<Settings>;
};

let localWriter: Writer | null = null;

/** The background writes itself; everywhere else a write is sent to it, so writes never cross. */
export function setSettingsWriter(writer: Writer) {
  localWriter = writer;
}

/**
 * Merges a change into the settings. Every write goes through the background one after another,
 * so two places changing different things at once both keep their change. withSecrets: the
 * answer carries the credentials, for the settings page.
 */
export async function saveSettings(patch: Partial<Settings>, withSecrets = false): Promise<Settings> {
  if (localWriter) return localWriter.save(patch, true);
  return written(await browser.runtime.sendMessage({ type: 'saveSettings', patch, withSecrets }));
}

function written(answer: unknown): Settings {
  if (!answer || typeof answer !== 'object') throw new Error(t('设置未保存，请重试'));
  return answer as Settings;
}

/** Replaces all settings: a backup being restored, or with nothing given the defaults. */
export async function replaceSettings(settings: unknown): Promise<Settings> {
  if (localWriter) return localWriter.replace(settings);
  return written(await browser.runtime.sendMessage({ type: 'replaceSettings', settings }));
}

/** Whether a dotted version number comes before another. */
export function isOlderVersion(version: string, than: string): boolean {
  const a = version.split('.').map(Number);
  const b = than.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

/** The version from which input translation is off unless switched on. */
const INPUT_OFF_SINCE = '0.3.1';
/** The version from which the free translators come as a pool that backs one up with the other. */
const FREE_POOL_SINCE = '0.4.0';
/** The version from which the language translated into is the browser's unless one is chosen. */
const TARGET_FOLLOWS_BROWSER_SINCE = '0.5.0';

/**
 * A default that changes applies to new installs. An install from before the change that never
 * stored the value has been living with the old default, and keeps it: what to write, given the
 * version it updates from and what it has stored.
 */
export function earlierDefaults(previousVersion: string, stored: Record<string, unknown>): Partial<Settings> {
  // One write for all of it: saved, the settings name every new default, and a write that only
  // kept one old default would put the others' new values in place until the next one.
  const change: Partial<Settings> = {};
  if (isOlderVersion(previousVersion, INPUT_OFF_SINCE) && stored.inputLang === undefined) change.inputLang = 'en';
  if (isOlderVersion(previousVersion, TARGET_FOLLOWS_BROWSER_SINCE) && stored.targetLang === undefined) change.targetLang = 'zh-CN';
  if (isOlderVersion(previousVersion, FREE_POOL_SINCE)) {
    // Offered, not imposed: an install that picked one translator keeps sending to that one alone.
    const pools = Array.isArray(stored.pools) ? (stored.pools as PoolConfig[]) : [];
    if (!pools.some((pool) => pool.id === FREE_POOL.id)) change.pools = [FREE_POOL, ...pools];
    // Never saved, it was translating with the old default, and goes on with that. (Settings an
    // earlier version saved always name their engine, or have it worked out when read.)
    if (Object.keys(stored).length === 0) change.pageEngine = GOOGLE_ENGINE;
  }
  return change;
}

/** Calls back with the settings, without credentials, whenever they change. */
export function onSettingsChanged(callback: (settings: Settings) => void): () => void {
  let revision = 0;
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local' || !(STORAGE_KEY in changes || INSTALL_ENGINE_KEY in changes)) return;
    noteSettingsChange();
    const current = ++revision;
    if (changes[STORAGE_KEY]?.newValue === undefined) {
      void loadSettings().then(settings => { if (current === revision) callback(settings); });
      return;
    }
    const settings = normalizeSettings(changes[STORAGE_KEY].newValue);
    setUiLanguage(settings.uiLanguage);
    callback(stripSecrets(settings));
  };
  browser.storage.onChanged.addListener(listener);
  return () => {
    revision++;
    browser.storage.onChanged.removeListener(listener);
  };
}

export const SETTINGS_STORAGE_KEY = STORAGE_KEY;

/**
 * A backup never carries credentials unless asked to: neither API keys nor custom request
 * headers, which is where a token goes for services that do not take a key.
 */
export function exportSettings(settings: Settings, includeKeys: boolean): Settings {
  if (includeKeys) return settings;
  return { ...settings, providers: settings.providers.map((provider) => ({ ...provider, apiKeys: [], headers: '' })) };
}

/** Parses `Name: value` lines; lines without a colon are ignored. */
export function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    if (name) headers[name] = line.slice(colon + 1).trim();
  }
  return headers;
}

/** Parses a JSON object, or returns null when the text is not one. Blank text is an empty object. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function normalizeHost(input: string): string {
  let host = input.trim().toLowerCase();
  if (!host) return '';
  try {
    if (host.includes('://')) host = new URL(host).hostname;
  } catch {
    return '';
  }
  return host.replace(/^\*\./, '').replace(/^www\./, '').replace(/\/.*$/, '');
}

export function siteMatches(hostname: string, sites: string[]): boolean {
  const host = normalizeHost(hostname);
  if (!host) return false;
  return sites.some((site) => {
    const pattern = normalizeHost(site);
    return pattern !== '' && (host === pattern || host.endsWith(`.${pattern}`));
  });
}
