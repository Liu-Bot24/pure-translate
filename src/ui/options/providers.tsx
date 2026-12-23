import { useMemo, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import type { ModelsResponse } from '@/lib/messages';
import { isChatModel } from '@/lib/providers/registry';
import { modelRef } from '@/lib/router';
import { dropEngines } from '@/lib/rules';
import {
  createModel,
  createProvider,
  isBuiltInProvider,
  isLlmProvider,
  parseJsonObject,
  providerName,
  PROVIDER_KIND_LABELS,
  type Currency,
  type KeyStrategy,
  type ModelConfig,
  type ProviderConfig,
  type Reasoning,
} from '@/lib/settings';
import { Card, Field, Icon, Modal, NumberInput, PageHead, Segmented, Select, Switch, TextArea, TextInput } from '@/ui/components';
import { toast } from '@/ui/hooks';
import { EngineTest, useEngineTest, type PageProps, renamed } from './shared';
import { options, t, type Text } from '@/lib/i18n';

const REASONING_OPTIONS = [
  ['', '不设置'],
  ['none', 'none（关闭）'],
  ['minimal', 'minimal'],
  ['low', 'low'],
  ['medium', 'medium'],
  ['high', 'high'],
] as const;
type AddableKind = keyof typeof PROVIDER_KIND_LABELS;
const KEY_STRATEGIES = [['failover', '优先第一个'], ['roundRobin', '轮流使用']] as const;
const CURRENCIES = [['USD', '美元 $'], ['CNY', '人民币 ¥']] as const;
const CURRENCY_SIGNS: Record<Currency, string> = { USD: '$', CNY: '¥' };
const KINDS = Object.entries(PROVIDER_KIND_LABELS) as [AddableKind, Text][];
const URL_PLACEHOLDERS: Record<AddableKind, Text> = {
  openai: '填到 /v1 为止，或完整的请求地址',
  anthropic: '填到 /v1 为止',
  deepl: '填到 /v2 为止',
  deeplx: '服务的完整请求地址',
};

function AddProviderDialog({ onCreate, onClose }: { onCreate: (provider: ProviderConfig) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<AddableKind>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const ready = !!name.trim() && !!baseUrl.trim();
  const create = () => {
    if (!ready) return;
    const key = apiKey.trim();
    onCreate({ ...createProvider({ name: name.trim(), kind, baseUrl: baseUrl.trim() }), apiKeys: key ? [key] : [] });
  };
  return (
    <Modal
      title={t('添加提供商')}
      onClose={onClose}
      footer={
        <>
          <button type="button" class="btn" onClick={onClose}>{t('取消')}</button>
          <button type="button" id="createProvider" class="btn primary" disabled={!ready} onClick={create}>{t('保存')}</button>
        </>
      }
    >
      <div class="stack">
        <label>
          <span class="mini-label">{t('名称')}</span>
          <input id="newProviderName" class="input" spellcheck={false} placeholder={t('显示在列表里的名称')} value={name} onInput={(event) => setName(event.currentTarget.value)} />
        </label>
        <label>
          <span class="mini-label">{t('接口类型')}</span>
          <Select<AddableKind> id="newProviderKind" value={kind} options={options(KINDS)} onChange={setKind} />
        </label>
        <label>
          <span class="mini-label">{t('接口地址')}</span>
          <input id="newProviderUrl" class="input" spellcheck={false} placeholder={t(URL_PLACEHOLDERS[kind])} value={baseUrl} onInput={(event) => setBaseUrl(event.currentTarget.value)} />
        </label>
        <label>
          <span class="mini-label">{t('API Key（不需要时留空）')}</span>
          <input
            id="newProviderKey"
            class="input"
            type={'password' as 'text'}
            autocomplete="off"
            spellcheck={false}
            value={apiKey}
            onInput={(event) => setApiKey(event.currentTarget.value)}
            onKeyDown={(event) => event.key === 'Enter' && create()}
          />
        </label>
      </div>
    </Modal>
  );
}

function ModelPicker(props: { provider: ProviderConfig; available: string[]; onAdd: (ids: string[]) => void; onClose: () => void }) {
  const { provider, available } = props;
  const existing = useMemo(() => new Set(provider.models.map((model) => model.id)), [provider.models]);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const visible = available.filter(
    (id) => !existing.has(id) && (showAll || isChatModel(id)) && id.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  return (
    <Modal
      title={t('{name} 的可用模型（共 {n} 个）', { name: providerName(provider), n: available.length })}
      onClose={props.onClose}
      footer={
        <>
          <span class="muted small grow">{t('已选 {n} 个', { n: picked.size })}</span>
          <button type="button" class="btn" onClick={props.onClose}>{t('取消')}</button>
          <button type="button" id="addModels" class="btn primary" disabled={picked.size === 0} onClick={() => props.onAdd([...picked])}>
            {t('添加所选模型')}
          </button>
        </>
      }
    >
      <div class="row" style={{ marginBottom: '8px' }}>
        <div class="grow">
          <input id="modelSearch" class="input" placeholder={t('搜索模型')} value={query} onInput={(event) => setQuery(event.currentTarget.value)} />
        </div>
        <label class="row small muted">
          <input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.currentTarget.checked)} />
          {t('显示语音、图片等模型')}
        </label>
      </div>
      {visible.length === 0 && <div class="empty">{t('没有更多可添加的模型')}</div>}
      {visible.map((id) => (
        <label class="pick-row" key={id}>
          <input type="checkbox" checked={picked.has(id)} onChange={() => toggle(id)} />
          <span class="mono truncate">{id}</span>
        </label>
      ))}
    </Modal>
  );
}

function ModelRow(props: { provider: ProviderConfig; model: ModelConfig; onChange: (patch: Partial<ModelConfig>) => void; onDelete: () => void; onDefault: () => void }) {
  const { provider, model } = props;
  const [open, setOpen] = useState(false);
  const isDefault = provider.defaultModel === model.id;
  const builtIn = isBuiltInProvider(provider);
  const test = useEngineTest(modelRef(provider.id, model.id));
  const bodyValid = parseJsonObject(model.body) !== null;
  return (
    <div class="model-row" data-model={model.id}>
      <div class="model-main">
        <Switch label={t('启用 {name}', { name: model.id })} checked={model.enabled} onChange={(enabled) => props.onChange({ enabled })} />
        <span class="mono truncate grow" title={model.id}>{builtIn ? model.id : model.label || model.id}</span>
        {model.custom && <span class="badge">{t('手动')}</span>}
        {isDefault ? (
          <span class="badge accent">{t('默认')}</span>
        ) : (
          <button type="button" class="btn ghost sm" disabled={builtIn && !model.enabled} onClick={props.onDefault}>{t('设为默认')}</button>
        )}
        {test.button}
        {!builtIn && <>
          <button type="button" class="btn ghost icon sm" aria-label={t('模型参数')} aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? 'up' : 'down'} />
          </button>
          <button type="button" class="btn ghost icon sm" aria-label={t('删除 {name}', { name: model.id })} onClick={props.onDelete}>
            <Icon name="trash" />
          </button>
        </>}
      </div>
      {test.result && <div class="model-result">{test.result}</div>}
      {open && (
        <div class="model-extra">
          <label>
            <span class="mini-label">{t('显示名称')}</span>
            <TextInput value={model.label} placeholder={model.id} onCommit={(label) => props.onChange({ label })} />
          </label>
          <label>
            <span class="mini-label">{t('Temperature（覆盖提供商设置）')}</span>
            <NumberInput value={model.temperature} min={0} max={2} step={0.1} placeholder={t('跟随提供商')} onCommit={(temperature) => props.onChange({ temperature })} />
          </label>
          <label>
            <span class="mini-label">{t('最大输出 Token')}</span>
            <NumberInput value={model.maxTokens} min={1} placeholder={t('跟随提供商')} onCommit={(maxTokens) => props.onChange({ maxTokens })} />
          </label>
          {provider.kind === 'openai' && (
            <label>
              <span class="mini-label">{t('推理强度（reasoning_effort）')}</span>
              <Select<Reasoning> value={model.reasoning} options={options(REASONING_OPTIONS)} onChange={(reasoning) => props.onChange({ reasoning })} />
            </label>
          )}
          <div class="wide price-row">
            <label>
              <span class="mini-label">{t('输入单价（{sign} / 百万 Token）', { sign: CURRENCY_SIGNS[provider.currency] })}</span>
              <NumberInput label={t('输入单价')} value={model.inputPrice} min={0} step={0.01} placeholder={t('不设置')} onCommit={(inputPrice) => props.onChange({ inputPrice })} />
            </label>
            <label>
              <span class="mini-label">{t('缓存命中输入单价')}</span>
              <NumberInput label={t('缓存命中输入单价')} value={model.cachedPrice} min={0} step={0.01} placeholder={t('同输入单价')} onCommit={(cachedPrice) => props.onChange({ cachedPrice })} />
            </label>
            <label>
              <span class="mini-label">{t('输出单价（{sign} / 百万 Token）', { sign: CURRENCY_SIGNS[provider.currency] })}</span>
              <NumberInput label={t('输出单价')} value={model.outputPrice} min={0} step={0.01} placeholder={t('不设置')} onCommit={(outputPrice) => props.onChange({ outputPrice })} />
            </label>
          </div>
          <label class="wide">
            <span class="mini-label">{t('附加请求参数（JSON，只对这个模型生效）')}</span>
            <TextArea mono rows={2} value={model.body} invalid={!bodyValid} placeholder={t('JSON 对象，合并进请求体')} onCommit={(body) => props.onChange({ body })} />
          </label>
        </div>
      )}
    </div>
  );
}

