import { test } from 'node:test';
import assert from 'node:assert/strict';
import { niceStep, signedDomain, visibleValues } from './chart-scale';

test('the domain always contains zero, even when every value is positive', () => {
  const [min, max] = signedDomain([100, 250, 400]);
  assert.equal(min, 0, 'a profit-only chart must still sit on the zero baseline');
  assert.ok(max >= 400);
});

test('a loss opens the axis below zero', () => {
  const [min, max] = signedDomain([5000, -2000]);
  assert.ok(min <= -2000, `min ${min} must reach the loss`);
  assert.ok(max >= 5000);
  assert.ok(min < 0 && max > 0);
});

test('an all-negative set still contains zero', () => {
  const [min, max] = signedDomain([-300, -900]);
  assert.equal(max, 0);
  assert.ok(min <= -900);
});

test('the bounds are round numbers, not ragged data values', () => {
  const [min, max] = signedDomain([41237, -18994]);
  assert.notEqual(max, 41237);
  assert.notEqual(min, -18994);
  assert.equal(max % niceStep(41237 / 4), 0);
});

test('the domain never collapses to a single line', () => {
  for (const vals of [[], [0], [0, 0, 0]]) {
    const [min, max] = signedDomain(vals);
    assert.ok(max > min, `${JSON.stringify(vals)} gave [${min}, ${max}]`);
  }
});

test('non-finite values are ignored rather than poisoning the axis', () => {
  const [min, max] = signedDomain([100, NaN, Infinity, -50]);
  assert.ok(Number.isFinite(min) && Number.isFinite(max));
  assert.ok(min <= -50 && max >= 100);
});

test('niceStep returns a 1/2/5 x power of ten', () => {
  for (const span of [0.4, 3, 7, 30, 120, 8000, 450000]) {
    const s = niceStep(span);
    const norm = s / Math.pow(10, Math.floor(Math.log10(s)));
    assert.ok([1, 2, 5, 10].includes(Math.round(norm)), `span ${span} -> step ${s}`);
  }
  assert.equal(niceStep(0), 1);
  assert.equal(niceStep(-5), 1);
});

const ROWS = [
  { revenue: 1000, expenses: 400, netIncome: 600 },
  { revenue: 200, expenses: 900, netIncome: -700 },
];

test('hiding a series drops its values from the axis', () => {
  const all = visibleValues(ROWS, ['revenue', 'expenses', 'netIncome'], new Set());
  assert.ok(all.includes(1000) && all.includes(-700));
  const noRevenue = visibleValues(ROWS, ['revenue', 'expenses', 'netIncome'], new Set(['revenue']));
  assert.ok(!noRevenue.includes(1000));
  assert.ok(noRevenue.includes(900), 'the other series survive');
});

test('hiding every series leaves a usable axis rather than a flat line', () => {
  const none = visibleValues(ROWS, ['revenue', 'expenses', 'netIncome'], new Set(['revenue', 'expenses', 'netIncome']));
  assert.deepEqual(none, []);
  const [min, max] = signedDomain(none);
  assert.ok(max > min);
});

test('a loss stays visible when only the net series is shown', () => {
  const vals = visibleValues(ROWS, ['revenue', 'expenses', 'netIncome'], new Set(['revenue', 'expenses']));
  const [min, max] = signedDomain(vals);
  assert.ok(min <= -700, 'the loss bar must still fit');
  assert.ok(max >= 600);
});

// --- evenly spaced ticks -------------------------------------------------

import { signedTicks } from './chart-scale';

test('ticks are evenly spaced — the gap is identical everywhere', () => {
  // The exact case that printed 100k / 30k / -10k / -50k on the dashboard.
  const ticks = signedTicks([82000, -44000]);
  const gaps = ticks.slice(1).map((t, i) => t - ticks[i]);
  assert.ok(gaps.length >= 3, `too few ticks: ${ticks}`);
  assert.equal(new Set(gaps.map((g) => Math.round(g))).size, 1, `uneven gaps ${gaps} from ${ticks}`);
});

test('zero is always one of the ticks, so the baseline is labelled', () => {
  for (const vals of [[82000, -44000], [500, -100], [-300, -900], [1000, 2000], [7, -3]]) {
    assert.ok(signedTicks(vals).includes(0), `${JSON.stringify(vals)} -> ${signedTicks(vals)}`);
  }
});

test('the ticks span exactly the domain, no more and no less', () => {
  const vals = [82000, -44000];
  const [min, max] = signedDomain(vals);
  const ticks = signedTicks(vals);
  assert.equal(ticks[0], min);
  assert.equal(ticks[ticks.length - 1], max);
});

test('no floating-point noise in the tick labels', () => {
  for (const vals of [[0.3, -0.1], [7, -3], [1234, -567]]) {
    for (const t of signedTicks(vals)) {
      assert.equal(t, Math.round(t * 1e6) / 1e6, `noisy tick ${t} from ${JSON.stringify(vals)}`);
    }
  }
});

test('an empty or flat set still yields a usable tick list', () => {
  for (const vals of [[], [0], [0, 0]]) {
    const ticks = signedTicks(vals);
    assert.ok(ticks.length >= 2, `${JSON.stringify(vals)} -> ${ticks}`);
  }
});
