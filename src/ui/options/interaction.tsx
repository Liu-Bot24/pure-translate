import {
  PARAGRAPH_HOLD_RANGE,
  PARAGRAPH_KEY_LABELS,
  SELECTION_HOLD_RANGE,
  SELECTION_MODE_LABELS,
  type ContextMenuSettings,
  type FloatingSide,
  type ParagraphKey,
  type SelectionMode,
} from '@/lib/settings';
import { Card, Field, LanguageSelect, NumberInput, PageHead, Segmented, Select, Switch } from '@/ui/components';
import type { PageProps } from './shared';
import { ShortcutsCard } from './shortcuts';
import { labelOptions, options, t } from '@/lib/i18n';

const SIDES = [['right', '右侧'], ['left', '左侧']] as const;

/** A hold time stored in milliseconds, typed in seconds. */
function HoldSeconds(props: { ms: number; range: { min: number; max: number }; onCommit: (ms: number) => void }) {
  return (
    <NumberInput label={t('按住时长（秒）')} value={props.ms / 1000} min={props.range.min / 1000} max={props.range.max / 1000} step={0.05}
      onCommit={(seconds) => props.onCommit(seconds === null ? props.range.min : Math.round(seconds * 1000))} />
  );
}

export function InteractionPage({ settings, update }: PageProps) {
  const menu = (patch: Partial<ContextMenuSettings>) => void update({ contextMenu: { ...settings.contextMenu, ...patch } });
  return (
    <>
      <PageHead title={t('交互与快捷键')} desc={t('选择你习惯的操作方式。不会在视频播放器里插入内容，全屏时不显示浮层。')} />

      <ShortcutsCard settings={settings} update={update} />

      <Card title={t('右键菜单')} desc={t('未选中文字时翻译整个页面，选中时翻译所在的段落。')}>
        <Field label={t('没选中文字时：翻译此页面 / 显示原文')}>
          <Switch label={t('翻译此页面')} checked={settings.contextMenu.page} onChange={(page) => menu({ page })} />
        </Field>
        <Field label={t('选中文字时：翻译这一段 / 还原这一段')} hint={t('译文留在原位，显示方式与网页翻译相同。')}>
          <Switch label={t('翻译这一段')} checked={settings.contextMenu.selection} onChange={(selection) => menu({ selection })} />
        </Field>
        <Field label={t('切换显示方式')} hint={t('只在已有译文时有效。与“翻译此页面”都开启时会收进子菜单。')}>
          <Switch label={t('切换显示方式')} checked={settings.contextMenu.display} onChange={(display) => menu({ display })} />
        </Field>
        <Field label={t('在图片上：翻译图片')} hint={t('在浮窗里显示图中文字的译文，需先在常用设置里选好模型。')}>
          <Switch label={t('翻译图片')} checked={settings.contextMenu.image} onChange={(image) => menu({ image })} />
        </Field>
      </Card>

      <Card title={t('划词浮窗')} desc={t('默认关闭。不开启也能用右键菜单翻译选中的段落。')}>
        <Field label={t('选中文字后')} hint={settings.selectionMode === 'auto' ? t('输入框和编辑区只显示“译”按钮，点击后才会发送选中文字。') : undefined}>
          <Select<SelectionMode> id="selectionMode" value={settings.selectionMode} options={labelOptions(SELECTION_MODE_LABELS)} onChange={(selectionMode) => void update({ selectionMode })} />
        </Field>
        {settings.selectionMode === 'hold' && (
          <Field label={t('按住时长（秒）')} hint={t('按住选中的文字不动，到时长后翻译；按住后拖动仍是拖动文字。最短 {s} 秒。', { s: SELECTION_HOLD_RANGE.min / 1000 })}>
            <HoldSeconds ms={settings.selectionHoldMs} range={SELECTION_HOLD_RANGE} onCommit={(selectionHoldMs) => void update({ selectionHoldMs })} />
          </Field>
        )}
      </Card>

      <Card title={t('悬停翻译')}>
        <Field label={t('按住此键翻译鼠标下的段落')} hint={t('按住到设定时长后翻译，再次按住还原；按住时移动鼠标可连续翻译。')}>
          <Select<ParagraphKey> id="paragraphKey" value={settings.paragraphKey} options={labelOptions(PARAGRAPH_KEY_LABELS)} onChange={(paragraphKey) => void update({ paragraphKey })} />
        </Field>
        {settings.paragraphKey !== 'off' && (
          <Field label={t('按住时长（秒）')} hint={t('最短 {s} 秒。', { s: PARAGRAPH_HOLD_RANGE.min / 1000 })}>
            <HoldSeconds ms={settings.paragraphHoldMs} range={PARAGRAPH_HOLD_RANGE} onCommit={(paragraphHoldMs) => void update({ paragraphHoldMs })} />
          </Field>
        )}
      </Card>

      <Card title={t('输入框翻译')}>
        <Field label={t('把输入框里写好的内容翻译成')} hint={t('普通输入框会整体替换；富文本编辑器只替换光标所在的段落。')}>
          <LanguageSelect id="inputLang" value={settings.inputLang} emptyLabel={t('关闭')} onChange={(inputLang) => void update({ inputLang })} />
        </Field>
      </Card>

      <Card title={t('悬浮球')}>
        <Field label={t('显示悬浮球')} hint={t('默认关闭。点击翻译或显示原文，鼠标移上去可以选显示方式，可以拖动。挡到视频时自动隐藏。')}>
          <Switch label={t('显示悬浮球')} checked={settings.floatingButton} onChange={(floatingButton) => void update({ floatingButton })} />
        </Field>
        <Field label={t('位置')}>
          <Segmented<FloatingSide> value={settings.floatingButtonSide} options={options(SIDES)} onChange={(floatingButtonSide) => void update({ floatingButtonSide })} />
        </Field>
        {settings.floatingHiddenSites.length > 0 && (
          <Field label={t('已隐藏的网站')} hint={settings.floatingHiddenSites.join(t('、'))}>
            <button type="button" class="btn sm" onClick={() => void update({ floatingHiddenSites: [] })}>{t('全部恢复')}</button>
          </Field>
        )}
      </Card>
    </>
  );
}
