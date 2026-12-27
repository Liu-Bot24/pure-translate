import { h } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { TRANSLATION_TAG } from '@/content/model';
import { adaptTranslationSelectors, appearanceCss } from '@/content/styles';
import { DISPLAY_STYLE_LABELS, type DisplayStyle } from '@/lib/settings';
import { Card, Field, NumberInput, PageHead, TextArea } from '@/ui/components';
import type { PageProps } from './shared';
import { t, type Text } from '@/lib/i18n';

const SOURCE: Text = 'The quick brown fox jumps over the lazy dog.';
const TRANSLATION: Text = '敏捷的棕色狐狸跳过了那只懒狗。';

function Sample({ style, id }: { style: DisplayStyle; id?: string }) {
  return h(TRANSLATION_TAG, { id, 'data-pt-style': style }, t(TRANSLATION));
}

/** Applies the same CSS the page will get, so the preview cannot drift from the real thing. */
function usePreviewCss(css: string) {
  const ref = useRef<HTMLStyleElement | null>(null);
  useEffect(() => {
    ref.current ??= document.head.appendChild(document.createElement('style'));
    ref.current.textContent = css;
    adaptTranslationSelectors(ref.current);
    return () => {
      ref.current?.remove();
      ref.current = null;
    };
  }, [css]);
}

export function AppearancePage({ settings, update }: PageProps) {
  usePreviewCss(appearanceCss(settings.translationColor, settings.fontScale, settings.customCss));
  return (
    <>
      <PageHead title={t('译文样式')} desc={t('译文在页面上的样子。网站规则可以为某个网站单独选样式。')} />

      <Card title={t('样式')}>
        <div class="style-grid" style={{ '--sample-scale': settings.fontScale / 100 }}>
          {(Object.keys(DISPLAY_STYLE_LABELS) as DisplayStyle[]).map((style) => (
            <button
              type="button"
              key={style}
              data-style={style}
              class={`style-tile${style === settings.displayStyle ? ' on' : ''}`}
              onClick={() => void update({ displayStyle: style })}
            >
              <div class="tile-name">{t(DISPLAY_STYLE_LABELS[style])}</div>
              <Sample style={style} />
            </button>
          ))}
        </div>
      </Card>

      <Card title={t('细节')}>
        <Field label={t('译文颜色')} hint={t('留空时使用页面文字的颜色。')}>
          <div class="row">
            <input
              id="translationColor"
              type="color"
              aria-label={t('译文颜色')}
              value={settings.translationColor || '#2563eb'}
              onChange={(event) => void update({ translationColor: event.currentTarget.value })}
            />
            <button type="button" class="btn sm" disabled={!settings.translationColor} onClick={() => void update({ translationColor: '' })}>
              {t('使用页面颜色')}
            </button>
          </div>
        </Field>
        <Field label={t('译文大小')} hint={t('相对原文的百分比。')}>
          <NumberInput label={t('译文大小')} value={settings.fontScale} min={60} max={160} step={5} onCommit={(value) => void update({ fontScale: value ?? 100 })} />
        </Field>
        <Field label={t('预览')} block>
          <div class="preview">
            <div>{t(SOURCE)}</div>
            <Sample id="preview" style={settings.displayStyle} />
          </div>
        </Field>
      </Card>

      <Card title={t('自定义 CSS')} desc={t('双语译文用 pt-translation，原位译文整段用 [data-pt-render]。后者直接作用于网页元素，建议只改颜色和文字装饰。')}>
        <TextArea id="customCss" label={t('自定义 CSS')} mono rows={5} value={settings.customCss} placeholder={t('作用于所有网站译文的样式规则')} onCommit={(customCss) => void update({ customCss })} />
      </Card>
    </>
  );
}
