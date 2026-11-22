import { useState } from 'preact/hooks';
import { BUILT_IN_PROMPTS, findPrompt, promptName } from '@/lib/prompts';
import { newId, type PromptConfig } from '@/lib/settings';
import { Card, Field, Icon, PageHead, TextArea, TextInput } from '@/ui/components';
import type { PageProps } from './shared';
import { t } from '@/lib/i18n';

export function PromptsPage({ settings, update }: PageProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const custom = settings.prompts.find((prompt) => prompt.id === editing);
  const active = findPrompt(settings, settings.promptId);

  const change = (id: string, patch: Partial<PromptConfig>) => {
    void update({ prompts: settings.prompts.map((prompt) => (prompt.id === id ? { ...prompt, ...patch } : prompt)) });
  };

  const create = (from: PromptConfig) => {
    const prompt: PromptConfig = { id: newId('prompt'), name: t('{name} 副本', { name: promptName(from) }), instructions: from.instructions };
    void update({ prompts: [...settings.prompts, prompt] });
    setEditing(prompt.id);
  };

  const remove = (id: string) => {
    void update({ prompts: settings.prompts.filter((prompt) => prompt.id !== id), promptId: settings.promptId === id ? 'standard' : settings.promptId });
    setEditing(null);
  };

  const tile = (prompt: PromptConfig) => (
    <button
      type="button"
      key={prompt.id}
      data-prompt={prompt.id}
      class={`style-tile prompt-tile${prompt.id === settings.promptId ? ' on' : ''}`}
      onClick={() => {
        void update({ promptId: prompt.id });
        setEditing(settings.prompts.some((item) => item.id === prompt.id) ? prompt.id : null);
      }}
    >
      <strong>{promptName(prompt)}</strong>
    </button>
  );

  return (
    <>
      <PageHead title={t('翻译风格')} desc={t('决定大模型怎么翻译。Google、微软等机器翻译不使用这些设置。')} />

      <Card title={t('选择风格')}>
        <div class="style-grid">
          {BUILT_IN_PROMPTS.map(tile)}
          {settings.prompts.map(tile)}
        </div>
      </Card>

      {custom ? (
        <Card
          title={t('编辑自定义风格')}
          actions={
            <button type="button" class="btn ghost icon sm" aria-label={t('删除这个风格')} onClick={() => remove(custom.id)}>
              <Icon name="trash" />
            </button>
          }
        >
          <Field label={t('名称')} block>
            <TextInput id="promptName" value={custom.name} onCommit={(name) => change(custom.id, { name: name.trim() || custom.name })} />
          </Field>
          <Field label={t('翻译要求')} hint={<>{t('写给模型的角色和风格，')}<code>{'{{targetLanguage}}'}</code>{t(' 会替换成目标语言。不必写输出格式。')}</>} block>
            <TextArea id="promptText" mono rows={8} value={custom.instructions} onCommit={(instructions) => change(custom.id, { instructions })} />
          </Field>
        </Card>
      ) : (
        <Card
          title={promptName(active)}
          actions={
            <button type="button" id="copyPrompt" class="btn sm" onClick={() => create(active)}>
              {t('复制后修改')}
            </button>
          }
        >
          <pre class="mono" style={{ whiteSpace: 'pre-wrap', margin: 0, color: 'var(--muted)' }}>{active.instructions}</pre>
        </Card>
      )}

      <Card title={t('附加要求')} desc={t('加在所有风格后面，适合写固定偏好。')}>
        <TextArea
          id="extraPrompt"
          label={t('附加要求')}
          rows={3}
          value={settings.extraPrompt}
          placeholder={t('对译文的固定要求，写给模型看')}
          onCommit={(extraPrompt) => void update({ extraPrompt })}
        />
      </Card>
    </>
  );
}
