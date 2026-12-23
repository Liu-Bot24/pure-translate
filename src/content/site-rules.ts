import { isValidSelector } from '@/lib/selectors';

export interface SiteRule {
  hosts: string[];
  /** When set, only content inside these selectors is translated. */
  include?: string;
  /** Subtrees never translated. */
  exclude?: string;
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
