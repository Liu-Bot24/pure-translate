import '@/styles/ui.css';
import { render } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { languageForLocale, LANGUAGES } from '@/lib/languages';
import { IDLE_PAGE_STATE, type TabState, type Usage } from '@/lib/messages';
import { allPrompts, promptName } from '@/lib/prompts';
import { resolveEngine, retryChoices } from '@/lib/router';
import { chooseRetry } from '@/content/retry-menu';
import { autoTranslatePatch, engineForScene, resolveSettings, scopedPatch, startsByItself } from '@/lib/rules';
import { canReadContext, DISPLAY_MODE_LABELS, normalizeHost, PARAGRAPH_KEY_LABELS, siteMatches, type DisplayMode, type ParagraphKey } from '@/lib/settings';
import { AUTHOR_LINK, EngineSelect, Icon, LanguageSelect, Segmented, Select, Switch } from '@/ui/components';
import { useSettings } from '@/ui/hooks';
import { Key, keyLabel, UNDO_KEY, useBrowserShortcuts } from '@/ui/shortcuts';
import { labelOptions, t, uiLocale } from '@/lib/i18n';
import { Reading } from './reading';

const POLL_MS = 500;

function languageName(code: string): string {
  if (!code) return t('未识别');
  const primary = code.split('-')[0];
  // Chinese is listed by its writing, the others by the language alone; `zh` by itself names no writing.
  const listed = primary === 'zh' && code !== 'zh' ? languageForLocale(code) : primary;
  const known = LANGUAGES.find((lang) => lang.code === listed);
  if (known) return known.label;
  try {
    return new Intl.DisplayNames([uiLocale()], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function safeHost(url: string): string {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? normalizeHost(parsed.hostname) : '';
  } catch {
    return '';
  }
}

function contextLine(state: TabState): string {
  switch (state.context) {
    case 'pending':
      return t('正在读取页面…');
    case 'ready':
      return t('已读取页面：{summary}', { summary: state.contextSummary });
    case 'failed':
      return state.contextSummary ? t('读取页面失败，不影响翻译：{error}', { error: state.contextSummary }) : t('读取页面失败，不影响翻译');
    default:
      return '';
  }
}

/** What this page has cost: requests sent, and what came without one. */
function usageLine(usage: Usage | undefined): string {
  if (!usage || usage.requests + usage.reused === 0) return '';
  const requests = t('本页请求 {n} 次', { n: usage.requests }) + (usage.reads > 0 ? t('（含读页面 {n} 次）', { n: usage.reads }) : '');
  return usage.reused > 0 ? t('{requests} · 复用 {n} 段', { requests, n: usage.reused }) : requests;
}

function App() {
  const { settings, update } = useSettings();
  const [tab, setTab] = useState<{ id: number; url: string } | null>(null);
  const [state, setState] = useState<TabState>({ ...IDLE_PAGE_STATE, available: false });
  const [reading, setReading] = useState(false);
  const browserKeys = useBrowserShortcuts();

  // A slow initial lookup must never overwrite a later click. Keep one
  // polling chain per open popup; visibility/layout can change after "done".
  const revision = useRef(0);
  const applying = useRef(false);
  const refresh = useCallback(async (tabId: number) => {
    if (applying.current) return;
    const token = ++revision.current;
    const next = await browser.runtime.sendMessage({ type: 'getTabState', tabId }) as TabState;
    if (token === revision.current && next) {
      setState(next);
      return next;
    }
  }, []);

  useEffect(() => {
    void browser.tabs.query({ active: true, currentWindow: true }).then(([current]) => {
      if (current?.id !== undefined) setTab({ id: current.id, url: current.url ?? '' });
    });
  }, []);

  useEffect(() => {
    if (settings) document.title = t('纯净翻译');
  }, [settings?.uiLanguage]);

  useEffect(() => {
    if (!tab || reading) return;
    let ended = false;
    let timer: number | undefined;
    const poll = async () => {
      const next = await refresh(tab.id).catch(() => undefined);
      if (ended) return;
      // A shortcut can have a paragraph in flight while whole-page mode is off.
      const idle = next && next.done + next.failed >= next.total && next.context !== 'pending';
      if (idle && !next.active && !next.translated && !next.separate && !next.failed) return;
      const settled = idle && next.total > 0;
      timer = window.setTimeout(poll, settled ? 3 * POLL_MS : POLL_MS);
    };
    void poll();
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [tab, settings, reading, state.active, refresh]);

  if (!settings) return null;
  if (reading && tab) return <Reading tabId={tab.id} close={() => setReading(false)} />;
  const url = tab?.url ?? '';
  const host = safeHost(url);
  const effective = resolveSettings(settings, url);

  const applyAction = async (active?: boolean) => {
    if (!tab || applying.current) return;
    ++revision.current;
    applying.current = true;
    try {
      const message = active === undefined ? { type: 'restoreTab', tabId: tab.id } :
        { type: 'setTabState', tabId: tab.id, active };
      setState(await browser.runtime.sendMessage(message) as TabState);
    } finally {
      applying.current = false;
    }
  };

  const scoped = (patch: Parameters<typeof scopedPatch>[2]) => update(scopedPatch(settings, url, patch));

  const hiddenByRule = !!effective.rule?.hideFloating;
  const pageEngine = engineForScene(effective, 'page');
  let supportsContext = false;
  try {
    supportsContext = resolveEngine(effective, pageEngine).targets.some(({ provider }) => canReadContext(provider));
  } catch {
    // An unusable engine is reported when it is used.
  }
  const percent = state.total > 0 ? Math.round(((state.done + state.failed) / state.total) * 100) : 0;
  const context = contextLine(state);
  const settled = state.total > 0 && state.done + state.failed >= state.total && state.context !== 'pending';
  // Every paragraph met so far was left alone, for being in the target language or one to skip:
  // say so, or the button seems to have done nothing.
  const nothingToDo = state.active && settled && !state.lastError && !state.separate &&
    state.translated === 0 && state.failed === 0;
  const topFailures = state.failed - (state.frameFailures ?? 0);

  const retry = (engine?: string) => {
    if (!tab) return;
    void browser.runtime.sendMessage({ type: 'retryFailed', tabId: tab.id, engine, failureSet: state.failureSet })
      .then(() => refresh(tab.id));
  };

  const toggleKeys = browserKeys['toggle-translation'];
  const displayKeys = browserKeys['cycle-display'];
  const inputKeys = keyLabel(settings.inputShortcut);
  // The two that matter sit on what they do; the rest show on hovering.
  const shortcuts = [
    { does: t('翻译此页面 / 显示原文'), keys: toggleKeys },
    { does: t('翻译 / 还原选中的段落'), keys: browserKeys['translate-selection'] },
    { does: t('切换双语对照 / 仅显示译文'), keys: displayKeys },
    { does: t('翻译输入框里的内容'), keys: settings.inputLang ? inputKeys : '', none: t('未开启') },
  ];

  return (
    <div class="pop">
      <header class="pop-head">
        <a class="name" href={AUTHOR_LINK} target="_blank" rel="noopener noreferrer">
          <img src="/icon/48.png" alt="" width="20" height="20" />
          <span>{t('纯净翻译')}</span>
        </a>
        <span class="host truncate" title={host}>{host}</span>
      </header>

      <div class="pop-body">
        <div class="pop-group hero">
          <div class="pop-langs">
            <div class="detected truncate" title={t('页面语言')}>{languageName(state.language)}</div>
            <span class="arrow">→</span>
            <LanguageSelect id="targetLang" label={t('目标语言')} value={effective.targetLang} onChange={(targetLang) => void scoped({ targetLang })} />
          </div>

          <button
            id="toggle"
            type="button"
            class={`btn main ${state.active ? '' : 'primary'}`}
            disabled={!state.available}
            onClick={() => void applyAction(!state.active)}
          >
            {!state.available ? t('此页面不支持翻译') : state.active ? t('显示原文') : t('翻译此页面')}
            {state.available && toggleKeys && <kbd class="main-key">{toggleKeys}</kbd>}
          </button>

          {nothingToDo && <div class="pop-note">{t('当前内容无需翻译。')}</div>}
          {state.separate > 0 && !state.fullscreen && (
            <button id="open-reader" type="button" class="btn sm" onClick={() => setReading(true)}>
              {t('单独查看 {n} 段译文', { n: state.separate })}
            </button>
          )}
          {!state.active && state.translated > 0 && (
            <div class="pop-progress">
              <span class="grow">{t('已单独翻译 {n} 段', { n: state.translated })}</span>
              <button id="restore" type="button" class="btn sm" onClick={() => void applyAction()}>
                {t('还原')}
              </button>
            </div>
          )}
          {(state.active || state.failed > 0) && state.total > 0 && !nothingToDo && (
            <div class="pop-progress">
              <span class="track">
                <span class="fill" style={{ width: `${percent}%` }} />
              </span>
              <span>{state.done} / {state.total}</span>
              {state.failed > 0 && (
                <div class="retry-actions">
                  <button id="retry" type="button" class="btn sm danger" onClick={() => retry()}>
                    {t('重试 {n} 段', { n: state.failed })}
                  </button>
                  {topFailures > 0 && retryChoices(effective).length > 0 && (
                    <button id="retry-model" type="button" class="btn sm" aria-haspopup="menu" aria-expanded="false"
                      title={t('换模型重试')} aria-label={t('换模型重试')}
                      onClick={e => { if (e.isTrusted) chooseRetry(e.currentTarget, effective, topFailures, retry); }}>
                      {t('换模型')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {state.lastError && <div class="pop-error" tabIndex={0}>{state.lastError}</div>}
          {usageLine(state.usage) && (
            <div id="usage" class="pop-note">
              {usageLine(state.usage)}
            </div>
          )}
        </div>
        <div class="pop-group">
          {/* How a translation looks, not whether there is one: choosing here never starts a translation. */}
          <div id="displayRow" class="pop-row tip below" data-tip={displayKeys ? t('翻译后可按 {keys} 切换', { keys: displayKeys }) : undefined}>
            <span class="label">{t('显示方式')}</span>
            <div class="grow">
              <Segmented<DisplayMode> fill value={effective.displayMode} options={labelOptions(DISPLAY_MODE_LABELS)} onChange={(displayMode) => void scoped({ displayMode })} />
            </div>
          </div>
          <div class="pop-row">
            <label for="engine">{t('翻译服务')}</label>
            <div class="grow">
              <EngineSelect id="engine" settings={settings} value={effective.pageEngine} onChange={(pageEngine) => void scoped({ pageEngine })} />
            </div>
          </div>
          <div class="pop-row">
            <label for="prompt">{t('翻译风格')}</label>
            <div class="grow">
              <Select
                id="prompt"
                value={effective.promptId}
                options={allPrompts(settings).map((prompt) => [prompt.id, promptName(prompt)] as const)}
                onChange={(promptId) => void scoped({ promptId })}
              />
            </div>
          </div>
          <div class="pop-row">
            <span class="label">{t('智能上下文')}</span>
            <span class="muted small">{supportsContext ? t('先读页面再翻译') : t('当前服务不支持预读')}</span>
            <span class="end">
              <Switch
                label={t('智能上下文')}
                checked={supportsContext && effective.smartContext.enabled}
                disabled={!supportsContext}
                onChange={(enabled) => void scoped({ smartContext: enabled })}
              />
            </span>
          </div>
          {context && <div class="pop-context truncate" title={context} tabIndex={0}>{context}</div>}
        </div>
        <div class="pop-group">
          {/* What happens when the site is next opened; what happens now is the button's alone. */}
          <div class="pop-row">
            <span class="label">{t('自动翻译^row')}</span>
            <span class="muted small">{host ? t('打开此网站时') : t('此页面不适用')}</span>
            <span class="end">
              <Switch
                label={t('自动翻译')}
                checked={!!host && startsByItself(effective, state.language)}
                disabled={!host}
                onChange={(on) => void update(autoTranslatePatch(settings, url, on))}
              />
            </span>
          </div>
          <div class="pop-row">
            <span class="label">{t('悬停翻译^row')}</span>
            <div class="grow">
              <Select<ParagraphKey>
                id="paragraphKey"
                value={settings.paragraphKey}
                options={(Object.keys(PARAGRAPH_KEY_LABELS) as ParagraphKey[]).map((key) => [key, key === 'off' ? t('关闭') : t('按住 {key}', { key: t(PARAGRAPH_KEY_LABELS[key]) })] as const)}
                onChange={(paragraphKey) => void update({ paragraphKey })}
              />
            </div>
          </div>
          <div class="pop-row">
            <label for="inputLang">{t('输入框翻译^row')}</label>
            {settings.inputLang && (
              <span id="inputKey" class="tip" tabIndex={0} data-tip={t('在输入框里按下换成译文，{undo} 撤销', { undo: UNDO_KEY })}>
                <Key keys={inputKeys} />
              </span>
            )}
            <div class="grow">
              <LanguageSelect id="inputLang" value={settings.inputLang} emptyLabel={t('关闭')} onChange={(inputLang) => void update({ inputLang })} />
            </div>
          </div>
          {settings.floatingButton && host && (
            <div class="pop-row">
              <span class="label">{t('悬浮球^row')}</span>
              <span class="muted small">{hiddenByRule ? t('网站规则已隐藏') : t('在此网站显示')}</span>
              <span class="end">
                <Switch
                  label={t('在此网站显示悬浮球')}
                  checked={!effective.hideFloating}
                  disabled={hiddenByRule}
                  onChange={(show) =>
                    void update({
                      floatingHiddenSites: show
                        ? settings.floatingHiddenSites.filter((site) => !siteMatches(host, [site]))
                        : [...settings.floatingHiddenSites, host],
                    })
                  }
                />
              </span>
            </div>
          )}
        </div>
      </div>

      <footer class="pop-foot">
        <div class="pop-shortcuts">
          <button
            id="editShortcuts"
            type="button"
            class="btn ghost sm"
            aria-describedby="shortcuts"
            onClick={() => {
              void browser.tabs.create({ url: `${browser.runtime.getURL('/options.html')}#interaction` }).then(() => window.close());
            }}
          >
            <Icon name="keyboard" />
            {t('快捷键')}
          </button>
          <div id="shortcuts" class="pop-keys" role="tooltip">
            <dl>
              {shortcuts.map(({ does, keys, none }) => (
                <div key={does}>
                  <dt>{does}</dt>
                  <dd>
                    <Key keys={keys} none={none} />
                  </dd>
                </div>
              ))}
            </dl>
            <p>{t('点“快捷键”可以修改')}</p>
          </div>
        </div>
        <button
          id="openOptions"
          type="button"
          class="btn ghost sm"
          onClick={() => {
            void browser.runtime.openOptionsPage();
            window.close();
          }}
        >
          <Icon name="settings" />
          {t('更多设置')}
        </button>
      </footer>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
