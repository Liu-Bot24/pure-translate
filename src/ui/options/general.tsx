import { DISPLAY_MODE_LABELS, isLlmProvider, RANGE_LABELS, type DisplayMode, type TranslateRange } from '@/lib/settings';
import { Card, EngineSelect, Field, LanguageSelect, PageHead, Segmented } from '@/ui/components';
import { EngineTest, type PageProps } from './shared';
import { labelOptions, options, t, type Text, type UiLanguage, uiLanguage } from '@/lib/i18n';

/** Each language under its own name, for whoever cannot read the other. */
const OWN_NAMES: readonly (readonly [UiLanguage, string])[] = [['zh', '简体中文'], ['en', 'English']];
const UI_LANGUAGES: readonly (readonly [UiLanguage, Text])[] = [['auto', '跟随浏览器']];

export function GeneralPage({ settings, update }: PageProps) {
  const hasModels = settings.providers.some(isLlmProvider);
  return (
    <>
      <PageHead title={t('常用设置')} desc={t('设置修改后自动保存，大多数改动立即生效。')} />

      {!hasModels && (
        <div class="notice">
          <span class="grow">{t('已内置免费翻译。想要更好的译文、翻译风格和智能上下文，可以接入大模型。')}</span>
          <a href="#providers">{t('添加模型')}</a>
        </div>
      )}

      <Card>
        <Field label={uiLanguage() === 'zh' ? '语言 / Language' : 'Language / 语言'}>
          <div id="uiLanguage">
            <Segmented<UiLanguage>
              value={settings.uiLanguage}
              options={[...options(UI_LANGUAGES), ...OWN_NAMES]}
              onChange={(next) => void update({ uiLanguage: next })}
            />
          </div>
        </Field>
      </Card>

      <Card title={t('翻译')}>
        <Field label={t('目标语言')}>
          <LanguageSelect id="targetLang" value={settings.targetLang} onChange={(targetLang) => void update({ targetLang })} />
        </Field>
        <Field label={t('显示方式')} hint={t('与弹窗、悬浮球和快捷键同步，切换时不会开始翻译。')}>
          <Segmented<DisplayMode>
            value={settings.displayMode}
            options={labelOptions(DISPLAY_MODE_LABELS)}
            onChange={(displayMode) => void update({ displayMode })}
          />
        </Field>
        <Field label={t('翻译范围')} hint={t('智能识别会跳过正文外的页眉、导航栏和页脚。')}>
          <Segmented<TranslateRange>
            value={settings.range}
            options={labelOptions(RANGE_LABELS)}
            onChange={(range) => void update({ range })}
          />
        </Field>
      </Card>

      <Card title={t('各功能使用的翻译服务')} desc={t('每个功能可以单独选择，网页翻译还能在网站规则里按网站指定。')}>
        <Field label={t('网页翻译')}>
          <div class="stack grow">
            <EngineSelect id="pageEngine" settings={settings} value={settings.pageEngine} onChange={(pageEngine) => void update({ pageEngine })} />
            <EngineTest engine={settings.pageEngine} />
          </div>
        </Field>
        <Field label={t('划词浮窗')} hint={t('只用于浮窗。原位翻译选中段落时沿用网页翻译。')}>
          <EngineSelect id="selectionEngine" settings={settings} value={settings.selectionEngine} emptyLabel={t('与网页翻译相同')} onChange={(selectionEngine) => void update({ selectionEngine })} />
        </Field>
        <Field label={t('输入框翻译')}>
          <EngineSelect id="inputEngine" settings={settings} value={settings.inputEngine} emptyLabel={t('与网页翻译相同')} onChange={(inputEngine) => void update({ inputEngine })} />
        </Field>
        <Field label={t('图片翻译')} hint={t('选好能识别图片的模型后，右键图片会出现“翻译图片”。')}>
          <EngineSelect id="imageEngine" settings={settings} value={settings.imageEngine} emptyLabel={t('关闭')} imageOnly onChange={(imageEngine) => void update({ imageEngine })} />
        </Field>
      </Card>
    </>
  );
}
