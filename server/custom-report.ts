// Custom Reporting — the rules, with no database and no Express in sight
// (2026-12-23). Everything here is a pure function over plain data, so the
// behaviour that decides what a reported figure IS can be tested without
// booting the server (CLAUDE.md §2).
//
// The one rule this module exists to protect:
//
//   A LIVE ROW'S VALUE IS NEVER STORED.
//
// CLAUDE.md product rule 3 says reports are always derived from
// transactional data and a computed report figure is never saved. A custom
// report is still a report. So `custom_report_rows` holds the *definition*
// of a live row -- which account, which metric -- and the figure is
// recomputed on every read. `resolveRow` below takes its numbers from a
// context the caller supplies fresh each time; there is deliberately no
// cache, no `lastValue` column and no way to write one.
//
// A MANUAL row is the exception that proves it: its number is an INPUT the
// user typed, not a derivation of the books, which is why it is stored and
// why it is badged differently in the UI. A manual row is never silently
// mixed with a live one -- `resolveRow` stamps every result with its
// source so the screen and the export can say which is which.

export type RowSource = "live" | "manual";
export type LiveKind = "account" | "metric";
/** How a row's raw figure is turned into the number shown. */
export type SignMode = "natural" | "raw" | "negate";

/**
 * The KPIs a row can point at. Declared here (not in the route) so the
 * picker, the resolver and the tests all read the same list and a typo in
 * one cannot drift from the others.
 *
 * `statement` says where the figure comes from, which is also what decides
 * whether it is a period movement or a balance as at a date:
 *   - "pnl"  -> movement between periodStart and periodEnd
 *   - "bs"   -> cumulative balance as at periodEnd
 */
export type MetricKey =
  | "revenue"
  | "expenses"
  | "grossProfit"
  | "netIncome"
  | "totalAssets"
  | "totalLiabilities"
  | "totalEquity"
  | "cashOnHand";

export type MetricDef = {
  key: MetricKey;
  label: string;
  group: "Profit & Loss" | "Balance Sheet" | "Cash";
  statement: "pnl" | "bs";
  description: string;
};

export const METRICS: readonly MetricDef[] = [
  { key: "revenue", label: "Total Revenue", group: "Profit & Loss", statement: "pnl", description: "Posted revenue for the period" },
  { key: "expenses", label: "Total Expenses", group: "Profit & Loss", statement: "pnl", description: "Posted expenses for the period" },
  { key: "grossProfit", label: "Gross Profit", group: "Profit & Loss", statement: "pnl", description: "Revenue less cost of goods sold" },
  { key: "netIncome", label: "Net Income", group: "Profit & Loss", statement: "pnl", description: "Revenue less all expenses" },
  { key: "totalAssets", label: "Total Assets", group: "Balance Sheet", statement: "bs", description: "Assets as at the period end" },
  { key: "totalLiabilities", label: "Total Liabilities", group: "Balance Sheet", statement: "bs", description: "Liabilities as at the period end" },
  { key: "totalEquity", label: "Total Equity", group: "Balance Sheet", statement: "bs", description: "Equity, including retained earnings" },
  { key: "cashOnHand", label: "Cash on Hand", group: "Cash", statement: "bs", description: "Balance of every Cash & Equivalents account" },
] as const;

const METRIC_BY_KEY = new Map(METRICS.map((m) => [m.key, m]));

export function isMetricKey(value: unknown): value is MetricKey {
  return typeof value === "string" && METRIC_BY_KEY.has(value as MetricKey);
}

export function metricDef(key: MetricKey): MetricDef | undefined {
  return METRIC_BY_KEY.get(key);
}

/** A row as stored. */
export type ReportRow = {
  id: number;
  sectionId: number | null;
  label: string;
  sortOrder: number;
  source: RowSource;
  liveKind: LiveKind | null;
  accountId: number | null;
  metricKey: string | null;
  manualValue: number | null;
  note: string | null;
  signMode: SignMode;
  valueUpdatedAt: string | null;
  valueUpdatedBy: string | null;
};

/**
 * Everything a live row needs to produce a number, supplied fresh by the
 * caller on every resolve. Both functions may return null, which is not an
 * error: a row pointing at an account with no postings in the period is a
 * legitimate zero, while a row pointing at a DELETED account has nothing to
 * say and must be reported as broken rather than as 0.00.
 */
export type ResolveContext = {
  accountBalance: (accountId: number) => number | null;
  metric: (key: MetricKey) => number | null;
};

export type ResolvedRow = ReportRow & {
  /** The figure to show, after signMode. Null when it could not be resolved. */
  value: number | null;
  /** What produced it — the UI badges on this, never on `source` alone. */
  resolvedFrom: "live" | "manual" | "unresolved";
  /** Set when a live row's target has gone away. */
  error: string | null;
};

/** Revenue, liabilities and equity are credit-normal: a natural-sign row flips them. */
export function applySign(raw: number, mode: SignMode, creditNormal: boolean): number {
  if (mode === "raw") return raw;
  if (mode === "negate") return -raw;
  return creditNormal ? -raw : raw;
}

/**
 * Resolve one row. Pure: same row plus same context always gives the same
 * answer, and nothing is written anywhere.
 */