function ApiKeys({ provider, onChange }: { provider: ProviderConfig; onChange: (patch: Partial<ProviderConfig>) => void }) {
  const [draft, setDraft] = useState('');
  const [reveal, setReveal] = useState(false);
  const add = () => {
    const key = draft.trim();
    if (!key) return;
    onChange({ apiKeys: [...provider.apiKeys, key] });
    setDraft('');
  };
  return (
    <div>
      {provider.apiKeys.map((key, index) => (
        <div class="key-row" key={index}>
          <div class="grow">
            <TextInput
              secret={!reveal}
              label={`API Key ${index + 1}`}
              value={key}
              onCommit={(value) =>
                onChange({ apiKeys: provider.apiKeys.map((item, i) => (i === index ? value.trim() : item)).filter(Boolean) })
              }
            />
          </div>
          <button type="button" class="btn icon" aria-label={t('删除第 {n} 个 Key', { n: index + 1 })} onClick={() => onChange({ apiKeys: provider.apiKeys.filter((_, i) => i !== index) })}>
            <Icon name="trash" />
          </button>
        </div>
      ))}
      <div class="key-row">
        <div class="grow">
          <input
            id="newKey"
            class="input"
            type={(reveal ? 'text' : 'password') as 'text'}
            autocomplete="off"
            spellcheck={false}
            placeholder={provider.apiKeys.length ? t('再添加一个 Key') : t('粘贴 API Key')}
            value={draft}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onChange={add}
            onKeyDown={(event) => event.key === 'Enter' && add()}
          />
        </div>
        <button type="button" class="btn icon" aria-label={reveal ? t('隐藏 Key') : t('显示 Key')} onClick={() => setReveal(!reveal)}>
          <Icon name="eye" />
        </button>
      </div>
      <div class="row wrap small muted">
        {provider.apiKeys.length > 1 && (
          <>
            <span>{t('多个 Key：')}</span>
            <Segmented<KeyStrategy> value={provider.keyStrategy} options={options(KEY_STRATEGIES)} onChange={(keyStrategy) => onChange({ keyStrategy })} />
            <span>{t('失效或超额时先换用其他 Key。')}</span>
          </>
        )}
      </div>
    </div>
  );
}

