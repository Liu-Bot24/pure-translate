import { Fragment, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import type { UsageReportResponse } from '@/lib/messages';
import { dayBefore, localDay, STAGE_LABELS, type UsageRow } from '@/lib/usage-log';
import {
  averageLatency,
  axisSteps,
  buildReport,
  compact,
  duration,
  METRIC_LABELS,
  money,
  seriesOrder,
  sum,
  type DetailRow,
  type Metric,
  type Report,
  type Series,
} from '@/lib/usage-report';
import { Card, PageHead, Segmented } from '@/ui/components';
import { toast } from '@/ui/hooks';
import type { PageProps } from './shared';
import { options, t, type Text, uiLanguage, uiLocale } from '@/lib/i18n';

const RANGES = ['today', 'yesterday', '7', '14', '30', '90'] as const;
type Range = (typeof RANGES)[number];
const rangeLabel = (range: Range) => (range === 'today' ? t('今天') : range === 'yesterday' ? t('昨天') : t('{n} 天', { n: range }));
/** The last day a range shows and how many days it covers. */
function rangeSpan(range: Range, today: string): [string, number] {
  if (range === 'today') return [today, 1];
  if (range === 'yesterday') return [dayBefore(today, 1), 1];
  return [today, Number(range)];
}
const LOADED_DAYS = 90;
const METRICS = Object.entries(METRIC_LABELS) as [Metric, Text][];
const HEAT_LEVELS = 6;

const color = (series: Series) => `var(--series-${series.slot + 1})`;
const shortDay = (day: string) => day.slice(5);
/** A Latin name takes spaces inside Chinese. */
function metricInline(metric: Metric): string {
  const label = t(METRIC_LABELS[metric]);
  if (uiLanguage() === 'en') return label.toLowerCase();
  return /^[A-Za-z]/.test(label) ? ` ${label} ` : label;
}
const full = (value: number) => Math.round(value).toLocaleString(uiLocale());
const percent = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1).replace(/\.0$/, '')}%` : '—');

interface Tip {
  x: number;
  y: number;
  body: ComponentChildren;
}

/** One tooltip for the whole page, following the pointer. */
function useTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const show = (event: MouseEvent, body: ComponentChildren) => setTip({ x: event.clientX, y: event.clientY, body });
  const hide = () => setTip(null);
  const view = tip && (
    <div class="usage-tip" role="tooltip" style={{ left: `${Math.min(tip.x + 14, window.innerWidth - 280)}px`, top: `${tip.y + 14}px` }}>
      {tip.body}
    </div>
  );
  return { show, hide, view };
}

type TipApi = ReturnType<typeof useTip>;

/** The width an element has, kept up to date. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(element);
    setWidth(Math.floor(element.getBoundingClientRect().width));
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

function Swatch({ series }: { series: Series }) {
  return <span class="usage-swatch" style={{ background: color(series) }} />;
}

function Legend({ series }: { series: Series[] }) {
  return (
    <div class="usage-legend">
      {series.map((item) => (
        <span key={item.key} class="usage-legend-item">
          <Swatch series={item} />
          {item.label}
        </span>
      ))}
    </div>
  );
}

/** What a stack holds, largest first, for a tooltip. */
function Breakdown({ title, values, series, metric }: { title: string; values: Map<string, number>; series: Series[]; metric: Metric }) {
  const parts = series.filter((item) => (values.get(item.key) ?? 0) > 0).sort((a, b) => values.get(b.key)! - values.get(a.key)!);
  return (
    <>
      <div class="usage-tip-head">
        <span>{title}</span>
        <span>
          {full(sum(values))} {t(METRIC_LABELS[metric])}
        </span>
      </div>
      {parts.map((item) => (
        <div key={item.key} class="usage-tip-row">
          <Swatch series={item} />
          <span class="grow truncate">{item.label}</span>
          <span>{full(values.get(item.key)!)}</span>
        </div>
      ))}
    </>
  );
}

/** A bar with its far end rounded and its base square. */
function columnPath(x: number, y: number, width: number, height: number, radius: number): string {
  const r = Math.min(radius, width / 2, height);
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

function rowPath(x: number, y: number, width: number, height: number, radius: number): string {
  const r = Math.min(radius, height / 2, width);
  return `M${x},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height - r}Q${x + width},${y + height} ${x + width - r},${y + height}H${x}Z`;
}

const GAP = 2;
const CHART_HEIGHT = 300;

function DailyChart({ report, metric, tip }: { report: Report; metric: Metric; tip: TipApi }) {
  const { ref, width } = useWidth();
  const left = 56;
  const top = 24;
  const bottom = 28;
  const plotWidth = Math.max(0, width - left - 8);
  const plotHeight = CHART_HEIGHT - top - bottom;
  const totals = report.days.map((day) => sum(report.daily.get(day)!));
  const steps = axisSteps(Math.max(...totals, 0));
  const max = steps[steps.length - 1]!;
  const band = report.days.length > 0 ? plotWidth / report.days.length : 0;
  const barWidth = Math.max(2, Math.min(28, band * 0.6));
  const y = (value: number) => top + plotHeight - (value / max) * plotHeight;
  const labelEvery = Math.max(1, Math.ceil(56 / Math.max(band, 1)));
  const showTotals = band >= 44;
  return (
    <div ref={ref} class="usage-chart">
      {width > 0 && (
        <svg width={width} height={CHART_HEIGHT} role="img" aria-label={t('每日{metric}', { metric: t(METRIC_LABELS[metric]) })}>
          {steps.map((value) => (
            <g key={value}>
              <line x1={left} x2={left + plotWidth} y1={y(value)} y2={y(value)} class={value === 0 ? 'usage-base' : 'usage-grid'} />
              <text x={left - 8} y={y(value) + 4} text-anchor="end" class="usage-axis">
                {compact(value)}
              </text>
            </g>
          ))}
          {report.days.map((day, index) => {
            const values = report.daily.get(day)!;
            const x = left + band * index + (band - barWidth) / 2;
            const stacked = report.series.filter((item) => (values.get(item.key) ?? 0) > 0);
            let base = top + plotHeight;
            return (
              <g key={day}>
                {stacked.map((item, position) => {
                  const height = (values.get(item.key)! / max) * plotHeight;
                  const last = position === stacked.length - 1;
                  // Each part gives up the gap above it, so parts stay apart without an outline; a
                  // part too small for that still shows as a sliver.
                  const drawn = Math.max(1, height - (last ? 0 : GAP));
                  base -= height;
                  return last ? (
                    <path key={item.key} d={columnPath(x, base, barWidth, drawn, 4)} fill={color(item)} />
                  ) : (
                    <rect key={item.key} x={x} y={base + (height - drawn)} width={barWidth} height={drawn} fill={color(item)} />
                  );
                })}
                {showTotals && totals[index]! > 0 && (
                  <text x={x + barWidth / 2} y={y(totals[index]!) - 6} text-anchor="middle" class="usage-value">
                    {compact(totals[index]!)}
                  </text>
                )}
                {index % labelEvery === 0 && (
                  <text x={left + band * index + band / 2} y={CHART_HEIGHT - 8} text-anchor="middle" class="usage-axis">
                    {shortDay(day)}
                  </text>
                )}
                <rect
                  x={left + band * index}
                  y={top}
                  width={band}
                  height={plotHeight}
                  class="usage-hit"
                  onMouseMove={(event) => tip.show(event, <Breakdown title={day} values={values} series={report.series} metric={metric} />)}
                  onMouseLeave={tip.hide}
                />
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

const STAGE_ROW = 34;
const STAGE_TOTAL = 64;

function StageChart({ report, metric, tip }: { report: Report; metric: Metric; tip: TipApi }) {
  const labelWidth = uiLanguage() === 'zh' ? 104 : 136;
  const { ref, width } = useWidth();
  const max = Math.max(...report.stages.map((stage) => sum(stage.values)), 0);
  const room = Math.max(0, width - labelWidth - STAGE_TOTAL);
  const height = report.stages.length * STAGE_ROW;
  return (
    <div ref={ref} class="usage-chart">
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={t('各用途的{metric}', { metric: t(METRIC_LABELS[metric]) })}>
          {report.stages.map((stage, row) => {
            const total = sum(stage.values);
            const parts = report.series.filter((item) => (stage.values.get(item.key) ?? 0) > 0);
            const y = row * STAGE_ROW + 7;
            const length = max > 0 ? (total / max) * room : 0;
            let x = labelWidth;
            return (
              <g key={stage.stage}>
                <text x={labelWidth - 12} y={y + 14} text-anchor="end" class="usage-label">
                  {stage.label}
                </text>
                {parts.map((item, position) => {
                  const part = total > 0 ? (stage.values.get(item.key)! / total) * length : 0;
                  const last = position === parts.length - 1;
                  const start = x;
                  x += part;
                  const drawn = Math.max(1, part - (last ? 0 : GAP));
                  return last ? (
                    <path key={item.key} d={rowPath(start, y, drawn, 20, 4)} fill={color(item)} />
                  ) : (
                    <rect key={item.key} x={start} y={y} width={drawn} height={20} fill={color(item)} />
                  );
                })}
                <text x={labelWidth + length + 8} y={y + 14} class="usage-value">
                  {compact(total)}
                </text>
                <rect
                  x={0}
                  y={row * STAGE_ROW}
                  width={width}
                  height={STAGE_ROW}
                  class="usage-hit"
                  onMouseMove={(event) => tip.show(event, <Breakdown title={stage.label} values={stage.values} series={report.series} metric={metric} />)}
                  onMouseLeave={tip.hide}
                />
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function LatencyChart({ report, tip }: { report: Report; tip: TipApi }) {
  const max = Math.max(...report.latency.map((item) => item.latency / item.timed), 0);
  return (
    <div class="usage-latency" role="table" aria-label={t('各模型的平均延迟')}>
      {report.latency.map(({ series, latency, timed }) => {
        const average = latency / timed;
        const show = (event: MouseEvent) =>
          tip.show(
            event,
            <>
              <div class="usage-tip-head">
                <span class="truncate">{series.label}</span>
                <span>{duration(average)}</span>
              </div>
              <div>{t('{n} 次成功请求', { n: full(timed) })}</div>
            </>,
          );
        return (
          <div key={series.key} class="usage-latency-row" role="row" onMouseMove={show} onMouseLeave={tip.hide}>
            <span class="usage-latency-name" role="cell">
              <Swatch series={series} />
              <span class="truncate">{series.label}</span>
            </span>
            <span class="usage-latency-track" role="cell">
              <span class="usage-latency-bar" style={{ width: `calc((100% - 72px) * ${max > 0 ? average / max : 0})`, background: color(series) }} />
              <span class="usage-latency-value">{duration(average)}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Heatmap({ report, tip }: { report: Report; tip: TipApi }) {
  const max = Math.max(...[...report.heat.values()].flat(), 0);
  const dense = report.days.length > 31;
  const labelEvery = dense ? 7 : 1;
  const level = (value: number) => (value <= 0 || max <= 0 ? 0 : Math.max(1, Math.ceil((value / max) * HEAT_LEVELS)));
  return (
    <div class={`usage-heat${dense ? ' dense' : ''}`}>
      <span />
      {Array.from({ length: 24 }, (_, hour) => (
        <span key={hour} class="usage-heat-hour">
          {hour % 3 === 0 ? t('{hour}时', { hour }) : ''}
        </span>
      ))}
      {[...report.days].reverse().map((day, index) => (
        <Fragment key={day}>
          <span class="usage-heat-day">
            {index % labelEvery === 0 ? shortDay(day) : ''}
          </span>
          {report.heat.get(day)!.map((value, hour) => (
            <span
              key={`${day}-${hour}`}
              class={`usage-heat-cell l${level(value)}`}
              onMouseMove={(event) => tip.show(event, t('{day} {hour}时：{n} 次调用', { day: shortDay(day), hour, n: full(value) }))}
              onMouseLeave={tip.hide}
            />
          ))}
        </Fragment>
      ))}
    </div>
  );
}

type SortKey = 'stage' | 'label' | 'provider' | 'calls' | 'success' | 'latency' | 'input' | 'output' | 'chars' | 'cost';

const COLUMNS: { key: SortKey; label: Text; numeric?: boolean }[] = [
  { key: 'stage', label: '用途' },
  { key: 'label', label: '模型' },
  { key: 'provider', label: '提供商' },
  { key: 'calls', label: '调用', numeric: true },
  { key: 'success', label: '成功', numeric: true },
  { key: 'latency', label: '平均延迟', numeric: true },
  { key: 'input', label: '输入 Token', numeric: true },
  { key: 'output', label: '输出 Token', numeric: true },
  { key: 'chars', label: '字符', numeric: true },
  { key: 'cost', label: '费用', numeric: true },
];

function sortValue(row: DetailRow, key: SortKey): number | string {
  switch (key) {
    case 'stage':
      return t(STAGE_LABELS[row.stage]);
    case 'label':
    case 'provider':
      return row[key];
    case 'success':
      return row.calls > 0 ? (row.calls - row.failed) / row.calls : 0;
    case 'latency':
      // Rows with nothing timed sort below every timed one, whichever way.
      return averageLatency(row) ?? -1;
    case 'cost':
      return Object.values(row.cost).reduce((total, amount) => total + amount, 0);
    default:
      return row[key];
  }
}

function DetailTable({ rows }: { rows: DetailRow[] }) {
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: 'calls', down: true });
  const sorted = [...rows].sort((a, b) => {
    const x = sortValue(a, sort.key);
    const y = sortValue(b, sort.key);
    const order = typeof x === 'string' ? x.localeCompare(y as string, uiLocale()) : x - (y as number);
    return sort.down ? -order : order;
  });
  return (
    <div class="usage-table-wrap">
      <table class="table usage-table">
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column.key} class={column.numeric ? 'num' : ''} aria-sort={sort.key === column.key ? (sort.down ? 'descending' : 'ascending') : undefined}>
                <button
                  type="button"
                  class="usage-sort"
                  onClick={() => setSort({ key: column.key, down: sort.key === column.key ? !sort.down : !!column.numeric })}
                >
                  {t(column.label)}
                  <span class="usage-sort-mark">{sort.key === column.key ? (sort.down ? '↓' : '↑') : '↕'}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={`${row.stage}-${row.series}`}>
              <td>{t(STAGE_LABELS[row.stage])}</td>
              <td class={row.series.endsWith('/') ? '' : 'mono'}>{row.label}</td>
              <td>{row.provider}</td>
              <td class="num">{full(row.calls)}</td>
              <td class="num">{percent(row.calls - row.failed, row.calls)}</td>
              <td class="num">{row.timed ? duration(row.latency / row.timed) : '—'}</td>
              <td class="num">{row.input ? full(row.input) : '—'}</td>
              <td class="num">{row.output ? full(row.output) : '—'}</td>
              <td class="num">{row.chars ? full(row.chars) : '—'}</td>
              <td class="num">{row.unpriced ? <span class="muted">{t('未设单价')}</span> : money(row.cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div class="usage-tile">
      <div class="usage-tile-label">{label}</div>
      <div class="usage-tile-value">{value}</div>
      <div class="usage-tile-sub">{sub}</div>
    </div>
  );
}

export function UsagePage({ settings }: PageProps) {
  const [range, setRange] = useState<Range>('14');
  const [metric, setMetric] = useState<Metric | null>(null);
  const [rows, setRows] = useState<UsageRow[] | null>(null);
  const [today, setToday] = useState(() => localDay(Date.now()));
  const tip = useTip();

  const load = async () => {
    const now = localDay(Date.now());
    const response = (await browser.runtime.sendMessage({ type: 'usageReport', since: dayBefore(now, LOADED_DAYS - 1) })) as UsageReportResponse | undefined;
    if (!response?.ok) {
      toast(response?.error ?? t('读取用量统计失败'), true);
      setRows([]);
      return;
    }
    setToday(now);
    // A later day than today comes from a clock or time zone that moved back; it shows nowhere.
    setRows(response.rows.filter((row) => row.day <= now));
  };
  useEffect(() => {
    void load();
  }, []);

  const clear = async () => {
    if (!confirm(t('清空全部用量统计？已记录的调用次数、Token 和费用都会删除，无法恢复。'))) return;
    const response = (await browser.runtime.sendMessage({ type: 'clearUsage' })) as UsageReportResponse | undefined;
    if (response?.ok) toast(t('已清空'));
    else toast(response?.error ?? t('清空失败'), true);
    await load();
  };

  const order = useMemo(() => (rows ? seriesOrder(rows, settings) : []), [rows, settings]);
  const hasTokens = useMemo(() => !!rows?.some((row) => row.input + row.output > 0), [rows]);
  const shownMetric: Metric = metric ?? (hasTokens ? 'tokens' : 'calls');
  const report = useMemo(() => {
    if (!rows) return null;
    const [last, count] = rangeSpan(range, today);
    return buildReport(rows, settings, last, count, shownMetric, order);
  }, [rows, settings, today, range, shownMetric, order]);

  const head = (
    <PageHead title={t('用量统计')} desc={t('记录翻译、读页面和测试的用量，不记网页内容和地址。费用按当前单价估算。')} />
  );
  if (!report) return head;
  const { totals } = report;
  const anyPriced = report.pricedCalls > 0;
  const tokens = totals.input + totals.output;
  const empty = totals.calls === 0 && totals.reused === 0;

  return (
    <>
      {head}
      <div class="usage-bar">
        <Segmented<Range> value={range} options={RANGES.map((item) => [item, rangeLabel(item)] as const)} onChange={setRange} />
        <span class="grow" />
        <button type="button" class="btn" onClick={() => void load()}>{t('刷新')}</button>
        <button type="button" id="clearUsage" class="btn danger" onClick={() => void clear()}>{t('清空统计')}</button>
      </div>

      <div class="usage-tiles">
        <Tile label={t('调用')} value={full(totals.calls)} sub={totals.calls ? t('成功 {share} · {n} 天有调用', { share: percent(totals.calls - totals.failed, totals.calls), n: totals.activeDays }) : t('这段时间没有发出请求')} />
        <Tile label={t('Token')} value={compact(tokens)} sub={tokens ? t('输入 {input} · 输出 {output}', { input: compact(totals.input), output: compact(totals.output) }) : t('暂无 Token 记录')} />
        <Tile label={t('字符')} value={compact(totals.chars)} sub={t('仅统计机器翻译')} />
        <Tile
          label={t('复用译文')}
          value={t('{n} 段', { n: full(totals.reused) })}
          sub={t('已有译文，不再请求')}
        />
        <Tile
          label={t('费用')}
          value={anyPriced ? money(report.cost) : '—'}
          sub={!anyPriced ? t('在提供商与模型里填单价') : report.unpricedCalls ? t('{n} 次调用未设单价', { n: full(report.unpricedCalls) }) : t('按当前单价估算')}
        />
      </div>

      {empty ? (
        <Card>
          <div class="empty">{t('这段时间还没有用量记录。')}</div>
        </Card>
      ) : (
        <>
          <Card
            title={t('每日{metric}', { metric: metricInline(shownMetric) }).trim()}
            actions={<Segmented<Metric> value={shownMetric} options={options(METRICS)} onChange={setMetric} />}
          >
            <Legend series={report.series.filter((item) => report.days.some((day) => (report.daily.get(day)!.get(item.key) ?? 0) > 0))} />
            <DailyChart report={report} metric={shownMetric} tip={tip} />
          </Card>

          <Card title={t('各用途的模型用量')} desc={t('按{metric}', { metric: metricInline(shownMetric) }).trim()}>
            {report.stages.some((stage) => sum(stage.values) > 0) ? (
              <StageChart report={report} metric={shownMetric} tip={tip} />
            ) : (
              <div class="empty">{t('这段时间没有{metric}记录。', { metric: metricInline(shownMetric) })}</div>
            )}
          </Card>

          <Card title={t('各模型的平均延迟')} desc={t('成功请求从发出到收到回复的平均用时')}>
            {report.latency.length > 0 ? <LatencyChart report={report} tip={tip} /> : <div class="empty">{t('这段时间还没有延迟记录。')}</div>}
          </Card>

          <Card title={t('各时段的调用')} desc={t('每格一小时，颜色表示调用次数')}>
            <Heatmap report={report} tip={tip} />
            <div class="usage-heat-key">
              <span>{t('少')}</span>
              {Array.from({ length: HEAT_LEVELS }, (_, i) => (
                <span key={i} class={`usage-heat-cell l${i + 1}`} />
              ))}
              <span>{t('多')}</span>
            </div>
          </Card>

          <Card title={t('明细')} actions={<span class="muted small">{t('{from} 至 {to}', { from: report.days[0]!, to: report.days[report.days.length - 1]! })}</span>} flush>
            {report.detail.length > 0 ? <DetailTable rows={report.detail} /> : <div class="empty">{t('这段时间没有发出请求。')}</div>}
          </Card>
        </>
      )}
      {tip.view}
    </>
  );
}

