import { expect, it } from 'vitest';
import { normalizeSettings } from '../src/lib/settings';
import { resolveSettings, startsByItself } from '../src/lib/rules';
import { engineChoices } from '../src/lib/router';
import { promptInstructions } from '../src/lib/prompts';

it('keeps valid backup entries alongside malformed ones and all their consumers remain usable', () => {
  for (const noise of [null, 3, {}, [], false]) {
    for (const atFront of [true, false]) {
      const insert = (good: unknown) => atFront ? [noise, good] : [good, noise];
      const settings = normalizeSettings({ version: 3,
        alwaysSites: insert('a.test'), autoLangs: insert('de'), neverSites: insert('b.test'),
        skipLangs: insert('fr'), floatingHiddenSites: insert('c.test'),
        pools: insert({ id: 'p', name: 'Pool', strategy: 'roundRobin', members: insert('provider:google') }),
        prompts: insert({ id: 's', name: 'Style', instructions: 'simple' }), promptId: 's',
      });
      expect(resolveSettings(settings, 'https://a.test').autoAction).toBe('always');
      expect(resolveSettings(settings, 'https://b.test').autoAction).toBe('never');
      const site = resolveSettings(settings, 'https://c.test');
      expect([site.hideFloating, startsByItself(site, 'de')]).toEqual([true, true]);
      expect(settings.skipLangs).toEqual(['fr']);
      expect(settings.pools[0]?.members).toEqual(['provider:google']);
      expect(engineChoices(settings).filter(c => c.ref === 'pool:p')).toHaveLength(1);
      expect(promptInstructions(settings)).toBe('simple');
    }
  }
});
