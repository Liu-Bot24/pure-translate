import { engineChoices, engineLabel } from '@/lib/router';
import { dropEngines } from '@/lib/rules';
import { newId, poolName, type PoolConfig, type PoolStrategy } from '@/lib/settings';
import { Card, Field, Icon, PageHead, Segmented, Select, TextInput } from '@/ui/components';
import { EngineTest, type PageProps, renamed } from './shared';
import { options, t } from '@/lib/i18n';

const STRATEGIES = [['failover', '故障切换'], ['roundRobin', '轮流分担']] as const;

function PoolEditor({ pool, settings, onChange, onDelete }: PageProps & { pool: PoolConfig; onChange: (patch: Partial<PoolConfig>) => void; onDelete: () => void }) {
  const candidates = engineChoices(settings).filter(({ ref }) => !ref.startsWith('pool:') && !pool.members.includes(ref));
  const move = (index: number, offset: number) => {
    const members = [...pool.members];
    const [item] = members.splice(index, 1);
    members.splice(index + offset, 0, item!);
    onChange({ members });
  };
  // As the field shows it: the language may have moved on by the time the field is left.
  const shownName = poolName(pool);
  return (
    <Card
      title={shownName}
      actions={
        <button type="button" class="btn ghost icon sm" aria-label={t('删除模型池 {name}', { name: poolName(pool) })} onClick={onDelete}>
          <Icon name="trash" />
        </button>
      }
    >
      <Field label={t('名称')}>
        <TextInput value={shownName} onCommit={(name) => onChange({ name: renamed(name, shownName, pool.name) })} />
      </Field>
      <Field label={t('工作方式')} hint={pool.strategy === 'failover' ? t('优先用排在前面的，失败时换下一个，稍后再切回。') : t('请求轮流发给每个模型，分摊额度和限速。')}>
        <Segmented<PoolStrategy> value={pool.strategy} options={options(STRATEGIES)} onChange={(strategy) => onChange({ strategy })} />
      </Field>
      <Field label={t('成员（{n}）', { n: pool.members.length })} block>
        <div class="stack" style={{ gap: '4px' }}>
          {pool.members.map((member, index) => (
            <div class="row" key={member} data-member={member}>
              <span class="badge">{index + 1}</span>
              <span class="grow truncate">{engineLabel(settings, member)}</span>
              <button type="button" class="btn ghost icon sm" aria-label={t('上移')} disabled={index === 0} onClick={() => move(index, -1)}>
                <Icon name="up" />
              </button>
              <button type="button" class="btn ghost icon sm" aria-label={t('下移')} disabled={index === pool.members.length - 1} onClick={() => move(index, 1)}>
                <Icon name="down" />
              </button>
              <button type="button" class="btn ghost icon sm" aria-label={t('移除')} onClick={() => onChange({ members: pool.members.filter((item) => item !== member) })}>
                <Icon name="close" />
              </button>
            </div>
          ))}
          {candidates.length > 0 && (
            <Select
              label={t('添加成员')}
              value=""
              options={[['', t('添加服务或模型…')], ...candidates.map(({ ref, label }) => [ref, label] as const)]}
              onChange={(ref) => ref && onChange({ members: [...pool.members, ref] })}
            />
          )}
        </div>
      </Field>
      <Field label={t('测试模型池')} hint={t('翻译一句示例，显示实际由谁完成。')} block>
        <EngineTest engine={pool.members.length > 0 ? `pool:${pool.id}` : ''} />
      </Field>
    </Card>
  );
}

export function PoolsPage({ settings, update }: PageProps) {
  const change = (id: string, patch: Partial<PoolConfig>) => {
    void update({ pools: settings.pools.map((pool) => (pool.id === id ? { ...pool, ...patch } : pool)) });
  };
  const add = () => {
    void update({ pools: [...settings.pools, { id: newId('pool'), name: t('模型池 {n}', { n: settings.pools.length + 1 }), strategy: 'failover', members: [] }] });
  };
  const remove = (pool: PoolConfig) => {
    if (!confirm(t('删除模型池“{name}”？', { name: poolName(pool) }))) return;
    const ref = `pool:${pool.id}`;
    const cleaned = dropEngines(settings, (engine) => engine === ref);
    void update({ ...cleaned, pools: cleaned.pools!.filter((item) => item.id !== pool.id) });
  };
  return (
    <>
      <PageHead title={t('模型池')} desc={t('把多个大模型或机器翻译组合使用，出错或限流时自动换下一个。')} />
      {settings.pools.map((pool) => (
        <PoolEditor key={pool.id} pool={pool} settings={settings} update={update} onChange={(patch) => change(pool.id, patch)} onDelete={() => remove(pool)} />
      ))}
      {settings.pools.length === 0 && <div class="card empty">{t('还没有模型池')}</div>}
      <div>
        <button type="button" id="addPool" class="btn" onClick={add}>
          <Icon name="plus" />
          {t('新建模型池')}
        </button>
      </div>
    </>
  );
}
