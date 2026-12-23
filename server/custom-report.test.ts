import { test } from "node:test";
import assert from "node:assert/strict";
import {
  METRICS, applySign, isMetricKey, metricDef, resolveRow, rollUp,
  validateReportInput, validateRowInput,
  type ReportRow, type ResolveContext,
} from "./custom-report";

const row = (over: Partial<ReportRow> = {}): ReportRow => ({
  id: 1, sectionId: 1, label: "Row", sortOrder: 0,
  source: "live", liveKind: "account", accountId: 10, metricKey: null,
  manualValue: null, note: null, signMode: "raw",
  valueUpdatedAt: null, valueUpdatedBy: null, ...over,
});

const ctx = (over: Partial<ResolveContext> = {}): ResolveContext => ({
  accountBalance: () => 1000,
  metric: () => 500,
  ...over,
});

// --- the rule the module exists for ------------------------------------

test("a live row takes its figure from the context, never from the row", () => {
  // The stored row carries a stale manualValue; a LIVE row must ignore it.
  const r = row({ source: "live", manualValue: 999999 });
  const out = resolveRow(r, ctx({ accountBalance: () => 4242 }));
  assert.equal(out.value, 4242);
  assert.equal(out.resolvedFrom, "live");
});

test("the same row resolves differently when the books change", () => {
  const r = row();
  assert.equal(resolveRow(r, ctx({ accountBalance: () => 100 })).value, 100);
  assert.equal(resolveRow(r, ctx({ accountBalance: () => 250 })).value, 250);
});

test("every resolved row says which source it came from", () => {
  assert.equal(resolveRow(row(), ctx()).resolvedFrom, "live");
  assert.equal(resolveRow(row({ source: "manual", manualValue: 5 }), ctx()).resolvedFrom, "manual");
  assert.equal(resolveRow(row({ source: "manual" }), ctx()).resolvedFrom, "unresolved");
});

// --- not inventing figures ---------------------------------------------

test("a manual row with no value entered is awaiting input, not zero", () => {
  const out = resolveRow(row({ source: "manual", manualValue: null }), ctx());
  assert.equal(out.value, null, "must not report 0.00 for a figure nobody entered");
  assert.match(out.error ?? "", /No value entered/);
});

test("a manual zero IS a real figure and survives", () => {
  const out = resolveRow(row({ source: "manual", manualValue: 0 }), ctx());
  assert.equal(out.value, 0);
  assert.equal(out.error, null);
});

test("a live row pointing at a deleted account reports broken, not zero", () => {
  const out = resolveRow(row(), ctx({ accountBalance: () => null }));
  assert.equal(out.value, null);
  assert.match(out.error ?? "", /no longer exists/);
});

test("an unconfigured row is an error rather than a silent zero", () => {
  for (const r of [
    row({ liveKind: "account", accountId: null }),
    row({ liveKind: "metric", metricKey: null }),
    row({ liveKind: null }),
    row({ liveKind: "metric", metricKey: "notAMetric" }),
  ]) {
    const out = resolveRow(r, ctx());
    assert.equal(out.value, null, `${JSON.stringify(r.liveKind)}/${r.metricKey} should not resolve`);
    assert.ok(out.error, "an unresolvable row must explain itself");
  }
});

test("a NaN manual value does not become a figure", () => {
  const out = resolveRow(row({ source: "manual", manualValue: NaN }), ctx());
  assert.equal(out.value, null);
});

// --- metrics ------------------------------------------------------------

test("a metric row reads the named metric", () => {
  const out = resolveRow(row({ liveKind: "metric", metricKey: "netIncome", accountId: null }),
    ctx({ metric: (k) => (k === "netIncome" ? 7777 : 0) }));
  assert.equal(out.value, 7777);
});

test("the metric registry is self-consistent", () => {
  for (const m of METRICS) {
    assert.ok(isMetricKey(m.key));
    assert.equal(metricDef(m.key)?.label, m.label);
    assert.ok(["pnl", "bs"].includes(m.statement));
  }
  assert.equal(new Set(METRICS.map((m) => m.key)).size, METRICS.length, "duplicate metric key");
});

// --- sign ---------------------------------------------------------------

test("natural sign flips credit-normal figures so revenue reads positive", () => {
  // Revenue sits as a credit, i.e. negative in debit-minus-credit terms.
  assert.equal(applySign(-5000, "natural", true), 5000);
  // An expense is debit-normal and already positive.
  assert.equal(applySign(3000, "natural", false), 3000);
  assert.equal(applySign(-5000, "raw", true), -5000);
  assert.equal(applySign(5000, "negate", false), -5000);
});

// --- roll-up ------------------------------------------------------------

const sections = [
  { id: 1, label: "Income", sortOrder: 0, subtotal: true },
  { id: 2, label: "Costs", sortOrder: 1, subtotal: true },
  { id: 3, label: "Memo", sortOrder: 2, subtotal: false },
];

