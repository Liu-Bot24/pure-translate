/**
 * Quantity guard for rich page text only. Compare the two strings without
 * rewriting what the reader sees. This also runs on stored replies, so keep
 * the rules independent of the current browser locale and the DOM.
 */
const MONTHS = 'january february march april may june july august september october november december'.split(' ');
const POWERS: Record<string, number> = {
  K: 3, k: 3, M: 6, B: 9, 千: 3, thousand: 3, million: 6, billion: 9, trillion: 12,
  万: 4, 萬: 4, 亿: 8, 億: 8, 万亿: 12, 萬億: 12,
};

const digits = (text: string) => text.replace(/[０-９％＄＋－，．：￥]/g, c =>
  c === '￥' ? '¥' : String.fromCharCode(c.charCodeAt(0) - 0xfee0));

function monthNumber(word: string) {
  const m = word.toLowerCase().replace(/^sept$/, 'sep');
  return MONTHS.findIndex(s => s === m || s.slice(0, 3) === m) + 1;
}

function date(year: string, month: string | number, day = '') {
  return ' ' + [year, month, day].filter(Boolean).map(Number).join(':') + ' ';
}

function clock(hour: string, minute: string, pm: boolean) {
  return ' ' + (Number(hour) % 12 + (pm ? 12 : 0)) + ':' + (minute || '00').padStart(2, '0') + ' ';
}

function calendars(text: string) {
  return text
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?(?:,?\s+(\d{4}))?\b/gi,
      (whole, day, name, year) => {
        const month = monthNumber(name);
        return month ? date(year, month, day) : whole;
      })
    .replace(/\b([a-z]{3,9})\.?\s+(\d{4}|\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi,
      (whole, word, n, year) => {
        const month = monthNumber(word);
        if (!month) return whole;
        return n.length === 4 ? date(n, month) + (year ?? '') : date(year, month, n);
      })
    .replace(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g, (_, y, m, d) => date(y, m, d))
    .replace(/(?<!\d)(\d{4})[-/](0[1-9]|1[012])(?![-/\d])/g, (_, y, m) => date(y, m))
    .replace(/(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/g,
      (_, a, b, y) => Number(a) > 12 ? date(y, b, a) : date(y, a, b))
    .replace(/(?<!\d)(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号號])?/g,
      (_, y, m, d) => date(y, m, d))
    .replace(/\b(0?[1-9]|1[012])(?::([0-5]\d))?\s*([ap])\.?m\b/gi,
      (_, h, m, period) => clock(h, m, period.toLowerCase() === 'p'))
    .replace(/(凌晨|上午|早上|中午|下午|晚上)\s*(零|\d{1,2})(?:[:点點時时])(\d{1,2})?分?/g,
      (_, period, h, m) => clock(h === '零' ? '0' : h, m, /中午|下午|晚上/.test(period)))
    .replace(/(?<!\d)(\d{1,2})[点點時时](\d{1,2})分/g, (_, h, m) => h + ':' + m.padStart(2, '0'))
    // Compare short durations in minutes, not as adjacent hour/minute tokens.
    .replace(/(?<![\d.])(\d{1,5})(\.5)?\s*(?:h(?:ours?|rs?)?\b|(?:[个個]\s*)?小[时時]|時間)(?:\s*(\d{1,2})\s*(?:minutes?\b|分[钟鐘]))?/gi,
      (_, h, half, m) => ' ' + (Number(h) * 60 + (half ? 30 : 0) + Number(m || 0)) + '分钟 ');
}

// Keep decimal shifts exact even for long account balances. A single dot
// followed by three digits is not evidence of thousands grouping.
function expand(whole: string, integer: string, fraction = '', scale: string) {
  const places = POWERS[scale.length === 1 ? scale : scale.toLowerCase()];
  if (!places) return whole;
  const shifted = integer + fraction.padEnd(places, '0');
  const split = integer.length + places;
  return shifted.length > split ? shifted.slice(0, split) + '.' + shifted.slice(split) : shifted;
}

