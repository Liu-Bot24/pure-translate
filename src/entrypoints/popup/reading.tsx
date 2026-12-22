import { useEffect, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { t } from '@/lib/i18n';
import type { ReadingEntry } from '@/lib/messages';

type Entry = ReadingEntry & { frameId: number; documentId?: string };

/** Only the popup asks for the text, only when opened. Never send it through page DOM or storage. */
async function read(tabId: number): Promise<Entry[]> {
  const results = await browser.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => window.__pureTranslateContext?.readingEntries?.() ?? [],
  });
  return results.flatMap(({ frameId, documentId, result }) =>
    (result ?? []).map(entry => ({ ...entry, frameId, documentId })));
}

export function Reading({ tabId, close }: { tabId: number; close: () => void }) {
  const [entries, setEntries] = useState<Entry[]>();
  const [stale, setStale] = useState(false);
  useEffect(() => {
    void read(tabId).then(setEntries, () => setEntries([]));
  }, [tabId]);

  const locate = async ({ id, documentId, frameId }: Entry) => {
    const results = await browser.scripting.executeScript({
      target: documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [frameId] },
      func: (key: number) => window.__pureTranslateContext?.locateReading?.(key) ?? false,
      args: [id],
    }).catch(() => []);
    if (results.some(r => r.result)) window.close();
    else setStale(true);
  };

  return (
    <div class="pop">
      <header class="pop-head">
        <button id="close-reader" class="btn sm" type="button" onClick={close}>← {t('返回翻译设置')}</button>
      </header>
      <div class="pop-body reading">
        <div class="pop-note">{t('这些段落保留了网页原文，以免影响排版或操作。')}</div>
        {(stale || !entries?.length && entries !== undefined) &&
          <div role="status" class="pop-note">{t('页面内容已变化，请重新查看。')}</div>}
        {entries?.map(entry => (
          <article class="pop-group reading-item" key={entry.frameId + '-' + entry.id}>
            <div class="reading-source" dir="auto">{entry.source}</div>
            <div class="reading-text" dir="auto" lang={entry.lang}>{entry.translation}</div>
            <div class="pop-progress">
              <span class="grow">{entry.reason === 'layout' ? t('空间不足') : t('保留原有结构')}</span>
              <button class="btn sm" type="button" onClick={() => void locate(entry)}>{t('定位原文')}</button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
