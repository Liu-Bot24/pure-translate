import { useLayoutEffect, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { DEFAULT_INPUT_SHORTCUT, pressedShortcut, shortcutProblem, type ShortcutProblem } from '@/lib/shortcut';
import { Card, Field } from '@/ui/components';
import { IS_MAC, Key, keyLabel, UNDO_KEY, useBrowserShortcuts } from '@/ui/shortcuts';
import type { PageProps } from './shared';
import { t, type Text } from '@/lib/i18n';

const COMMANDS = [
  ['toggle-translation', '翻译此页面 / 显示原文'],
  ['translate-selection', '翻译 / 还原选中的段落'],
  ['cycle-display', '切换双语对照 / 仅显示译文'],
] as const;

const PROBLEMS: Record<ShortcutProblem, Text> = {
  key: '这个键不能用，请换成字母、数字、符号或 F1–F12。',
  modifier: IS_MAC ? '要同时按住 Control、Option 或 Command，F1–F12 可以单独用。' : '要同时按住 Ctrl 或 Alt，F1–F12 可以单独用。',
  editing: '这是编辑文字要用的键，请换一个。',
};

/** The browser spells out two of the symbols. */
const browserLabel = (keys = '') => keys.replace('Comma', ',').replace('Period', '.');

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'AltGraph', 'Shift', 'Meta']);

function openBrowserShortcuts() {
  const scheme = navigator.userAgent.includes('Edg/') ? 'edge' : 'chrome';
  void browser.tabs.create({ url: `${scheme}://extensions/shortcuts` });
}

export function ShortcutsCard({ settings, update }: PageProps) {
  const browserKeys = useBrowserShortcuts();
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState('');
  const shortcut = settings.inputShortcut;
  const takenBy = (keys: string) => COMMANDS.find(([name]) => browserLabel(browserKeys[name]) === keyLabel(keys));

  const stop = () => {
    setRecording(false);
    setProblem('');
  };

  // Before paint: a key pressed straight after the click is the one being chosen.
  useLayoutEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Moving on leaves choosing, as clicking elsewhere does.
      if (event.key === 'Tab') return stop();
      // Nothing pressed while choosing does what it normally would, Alt's jump to the menu included.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || MODIFIER_KEYS.has(event.key)) return;
      if (event.key === 'Escape') {
        setRecording(false);
        setProblem('');
        return;
      }
      const pressed = pressedShortcut(event);
      const wrong = shortcutProblem(pressed, event.key, IS_MAC);
      if (wrong) {
        setProblem(t(PROBLEMS[wrong]));
        return;
      }
      const taken = takenBy(pressed);
      if (taken) {
        setProblem(t('已用于“{name}”，请换一个。', { name: t(taken[1]) }));
        return;
      }
      setRecording(false);
      setProblem('');
      void update({ inputShortcut: pressed });
    };
    const onKeyUp = (event: KeyboardEvent) => event.preventDefault();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [recording, browserKeys, update]);

  // A command given the same key later, or a backup's key, is found here: the browser's always wins.
  const clash = recording ? undefined : takenBy(shortcut);
  const error = problem || (clash ? t('与“{name}”冲突，输入框翻译不会生效，请换一个。', { name: t(clash[1]) }) : '');

  let hint = t('在输入框里按下换成译文，不会打出字符，{undo} 撤销。', { undo: UNDO_KEY });
  if (recording) hint = t('按下新的快捷键，按 Esc 取消。');
  else if (!settings.inputLang) hint = t('先在下面的“输入框翻译”里选好语言，这个快捷键才生效。');
  else if (shortcut === DEFAULT_INPUT_SHORTCUT) hint = t('按 {keys}（Esc 下面的键）换成译文，不会打出字符，{undo} 撤销。', { keys: keyLabel(shortcut), undo: UNDO_KEY });

  return (
    <Card title={t('快捷键')} desc={t('前三项在浏览器里修改，最后一项在这里修改。')}>
      {COMMANDS.map(([name, label]) => (
        <Field key={name} label={t(label)}>
          <div class="shortcut">
            <Key keys={browserKeys[name]} />
            <button type="button" class="btn sm" aria-label={t('修改快捷键：{name}', { name: t(label) })} data-command={name} onClick={openBrowserShortcuts}>
              {t('修改')}
            </button>
          </div>
        </Field>
      ))}
      <Field
        label={t('翻译输入框里的内容')}
        hint={
          <span id="inputShortcutHint" class={error ? 'error' : ''} role="status">
            {error || hint}
          </span>
        }
      >
        <div class="shortcut" id="inputShortcut">
          {recording ? <span class="key recording">{t('请按键…')}</span> : <Key keys={keyLabel(shortcut)} />}
          {!recording && shortcut !== DEFAULT_INPUT_SHORTCUT && (
            <button id="resetInputShortcut" type="button" class="btn sm" onClick={() => void update({ inputShortcut: DEFAULT_INPUT_SHORTCUT })}>
              {t('恢复默认')}
            </button>
          )}
          <button
            id="editInputShortcut"
            type="button"
            class="btn sm"
            aria-label={recording ? undefined : t('修改快捷键：{name}', { name: t('翻译输入框里的内容') })}
            onBlur={stop}
            onClick={(event) => {
              if (recording) return stop();
              // A click does not focus a button everywhere, and leaving it is what cancels.
              event.currentTarget.focus();
              setRecording(true);
            }}
          >
            {recording ? t('取消') : t('修改')}
          </button>
        </div>
      </Field>
    </Card>
  );
}