function ModelsCard({ provider, onChange }: { provider: ProviderConfig; onChange: (patch: Partial<ProviderConfig>) => void }) {
  const builtIn = isBuiltInProvider(provider);
  const [available, setAvailable] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [custom, setCustom] = useState('');

  const fetchModels = async () => {
    setLoading(true);
    const response = (await browser.runtime.sendMessage({ type: 'listModels', providerId: provider.id })) as ModelsResponse;
    setLoading(false);
    if (response.ok) setAvailable(response.models);
    else toast(response.error, true);
  };

  const addModels = (ids: string[], custom: boolean) => {
    const known = new Set(provider.models.map((model) => model.id));
    const fresh = ids.filter((id) => !known.has(id)).map((id) => createModel(id, { custom }));
    const models = [...provider.models, ...fresh];
    onChange({ models, defaultModel: provider.defaultModel || models[0]?.id || '' });
  };

  const addCustom = () => {
    const id = custom.trim();
    if (!id) return;
    addModels([id], true);
    setCustom('');
  };

  const removeModel = (id: string) => {
    const models = provider.models.filter((model) => model.id !== id);
    onChange({ models, defaultModel: provider.defaultModel === id ? (models[0]?.id ?? '') : provider.defaultModel });
  };

  return (
    <Card
      title={t('模型（{n}）', { n: provider.models.length })}
      desc={builtIn ? t('图片翻译的模型在「常用设置」中单独选择。') : t('停用的模型不会再被调用：模型池会跳过它，单独选它的地方需要另选。')}
      flush
      actions={!builtIn &&
        <button type="button" id="fetchModels" class="btn sm" disabled={loading} onClick={() => void fetchModels()}>
          {loading ? t('获取中…') : t('获取可用模型')}
        </button>
      }
    >
      {!builtIn && <div class="row" style={{ padding: '0 24px 10px' }}>
        <div class="grow">
          <input
            id="customModel"
            class="input"
            spellcheck={false}
            placeholder={t('手动添加模型，填写接口要求的模型名')}
            value={custom}
            onInput={(event) => setCustom(event.currentTarget.value)}
            onKeyDown={(event) => event.key === 'Enter' && addCustom()}
          />
        </div>
        <button type="button" id="addCustomModel" class="btn" disabled={!custom.trim()} onClick={addCustom}>{t('添加')}</button>
      </div>}
      {provider.models.length === 0 && <div class="empty">{t('还没有模型。点“获取可用模型”，或手动添加一个。')}</div>}
      {provider.models.map((model) => (
        <ModelRow
          key={model.id}
          provider={provider}
          model={model}
          onChange={(patch) => onChange({ models: provider.models.map((item) => (item.id === model.id ? { ...item, ...patch } : item)) })}
          onDelete={() => removeModel(model.id)}
          onDefault={() => onChange({ defaultModel: model.id })}
        />
      ))}
      {available && (
        <ModelPicker
          provider={provider}
          available={available}
          onClose={() => setAvailable(null)}
          onAdd={(ids) => {
            addModels(ids, false);
            setAvailable(null);
          }}
        />
      )}
    </Card>
  );
}

