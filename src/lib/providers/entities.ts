const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', AMP: '&', LT: '<', GT: '>', QUOT: '"' };
const REFERENCE_RE = /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-z]{2,4}|[A-Z]{2,4}));/g;

function fromCodePoint(code: number, written: string): string {
  const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
  return valid ? String.fromCodePoint(code) : written;
}

/** Decodes character references one level deep; whatever is not a known reference stays as written. */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(REFERENCE_RE, (written, decimal?: string, hex?: string, name?: string) => {
    if (decimal) return fromCodePoint(Number(decimal), written);
    if (hex) return fromCodePoint(parseInt(hex, 16), written);
    return (name && NAMED[name]) || written;
  });
}
