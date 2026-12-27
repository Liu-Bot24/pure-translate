import { GOOGLE_ENGINE, normalizeHost, siteMatches, type Scene, type Settings, type SiteOverrides, type SiteRule } from './settings';

/** Settings as they apply to one page, after its site rule. */
export interface EffectiveSettings extends Settings {
  rule: SiteRule | null;
  /** Automatic translation decided by a site list or rule; 'language' still needs a look at the page. */
  autoAction: 'always' | 'never' | 'language';
  include: string;
  exclude: string;
  extraCss: string;
  hideFloating: boolean;
  /** Nothing of this page is written to the cache on disk. */
  noCache: boolean;
}

function escapeRegex(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

const SCHEME = /^[^/?#]+:\/\//;
const authorityOf = (pattern: string) => pattern.split(/[/?#]/, 1)[0] ?? '';

/** `example.com` covers subdomains; a path or a scheme narrows it; `*` matches anything. */
export function urlMatches(url: string, pattern: string): boolean {
  const trimmed = pattern.trim().toLowerCase();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  // A question mark inside the fragment belongs to the fragment, not
  // the page query. Ignore address parts that the pattern did not specify.
  const value = parsed.pathname + (trimmed.split('#', 1)[0]!.includes('?') ? parsed.search : '') +
    (trimmed.includes('#') ? parsed.hash : '');
  const defaultPort = parsed.protocol === 'https:' ? '443' : parsed.protocol === 'http:' ? '80' : '';
  const scheme = SCHEME.exec(trimmed)?.[0];
  if (scheme) {
    const head = scheme + authorityOf(trimmed.slice(scheme.length));
    const tail = trimmed.slice(head.length);
    const full = /^[?#]/.test(tail) ? head + '/' + tail : trimmed;
    const wanted = new RegExp(`^${escapeRegex(full).replace(/\*/g, '.*')}$`);
    // URL.host drops a default port. Restore it only for a rule spelling
    // that exact port out, never for another service on the same host.
    const hosts = [parsed.hostname, parsed.host];
    if (!parsed.port && defaultPort && head.endsWith(':' + defaultPort)) hosts.push(parsed.hostname + ':' + defaultPort);
    return hosts.some(host => wanted.test(`${parsed.protocol}//${host}${value}`.toLowerCase()))
      || wanted.test(url.toLowerCase());
  }
  const boundary = trimmed.search(/[/?#]/);
  const authority = boundary === -1 ? trimmed : trimmed.slice(0, boundary);
  const port = /:(\d+)$/.exec(authority)?.[1];
  if (port && port !== (parsed.port || defaultPort)) return false;
  const hostPattern = authority.replace(/:\d+$/, '').replace(/^\*\./, '').replace(/^www\./, '');
  const tail = boundary === -1 ? '' : trimmed.slice(boundary);
  const path = /^[?#]/.test(tail) ? '/' + tail : tail;
  const host = new RegExp(`(^|\\.)${escapeRegex(hostPattern).replace(/\*/g, '[^/]*')}$`);
  if (!host.test(parsed.hostname.toLowerCase())) return false;
  if (!path) return true;
  return new RegExp(`^${escapeRegex(path).replace(/\*/g, '.*')}$`).test(value.toLowerCase());
}

/** In a site list `=host` is that host alone, without subdomains, and decides before any rule. */
function namesExactly(host: string, sites: string[]): boolean {
  const name = normalizeHost(host);
  return sites.some((site) => site.startsWith('=') && normalizeHost(site.slice(1)) === name);
}

/** Whether a pattern may take in some page of the host. */
function mayCover(pattern: string, host: string): boolean {
  const trimmed = pattern.trim().toLowerCase();
  const scheme = SCHEME.exec(trimmed)?.[0];
  const named = authorityOf(trimmed.slice(scheme?.length ?? 0)).replace(/:\d+$/, '');
  if (!scheme) return urlMatches(`https://${host}/`, named);
  // A wildcard there runs on across dots and slashes.
  return named.includes('*') || named.replace(/^www\./, '') === host;
}

export function findRule(settings: Settings, url: string): SiteRule | null {
  return settings.rules.find((rule) => rule.enabled && rule.matches.some((pattern) => urlMatches(url, pattern))) ?? null;
}

function definedOverrides(overrides: SiteOverrides): SiteOverrides {
  return Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined && value !== '')) as SiteOverrides;
}

export function resolveSettings(settings: Settings, url: string): EffectiveSettings {
  const rule = findRule(settings, url);
  const { smartContext: useContext, ...overrides } = definedOverrides(rule?.overrides ?? {});
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // about:blank and the like have no host.
  }
  let autoAction: EffectiveSettings['autoAction'] = 'language';
  if (host && namesExactly(host, settings.neverSites)) autoAction = 'never';
  else if (host && namesExactly(host, settings.alwaysSites)) autoAction = 'always';
  else if (rule?.action === 'always' || rule?.action === 'never') autoAction = rule.action;
  else if (host && siteMatches(host, settings.neverSites)) autoAction = 'never';
  else if (host && siteMatches(host, settings.alwaysSites)) autoAction = 'always';
  return {
    ...settings,
    ...overrides,
    smartContext: useContext === undefined ? settings.smartContext : { ...settings.smartContext, enabled: useContext },
    rule,
    autoAction,
    include: rule?.include.trim() ?? '',
    exclude: rule?.exclude.trim() ?? '',
    extraCss: [settings.customCss, rule?.css ?? ''].filter((css) => css.trim()).join('\n'),
    hideFloating: (rule?.hideFloating ?? false) || (!!host && siteMatches(host, settings.floatingHiddenSites)),
    noCache: rule?.noCache ?? false,
  };
}

/** Whether a page translates by itself when it is opened. The language is the page's, where it is known. */
export function startsByItself(settings: EffectiveSettings, language: string): boolean {
  if (settings.autoAction !== 'language') return settings.autoAction === 'always';
  return settings.autoLangs.some((code) => code.split('-')[0] === language.split('-')[0]);
}

/**
 * What turning automatic translation of a page's site on or off changes: the site's own entry in the two lists,
 * which holds for every path and scheme of that host and for no other host. Rules and what they say stay as they
 * are. No entry is left where the site would do the same without one.
 */
export function autoTranslatePatch(settings: Settings, url: string, on: boolean): Partial<Settings> {
  let host = '';
  try {
    host = normalizeHost(new URL(url).hostname);
  } catch {
    // No address, no site.
  }
  if (!host) return {};
  const alwaysSites = settings.alwaysSites.filter((site) => !namesExactly(host, [site]));
  const neverSites = settings.neverSites.filter((site) => !namesExactly(host, [site]));
  const ruled = (action: 'always' | 'never') =>
    settings.rules.some((rule) => rule.enabled && rule.action === action && rule.matches.some((pattern) => mayCover(pattern, host)));
  const listedNever = siteMatches(host, neverSites);
  const listedAlways = siteMatches(host, alwaysSites);
  if (on) {
    if (!listedAlways || listedNever || ruled('never')) alwaysSites.push(`=${host}`);
  } else {
    const startsAnyway = ruled('always') || (!listedNever && (listedAlways || settings.autoLangs.length > 0));
    if (startsAnyway) neverSites.push(`=${host}`);
  }
  return { alwaysSites, neverSites };
}

export function engineForScene(settings: Settings, scene: Scene): string {
  if (scene === 'selection') return settings.selectionEngine || settings.pageEngine;
  if (scene === 'input') return settings.inputEngine || settings.pageEngine;
  return settings.pageEngine;
}

/**
 * Every place that names an engine, with the ones that are gone taken out: the scenes, images,
 * the model that reads pages, each site rule and each pool. A reference left behind would keep
 * failing, or keep using something the user believes was removed.
 */
export function dropEngines(settings: Settings, gone: (ref: string) => boolean): Partial<Settings> {
  return {
    pools: settings.pools.map((pool) => ({ ...pool, members: pool.members.filter((member) => !gone(member)) })),
    pageEngine: gone(settings.pageEngine) ? GOOGLE_ENGINE : settings.pageEngine,
    selectionEngine: gone(settings.selectionEngine) ? '' : settings.selectionEngine,
    inputEngine: gone(settings.inputEngine) ? '' : settings.inputEngine,
    imageEngine: gone(settings.imageEngine) ? '' : settings.imageEngine,
    smartContext: gone(settings.smartContext.engine) ? { ...settings.smartContext, engine: '' } : settings.smartContext,
    rules: settings.rules.map((rule) => {
      if (!rule.overrides.pageEngine || !gone(rule.overrides.pageEngine)) return rule;
      const { pageEngine: _gone, ...overrides } = rule.overrides;
      return { ...rule, overrides };
    }),
  };
}

/**
 * Where a quick change from the popup belongs: the site's rule when it already decides that
 * value, otherwise the global setting.
 */
export function scopedPatch(settings: Settings, url: string, patch: SiteOverrides): Partial<Settings> {
  const rule = findRule(settings, url);
  const forRule: SiteOverrides = {};
  const global: SiteOverrides = {};
  for (const key of Object.keys(patch) as (keyof SiteOverrides)[]) {
    const target = rule && rule.overrides[key] !== undefined && rule.overrides[key] !== '' ? forRule : global;
    Object.assign(target, { [key]: patch[key] });
  }
  // A rule holds a plain on/off here, the global setting also holds the options that go with it.
  const { smartContext: useContext, ...rest } = global;
  const result: Partial<Settings> = rest;
  if (useContext !== undefined) result.smartContext = { ...settings.smartContext, enabled: useContext };
  if (rule && Object.keys(forRule).length > 0) {
    result.rules = settings.rules.map((item) => (item === rule ? { ...item, overrides: { ...item.overrides, ...forRule } } : item));
  }
  return result;
}

