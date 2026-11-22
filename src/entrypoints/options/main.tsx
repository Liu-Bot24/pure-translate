import '@/styles/ui.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { ComponentType } from 'preact';
import { TRANSLATION_CSS } from '@/content/styles';
import { AuthorLink } from '@/ui/components';
import { useSettings, useToastHost } from '@/ui/hooks';
import { AdvancedPage } from '@/ui/options/advanced';
import { AppearancePage } from '@/ui/options/appearance';
import { ContextPage } from '@/ui/options/context';
import { GeneralPage } from '@/ui/options/general';
import { InteractionPage } from '@/ui/options/interaction';
import { PoolsPage } from '@/ui/options/pools';
import { PromptsPage } from '@/ui/options/prompts';
import { ProvidersPage } from '@/ui/options/providers';
import { RulesPage } from '@/ui/options/rules';
import { UsagePage } from '@/ui/options/usage';
import type { PageProps } from '@/ui/options/shared';
import { t, type Text } from '@/lib/i18n';

const PAGES: { group: Text; items: { id: string; label: Text; page: ComponentType<PageProps> }[] }[] = [
  {
    group: '翻译',
    items: [
      { id: 'general', label: '常用设置', page: GeneralPage },
      { id: 'rules', label: '网站与规则', page: RulesPage },
      { id: 'appearance', label: '译文样式', page: AppearancePage },
    ],
  },
  {
    group: '模型^group',
    items: [
      { id: 'providers', label: '提供商与模型', page: ProvidersPage },
      { id: 'pools', label: '模型池', page: PoolsPage },
    ],
  },
  {
    group: '翻译质量',
    items: [
      { id: 'prompts', label: '翻译风格', page: PromptsPage },
      { id: 'context', label: '智能上下文', page: ContextPage },
    ],
  },
  {
    group: '其他',
    items: [
      { id: 'usage', label: '用量统计', page: UsagePage },
      { id: 'interaction', label: '交互与快捷键', page: InteractionPage },
      { id: 'advanced', label: '高级与备份', page: AdvancedPage },
    ],
  },
];

/** Line drawings on a 24 grid, one for each page. */
const NAV_ICONS: Record<string, string> = {
  general: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 5v4M9 15v4',
  rules: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c-2.500 2.500-3.500 5.500-3.500 9s1 6.500 3.500 9c2.500-2.500 3.500-5.500 3.500-9s-1-6.500-3.500-9z',
  appearance: 'M5 19h14M12 4 7 15m5-11 5 11M9 11h6',
  providers: 'M7 7h10v10H7zM10 3v4m4-4v4m-4 10v4m4-4v4M3 10h4m-4 4h4m10-4h4m-4 4h4',
  pools: 'M12 3 3 8l9 5 9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
  prompts: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4',
  context: 'M4 5h5a3 3 0 0 1 3 3v12a3 3 0 0 0-3-2H4zM20 5h-5a3 3 0 0 0-3 3v12a3 3 0 0 1 3-2h5z',
  usage: 'M4 20h16M7 20v-7m5 7V5m5 15v-11',
  interaction: 'M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM7 10h.01M11 10h.01M15 10h.01M8 14h8',
  advanced: 'M4 8h16v12H4zM3 4h18v4H3zM10 12h4',
};

const ALL_PAGES = PAGES.flatMap((group) => group.items);

function currentPage(): string {
  const id = location.hash.slice(1);
  return ALL_PAGES.some((page) => page.id === id) ? id : 'general';
}

function App() {
  const { settings, update } = useSettings(true);
  const [pageId, setPageId] = useState(currentPage);
  const message = useToastHost();

  useEffect(() => {
    const onHash = () => setPageId(currentPage());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (settings) document.title = t('纯净翻译 - 设置');
  }, [settings?.uiLanguage]);

  if (!settings) return null;
  const { page: Page } = ALL_PAGES.find((page) => page.id === pageId)!;
  return (
    <div class="layout">
      <nav class="side" aria-label={t('设置分区')}>
        <div class="brand">
          <img src="/icon/48.png" alt="" width="22" height="22" />
          <span class="brand-text">
            {t('纯净翻译')}
            <AuthorLink />
          </span>
        </div>
        {PAGES.map(({ group, items }) => (
          <div key={group}>
            <div class="nav-group">{t(group)}</div>
            {items.map((item) => (
              <button
                type="button"
                key={item.id}
                id={`nav-${item.id}`}
                class={`nav${item.id === pageId ? ' on' : ''}`}
                aria-current={item.id === pageId ? 'page' : undefined}
                onClick={() => {
                  location.hash = item.id;
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={NAV_ICONS[item.id]} />
                </svg>
                {t(item.label)}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <main class="content">
        <div class="page">
          <Page settings={settings} update={update} />
        </div>
      </main>
      {message && <div class={`toast${message.isError ? ' error' : ''}`}>{message.text}</div>}
    </div>
  );
}

const style = document.createElement('style');
style.textContent = TRANSLATION_CSS;
document.head.appendChild(style);

render(<App />, document.getElementById('app')!);
