import { browser } from 'wxt/browser';
import { readSecrets, writeSecrets, type ProviderSecret } from './secrets';
import {
  DEFAULT_SETTINGS,
  INSTALL_ENGINE_KEY,
  earlierDefaults,
  exportSettings,
  normalizeSettings,
  readStoredRecord,
  readStoredSettings,
  SECRETS_STAMP_KEY,
  secretsOf,
  SETTINGS_STORAGE_KEY,
  stripSecrets,
  withSecrets,
  type ProviderConfig,
  type Settings,
} from './settings';

/**
 * The one place settings are written, in the background. Writes run one after another: each
 * merges into what the one before it left, so two pages changing settings at the same moment
 * both keep their change. API keys and headers go to their own store; the settings every web
 * page can read never carry them.
 */
let writing: Promise<unknown> = Promise.resolve();
let secrets: Map<string, ProviderSecret> | null = null;

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = writing.then(work);
  writing = next.catch(() => undefined);
  return next;
}

async function currentSecrets(): Promise<Map<string, ProviderSecret>> {
  secrets ??= await readSecrets();
  return secrets;
}

function sameSecrets(a: Map<string, ProviderSecret>, b: Map<string, ProviderSecret>): boolean {
  const filled = (map: Map<string, ProviderSecret>) =>
    JSON.stringify([...map.values()].filter((secret) => secret.apiKeys.length > 0 || secret.headers).sort((x, y) => x.id.localeCompare(y.id)));
  return filled(a) === filled(b);
}

/** As it is stored: naming a target language only once one is chosen, so that until then it follows the browser. */
function asStored(settings: Settings, targetChosen: boolean): Partial<Settings> {
  const { targetLang, ...rest } = stripSecrets(settings);
  return targetChosen ? { ...rest, targetLang } : rest;
}

async function store(next: Settings, nextSecrets: Map<string, ProviderSecret> | null, targetChosen: boolean): Promise<void> {
  // Credentials are in place before the settings that need them say anything changed.
  const before = await currentSecrets();
  const changed = nextSecrets !== null && !sameSecrets(nextSecrets, before);
  if (changed) {
    await writeSecrets(nextSecrets);
    secrets = nextSecrets;
  }
  try {
    await browser.storage.local.set({
      [SETTINGS_STORAGE_KEY]: asStored(next, targetChosen),
      ...(changed ? { [SECRETS_STAMP_KEY]: Date.now() } : {}),
    });
  } catch (error) {
    // The settings stayed as they were, so the credentials do too: a new key never goes to an old address.
    if (changed) {
      await writeSecrets(before);
      secrets = before;
    }
    throw error;
  }
}

/** The settings with credentials, as the background uses them for requests. */
export function fullSettings(): Promise<Settings> {
  return inTurn(async () => withSecrets(await readStoredSettings(), await currentSecrets()));
}

/**
 * Merges a change. Only the extension's own pages may change credentials or providers; a
 * change sent from a web page's script never touches them.
 */
export function saveFromAnywhere(patch: Partial<Settings>, trusted: boolean): Promise<Settings> {
  const { providers: _providers, ...rest } = patch;
  return inTurn(async () => merge(trusted ? patch : rest, await readStoredRecord()));
}

/** Record a fresh installation without ever writing the user's settings key. */
export function initializeInstall(): Promise<void> {
  return inTurn(() => browser.storage.local.set({ [INSTALL_ENGINE_KEY]: DEFAULT_SETTINGS.pageEngine }));
}

/**
 * Run once when the extension updates. It looks at what is stored in its turn among the writes,
 * so a choice saved just before it is seen and kept.
 */
export function keepEarlierDefaults(previousVersion: string): Promise<void> {
  return inTurn(async () => {
    const stored = await readStoredRecord();
    const change = earlierDefaults(previousVersion, stored);
    if (Object.keys(change).length > 0) await merge(change, stored);
  });
}

const holdsSecrets = (provider: ProviderConfig) => provider.apiKeys.length > 0 || !!provider.headers;

/**
 * A backup made without credentials says nothing about them, so those held here stay. They stay
 * with the address they were entered for: where the backup has another, or lacks the provider,
 * the provider stays as it is here.
 */
function keepHeldSecrets(backup: Settings, held: Settings): Settings {
  const keyed = new Map(held.providers.filter(holdsSecrets).map((provider) => [provider.id, provider]));
  const providers = backup.providers.map((provider) => {
    const own = keyed.get(provider.id);
    if (!own) return provider;
    if (own.kind !== provider.kind || own.baseUrl !== provider.baseUrl) return own;
    return { ...provider, apiKeys: own.apiKeys, headers: own.headers };
  });
  const listed = new Set(providers.map((provider) => provider.id));
  return { ...backup, providers: [...providers, ...[...keyed.values()].filter((provider) => !listed.has(provider.id))] };
}

/** Restores a backup, or with nothing given the defaults, which hold no credentials. */
export function replaceAll(raw: unknown): Promise<Settings> {
  return inTurn(async () => {
    const isReset = Object.keys(raw ?? {}).length === 0;
    let next = normalizeSettings(isReset ? DEFAULT_SETTINGS : raw);
    if (!isReset && !next.providers.some(holdsSecrets)) {
      next = keepHeldSecrets(next, withSecrets(await readStoredSettings(), await currentSecrets()));
    }
    await store(next, secretsOf(next), (raw as Partial<Settings> | null)?.targetLang !== undefined);
    return next;
  });
}

/**
 * A backup, read in its turn among the writes: no settings beside another write's keys. It names
 * a target language only when one was chosen, so that restored it goes on following the browser.
 */
export function takeBackup(includeKeys: boolean): Promise<Partial<Settings>> {
  return inTurn(async () => {
    const stored = await readStoredRecord();
    const full = withSecrets(normalizeSettings(stored), await currentSecrets());
    const { targetLang, ...rest } = exportSettings(full, includeKeys);
    return stored.targetLang === undefined ? rest : { ...rest, targetLang };
  });
}

/**
 * Keys and headers stored with the settings by an earlier version move to their own store.
 * Done first, before any write that might be waiting.
 */
export function moveSecretsOut(): Promise<void> {
  return inTurn(async () => {
    const stored = await readStoredSettings();
    if (stored === stripSecrets(stored)) return;
    const moved = await currentSecrets();
    const next = new Map(moved);
    for (const [id, secret] of secretsOf(stored)) if (secret.apiKeys.length > 0 || secret.headers) next.set(id, secret);
    await writeSecrets(next);
    secrets = next;
    // Only the keys move: a language the old settings left unnamed is still for an update to fill in.
    const old = await readStoredRecord();
    const { inputLang, ...rest } = asStored(stored, old.targetLang !== undefined);
    const left = old.inputLang === undefined ? rest : { ...rest, inputLang };
    await browser.storage.local.set({ [SETTINGS_STORAGE_KEY]: left, [SECRETS_STAMP_KEY]: Date.now() });
  });
}

/** Inside a write: merges into what the writes before it left, without waiting on itself. */
async function merge(change: Partial<Settings>, stored: Record<string, unknown>): Promise<Settings> {
  const current = withSecrets(await readStoredSettings(), await currentSecrets());
  const next = normalizeSettings({ ...current, ...change });
  // From a web page the credentials are the ones already held. They are written out all the
  // same: keys an earlier version left with the settings, if moving them failed, move now,
  // and are never stripped from there before they are safe in their own store.
  await store(next, secretsOf(next), change.targetLang !== undefined || stored.targetLang !== undefined);
  return next;
}
