/**
 * A key combination the user can choose, stored as `Alt+Backquote`: the modifiers in a fixed
 * order, then the key by where it sits, whatever character the keyboard layout puts on it.
 */

/** Alt + ` on Windows and Linux; the same keys are Option + ` on a Mac. */
export const DEFAULT_INPUT_SHORTCUT = 'Alt+Backquote';

const MODIFIERS = [
  { name: 'Ctrl', held: 'ctrlKey', pc: 'Ctrl', mac: '⌃' },
  { name: 'Alt', held: 'altKey', pc: 'Alt', mac: '⌥' },
  { name: 'Shift', held: 'shiftKey', pc: 'Shift', mac: '⇧' },
  { name: 'Meta', held: 'metaKey', pc: 'Win', mac: '⌘' },
] as const;

const SYMBOL_KEYS: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  IntlBackslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

const FUNCTION_KEY = /^F([1-9]|1[0-2])$/;
/** Select all, copy, cut, paste, undo, redo, bold, italic and underline. */
const EDITING_LETTER = /^[ABCIUVXYZ]$/i;
/** With Control alone, a Mac moves the caret and deletes in every text field. */
const MAC_EDITING_LETTER = /^[ABDEFHKNOPT]$/i;

export type ShortcutProblem = 'key' | 'modifier' | 'editing';

type KeyPress = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'getModifierState'>;

/** The combination being pressed. AltGr types characters, so it is never one. */
export function pressedShortcut(event: KeyPress): string {
  if (event.ctrlKey && event.altKey && event.getModifierState('AltGraph')) return '';
  return [...MODIFIERS.filter((modifier) => event[modifier.held]).map((modifier) => modifier.name), event.code].join('+');
}

/**
 * Why a combination cannot be used, or null when it can. `typed` is the character the layout
 * gives the key: on a French keyboard undo is not where Z is on an American one.
 */
export function shortcutProblem(shortcut: string, typed = '', mac = false): ShortcutProblem | null {
  const held = shortcut.split('+');
  const code = held.pop()!;
  // Each modifier once and in the fixed order, or no key press would ever equal it.
  const ordered = MODIFIERS.filter((modifier) => held.includes(modifier.name)).map((modifier) => modifier.name);
  if (ordered.join('+') !== held.join('+')) return 'key';

  const functionKey = FUNCTION_KEY.test(code);
  const letter = /^Key[A-Z]$/.test(code);
  if (!functionKey && !letter && !/^Digit\d$/.test(code) && !Object.hasOwn(SYMBOL_KEYS, code)) return 'key';

  const alt = held.includes('Alt');
  const command = held.includes('Ctrl') || held.includes('Meta');
  // With nothing held, or only Shift, the key types.
  if (!functionKey && !alt && !command) return 'modifier';
  const edits = (letters: RegExp) => (letter && letters.test(code.slice(3))) || letters.test(typed);
  if (command && !alt && edits(EDITING_LETTER)) return 'editing';
  if (mac && !alt && held.includes('Ctrl') && !held.includes('Meta') && edits(MAC_EDITING_LETTER)) return 'editing';
  return null;
}

export function isShortcut(value: unknown): value is string {
  return typeof value === 'string' && shortcutProblem(value) === null;
}

/** As the browser writes its own shortcuts: Alt+` on a PC, ⌥` on a Mac. */
export function shortcutLabel(shortcut: string, mac: boolean): string {
  const held = shortcut.split('+');
  const code = held.pop()!;
  const keys: string[] = MODIFIERS.filter((modifier) => held.includes(modifier.name)).map((modifier) => (mac ? modifier.mac : modifier.pc));
  keys.push(SYMBOL_KEYS[code] ?? code.replace(/^(Key|Digit)/, ''));
  return keys.join(mac ? '' : '+');
}
