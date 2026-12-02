import { expect, it } from 'vitest';
import { splitLines, joinLines } from '../src/lib/text-parts';

it('preserves the exact source line endings through real substitutions, including CR-only clipboard text', () => {
  const separators = ['\n', '\r', '\r\n', '\r\n\r\n', '\r\n\n', '\n\r'];
  for (const a of separators) for (const b of separators) for (const line of ['A','é','字']) {
    const { parts, lines } = splitLines(line + a + '---' + b + line);
    expect(lines).toEqual([line]);
    expect(joinLines(parts, lines, ['B'])).toBe('B' + a + '---' + b + 'B');
  }
});
