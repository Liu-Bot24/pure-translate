import { useEffect, useRef, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import type { CacheStatsResponse, TranslateResponse } from '@/lib/messages';
import { replaceSettings, type Theme } from '@/lib/settings';
import { Card, Field, NumberInput, PageHead, Segmented, Switch } from '@/ui/components';
import { toast } from '@/ui/hooks';
import type { PageProps } from './shared';
import { options, t, uiLocale } from '@/lib/i18n';

const THEMES = [['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']] as const;

export function AdvancedPage({ settings, update }: PageProps) {
  const [stats, setStats] = useState<CacheStatsResponse | null>(null);
  const [includeKeys, setIncludeKeys] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const refreshStats = async () => {
    setStats((await browser.runtime.sendMessage({ type: 'cacheStats' })) as CacheStatsResponse);
  };
  useEffect(() => {
    void refreshStats();
  }, []);

  const clearCache = async () => {
    const response = (await browser.runtime.sendMessage({ type: 'clearCache' })) as TranslateResponse;
    if (response.ok) toast(t('已清除'));
    else toast(response.error, true);
    await refreshStats();
  };

  const exportBackup = async () => {
    const backup = await browser.runtime.sendMessage({ type: 'takeBackup', includeKeys }).catch(() => undefined);
    if (!backup) return toast(t('未知错误'), true);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `pure-translate-settings-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const importBackup = async (input: HTMLInputElement) => {
    const selected = input.files?.[0];
    input.value = '';
    if (!selected) return;
    try {
      const parsed: unknown = JSON.parse(await selected.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      if (Object.keys(parsed).length === 0) throw new Error('empty'); // nothing at all is how a reset is asked for
      if (!confirm(t('导入会替换全部设置。备份不含 API Key 和请求头时，会保留本机已存的。继续吗？'))) return;
      await replaceSettings(parsed);
      toast(t('已导入'));
    } catch {
      toast(t('这不是有效的设置备份文件'), true);
    }
  };

  const reset = async () => {
    if (!confirm(t('恢复默认设置？所有设置都会还原，自己添加的提供商、API Key、规则和风格会被删除。'))) return;
    await replaceSettings({}); // nothing chosen: each setting goes by its default, the target language by the browser
    toast(t('已恢复默认设置'));
  };

  return (
    <>
      <PageHead title={t('高级与备份')} />

      <Card title={t('外观')}>
        <Field label={t('设置页和弹窗的主题')}>
          <Segmented<Theme> value={settings.theme} options={options(THEMES)} onChange={(theme) => void update({ theme })} />
        </Field>
      </Card>

      <Card title={t('翻译行为')}>
        <Field label={t('翻译浏览器标签页标题')} hint={t('翻译页面时一并翻译标签页标题，下次翻译时生效。')}>
          <Switch label={t('翻译标题')} checked={settings.translateTitle} onChange={(translateTitle) => void update({ translateTitle })} />
        </Field>
        <Field label={t('跳过短文本')} hint={t('少于这个字符数的段落不翻译，0 为都翻译。')}>
          <NumberInput label={t('跳过短文本')} value={settings.minChars} min={0} max={200} onCommit={(value) => void update({ minChars: value ?? 0 })} />
        </Field>
        <Field label={t('提前翻译距离（像素）')} hint={t('数值越大，滚动时等待越少、用量越多。重新翻译后生效。')}>
          <NumberInput label={t('提前翻译距离（像素）')} value={settings.preloadPx} min={0} max={5000} step={100} onCommit={(value) => void update({ preloadPx: value ?? 600 })} />
        </Field>
      </Card>

      <Card title={t('翻译缓存')} desc={t('译文和页面摘要保存在本机，再次遇到时直接复用，不会按时间过期。')}>
        <Field label={stats ? t('{translations} 条译文，{contexts} 条页面读取记录', { translations: stats.translations.toLocaleString(uiLocale()), contexts: stats.contexts.toLocaleString(uiLocale()) }) : t('读取中…')} hint={t('译文超过约 5 万条时删到 4.5 万条，读取记录最多留 2,000 条，都从最早存入的删起。')}>
          <button type="button" id="clearCache" class="btn" onClick={() => void clearCache()}>{t('清除缓存')}</button>
        </Field>
      </Card>

      <Card title={t('备份与恢复')}>
        <Field label={t('导出设置')} hint={t('导出的文件是明文。默认不含 API Key 和自定义请求头。')}>
          <div class="row">
            <label class="row small muted">
              <input id="includeKeys" type="checkbox" checked={includeKeys} onChange={(event) => setIncludeKeys(event.currentTarget.checked)} />
              {t('包含 API Key 和请求头')}
            </label>
            <button type="button" id="exportSettings" class="btn" onClick={exportBackup}>{t('导出')}</button>
          </div>
        </Field>
        <Field label={t('导入设置')} hint={t('替换全部设置；备份不含 API Key 时，保留本机已存的。')}>
          <button type="button" class="btn" onClick={() => file.current?.click()}>{t('选择文件')}</button>
          <input ref={file} id="importFile" type="file" accept="application/json,.json" hidden onChange={(event) => void importBackup(event.currentTarget)} />
        </Field>
        <Field label={t('恢复默认设置')}>
          <button type="button" id="resetSettings" class="btn danger" onClick={() => void reset()}>{t('恢复默认')}</button>
        </Field>
      </Card>
    </>
  );
}
