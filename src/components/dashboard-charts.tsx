import React, { useMemo, useState } from 'react';
import {
  Area, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { format, parseISO, subDays, subMonths, subYears } from 'date-fns';
import { useCashFlowTrend, useTrends } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { entityLabel } from '@/lib/constants';
import { signedDomain, signedTicks, visibleValues } from '@/lib/chart-scale';
import { useTheme } from '@/lib/theme';

// Dashboard charts (2026-09-18). Both read the same derived report endpoints
// the statements use — nothing here holds its own figures.
//
//   Cash Flow Trend      /api/reports/cash-flow-trend — cash in / out per
//                        bucket plus the running cash position
//   Monthly Performance  /api/reports/trends — revenue / expenses / net
//
// Colours are fixed to the palette in the brief: emerald in, rose out, blue
// for the net line and Net Profit bar.
const IN = '#10B981';
const OUT = '#F43F5E';
const NET = '#3B82F6';
// A month that lost money is drawn in the expense colour rather than the
// profit blue. The bar already points downwards, but colour carries the
// sign at a glance and survives a small chart where the direction does not.
const LOSS = '#E11D48';
// Chart furniture is theme-dependent: an #E2E8F0 gridline is invisible on
// a dark card, and a #64748B axis label is barely legible there. The data
// colours above are NOT switched -- emerald/rose/blue carry meaning and
// read on both canvases -- only the grid, axis and baseline are.
const CHROME = {
  light: { grid: '#E2E8F0', axis: '#64748B', zero: '#94A3B8', cursor: 'rgba(148,163,184,0.12)' },
  dark: { grid: '#1E293B', axis: '#94A3B8', zero: '#64748B', cursor: 'rgba(148,163,184,0.10)' },
} as const;

/** Grid / axis / baseline colours for the theme currently painted. */
function useChartChrome() {
  const { resolved } = useTheme();
  return CHROME[resolved] ?? CHROME.light;
}

const money = (amount: number, currency: string, decimals = 0) => {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: decimals }).format(amount);
  } catch {
    return `${amount.toFixed(decimals)} ${currency}`;
  }
};

