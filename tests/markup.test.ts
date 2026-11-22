import { describe, expect, it } from 'vitest';
import {
  atomIds,
  escapeAroundMarkup,
  hasMarkup,
  parseMarkup,
  stripMarkup,
} from '../src/lib/markup';

const known = (...ids: number[]) => (id: number) => ids.includes(id);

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