function quantities(text: string, version: boolean, groups?: Set<string>): string[] {
  let normalized = calendars(text)
    // Preserve the boundary. Replacing a hyphen with a space can turn 10-200 into 10200.
    .replace(/(\d)\s*[-–—]\s*(?=\d)/g, '$1~')
    .replace(/[−负負](?=\d)/g, '-')
    .replace(/(?<!\d)[1-9]\d{0,2}(?:,\d{3})+(?!\d)/g, s => s.replaceAll(',', ''))
    .replace(/(?<!\d)[1-9]\d{0,2}(?:\.\d{3})+(?=,\d+\b)/g, s => s.replaceAll('.', ''));
  // A translated value may change an explicit thousands comma to a
  // grouping space or period. Do not merge two ordinary neighboring values.
  if (groups) normalized = normalized.replace(/(?<!\d)[1-9]\d{0,2}([. \u00a0\u202f])\d{3}(?:\1\d{3})*(?!\d)/g, s => {
    const number = s.replace(/\D/g, '');
    // A period is ambiguous even when the other side is an integer. Require
    // matching explicit groups, so 1.234 never becomes 1234 by itself.
    return groups.has(s.replace(/\D/g, ',')) || (!s.includes('.') && groups.has(number)) ? number : s;
  });
  normalized = normalized.replace(/(\d),(?=\d)/g, '$1.')
    .replace(/(?<!\d)(\d+)(?:\.(\d+))?\s*(thousand\b|million\b|billion\b|trillion\b|[KMB]\b|千(?!分之|字节|字節|米|克|瓦)|万亿|萬億|[万亿萬億])/giu, expand);
  return (normalized.match(/[+\-]?\p{Nd}+(?:[.:]\p{Nd}+)*/gu) ?? []).map(word => {
    if (version && word.includes('.')) return word;
    const value = word.replace(/^0+(?=\d)/, '');
    if (!/^[-+]?\d+\.\d+$/.test(value)) return value;
    let end = value.length;
    while (value[end - 1] === '0') end--;
    return value.slice(0, value[end - 1] === '.' ? end - 1 : end);
  }).sort();
}

// Only consult written-out numbers when the reply has fewer numeric tokens
// and the same formatting runs. A random word cannot excuse a missing amount.
const SMALL = new Map<string, number>();
for (const words of [
  'zero one two three four five six seven eight nine ten eleven twelve',
  'zéro un deux trois quatre cinq six sept huit neuf dix onze douze',
  'cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce',
]) words.split(' ').forEach((word, i) => SMALL.set(word, i));

function spelled(text: string): string {
  return text.replace(/\p{L}+/gu, word => String(SMALL.get(word.toLowerCase()) ?? word))
    .replace(/[零一二两兩三四五六七八九十]+/g, word => {
      const s = word.replace(/[两兩]/g, '二').replace(/[零一二三四五六七八九]/g, c => String('零一二三四五六七八九'.indexOf(c)));
      const tens = /^(\d?)十(\d?)$/.exec(s);
      return tens ? (tens[1] || '1') + (tens[2] || '0') : s;
    });
}

function symbols(text: string) {
  const value = text.replace(/百分之|パーセント|\bper\s?cent\b/gi, '%')
    .replace(/千分之|\bper mille\b/gi, '‰')
    .replace(/美元|美金|\b(?:USD|dollars?|dólares)\b/gi, '$')
    .replace(/欧元|歐元|\b(?:EUR|euros?)\b/gi, '€')
    .replace(/英镑|英鎊|\bGBP\b/gi, '£')
    .replace(/日元|人民币|人民幣|円|(?<=\d)元|\b(?:CNY|JPY|yen|yuan)\b/gi, '¥');
  return value.match(/[\p{Sc}‰%]/gu)?.sort().join('') ?? '';
}

export function changedQuantities(source: string, result: string, intact = false): boolean {
  if (!/\p{Nd}/u.test(source)) return false;
  let from = digits(source), to = digits(result);
  if (from === to) return false;
  // A bare 点 can mean a count of points. Interpret it as a clock hour
  // only opposite a clock, and leave explicit clock prefixes to calendars().
  const hour = /(?<!\d)(\d{1,2})[点點時时](?![\d间間])/g;
  if (/\b\d{1,2}:00\b|\d\s*[ap]\.?m\b/i.test(from)) to = to.replace(hour, '$1:00');
  if (/\b\d{1,2}:00\b|\d\s*[ap]\.?m\b/i.test(to)) from = from.replace(hour, '$1:00');
  const units = symbols(from);
  if (units && units !== symbols(to)) return true;
  // Sorting ordinary quantities permits word-order changes, not a reversal
  // of two explicit range endpoints.
  const range = /(?<![\d.])(\d+)\s*(?:[-–—~至到]|to)\s*(\d+)(?!\d|\.\d)/i;
  const bounds = range.exec(from);
  if (bounds && bounds[1] !== bounds[2]) {
    const other = range.exec(to);
    if (other && bounds[1] === other[2] && bounds[2] === other[1]) return true;
  }
  const version = /\b(?:version|build|install|v(?=\d))|版本|安装/i.test(from + ' ' + to);
  const a = quantities(from, version);
  const expected = a.join('|');
  const b = quantities(to, version);
  if (expected === b.join('|')) return false;
  if (intact && b.length < a.length && expected === quantities(spelled(to), version).join('|')) return false;
  const groups = from.match(/(?<!\d)(?:[1-9]\d{0,2}(?:,\d{3})+|\d{4,})(?!\d)/g);
  if (groups && expected === quantities(to, version, new Set(groups)).join('|')) return false;
  // Plain spaces in the source can also be grouping marks, but only when
  // the result supplies an explicit matching group (not a bare integer).
  const explicit = to.match(/(?<!\d)[1-9]\d{0,2}(?:,\d{3})+(?!\d)/g);
  return !explicit || !/\d[ \u00a0\u202f]\d{3}/.test(from) ||
    quantities(from, version, new Set(explicit)).join('|') !== b.join('|');
}
