import { useState } from 'preact/hooks';
import { LANGUAGES } from '@/lib/languages';
import { allPrompts, promptName } from '@/lib/prompts';
import { isValidSelector } from '@/lib/selectors';
import { engineChoices } from '@/lib/router';
import {
  DISPLAY_MODE_LABELS,
  DISPLAY_STYLE_LABELS,
  newId,
  normalizeHost,
  RANGE_LABELS,
  type DisplayMode,
  type DisplayStyle,
  type SiteAction,
  type SiteOverrides,
  type SiteRule,
  type TranslateRange,
} from '@/lib/settings';
import { Card, Field, Icon, LanguageChips, PageHead, Segmented, Select, Switch, TextArea, TextInput } from '@/ui/components';
import type { PageProps } from './shared';
import { labelOptions, options, t } from '@/lib/i18n';

const ACTIONS = [['inherit', '跟随全局设置'], ['always', '总是翻译'], ['never', '从不翻译']] as const;
const inherit = () => ['', t('跟随全局设置')] as const;

function createRule(index: number): SiteRule {
  return { id: newId('rule'), name: t('规则 {n}', { n: index }), enabled: true, matches: [], action: 'inherit', overrides: {}, include: '', exclude: '', css: '', hideFloating: false, noCache: false };
}

/** One-value-per-line lists settle when the field is left, so typing is never fought. */
function SiteList({ id, value, placeholder, onChange }: { id: string; value: string[]; placeholder: string; onChange: (sites: string[]) => void }) {
  return (
    <TextArea
      label={id}
      mono
      rows={4}
      value={value.join('\n')}
      placeholder={placeholder}
      onCommit={(text) => onChange([...new Set(text.split(/\s+/).map(normalizeHost).filter(Boolean))])}
    />
  );
}

function RuleEditor({ rule, settings, onChange, onDelete }: PageProps & { rule: SiteRule; onChange: (patch: Partial<SiteRule>) => void; onDelete: () => void }) {
  const [open, setOpen] = useState(rule.matches.length === 0);
  const override = (patch: SiteOverrides) => onChange({ overrides: { ...rule.overrides, ...patch } });
  return (
    <section class="card" data-rule={rule.id}>
      <div class="model-main">
        <Switch label={t('启用 {name}', { name: rule.name })} checked={rule.enabled} onChange={(enabled) => onChange({ enabled })} />
        <button type="button" class="btn ghost grow" style={{ justifyContent: 'flex-start', minWidth: 0 }} aria-expanded={open} onClick={() => setOpen(!open)}>
          <strong class="truncate">{rule.name}</strong>
          <span class="muted small truncate">{rule.matches.join(t('、')) || t('尚未填写网址')}</span>
        </button>
        <button type="button" class="btn ghost icon sm" aria-label={t('删除 {name}', { name: rule.name })} onClick={onDelete}>
          <Icon name="trash" />
        </button>
      </div>
      {open && (
        <div class="card-body">
          <Field label={t('名称')} block>
            <TextInput value={rule.name} onCommit={(name) => onChange({ name: name.trim() || rule.name })} />
          </Field>
          <Field label={t('适用网址')} hint={t('每行一个域名（含子域名）、域名加路径或完整网址，可用 * 通配。')} block>
            <TextArea
              label={t('适用网址')}
              mono
              rows={2}
              value={rule.matches.join('\n')}
              placeholder={t('每行一个域名、域名加路径或网址')}
              onCommit={(text) => onChange({ matches: text.split('\n').map((line) => line.trim()).filter(Boolean) })}
            />
          </Field>
          <Field label={t('打开时')}>
            <Segmented<SiteAction> value={rule.action} options={options(ACTIONS)} onChange={(action) => onChange({ action })} />
          </Field>
          <Field label={t('翻译服务')}>
            <Select
              value={rule.overrides.pageEngine ?? ''}
              options={[inherit(), ...engineChoices(settings).map(({ ref, label }) => [ref, label] as const)]}
              onChange={(pageEngine) => override({ pageEngine })}
            />
          </Field>
          <Field label={t('目标语言')}>
            <Select
              value={rule.overrides.targetLang ?? ''}
              options={[inherit(), ...LANGUAGES.map((lang) => [lang.code, lang.label] as const)]}
              onChange={(targetLang) => override({ targetLang })}
            />
          </Field>
          <Field label={t('翻译风格')}>
            <Select
              value={rule.overrides.promptId ?? ''}
              options={[inherit(), ...allPrompts(settings).map((prompt) => [prompt.id, promptName(prompt)] as const)]}
              onChange={(promptId) => override({ promptId })}
            />
          </Field>
          <Field label={t('显示方式')}>
            <Select<DisplayMode | ''>
              value={rule.overrides.displayMode ?? ''}
              options={[inherit(), ...labelOptions(DISPLAY_MODE_LABELS)]}
              onChange={(displayMode) => override({ displayMode: displayMode || undefined })}
            />
          </Field>
          <Field label={t('译文样式')}>
            <Select<DisplayStyle | ''>
              value={rule.overrides.displayStyle ?? ''}
              options={[inherit(), ...labelOptions(DISPLAY_STYLE_LABELS)]}
              onChange={(displayStyle) => override({ displayStyle: displayStyle || undefined })}
            />
          </Field>
          <Field label={t('翻译范围')}>
            <Select<TranslateRange | ''>
              value={rule.overrides.range ?? ''}
              options={[inherit(), ...labelOptions(RANGE_LABELS)]}
              onChange={(range) => override({ range: range || undefined })}
            />
          </Field>
          <Field label={t('智能上下文')}>
            <Select
              value={rule.overrides.smartContext === undefined ? '' : rule.overrides.smartContext ? 'on' : 'off'}
              options={[inherit(), ['on', t('开启')], ['off', t('关闭')]]}
              onChange={(value) => override({ smartContext: value ? value === 'on' : undefined })}
            />
          </Field>
          <Field label={t('不缓存到本机')} hint={t('新译文和页面摘要只短暂留在内存里。若连页面也不读，请同时关闭本规则的智能上下文。')}>
            <Switch label={t('不缓存到本机')} checked={!!rule.noCache} onChange={(noCache) => onChange({ noCache })} />
          </Field>
          <Field label={t('隐藏悬浮球')}>
            <Switch label={t('隐藏悬浮球')} checked={rule.hideFloating} onChange={(hideFloating) => onChange({ hideFloating })} />
          </Field>
          <Field label={t('只翻译这些区域')} hint={t('CSS 选择器，留空时按翻译范围和内置规则处理。')} block>
            <TextInput value={rule.include} invalid={!isValidSelector(rule.include)} placeholder={t('CSS 选择器，多个用逗号分隔')} onCommit={(include) => onChange({ include: include.trim() })} />
          </Field>
          <Field label={t('不翻译这些区域')} hint={t('CSS 选择器，与内置规则一起生效。')} block>
            <TextInput value={rule.exclude} invalid={!isValidSelector(rule.exclude)} placeholder={t('CSS 选择器，多个用逗号分隔')} onCommit={(exclude) => onChange({ exclude: exclude.trim() })} />
          </Field>
          {(!isValidSelector(rule.include) || !isValidSelector(rule.exclude)) && (
            <p class="small" role="alert">{t('区域选择器无效。请修正或清空，否则本网站会暂停文字翻译。')}</p>
          )}
          <Field label={t('此网站的 CSS')} block>
            <TextArea label={t('此网站的 CSS')} mono rows={2} value={rule.css} placeholder={t('只在此网站生效的样式规则')} onCommit={(css) => onChange({ css })} />
          </Field>
        </div>
      )}
    </section>
  );
}

