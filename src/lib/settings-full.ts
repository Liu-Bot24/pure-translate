import { browser } from 'wxt/browser';
import { INSTALL_ENGINE_KEY, noteSettingsChange, SECRETS_STAMP_KEY, SETTINGS_STORAGE_KEY, type Settings } from './settings';

/**
 * The settings with credentials, for the extension's own pages. Kept out of settings.ts, which
 * the script in every web page loads: there the database would be the web page's own.
 */
export async function loadFullSettings(): Promise<Settings> {
  const settings: Settings | undefined = await browser.runtime.sendMessage({ type: 'getFullSettings' });
  if (!settings) throw new Error('Settings unavailable');
  return settings;
}

/** Calls back with the settings and credentials whenever either changes. */
export function onFullSettingsChanged(callback: (settings: Settings) => void): () => void {
  const listener = (changes: Record<string, unknown>, area: string) => {
    if (area !== 'local' || !(SETTINGS_STORAGE_KEY in changes || SECRETS_STAMP_KEY in changes || INSTALL_ENGINE_KEY in changes)) return;
    noteSettingsChange();
    void loadFullSettings().then(callback);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}