function RequestLimits({ provider, onChange }: { provider: ProviderConfig; onChange: (patch: Partial<ProviderConfig>) => void }) {
  return (
    <>
      <label>
        <span class="mini-label">{t('并发请求数')}</span>
        <NumberInput value={provider.concurrency} min={1} max={50} onCommit={(value) => onChange({ concurrency: value ?? 1 })} />
      </label>
      <label>
        <span class="mini-label">{t('每分钟请求上限（0 为不限）')}</span>
        <NumberInput value={provider.rpm} min={0} onCommit={(value) => onChange({ rpm: value ?? 0 })} />
      </label>
      <label>
        <span class="mini-label">{t('每次请求最多字符数')}</span>
        <NumberInput value={provider.maxChars} min={100} onCommit={(value) => onChange({ maxChars: value ?? provider.maxChars })} />
      </label>
      <label>
        <span class="mini-label">{t('每次请求最多段落数')}</span>
        <NumberInput value={provider.maxItems} min={1} onCommit={(value) => onChange({ maxItems: value ?? provider.maxItems })} />
      </label>
      <label>
        <span class="mini-label">{t('超时（秒）')}</span>
        <NumberInput value={provider.timeoutSec} min={1} onCommit={(value) => onChange({ timeoutSec: value ?? provider.timeoutSec })} />
      </label>
    </>
  );
}

