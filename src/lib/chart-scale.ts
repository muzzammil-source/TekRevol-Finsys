// Y-axis domain for a chart that can go below zero (2026-12-21).
//
// Recharts will compute its own domain, but it does two things that are
// wrong for the Monthly Performance chart:
//
//  1. With every value positive it starts the axis at 0 and never shows a
//     zero line worth the name; with a loss present it picks a ragged
//     minimum like -41,237 and prints that as a tick.
//  2. It recomputes from whatever series are currently visible. Toggling
//     Revenue off would rescale the whole chart under the reader, so a
//     bar that did not change appears to.
//
// So the domain is computed here from the values actually on screen,
// rounded out to a round number, and always containing zero — because a
// profit/loss bar is read against that baseline and an axis that excludes
// it would be a lie about the sign.

/** The step the domain is rounded out to: 1, 2 or 5 x a power of ten. */
export function niceStep(span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(span)));
  const norm = span / pow;
  if (norm <= 1) return pow;
  if (norm <= 2) return 2 * pow;
  if (norm <= 5) return 5 * pow;
  return 10 * pow;
}

/**
 * A domain containing every value and zero, with BOTH bounds on the same
 * round step — so the ticks come out evenly spaced.
 *
 * Rounding each bound independently is not enough: a max of 82,000 and a
 * min of -44,000 round to 100,000 and -50,000, and Recharts then divides
 * that 150,000 span into its default tick count and prints 100k / 30k /
 * -10k / -50k. The gaps are 70k, 40k, 40k. Snapping both ends to a shared
 * step and handing Recharts the tick list keeps them equal.
 *
 * An empty set (every series hidden) still returns a usable axis rather
 * than [0, 0], which Recharts renders as a single squashed line.
 */
export function signedDomain(values: number[], targetTicks = 5): [number, number] {
  const { min, max } = scale(values, targetTicks);
  return [min, max];
}

/** The evenly spaced ticks for that domain, always including zero. */
export function signedTicks(values: number[], targetTicks = 5): number[] {
  const { min, max, step } = scale(values, targetTicks);
  const out: number[] = [];
  // Walk by index rather than accumulating, so floating-point drift cannot
  // turn a zero tick into 1e-12 and print "0.000000000001".
  const count = Math.round((max - min) / step);
  for (let i = 0; i <= count; i += 1) out.push(round(min + i * step));
  return out;
}

/** Shared bounds + step, so the domain and its ticks cannot disagree. */
function scale(values: number[], targetTicks: number) {
  const finite = (values || []).filter((v) => Number.isFinite(v));
  if (finite.length === 0) return { min: 0, max: 1, step: 1 };

  // Zero is always in the domain: the net bar is read against it.
  const rawMax = Math.max(0, ...finite);
  const rawMin = Math.min(0, ...finite);
  if (rawMax === 0 && rawMin === 0) return { min: 0, max: 1, step: 1 };

  const intervals = Math.max(2, targetTicks);
  const step = niceStep((rawMax - rawMin) / intervals) || 1;
  const max = Math.ceil(rawMax / step) * step;
  const min = Math.floor(rawMin / step) * step;
  if (max === min) return { min, max: min + step, step };
  return { min: round(min), max: round(max), step };
}

/** Kill binary-float noise like 30000.000000000004. */
function round(n: number) {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * The values a domain should cover, given which series the reader has
 * switched off via the legend. Keys name fields on each row.
 */
export function visibleValues<T extends Record<string, any>>(
  rows: T[],
  keys: string[],
  hidden: ReadonlySet<string>,
): number[] {
  const out: number[] = [];
  for (const row of rows || []) {
    for (const key of keys) {
      if (hidden.has(key)) continue;
      const v = Number(row?.[key]);
      if (Number.isFinite(v)) out.push(v);
    }
  }
  return out;
}
