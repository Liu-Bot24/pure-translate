import { expect, it } from 'vitest';
import { alternateLanguage } from '../src/lib/text-parts';
import { languageForLocale } from '../src/lib/languages';

it('honours an explicit Chinese script in every script/region combination offered for English selections', () => {
  for (const script of ['Hans', 'Hant']) for (const region of ['HK', 'MO', 'TW', 'CN', 'SG']) {
    for (const sep of ['-', '_']) {
      const locale = ['zh', script, region].join(sep);
      expect(alternateLanguage('en', ['nl', 'en-GB', locale, 'de'])).toBe(languageForLocale(locale));
    }
  }
});
