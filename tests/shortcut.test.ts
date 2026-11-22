import { describe, expect, it } from 'vitest';
import { DEFAULT_INPUT_SHORTCUT, pressedShortcut, shortcutLabel, shortcutProblem } from '../src/lib/shortcut';

const press = (code: string, held: string[] = []) => ({
  code,
  ctrlKey: held.includes('ctrl'),
  altKey: held.includes('alt'),
  shiftKey: held.includes('shift'),
  metaKey: held.includes('meta'),
  getModifierState: (key: string) => key === 'AltGraph' && held.includes('altgr'),
});

describe('a shortcut the user chooses', () => {
  it('is read by the key position, with exactly the modifiers held', () => {
    expect(pressedShortcut(press('Backquote', ['alt']))).toBe(DEFAULT_INPUT_SHORTCUT);
    expect(pressedShortcut(press('Backquote', ['alt', 'shift']))).toBe('Alt+Shift+Backquote');
    expect(pressedShortcut(press('KeyE', ['meta', 'ctrl']))).toBe('Ctrl+Meta+KeyE');
  });

  it('is never AltGr, which types characters', () => {
    expect(pressedShortcut(press('KeyQ', ['ctrl', 'alt', 'altgr']))).toBe('');
    expect(pressedShortcut(press('KeyQ', ['ctrl', 'alt']))).toBe('Ctrl+Alt+KeyQ');
  });

  it('may be a key with Ctrl, Alt or Command, or a function key alone', () => {
    for (const shortcut of [DEFAULT_INPUT_SHORTCUT, 'Alt+Digit1', 'Ctrl+Backquote', 'Meta+KeyE', 'Ctrl+Alt+KeyZ', 'F9', 'Shift+F12']) {
      expect(shortcutProblem(shortcut), shortcut).toBeNull();
    }
  });

  it('is not a key that types', () => {
    for (const shortcut of ['KeyA', 'Shift+Backquote', 'Digit3']) expect(shortcutProblem(shortcut), shortcut).toBe('modifier');
  });

  it('is not a key for editing text, wherever the layout puts it', () => {
    for (const shortcut of ['Ctrl+KeyC', 'Meta+KeyV', 'Ctrl+Shift+KeyZ', 'Ctrl+KeyB', 'Meta+KeyI', 'Ctrl+KeyU']) expect(shortcutProblem(shortcut), shortcut).toBe('editing');
    expect(shortcutProblem('Ctrl+KeyW', 'z')).toBe('editing');
    expect(shortcutProblem('Ctrl+KeyQ', 'a')).toBe('editing');
  });

  it('is not what edits text on a Mac, and only there', () => {
    for (const shortcut of ['Ctrl+KeyK', 'Ctrl+KeyD', 'Ctrl+Shift+KeyE']) {
      expect(shortcutProblem(shortcut, '', true), shortcut).toBe('editing');
      expect(shortcutProblem(shortcut), shortcut).toBeNull();
    }
    expect(shortcutProblem(DEFAULT_INPUT_SHORTCUT, 'Dead', true)).toBeNull();
  });

  it('is nothing else', () => {
    for (const shortcut of ['', 'Alt+Space', 'Ctrl+Enter', 'F13', 'Shift+Alt+KeyE', 'Alt+Alt+KeyE', 'Hyper+KeyE', 'Alt+constructor']) {
      expect(shortcutProblem(shortcut), shortcut).toBe('key');
    }
  });

  it('reads the way the browser writes its own', () => {
    expect(shortcutLabel(DEFAULT_INPUT_SHORTCUT, false)).toBe('Alt+`');
    expect(shortcutLabel(DEFAULT_INPUT_SHORTCUT, true)).toBe('⌥`');
    expect(shortcutLabel('Ctrl+Shift+Digit1', false)).toBe('Ctrl+Shift+1');
    expect(shortcutLabel('Shift+Meta+KeyE', true)).toBe('⇧⌘E');
  });
});
