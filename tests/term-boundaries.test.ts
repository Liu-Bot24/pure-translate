import { expect, it } from 'vitest';
import { termsIn } from '../src/lib/prompts';

it('checks whole ASCII words against Unicode letters and numbers on both sides', () => {
  for (const word of ['AI','API','RAM']) for (const neighbor of ['𠮷','𐐀','𝟠','漢','9','é','🧩',' ']) {
    const term = { source: word, target: 'term' };
    const bounded = !/[\p{L}\p{N}]/u.test(neighbor);
    for (const text of [neighbor+word,word+neighbor]) expect(termsIn([term],text)).toEqual(bounded ? [term] : []);
    expect(termsIn([term], neighbor + word + ' ' + word)).toEqual([term]);
  }
});