function ProviderEditor({ provider, onChange, onDelete }: { provider: ProviderConfig; onChange: (patch: Partial<ProviderConfig>) => void; onDelete: () => void }) {
  const builtIn = isBuiltInProvider(provider);
  const llm = isLlmProvider(provider);
  const bodyValid = parseJsonObject(provider.body) !== null;
  // As the field shows it: the language may have moved on by the time the field is left.
  const shownName = providerName(provider);
  return (
    <div class="stack">
      <Card>
        <Field label={t('名称')}>
          <TextInput id="providerName" value={shownName} onCommit={(name) => onChange({ name: renamed(name, shownName, provider.name) })} />
        </Field>
        <Field label={t('启用')}>
          <div class="row">
            {!llm && <EngineTest engine={`provider:${provider.id}`} />}
            <Switch label={t('启用此提供商')} checked={provider.enabled} onChange={(enabled) => onChange({ enabled })} />
          </div>
        </Field>
        {!builtIn && (
          <>
            <Field label={t('接口地址')} hint={t(URL_PLACEHOLDERS[provider.kind as AddableKind])} block>
              <TextInput id="providerUrl" value={provider.baseUrl} placeholder={t('接口地址')} onCommit={(baseUrl) => onChange({ baseUrl: baseUrl.trim() })} />
            </Field>
            <Field label="API Key" hint={t('只保存在本机浏览器，只发给你填的接口地址。服务不需要时留空。')} block>
              <ApiKeys provider={provider} onChange={onChange} />
            </Field>
          </>
        )}
      </Card>

      {llm && <ModelsCard provider={provider} onChange={onChange} />}

      <section class="card">
        <details class="adv" style={{ borderTop: 0 }}>
          <summary>{t('高级选项')}</summary>
          <div class="grid-2">
            {llm && !builtIn && (
              <>
                <label>
                  <span class="mini-label">Temperature</span>
                  <NumberInput value={provider.temperature} min={0} max={2} step={0.1} placeholder={t('使用接口默认值')} onCommit={(temperature) => onChange({ temperature })} />
                </label>
                <label>
                  <span class="mini-label">Top P</span>
                  <NumberInput value={provider.topP} min={0} max={1} step={0.05} placeholder={t('使用接口默认值')} onCommit={(topP) => onChange({ topP })} />
                </label>
                <label>
                  <span class="mini-label">{t('最大输出 Token')}</span>
                  <NumberInput value={provider.maxTokens} min={1} placeholder={t('使用接口默认值')} onCommit={(maxTokens) => onChange({ maxTokens })} />
                </label>
                {provider.kind === 'openai' && (
                  <label>
                    <span class="mini-label">{t('推理强度（reasoning_effort）')}</span>
                    <Select<Reasoning> value={provider.reasoning} options={options(REASONING_OPTIONS)} onChange={(reasoning) => onChange({ reasoning })} />
                  </label>
                )}
              </>
            )}
            <RequestLimits provider={provider} onChange={onChange} />
            {!builtIn && (
              <div>
                <span class="mini-label">{t('计价货币（用量统计按它估算费用）')}</span>
                <Segmented<Currency> value={provider.currency} options={options(CURRENCIES)} onChange={(currency) => onChange({ currency })} />
              </div>
            )}
            {!builtIn && !llm && (
              <label>
                <span class="mini-label">{t('单价（{sign} / 百万字符）', { sign: CURRENCY_SIGNS[provider.currency] })}</span>
                <NumberInput label={t('每百万字符单价')} value={provider.charPrice} min={0} step={0.01} placeholder={t('不设置')} onCommit={(charPrice) => onChange({ charPrice })} />
              </label>
            )}
            {!builtIn && (
              <label class="wide">
                <span class="mini-label">{t('自定义请求头（每行一个 Name: value）')}</span>
                <TextArea mono rows={2} value={provider.headers} placeholder={t('每行一个请求头')} onCommit={(headers) => onChange({ headers })} />
              </label>
            )}
            {llm && !builtIn && (
              <label class="wide">
                <span class="mini-label">{t('附加请求参数（JSON）')}</span>
                <TextArea mono rows={3} value={provider.body} invalid={!bodyValid} placeholder={t('JSON 对象，合并进请求体')} onCommit={(body) => onChange({ body })} />
                {!bodyValid && <span class="result error">{t('这不是有效的 JSON 对象，请求时会被忽略。')}</span>}
              </label>
            )}
          </div>
        </details>
      </section>

      {!builtIn && (
        <div>
          <button type="button" id="deleteProvider" class="btn danger" onClick={onDelete}>
            <Icon name="trash" />
            {t('删除此提供商')}
          </button>
        </div>
      )}
    </div>
  );
}