export function RulesPage({ settings, update }: PageProps) {
  const change = (id: string, patch: Partial<SiteRule>) => {
    void update({ rules: settings.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)) });
  };
  return (
    <>
      <PageHead title={t('网站与规则')} desc={t('决定哪些页面自动翻译，并为不同网站设置翻译服务、风格和显示方式。')} />

      <Card title={t('自动翻译')}>
        <Field label={t('总是翻译的网站')} hint={t('每行一个域名，含子域名；开头加 = 表示不含子域名。')} block>
          <SiteList id="alwaysSites" value={settings.alwaysSites} placeholder={t('每行一个域名')} onChange={(alwaysSites) => void update({ alwaysSites })} />
        </Field>
        <Field label={t('从不翻译的网站')} hint={t('优先级：带 = 的域名 > 网站规则 > 从不 > 总是 > 按语言。不影响手动翻译。')} block>
          <SiteList id="neverSites" value={settings.neverSites} placeholder={t('每行一个域名')} onChange={(neverSites) => void update({ neverSites })} />
        </Field>
        <Field label={t('页面是这些语言时自动翻译')} block>
          <LanguageChips value={settings.autoLangs} onChange={(autoLangs) => void update({ autoLangs })} />
        </Field>
        <Field label={t('不翻译这些语言的段落')} hint={t('这些语言的段落会保持原样。')} block>
          <LanguageChips value={settings.skipLangs} onChange={(skipLangs) => void update({ skipLangs })} />
        </Field>
      </Card>

      <div class="row">
        <h2 class="grow" style={{ fontSize: '15px' }}>{t('网站规则')}</h2>
        <button type="button" id="addRule" class="btn sm" onClick={() => void update({ rules: [...settings.rules, createRule(settings.rules.length + 1)] })}>
          <Icon name="plus" />
          {t('新建规则')}
        </button>
      </div>
      <p class="muted small" style={{ marginTop: '-8px' }}>{t('从上到下，第一条匹配的规则生效，规则里没设置的项跟随全局设置。')}</p>
      {settings.rules.map((rule) => (
        <RuleEditor
          key={rule.id}
          rule={rule}
          settings={settings}
          update={update}
          onChange={(patch) => change(rule.id, patch)}
          onDelete={() => void update({ rules: settings.rules.filter((item) => item.id !== rule.id) })}
        />
      ))}
      {settings.rules.length === 0 && <div class="card empty">{t('还没有规则。新建一条，为指定网站单独设置服务、风格和显示方式。')}</div>}
    </>
  );
}
