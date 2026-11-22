import { useCallback, useEffect, useLayoutEffect, useState } from 'preact/hooks';
import { setUiLanguage, uiLocale } from '@/lib/i18n';
import { loadSettings, onSettingsChanged, saveSettings, type Settings, type Theme } from '@/lib/settings';
import { loadFullSettings, onFullSettingsChanged } from '@/lib/settings-full';

export function applyTheme(theme: Theme) {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

/**
 * Live settings: every window sees a change as soon as any of them saves it. withSecrets, for
 * the settings page, which shows and edits API keys and request headers.
 */
export function useSettings(withSecrets = false) {
  const [settings, setSettings] = useState<Settings | null>(null);
  // Before anything below it renders, so a change of language shows at once.
  if (settings) setUiLanguage(settings.uiLanguage);

  useEffect(() => {
    // A change that arrived while the first read was on its way is the newer.
    void (withSecrets ? loadFullSettings() : loadSettings()).then((read) => setSettings((heard) => heard ?? read));
    return withSecrets ? onFullSettingsChanged(setSettings) : onSettingsChanged(setSettings);
  }, []);

  useEffect(() => {
    if (settings) applyTheme(settings.theme);
  }, [settings?.theme]);

  // Before it paints: the layout follows the language.
  useLayoutEffect(() => {
    document.documentElement.lang = uiLocale();
  }, [settings?.uiLanguage]);

  const update = useCallback(async (patch: Partial<Settings>) => {
    setSettings(await saveSettings(patch, withSecrets));
  }, []);

  return { settings, update };
}

let showToast: (text: string, isError?: boolean) => void = () => undefined;

export function toast(text: string, isError = false) {
  showToast(text, isError);
}

export function useToastHost() {
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    showToast = (text, isError = false) => {
      setMessage({ text, isError });
      clearTimeout(timer);
      timer = window.setTimeout(() => setMessage(null), isError ? 4000 : 1600);
    };
    return () => clearTimeout(timer);
  }, []);
  return message;
}
