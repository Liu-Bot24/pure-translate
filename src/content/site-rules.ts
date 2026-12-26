import { isValidSelector } from '@/lib/selectors';

export interface SiteRule {
  hosts: string[];
  /** When set, only content inside these selectors is translated. */
  include?: string;
  /** Subtrees never translated. */
  exclude?: string;
}

/** Invalidation hints only. Eligibility always comes from the live DOM
 * using the complete CSS selectors, never from these token matches. */
export function scopeSignals(rule?: SiteRule) {
  const selectors = [rule?.include, rule?.exclude].filter(Boolean).join(',');
  const attributes = new Set<string>();
  if (selectors.includes('#')) attributes.add('id');
  for (const match of selectors.matchAll(/\[\s*(id|dir|lang|itemprop|aria-(?:expanded|current|selected|pressed)|data-[\w-]+)(?=[\s~|^$*=\]])/gi)) {
    const name = match[1]!.toLowerCase();
    if (!name.startsWith('data-pt-')) attributes.add(name);
  }
  const classes = new Set([...selectors.matchAll(/\.([\p{L}\p{N}_-]+)/gu)].map(m => m[1]!));
  // Keep the built-in substring rules cheap. For other class operators,
  // compare just the attribute selector on a detached element, so changes to
  // unrelated classes do not rescan every paragraph containing the element.
  const fragments: string[] = [];
  const remainder = selectors.replace(/\[\s*class\s*\*=\s*["']([^"']+)["']\s*\]/gi,
    (_, value: string) => { fragments.push(value); return ''; });
  const filters = remainder.match(/\[\s*class(?=[\s~|^$*=\]])[^\]]*\]/gi) ?? [];
  const probe = filters.length ? document.createElement('span') : null;
  const known = filters.every(isValidSelector);
  return {
    attributes,
    classChanged(element: Element, old: string | null, current: string | null) {
      if (!known) return true;
      if (probe) {
        if (old === null) probe.removeAttribute('class');
        else probe.className = old;
        if (filters.some(selector => probe.matches(selector) !== element.matches(selector))) return true;
      }
      const before = old ?? '';
      const after = current ?? '';
      if (fragments.some(s => before.includes(s) !== after.includes(s))) return true;
      if (!classes.size) return false;
      const oldNames = before.split(/\s+/);
      const newNames = after.split(/\s+/);
      return oldNames.some(s => classes.has(s) && !newNames.includes(s)) ||
        newNames.some(s => classes.has(s) && !oldNames.includes(s));
    },
  };
}

const RULES: SiteRule[] = [
  {
    // Everything else on X is interface chrome: names, handles, counters, menus.
    hosts: ['x.com', 'twitter.com'],
    include: [
      // Current web app (Tailwind): post bodies and bios are the pre-wrap text blocks.
      '.text-body.whitespace-pre-wrap[dir="auto"]',
      // Earlier web app, still served to some accounts.
      '[data-testid="tweetText"]',
      '[data-testid="UserDescription"]',
      '[data-testid="twitterArticleReadView"]',
      '[data-testid="birdwatch-pivot"]',
      '[data-testid="card.layoutSmall.detail"] > div:nth-child(2)',
      '[data-testid="card.layoutLarge.detail"] > div:nth-child(2)',
    ].join(','),
  },
  {
    hosts: ['wikipedia.org'],
    exclude: '.mw-editsection, .mw-cite-backlink, #p-lang-btn, .vector-header, .mw-jump-link',
  },
  {
    hosts: ['github.com'],
    exclude: [
      '.blob-code',
      '.react-code-lines',
      '.diff-table',
      '.react-directory-filename-column',
      '[class*="Breadcrumbs"]',
      '[class*="TopicTag"]',
      '[class*="RefSelector"]',
      '.Counter',
    ].join(','),
  },
];

export function findSiteRule(hostname: string): SiteRule | undefined {
  const host = hostname.toLowerCase();
  return RULES.find((rule) => rule.hosts.some((h) => host === h || host.endsWith(`.${h}`)));
}

/** The built-in site rule with the user's selectors on top. Invalid saved selectors must not broaden what can be sent. */
export function mergeSiteRule(builtIn: SiteRule | undefined, include: string, exclude: string): SiteRule | undefined {
  if (!isValidSelector(include) || !isValidSelector(exclude)) return { hosts: builtIn?.hosts ?? [], exclude: '*' };
  const userInclude = include.trim();
  const userExclude = exclude.trim();
  if (!builtIn && !userInclude && !userExclude) return undefined;
  return {
    hosts: builtIn?.hosts ?? [],
    include: userInclude || builtIn?.include,
    exclude: [builtIn?.exclude, userExclude].filter(Boolean).join(',') || undefined,
  };
}
