import { useEffect, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { shortcutLabel } from '@/lib/shortcut';
import { t } from '@/lib/i18n';

export const IS_MAC = /Mac/i.test(navigator.userAgent);
export const UNDO_KEY = IS_MAC ? '⌘Z' : 'Ctrl+Z';

export const keyLabel = (shortcut: string) => shortcutLabel(shortcut, IS_MAC);

/** The shortcuts the browser keeps, read again on coming back from the browser's page for changing them. */
export function useBrowserShortcuts(): Record<string, string> {
  const [shortcuts, setShortcuts] = useState<Record<string, string>>({});
  useEffect(() => {
    const read = () =>
      void browser.commands
        .getAll()
        .then((commands) => setShortcuts(Object.fromEntries(commands.map((command) => [command.name ?? '', command.shortcut ?? '']))));
    read();
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, []);
  return shortcuts;
}

export function Key({ keys, none = t('未设置') }: { keys: string | undefined; none?: string }) {
  return keys ? <kbd class="key">{keys}</kbd> : <span class="key none">{none}</span>;
}