const resolved = (id: number, sectionId: number | null, value: number | null, error: string | null = null) => ({
  ...row({ id, sectionId }), value, error,
  resolvedFrom: (value === null ? "unresolved" : "live") as "live" | "manual" | "unresolved",
});

test("sections subtotal their own rows and the grand total adds them up", () => {
  const out = rollUp(sections, [resolved(1, 1, 1000), resolved(2, 1, 500), resolved(3, 2, -300)]);
  const [income, costs] = out.sections;
  assert.equal(income.subtotalValue, 1500);
  assert.equal(costs.subtotalValue, -300);
  assert.equal(out.grandTotal, 1200);
});

test("a section flagged subtotal:false is shown but kept out of the total", () => {
  const out = rollUp(sections, [resolved(1, 1, 1000), resolved(2, 3, 99999)]);
  assert.equal(out.sections[2].subtotalValue, 99999, "the memo section still subtotals for display");
  assert.equal(out.grandTotal, 1000, "but it must not reach the grand total");
});

test("a section whose rows all failed subtotals to null, not zero", () => {
  const out = rollUp(sections, [resolved(1, 1, null, "boom"), resolved(2, 1, null, "boom")]);
  assert.equal(out.sections[0].subtotalValue, null, "0.00 would look like a real total of nothing");
  assert.equal(out.hasErrors, true);
});

test("a partial section totals what worked and still flags the error", () => {
  const out = rollUp(sections, [resolved(1, 1, 400), resolved(2, 1, null, "deleted account")]);
  assert.equal(out.sections[0].subtotalValue, 400);
  assert.equal(out.hasErrors, true, "a partial total must never look authoritative");
});

test("an empty report has a null grand total rather than 0.00", () => {
  assert.equal(rollUp(sections, []).grandTotal, null);
  assert.equal(rollUp([], []).grandTotal, null);
});

test("rows whose section was deleted are surfaced, not dropped", () => {
  const out = rollUp(sections, [resolved(1, 1, 100), resolved(2, 99, 50), resolved(3, null, 25)]);
  assert.equal(out.orphanRows.length, 2, "a row must never vanish because its section went away");
  assert.equal(out.grandTotal, 100);
});

test("sections and rows come back in their declared order", () => {
  const out = rollUp(
    [{ id: 9, label: "B", sortOrder: 1, subtotal: true }, { id: 8, label: "A", sortOrder: 0, subtotal: true }],
    [{ ...resolved(5, 8, 1), sortOrder: 2 }, { ...resolved(6, 8, 2), sortOrder: 0 }],
  );
  assert.deepEqual(out.sections.map((s) => s.label), ["A", "B"]);
  assert.deepEqual(out.sections[0].rows.map((r) => r.id), [6, 5]);
});

test("money sums stay at the cent", () => {
  const out = rollUp(sections, [resolved(1, 1, 0.1), resolved(2, 1, 0.2)]);
  assert.equal(out.sections[0].subtotalValue, 0.3);
});

// --- validation ---------------------------------------------------------

test("a report needs a name and a period that runs forwards", () => {
  assert.equal(validateReportInput({ name: "Q4", periodStart: "2026-10-01", periodEnd: "2026-12-31" }), null);
  assert.match(validateReportInput({ name: "  ", periodStart: "2026-10-01", periodEnd: "2026-12-31" })!, /needs a name/);
  assert.match(validateReportInput({ name: "x", periodStart: "2026-12-31", periodEnd: "2026-10-01" })!, /starts after it ends/);
  assert.match(validateReportInput({ name: "x", periodStart: "Oct 2026", periodEnd: "2026-12-31" })!, /YYYY-MM-DD/);
  assert.match(validateReportInput({ name: "x".repeat(121), periodStart: "2026-01-01", periodEnd: "2026-12-31" })!, /too long/);
});

test("a row must declare a usable source", () => {
  assert.equal(validateRowInput({ label: "Cash", source: "live", liveKind: "account", accountId: 4 }), null);
  assert.equal(validateRowInput({ label: "NI", source: "live", liveKind: "metric", metricKey: "netIncome" }), null);
  assert.equal(validateRowInput({ label: "Est", source: "manual", manualValue: 12.5 }), null);
  assert.equal(validateRowInput({ label: "Est", source: "manual", manualValue: null }), null, "a blank manual row is allowed, it is just unresolved");
  assert.match(validateRowInput({ label: "", source: "manual" })!, /needs a label/);
  assert.match(validateRowInput({ label: "x", source: "live", liveKind: "account" })!, /Pick an account/);
  assert.match(validateRowInput({ label: "x", source: "live", liveKind: "metric", metricKey: "nope" })!, /Pick a metric/);
  assert.match(validateRowInput({ label: "x", source: "live" })!, /account or a metric/);
  assert.match(validateRowInput({ label: "x", source: "whatever" })!, /"live" or "manual"/);
  assert.match(validateRowInput({ label: "x", source: "manual", manualValue: "abc" })!, /must be a number/);
  assert.match(validateRowInput({ label: "x", source: "manual", signMode: "sideways" })!, /sign mode/);
});