/** Compact axis ticks: 12.5k / 1.2M, with the currency symbol left to the tooltip. */
const compact = (value: number) => {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${Math.round(value / 1000)}k`;
  return String(Math.round(value));
};

const bucketLabel = (bucket: string, granularity: 'day' | 'month') => {
  try {
    return granularity === 'day'
      ? format(parseISO(bucket), 'd MMM')
      : format(parseISO(`${bucket}-01`), 'MMM yy');
  } catch {
    return bucket;
  }
};

/** Frosted tooltip shared by both charts. */
function GlassTooltip({ title, rows, currency }: { title: string; rows: { label: string; value: number; color: string }[]; currency: string }) {
  return (
    <div className="rounded-lg border border-white/20 bg-slate-900/80 px-3 py-2 text-white shadow-lg backdrop-blur-md" data-chart-tooltip>
      <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-white/70">{title}</div>
      <div className="space-y-0.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-4 text-xs">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ background: r.color }} />
              {r.label}
            </span>
            <span className="font-mono font-semibold tabular-nums">{money(r.value, currency, 2)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// The three Monthly Performance measures, in draw order. One list drives
// the legend, the bars, the axis domain and the tooltip rows, so they
// cannot drift apart.
const SERIES = [
  { key: 'revenue', label: 'Revenue', color: IN },
  { key: 'expenses', label: 'Expense', color: OUT },
  { key: 'netIncome', label: 'Net Profit / Loss', color: NET },
] as const;

const RANGES = [
  { key: '3M', label: '3M', months: 3 },
  { key: '6M', label: '6M', months: 6 },
  { key: '1Y', label: '1Y', months: 12 },
] as const;
type RangeKey = typeof RANGES[number]['key'];

export function CashFlowTrendCard({ entityId, currency, asOfDate }: { entityId?: number; currency: string; asOfDate: string }) {
  const chrome = useChartChrome();
  const [range, setRange] = useState<RangeKey>('6M');
  const startDate = useMemo(() => {
    const months = RANGES.find((r) => r.key === range)!.months;
    return format(subMonths(parseISO(asOfDate), months), 'yyyy-MM-01');
  }, [range, asOfDate]);

  const { data, isLoading } = useCashFlowTrend({ entityId, startDate, endDate: asOfDate, currency, granularity: 'month' });
  const series = useMemo(
    () => (data?.series || []).map((p) => ({ ...p, label: bucketLabel(p.bucket, data?.granularity || 'month') })),
    [data],
  );
  const hasActivity = series.some((p) => p.cashIn !== 0 || p.cashOut !== 0);

  return (
    <Card className="flex h-full flex-col border-border shadow-sm" data-chart="cash-flow-trend">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-2">
        <div>
          <CardTitle className="text-sm font-semibold">Cash Flow Trend</CardTitle>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Cash in and out of the bank accounts, with the running position — in {currency}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1 rounded-md bg-muted p-0.5" role="group" aria-label="Time period">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setRange(r.key)}
              aria-pressed={range === r.key}
              data-range={r.key}
              className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                range === r.key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-end px-2 pb-3">
        {isLoading ? (
          <Skeleton className="h-[260px] w-full" />
        ) : !hasActivity ? (
          <div className="flex h-[260px] items-center justify-center text-sm text-muted-foreground" data-chart-empty>
            No cash movement posted in this period
          </div>
        ) : (
          // ComposedChart, not AreaChart: an AreaChart silently drops a
          // <Line> child, so the net-position stroke never rendered.
          <ResponsiveContainer width="100%" height={260}>
            <ComposedChart data={series} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
              <defs>
                <linearGradient id="cashInFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={IN} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={IN} stopOpacity={0} />
                </linearGradient>
                <linearGradient id="cashOutFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={OUT} stopOpacity={0.3} />
                  <stop offset="100%" stopColor={OUT} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke={chrome.grid} vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: chrome.axis }} tickLine={false} axisLine={{ stroke: chrome.grid }} minTickGap={16} />
              <YAxis tick={{ fontSize: 11, fill: chrome.axis }} tickLine={false} axisLine={false} width={52} tickFormatter={compact} />
              <Tooltip
                cursor={{ stroke: chrome.grid }}
                content={({ active, payload, label }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as any;
                  return (
                    <GlassTooltip
                      title={String(label)}
                      currency={currency}
                      rows={[
                        { label: 'Cash In', value: p.cashIn, color: IN },
                        { label: 'Cash Out', value: p.cashOut, color: OUT },
                        { label: 'Net Flow', value: p.net, color: NET },
                        { label: 'Position', value: p.position, color: '#94A3B8' },
                      ]}
                    />
                  );
                }}
              />
              <Area type="monotone" dataKey="cashIn" name="Cash In" stroke={IN} strokeWidth={2} fill="url(#cashInFill)" />
              <Area type="monotone" dataKey="cashOut" name="Cash Out" stroke={OUT} strokeWidth={2} fill="url(#cashOutFill)" />
              {/* Net cash position across the period. */}
              <Line type="monotone" dataKey="position" name="Net Position" stroke={NET} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
            </ComposedChart>
          </ResponsiveContainer>
        )}
        <div className="flex flex-wrap items-center gap-4 px-2 pt-1 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: IN }} /> Cash In</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: OUT }} /> Cash Out</span>
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded" style={{ background: NET }} /> Net Position</span>
        </div>
      </CardContent>
    </Card>
  );
}

export function MonthlyPerformanceCard({
  entities,
  entityId,
  onEntityChange,
  currencyOf,
  asOfDate,
  allowConsolidated,
}: {
  entities: any[];
  /** '' = all entities consolidated. */
  entityId: string;
  onEntityChange: (id: string) => void;
  /** The currency figures are shown in for a given entity selection. */
  currencyOf: (entityId: string) => string;
  asOfDate: string;
  allowConsolidated: boolean;
}) {
  const chrome = useChartChrome();
  const currency = currencyOf(entityId);
  // Jan–Dec of the year being viewed, so the twelve bars are a calendar year
  // rather than a rolling window.
  const year = asOfDate.slice(0, 4);
  const { data, isLoading } = useTrends({
    entityId: entityId ? Number(entityId) : undefined,
    startDate: `${year}-01-01`,
    endDate: asOfDate,
    currency,
  });
  // /reports/trends only returns months that have postings; the twelve
  // months are padded here so the axis always reads Jan → Dec.
  const series = useMemo(() => {
    const byMonth = new Map((data?.series || []).map((p) => [p.month, p]));
    return Array.from({ length: 12 }, (_, i) => {
      const month = `${year}-${String(i + 1).padStart(2, '0')}`;
      const p = byMonth.get(month);
      return {
        month,
        label: format(parseISO(`${month}-01`), 'MMM'),
        revenue: p?.revenue ?? 0,
        expenses: p?.expenses ?? 0,
        netIncome: p?.netIncome ?? 0,
      };
    });
  }, [data, year]);
  const hasActivity = series.some((p) => p.revenue !== 0 || p.expenses !== 0);

  // Legend toggles (2026-12-21). Clicking a legend item hides that series.
  // Kept as a Set of dataKeys so the same state drives the <Bar hide>, the
  // axis domain and the tooltip rows — one source, no chance of a hidden
  // bar still appearing in the tooltip.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      // Refuse to hide the last visible series: an empty chart is not a
      // state worth being able to reach by clicking.
      if (next.has(key)) next.delete(key);
      else if (next.size < SERIES.length - 1) next.add(key);
      return next;
    });

  // The axis is computed from the visible series only, and always contains
  // zero so the net bar is read against a real baseline.
  // Domain and ticks come from the same computation, so the axis bounds and
  // its labels cannot disagree.
  const { domain, ticks } = useMemo(() => {
    const values = visibleValues(series, SERIES.map((x) => x.key), hidden);
    return { domain: signedDomain(values), ticks: signedTicks(values) };
  }, [series, hidden]);

  return (
    <Card className="flex h-full flex-col border-border shadow-sm" data-chart="monthly-performance">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-2">
        <div>
          <CardTitle className="text-sm font-semibold">Monthly Performance</CardTitle>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {year} · revenue and expense side by side, net profit/loss against the zero line — in {currency}
          </p>
          {/* Clickable legend: each item toggles its series. */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1" data-performance-legend>
            {SERIES.map((sx) => {
              const off = hidden.has(sx.key);
              return (
                <button
                  key={sx.key}
                  type="button"
                  onClick={() => toggle(sx.key)}
                  aria-pressed={!off}
                  data-series={sx.key}
                  data-series-hidden={off || undefined}
                  title={off ? `Show ${sx.label}` : `Hide ${sx.label}`}
                  className={`flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-muted ${
                    off ? 'text-muted-foreground/50' : 'text-muted-foreground'
                  }`}
                >
                  <span
                    className="size-2 rounded-sm transition-opacity"
                    style={{ background: sx.color, opacity: off ? 0.25 : 1 }}
                  />
                  <span className={off ? 'line-through' : undefined}>{sx.label}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="w-[190px] shrink-0">
          <Select value={entityId || '__all'} onValueChange={(v) => onEntityChange(v === '__all' ? '' : v)}>
            <SelectTrigger className="h-8 text-xs" aria-label="Filter Entity" data-performance-entity>
              <SelectValue placeholder="All Consolidated" />
            </SelectTrigger>
            <SelectContent>
              {allowConsolidated && <SelectItem value="__all">All Consolidated</SelectItem>}
              {entities.map((e) => (
                <SelectItem key={e.id} value={String(e.id)}>
                  {entityLabel(e.name)}{e.functionalCurrency && e.functionalCurrency !== 'USD' ? ` (${e.functionalCurrency})` : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-end px-2 pb-3">
        {isLoading ? (
          <Skeleton className="h-[260px] w-full" />
        ) : !hasActivity ? (
          <div className="flex h-[260px] items-center justify-center text-sm text-muted-foreground" data-chart-empty>
            No posted revenue or expenses in {year}
          </div>
        ) : (
          // Grouped, not stacked (2026-12-21). These three are separate
          // measures, not parts of a whole -- net profit IS revenue minus
          // expenses, so stacking them added a total height that meant
          // nothing, and a loss had nowhere to go but upwards. Side by side
          // above zero, with net free to cross the baseline.
          <ResponsiveContainer width="100%" height={260}>
            {/* Tight gaps on purpose: grouping puts THREE bars in each month
                  where the old stacked chart had one, so 36 bars share the
                  width 12 used to. At the generous spacing a stacked chart
                  can afford, each bar came out 2px wide. */}
              <BarChart data={series} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barCategoryGap="8%" barGap={1}>
              <CartesianGrid strokeDasharray="3 3" stroke={chrome.grid} vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: chrome.axis }}
                tickLine={false}
                axisLine={{ stroke: chrome.grid }}
                minTickGap={8}
              />
              <YAxis
                tick={{ fontSize: 11, fill: chrome.axis }}
                tickLine={false}
                axisLine={false}
                width={56}
                tickFormatter={compact}
                domain={domain}
                ticks={ticks}
                allowDataOverflow={false}
              />
              <Tooltip
                cursor={{ fill: chrome.cursor }}
                content={({ active, payload, label }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as any;
                  // Only the series actually on screen, so the tooltip never
                  // reports a figure the reader has switched off.
                  const rows = SERIES.filter((sx) => !hidden.has(sx.key)).map((sx) => ({
                    label: sx.key === 'netIncome' && p.netIncome < 0 ? 'Net Loss' : sx.label,
                    value: p[sx.key] ?? 0,
                    color: sx.key === 'netIncome' && p.netIncome < 0 ? LOSS : sx.color,
                  }));
                  return <GlassTooltip title={String(label)} currency={currency} rows={rows} />;
                }}
              />
              {/* The baseline the net bar is read against. Drawn after the
                  grid and before the bars so it sits above the gridlines but
                  under the data. */}
              <ReferenceLine y={0} stroke={chrome.zero} strokeDasharray="4 4" strokeWidth={1.5} ifOverflow="extendDomain" />
              <Bar
                dataKey="revenue"
                name="Revenue"
                fill={IN}
                hide={hidden.has('revenue')}
                isAnimationActive={false}
              />
              <Bar
                dataKey="expenses"
                name="Expense"
                fill={OUT}
                hide={hidden.has('expenses')}
                isAnimationActive={false}
              />
              {/* Signed: Recharts draws a negative value downwards from the
                  zero line on its own. The per-cell colour carries the sign
                  as well as the direction. */}
              <Bar
                dataKey="netIncome"
                name="Net Profit / Loss"
                hide={hidden.has('netIncome')}
                isAnimationActive={false}
              >
                {series.map((p) => (
                  <Cell key={p.month} fill={p.netIncome < 0 ? LOSS : NET} data-net-sign={p.netIncome < 0 ? 'loss' : 'profit'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
  );
}
