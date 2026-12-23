import { Card, EngineSelect, Field, NumberInput, PageHead, Switch } from '@/ui/components';
import type { PageProps } from './shared';
import { t } from '@/lib/i18n';

export function ContextPage({ settings, update }: PageProps) {
  const options = settings.smartContext;
  const change = (patch: Partial<typeof options>) => void update({ smartContext: { ...options, ...patch } });
  return (
    <>
      <PageHead title={t('智能上下文')} desc={t('翻译前先让模型了解页面主题和关键术语，帮助统一用词。内置哔哩哔哩、Google 和微软翻译不使用智能上下文。')} />

      <Card title={t('读取页面')}>
        <Field label={t('启用智能上下文')} hint={t('待译文字累计约 1,000 字符时才先读一次，多一次调用；读取失败不影响翻译。')}>
          <Switch label={t('启用智能上下文')} checked={options.enabled} onChange={(enabled) => change({ enabled })} />
        </Field>
        <Field label={t('读取页面的模型')} hint={t('只列出支持预读的模型和模型池。')}>
          <EngineSelect promptOnly id="contextEngine" settings={settings} value={options.engine} emptyLabel={t('与网页翻译相同')} onChange={(engine) => change({ engine })} />
        </Field>
        <Field label={t('读取长度')} hint={t('从正文开头读取的字符数，越长越准，也越费 Token。')}>
          <NumberInput label={t('读取长度')} value={options.maxChars} min={500} max={50000} step={500} onCommit={(value) => change({ maxChars: value ?? 4000 })} />
        </Field>
      </Card>

      <Card title={t('前文参考')}>
        <Field label={t('参考前面的段落数')} hint={t('每批翻译时带上前面的段落作参考，让代词和指代更准确。设为 0 关闭。')}>
          <NumberInput label={t('参考前面的段落数')} value={options.neighbours} min={0} max={8} onCommit={(value) => change({ neighbours: value ?? 0 })} />
        </Field>
      </Card>

      <Card title={t('模型会了解什么')}>
        <ul class="muted" style={{ margin: 0, paddingLeft: '18px' }}>
          <li>{t('页面的主题领域和两三句话的摘要')}</li>
          <li>{t('页面里的关键术语及其推荐译法')}</li>
          <li>{t('当前段落前面的内容')}</li>
        </ul>
        <p class="muted small" style={{ marginTop: '8px' }}>
          {t('开启后，划词浮窗可参考选中文字所在的段落。关闭后不附带前文或选区周边文字。标签页标题仅在启用标题翻译时单独发送。')}
        </p>
      </Card>
    </>
  );
}
