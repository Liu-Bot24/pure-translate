import { useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import type { TestResponse } from '@/lib/messages';
import type { Settings } from '@/lib/settings';
import { t } from '@/lib/i18n';

export interface PageProps {
  settings: Settings;
  update: (patch: Partial<Settings>) => Promise<void>;
}

/** Sends a sample through an engine and reports who answered, how fast and with what. */
export function useEngineTest(engine: string, label = t('测试')) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setResult(null);
    const response = (await browser.runtime.sendMessage({ type: 'testEngine', ref: engine })) as TestResponse;
    setBusy(false);
    setResult(
      response.ok
        ? { ok: true, text: t('{s} 秒 · {who}：{text}', { s: (response.ms / 1000).toFixed(1), who: response.servedBy, text: response.text }) }
        : { ok: false, text: response.error },
    );
  };
  return {
    button: (
      <button type="button" class="btn sm" disabled={busy || !engine} onClick={() => void run()}>
        {busy ? t('测试中…') : label}
      </button>
    ),
    result: result && <div class={`result ${result.ok ? 'ok' : 'error'}`}>{result.text}</div>,
  };
}

/** The name to store: one only shown translated stays stored as it was. */
export function renamed(typed: string, shownAs: string, stored: string): string {
  const name = typed.trim();
  return !name || name === shownAs ? stored : name;
}

export function EngineTest({ engine, label }: { engine: string; label?: string }) {
  const { button, result } = useEngineTest(engine, label);
  return (
    <div class="stack" style={{ gap: '4px', minWidth: 0 }}>
      <div>{button}</div>
      {result}
    </div>
  );
}