export function ProvidersPage({ settings, update }: PageProps) {
  const [selectedId, setSelectedId] = useState(() => settings.providers.find(p => !isBuiltInProvider(p))?.id
    ?? settings.providers.find(p => p.kind === 'bilibili')?.id ?? settings.providers[0]!.id);
  const [adding, setAdding] = useState(false);
  const selected = settings.providers.find((provider) => provider.id === selectedId) ?? settings.providers[0]!;

  const change = (patch: Partial<ProviderConfig>) => {
    const providers = settings.providers.map((provider) => (provider.id === selected.id ? { ...provider, ...patch } : provider));
    // A model taken off the list must not stay chosen somewhere, where it would go on being used.
    const kept = patch.models && new Set(patch.models.map((model) => model.id));
    const removed = kept ? selected.models.filter((model) => !kept.has(model.id)).map((model) => modelRef(selected.id, model.id)) : [];
    // With its last model gone the provider itself can no longer be used where it was chosen by name.
    if (removed.length > 0 && kept?.size === 0) removed.push(`provider:${selected.id}`);
    const followsDefault = selected.kind === 'bilibili' && patch.defaultModel &&
      settings.pageEngine === modelRef(selected.id, selected.defaultModel);
    void update({
      ...(removed.length > 0 ? dropEngines(settings, (ref) => removed.includes(ref)) : {}),
      ...(followsDefault ? { pageEngine: modelRef(selected.id, patch.defaultModel!) } : {}),
      providers,
    });
  };

  const add = (provider: ProviderConfig) => {
    void update({ providers: [...settings.providers, provider] });
    setSelectedId(provider.id);
    setAdding(false);
  };

  const remove = () => {
    if (!confirm(t('删除“{name}”？它的 API Key 和模型设置会一起删除。若网页翻译正在用它，会改用 Google 翻译。', { name: providerName(selected) }))) return;
    const gone = (ref: string) => ref === `provider:${selected.id}` || ref.startsWith(`model:${selected.id}/`);
    void update({ ...dropEngines(settings, gone), providers: settings.providers.filter((provider) => provider.id !== selected.id) });
    setSelectedId(settings.providers[0]!.id);
  };

  return (
    <>
      <PageHead title={t('提供商与模型')} desc={t('添加翻译服务和模型。每个提供商可以配多个 API Key，失效时自动换下一个。')} />
      <div class="split">
        <section class="card">
          <div class="list">
            {settings.providers.map((provider) => (
              <button
                type="button"
                key={provider.id}
                data-provider={provider.id}
                class={`list-item${provider.id === selected.id ? ' on' : ''}`}
                onClick={() => setSelectedId(provider.id)}
              >
                <span class={`dot${provider.enabled ? ' on' : ''}`} />
                <span class="grow">
                  <span class="truncate" style={{ display: 'block' }}>{providerName(provider)}</span>
                  <span class="muted small">
                    {isLlmProvider(provider) ? t('{n} 个模型', { n: provider.models.length }) : isBuiltInProvider(provider) ? t('免费') : t('机器翻译')}
                  </span>
                </span>
              </button>
            ))}
            <button type="button" id="addProvider" class="btn" style={{ marginTop: '6px' }} onClick={() => setAdding(true)}>
              <Icon name="plus" />
              {t('添加提供商')}
            </button>
          </div>
        </section>
        <ProviderEditor key={selected.id} provider={selected} onChange={change} onDelete={remove} />
      </div>
      {adding && <AddProviderDialog onCreate={add} onClose={() => setAdding(false)} />}
    </>
  );
}
