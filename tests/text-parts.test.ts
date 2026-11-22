import { describe, expect, it } from 'vitest';
import { alternateLanguage, joinLines, splitLines } from '../src/lib/text-parts';

describe('selection text splitting', () => {
  it('translates each line once and keeps the breaks between them', () => {
    const { parts, lines } = splitLines('Hello\n\nWorld\nHello');
    expect(lines).toEqual(['Hello', 'World']);
    expect(joinLines(parts, lines, ['你好', '世界'])).toBe('你好\n\n世界\n你好');
  });

  it('leaves lines without letters out of the request but keeps them in the result', () => {
    const { parts, lines } = splitLines('Total\n---\n42');
    expect(lines).toEqual(['Total']);
    expect(joinLines(parts, lines, ['合计'])).toBe('合计\n---\n42');
  });

  it('keeps the source line when a translation is missing', () => {
    const { parts, lines } = splitLines('One\nTwo');
    expect(joinLines(parts, lines, ['一'])).toBe('一\nTwo');
  });
});

describe('alternate language', () => {
  it('offers English unless the target already is English', () => {
    expect(alternateLanguage('zh-CN')).toBe('en');
    expect(alternateLanguage('ja')).toBe('en');
    expect(alternateLanguage('en', ['en-US', 'zh-CN'])).toBe('zh-CN');
    expect(alternateLanguage('en', ['zh-Hant-HK'])).toBe('zh-TW');
    expect(alternateLanguage('en', ['de-AT', 'en'])).toBe('de');
    expect(alternateLanguage('en', ['en-GB'])).toBe('en');
  });
});