export function resolveRow(row: ReportRow, ctx: ResolveContext): ResolvedRow {
  const base = { ...row, value: null as number | null, resolvedFrom: "unresolved" as const, error: null as string | null };

  if (row.source === "manual") {
    // A manual row that has never been given a number is "awaiting input",
    // not zero. Showing 0.00 would be inventing a figure (CLAUDE.md §7).
    if (row.manualValue === null || row.manualValue === undefined || !Number.isFinite(row.manualValue)) {
      return { ...base, error: "No value entered yet" };
    }
    return { ...base, value: row.manualValue, resolvedFrom: "manual" };
  }

  if (row.liveKind === "account") {
    if (!row.accountId) return { ...base, error: "No account selected" };
    const raw = ctx.accountBalance(row.accountId);
    if (raw === null) return { ...base, error: "The account this row points at no longer exists" };
    return { ...base, value: raw, resolvedFrom: "live" };
  }

  if (row.liveKind === "metric") {
    if (!isMetricKey(row.metricKey)) {
      return { ...base, error: row.metricKey ? `Unknown metric "${row.metricKey}"` : "No metric selected" };
    }
    const raw = ctx.metric(row.metricKey);
    if (raw === null) return { ...base, error: `"${metricDef(row.metricKey)?.label}" could not be computed` };
    return { ...base, value: raw, resolvedFrom: "live" };
  }

  return { ...base, error: "This row has no source configured" };
}

export type ReportSection = { id: number; label: string; sortOrder: number; subtotal: boolean };

export type ResolvedSection = ReportSection & {
  rows: ResolvedRow[];
  /** Null when no row in the section resolved — not 0, which would be a claim. */
  subtotalValue: number | null;
};

/**
 * Group resolved rows under their sections and subtotal each one.
 *
 * A section whose rows ALL failed subtotals to null rather than zero. A
 * section with a mix subtotals the ones that worked and the caller can see
 * from the row errors that it is partial — silently treating a broken row
 * as 0.00 would make a wrong total look authoritative.
 */
export function rollUp(sections: ReportSection[], rows: ResolvedRow[]): {
  sections: ResolvedSection[];
  orphanRows: ResolvedRow[];
  grandTotal: number | null;
  hasErrors: boolean;
} {
  const byId = new Map<number, ResolvedSection>();
  const ordered = [...sections].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  for (const s of ordered) byId.set(s.id, { ...s, rows: [], subtotalValue: null });

  const orphanRows: ResolvedRow[] = [];
  for (const r of [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)) {
    const section = r.sectionId === null ? undefined : byId.get(r.sectionId);
    if (section) section.rows.push(r);
    else orphanRows.push(r);
  }

  let grand: number | null = null;
  for (const s of byId.values()) {
    const values = s.rows.map((r) => r.value).filter((v): v is number => v !== null);
    s.subtotalValue = values.length ? round2(values.reduce((a, b) => a + b, 0)) : null;
    if (s.subtotal && s.subtotalValue !== null) grand = round2((grand ?? 0) + s.subtotalValue);
  }

  const hasErrors = rows.some((r) => r.error !== null);
  return { sections: [...byId.values()], orphanRows, grandTotal: grand, hasErrors };
}

/** Money to the cent. Keeps a sum of many rows off 1234.5600000000002. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// --- validation ---------------------------------------------------------
// The API has no zod (CLAUDE.md §6 lists server-side validation as missing),
// so these are hand-written and deliberately strict: a report definition
// with a broken period would produce figures that look real.

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function validateReportInput(input: {
  name?: unknown;
  periodStart?: unknown;
  periodEnd?: unknown;
}): string | null {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) return "A report needs a name";
  if (name.length > 120) return "That name is too long (120 characters max)";
  const start = String(input.periodStart ?? "");
  const end = String(input.periodEnd ?? "");
  if (!DATE.test(start)) return "Period start must be a YYYY-MM-DD date";
  if (!DATE.test(end)) return "Period end must be a YYYY-MM-DD date";
  if (start > end) return "The period starts after it ends";
  return null;
}

export function validateRowInput(input: {
  label?: unknown;
  source?: unknown;
  liveKind?: unknown;
  accountId?: unknown;
  metricKey?: unknown;
  manualValue?: unknown;
  signMode?: unknown;
}): string | null {
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label) return "A row needs a label";
  if (label.length > 160) return "That label is too long (160 characters max)";

  if (input.signMode !== undefined && !["natural", "raw", "negate"].includes(String(input.signMode))) {
    return "Unknown sign mode";
  }

  const source = String(input.source ?? "");
  if (source === "manual") {
    if (input.manualValue !== null && input.manualValue !== undefined && !Number.isFinite(Number(input.manualValue))) {
      return "A manual value must be a number";
    }
    return null;
  }
  if (source === "live") {
    const kind = String(input.liveKind ?? "");
    if (kind === "account") {
      return Number(input.accountId) > 0 ? null : "Pick an account for this row";
    }
    if (kind === "metric") {
      return isMetricKey(input.metricKey) ? null : "Pick a metric for this row";
    }
    return "A live row must read an account or a metric";
  }
  return 'A row must be either "live" or "manual"';
}
