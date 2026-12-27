import { describe, expect, it } from 'vitest';
import {
  alignedText,
  atomIds,
  escapeAroundMarkup,
  hasMarkup,
  parseMarkup,
  stripMarkup,
} from '../src/lib/markup';

import { changedFigures, changedQuantities } from '../src/lib/text-filter';

describe('safe reading of marked text', () => {
  it('does not parse placeholders a second time inside local code', () => {
    expect(stripMarkup('Use <g1>literal</g1> <x2/> here', id => id === 2 ? '<g1>value</g1>' : ''))
      .toBe('Use literal <g1>value</g1> here');
  });
  it('accepts width variants but never equates a different value or symbol', () => {
    expect(changedFigures('50%', '５０％')).toBe(false);
    expect(changedFigures('$12.50', '＄１２．５０')).toBe(false);
    expect(changedFigures('$12.50', '￥12.50')).toBe(true);
    expect(changedFigures('50%', '500％')).toBe(true);
    expect(changedFigures('20%', '20')).toBe(true);
  });
  it('distinguishes localized prose and dates from changed quantities', () => {
    expect(changedQuantities('The price is $25.', '售价 25 美元。')).toBe(false);
    expect(changedQuantities('version 1.2 in 2025', '2025 年 1.2 版')).toBe(false);
    expect(changedQuantities('26 tickets', '还剩 50 张票')).toBe(true);
    expect(changedQuantities('12 sold, 12 reserved', '预订12张')).toBe(true);
    expect(changedQuantities('12.50', '1250')).toBe(true);
  });
  it.each([
    ['From 2020-2025', '2020年至2025年'],
    ['March 1, 2025', '2025年3月1日'],
    ['2025-03-01', '2025年3月1日'],
    ['1,000', '1.000'],
    ['1,200.55', '1 200,55'],
    ['$10 million', '1000万美元'],
    ['3:00 PM', '15:00'], ['3 pm', '15:00'], ['12:50', '12点50分'],
    ['28 December 2026', '2026年12月28日'], ['December 28th, 2026', '2026年12月28日'],
    ['12.50 dollars', '12.5 美元'], ['0.500', '0.5'], ['123.00', '123'],
    ['25 percent', '25％'], ['22%', '百分之22'],
    ['12:00 a.m.', '00:00'],
    ['12:00 PM', '12:00'],
  ])('accepts localized figures %s -> %s', (source, target) => {
    expect(changedQuantities(source, target)).toBe(false);
  });
  it.each([
    ['-25', '25'], ['1,000', '100'], ['26 tickets', '50张票'], ['1 million', '10万'],
    ['$30', '€30'], ['3:00 PM', '14:00'], ['10%', '10‰'], ['20%', '20'], ['0.500', '500'], ['1.23', '1.24'], ['2025-03-01', '2025年3月2日'],
  ])('keeps the guard for %s -> %s', (source, target) => {
    expect(changedQuantities(source, target)).toBe(true);
  });
});

const known = (...ids: number[]) => (id: number) => ids.includes(id);

describe('matching translated words to existing Text nodes', () => {
  const source = 'Start <g1>with <g2>fresh</g2> fruit</g1> today.';
  const original = ['Start ', 'with ', 'fresh', ' fruit', ' today.'];
  it('retains the target language spacing between formatting boundaries', () => {
    expect(alignedText(source, '今天<g1>从<g2>新鲜</g2>水果</g1>开始。', original))
      .toEqual(['今天', '从', '新鲜', '水果', '开始。']);
    expect(alignedText('one<x1/>two', 'un <x1></x1> deux', ['one', 'two'])).toEqual(['un ', ' deux']);
    expect(alignedText('one\ntwo', '甲\n乙', ['one', 'two'])).toEqual(['甲', '乙']);
  });
  it.each([
    '今天从新鲜水果开始。', '今天<g1>从<g2>新鲜</g1>水果</g2>开始。',
    '今天<g1>从<g2>新鲜</g2>水果</g1>开始。</g1>', '今天<g1>从<g2> </g2>水果</g1>开始。',
    '今天<g1>从<g2>新鲜</g2>水果</g1>开始。<x3/>', '<g1>从<g2>新鲜</g2>水果</g1>开始。',
  ])('refuses lossy or ambiguous mappings: %s', value => {
    expect(alignedText(source, value, original)).toBeNull();
  });
  it('does not guess how to distribute unmarked text', () => {
    expect(alignedText('two words', '两个词', ['two ', 'words'])).toBeNull();
    expect(alignedText('two\nwords', '两个词', ['two', 'words'])).toBeNull();
    expect(alignedText('two words', '两个词', ['two\nwords'])).toEqual(['两个词']);
  });
});

describe('parsing translations', () => {
  it('builds nested groups and atoms', () => {
    expect(parseMarkup('读<g1>这<g2>本</g2>书</g1><x3/>。', known(1, 2, 3))).toEqual([
      { type: 'text', text: '读' },
      {
        type: 'group',
        id: 1,
        children: [
          { type: 'text', text: '这' },
          { type: 'group', id: 2, children: [{ type: 'text', text: '本' }] },
          { type: 'text', text: '书' },
        ],
      },
      { type: 'atom', id: 3 },
      { type: 'text', text: '。' },
    ]);
  });

  it('accepts every atom spelling translators produce', () => {
    for (const atom of ['<x1/>', '<x1 />', '<x1></x1>', '<x1>']) {
      expect(parseMarkup(`a${atom}b`, known(1))[1]).toEqual({ type: 'atom', id: 1 });
    }
  });

  it('keeps following order when a translator swaps groups', () => {
    const nodes = parseMarkup('<g2>乙</g2>和<g1>甲</g1>', known(1, 2));
    expect(nodes.map((node) => (node.type === 'group' ? node.id : 0))).toEqual([2, 0, 1]);
  });

  it('survives broken markup', () => {
    expect(parseMarkup('</g1>文字', known(1))).toEqual([{ type: 'text', text: '文字' }]);
    const unclosed = parseMarkup('<g1>文字', known(1));
    expect(unclosed).toEqual([{ type: 'group', id: 1, children: [{ type: 'text', text: '文字' }] }]);
    expect(parseMarkup('<g1><g2>a</g1>b', known(1, 2))).toEqual([
      { type: 'group', id: 1, children: [{ type: 'group', id: 2, children: [{ type: 'text', text: 'a' }] }] },
      { type: 'text', text: 'b' },
    ]);
  });

  it('treats ids it does not know, and real HTML, as text', () => {
    expect(parseMarkup('<g9>x</g9>', known(1))).toEqual([{ type: 'text', text: '<g9>x</g9>' }]);
    const hostile = '<img src=x onerror=alert(1)><script>bad()</script>';
    expect(parseMarkup(hostile, known(1))).toEqual([{ type: 'text', text: hostile }]);
  });

  it('reports what survived, for restoring dropped atoms', () => {
    expect([...atomIds(parseMarkup('<g1><x2/></g1><x3/>', known(1, 2, 3)))]).toEqual([2, 3]);
    expect(stripMarkup('读<g1>书</g1><x2/>')).toBe('读书');
    expect(hasMarkup('plain')).toBe(false);
    expect(hasMarkup('<g1>a</g1>')).toBe(true);
    expect(hasMarkup('a <b> c')).toBe(false);
  });
});

describe('translator wire formats', () => {
  it('escapes text but not placeholders', () => {
    expect(escapeAroundMarkup('1 < 2 & <g1>x > y</g1><x2/>')).toBe('1 &lt; 2 &amp; <g1>x &gt; y</g1><x2></x2>');
  });
});
