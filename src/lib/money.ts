// One place that decides how an amount is written, so no table has to
// invent it again. Three near-identical `native()` helpers had grown up in
// separate files (subledger-dialogs, journal-entry, and a formatMoney in
// accounts that quietly defaulted to USD), which is how the register modal
// came to print an AED debit as "$1,000.00".
//
// The rule these functions encode: NEVER show a currency symbol that the
// amount does not have. A figure is either in the currency it was entered
// in, or it is the USD translation of it, and the reader has to be able to
// tell which. Nothing here converts anything — translation happens on the
// server at each line's own stamped month rate (CLAUDE.md: "Never
// re-derive historical USD amounts from today's rate"), and a display
// helper that did FX would be inventing figures.

/** The functional reporting currency of the books. */
export const BASE_CURRENCY = 'USD';

const NBSP = '\u00a0';

/**
 * An amount in a known currency. `Intl` writes USD as "$1,000.00" and AED
 * as "AED 1,000.00", which is exactly the distinction wanted — the base
 * currency stays compact, anything else names itself.
 *
 * An unknown or malformed code falls back to "1,000.00 XYZ" rather than
 * throwing or silently dropping to a dollar sign.
 */
export function formatMoney(
  amount: number | null | undefined,
  currency: string = BASE_CURRENCY,
  opts: { decimals?: number } = {},
): string {
  const n = Number(amount) || 0;
  const code = (currency || BASE_CURRENCY).trim().toUpperCase();
  const decimals = opts.decimals ?? 2;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(n);
  } catch {
    const plain = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(n);
    return `${plain}${NBSP}${code}`;
  }
}

/**
 * An amount as ENTERED, in its own currency. Identical to formatMoney —
 * named separately because the call site is making a claim about which
 * figure it holds, and that claim is the thing worth being explicit about
 * when a native column sits beside a translated one.
 */
export function formatNative(amount: number | null | undefined, currency: string | null | undefined): string {
  return formatMoney(amount, currency || BASE_CURRENCY);
}

/** True when this amount is in something other than the reporting currency. */
export function isForeign(currency: string | null | undefined, base: string = BASE_CURRENCY): boolean {
  const code = (currency || base).trim().toUpperCase();
  return code !== base.trim().toUpperCase();
}

/** The distinct currencies present in a set of rows, base first, then A–Z. */
export function currenciesIn(
  rows: { currency?: string | null }[] | null | undefined,
  base: string = BASE_CURRENCY,
): string[] {
  const seen = new Set<string>();
  for (const r of rows || []) {
    const code = (r?.currency || base).trim().toUpperCase();
    if (code) seen.add(code);
  }
  const all = [...seen].sort();
  const b = base.trim().toUpperCase();
  return all.includes(b) ? [b, ...all.filter((c) => c !== b)] : all;
}

/** More than one currency among these rows. */
export function isMixedCurrency(rows: { currency?: string | null }[] | null | undefined, base: string = BASE_CURRENCY): boolean {
  return currenciesIn(rows, base).length > 1;
}

/**
 * The caveat for a running balance that aggregates lines of several
 * currencies. The balance itself is sound — the server translates each
 * line at its own stamped rate — but a reader watching a column of AED
 * debits produce a USD balance deserves to be told that in words rather
 * than left to infer it.
 *
 * Returns null for a single-currency register, so an ordinary USD view
 * stays clean.
 */
export function balanceBasisNote(
  rows: { currency?: string | null }[] | null | undefined,
  base: string = BASE_CURRENCY,
): string | null {
  const codes = currenciesIn(rows, base);
  if (codes.length <= 1) return null;
  const foreign = codes.filter((c) => c !== base.trim().toUpperCase());
  return (
    `Debit and Credit are in each entry's own currency (${codes.join(', ')}). ` +
    `Balance is in ${base}, translated at the rate stamped on each line when it was posted` +
    (foreign.length ? ` — ${foreign.join(' and ')} amounts are not re-converted at today's rate.` : '.')
  );
}

/**
 * The caveat for a table whose figures are ALL in the reporting currency,
 * but where some were entered in something else — the General Ledger, whose
 * API multiplies each amount by that line's stamped rate before sending it.
 *
 * This is the opposite situation to balanceBasisNote: there, the Debit and
 * Credit columns hold native amounts beside a translated balance. Here
 * every column is translated, and the thing worth saying is that the figure
 * on screen is not the number on the invoice.
 *
 * `field` names the property holding each row's source currency, because
 * the two endpoints spell it differently: the register returns the line's
 * own `currency`, the general ledger `sourceCurrency` (its `currency` would
 * be misread as applying to the already-converted debit/credit).
 */
export function translatedBasisNote(
  rows: Record<string, any>[] | null | undefined,
  field: string = 'currency',
  base: string = BASE_CURRENCY,
): string | null {
  const b = base.trim().toUpperCase();
  const foreign = [
    ...new Set(
      (rows || [])
        .map((r) => String(r?.[field] || b).trim().toUpperCase())
        .filter((c) => c && c !== b),
    ),
  ].sort();
  if (foreign.length === 0) return null;
  return `All amounts shown in ${b}. ${foreign.join(' and ')} ${foreign.length > 1 ? 'entries were' : 'entries were'} translated at the rate stamped on each line when it was posted, not at today's rate.`;
}
