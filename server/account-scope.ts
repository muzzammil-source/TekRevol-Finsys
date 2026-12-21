// Deciding whether an account may change the two fields that define it —
// which entity owns it, and its Main Type — and what has to happen to its
// history first. Pure functions, no database and no Express, so the rules
// can be tested directly (CLAUDE.md §2): they govern whether posted history
// stays attributable and correctly classified, which is not something to
// work out by reading a route.
//
// WHERE ENTITY ATTRIBUTION ACTUALLY LIVES, because the whole decision rests
// on it: a posted amount is attributed to an entity by its JOURNAL ENTRY
// (`journal_entries.entityId`, NOT NULL), never by the account it lands in.
// Every report filters on `je.entityId` — trial balance, balance sheet,
// P&L, general ledger, cash flow and the executive/runway figures all go
// through queryPostedLines or the general-ledger query, and none of them
// reads `accounts.entityId`. An uploaded bank statement line is likewise
// attributed through `bank_accounts.entityId` (also NOT NULL), not through
// the GL head it is categorised into.
//
// The consequence is the useful part: widening an account from one entity
// to Shared cannot move a historical figure between companies, because no
// historical figure was ever derived from the account's own entity. What
// `accounts.entityId` governs is FUTURE posting — which entities may post
// to the account (see the posting guard in index.ts: a null entity on the
// account accepts any entity on the line) — and which entity's pickers
// offer it.

export type EntityScope = number | null; // null = Shared / Master

export type ScopeChange =
  | { kind: "unchanged" }
  | { kind: "widen"; from: number }              // one entity -> Shared
  | { kind: "narrow"; to: number }               // Shared -> one entity
  | { kind: "move"; from: number; to: number };  // one entity -> a different one

export function classifyScopeChange(from: EntityScope, to: EntityScope): ScopeChange {
  const a = from ?? null;
  const b = to ?? null;
  if (a === b) return { kind: "unchanged" };
  if (a !== null && b === null) return { kind: "widen", from: a };
  if (a === null && b !== null) return { kind: "narrow", to: b };
  return { kind: "move", from: a as number, to: b as number };
}

/** What the database can see about an account's existing history. */
export type AccountHistoryFacts = {
  /** Posted journal lines in this account. */
  postedLines: number;
  /** Distinct entities that have posted to this account, from the entries. */
  postingEntityIds: number[];
  /** Entities owning bank feeds that post into this account. */
  bankFeedEntityIds: number[];
  /** Intercompany clearing heads are reported BY their owning entity. */
  isIntercompanyClearing: boolean;
};

/**
 * The reason a scope change must be refused, or null to allow it.
 *
 * Widening is allowed even with posted history: nothing historical is
 * derived from the account's own entity, so the books do not move. The two
 * exceptions are real:
 *
 *  - An intercompany clearing head IS reported by its owning entity —
 *    /api/reports/intercompany selects `a.entityId AS ownerEntityId`, and
 *    the consolidated elimination keeps any account whose entity is null
 *    for EVERY entity's scope. Blanking its entity would leave its balance
 *    ownerless and count it in every company at once.
 *
 *  - Narrowing or moving genuinely changes what the account claims to be.
 *    Narrowing is allowed only when the single target entity is already the
 *    only one with history here, so the claim stays true. Moving an account
 *    that has posted history is refused outright, as before.
 */
export function scopeChangeBlocker(change: ScopeChange, facts: AccountHistoryFacts): string | null {
  switch (change.kind) {
    case "unchanged":
      return null;

    case "widen":
      if (facts.isIntercompanyClearing) {
        return (
          "An Intercompany Clearing account is reported by the entity that owns it, and the consolidated " +
          "elimination counts a Shared account in every entity at once — so this one can't become Shared. " +
          "Create a Shared head of a different Sub-Type, or leave this account with its entity."
        );
      }
      return null;

    case "narrow": {
      const strangers = [
        ...new Set([...facts.postingEntityIds, ...facts.bankFeedEntityIds].filter((id) => id !== change.to)),
      ];
      if (strangers.length > 0) {
        const n = strangers.length;
        return (
          `This Shared account already has activity booked to ${n} other ${n === 1 ? "entity" : "entities"}, so it ` +
          `can't be narrowed to a single one — those entries would then sit in an account that claims to belong ` +
          `elsewhere. Leave it Shared, or open a new account for that entity.`
        );
      }
      return null;
    }

    case "move":
      if (facts.postedLines > 0) {
        return (
          `This account has ${facts.postedLines} posted journal line(s), so its entity can't change — that would ` +
          `reclassify past periods. Create a new account and deactivate this one instead.`
        );
      }
      return null;
  }
}

/**
 * Which entity a formerly entity-specific account's orphaned history should
 * be attributed to. Only a widening has a previous entity to fall back on;
 * everything else returns null, meaning "leave attribution alone".
 *
 * In a healthy database this finds nothing to do, because
 * `journal_entries.entityId` is NOT NULL. It exists for rows that predate
 * that constraint or point at an entity that has since been deleted: at the
 * moment the account stops naming an entity, its previous entity is the
 * last remaining evidence of where those entries belonged, so that is the
 * moment to write it down.
 */
export function attributionFallbackEntity(change: ScopeChange): number | null {
  return change.kind === "widen" ? change.from : null;
}


// ---------------------------------------------------------------------------
// MAIN TYPE
// ---------------------------------------------------------------------------
//
// Where an account's type is read, because this is the opposite situation to
// the entity rules above. `accounts.type` is NOT recorded on the journal
// line; every report reads the LIVE account row:
//
//   - queryPostedLines / queryPostedLinesMonthly select `a.type IN (...)`,
//     which is what puts a line on the Balance Sheet or in the P&L;
//   - summarizeByAccount derives the normal-balance side from `r.type`
//     (Revenue/Liability/Equity: credit increases; Asset/Expense: debit
//     increases), which is what gives the balance its sign;
//   - computeNetIncomeUsd feeds Retained Earnings from the same rows.
//
// So changing the type reclassifies every posted line in that account at
// once, with no backfill to run — which is what makes this possible at all.
// Two consequences follow, and both are real:
//
//   1. The books stay internally consistent. Debits and credits are
//      untouched, so the trial balance still foots. And moving an account
//      between the Balance Sheet and the P&L moves the SAME amount out of
//      one side of A = L + E and into Retained Earnings on the other, so the
//      Balance Sheet still balances. See typeChangeIntegrity below.
//
//   2. Prior periods are RESTATED. A P&L or Balance Sheet printed before the
//      change will not match one printed after it. That is not a bug to fix
//      here — it is the inherent meaning of reclassifying posted history, and
//      the caller is told so in the response.

export type AccountType = "Asset" | "Liability" | "Equity" | "Revenue" | "Expense";

export type TypeChange =
  | { kind: "unchanged" }
  | { kind: "reclassify"; from: string; to: string };

export function classifyTypeChange(from: string, to: string): TypeChange {
  return from === to ? { kind: "unchanged" } : { kind: "reclassify", from, to };
}

/** Which statement a type lands on. */
export function statementForType(type: string): "Balance Sheet" | "Profit & Loss" {
  return type === "Revenue" || type === "Expense" ? "Profit & Loss" : "Balance Sheet";
}

/** Credit-normal types: a credit increases the balance. */
export function isCreditNormal(type: string): boolean {
  return type === "Revenue" || type === "Liability" || type === "Equity";
}

export type AccountTypeFacts = {
  postedLines: number;
  /** A bank_accounts feed posts its cash leg here. */
  hasBankFeed: boolean;
  /** The account's current category — "Cash & Equivalents" is load-bearing. */
  category: string;
  /** "Intercompany Clearing" pairs Due From (Asset) with Due To (Liability). */
  subType: string;
};

/**
 * The reason a Main Type change must be refused, or null to allow it.
 *
 * Posted history alone is NOT a reason: the reclassification is exactly what
 * the caller asked for, and the arithmetic survives it. What is refused is a
 * change that would leave another part of the system pointing at an account
 * whose type it relies on.
 */
export function typeChangeBlocker(change: TypeChange, facts: AccountTypeFacts): string | null {
  if (change.kind === "unchanged") return null;
  const leavingAsset = change.from === "Asset" && change.to !== "Asset";

  if (facts.hasBankFeed && leavingAsset) {
    return (
      "A bank feed posts into this account, and its cash leg has to be an Asset. " +
      "Point the feed at another account first, then change this one's Main Type."
    );
  }
  if (normalize(facts.category) === "cash & equivalents" && leavingAsset) {
    return (
      'This is a "Cash & Equivalents" account, so cash on hand, the cash-flow statement and the ' +
      "runway are all computed from it. Changing it out of Asset would drop it from those figures. " +
      "Change its Sub-Type away from Bank/Cash first if it is no longer a cash account."
    );
  }
  if (normalize(facts.subType) === "intercompany clearing" && change.to !== "Asset" && change.to !== "Liability") {
    return (
      "An Intercompany Clearing account has to stay an Asset (Due From) or a Liability (Due To) — " +
      "the intercompany report and the consolidated elimination pair the two sides by type."
    );
  }
  return null;
}

const normalize = (s: string) => (s || "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * What the Sub-Type and category should become when the type changes and the
 * caller supplied neither.
 *
 * Leaving them alone is the trap: a Liability with Sub-Type "Accrued
 * Liabilities" carries category "Payables", and keeping that on an Expense
 * account leaves a Balance Sheet category heading on a P&L row — a stale type
 * assumption of exactly the kind this is meant to avoid.
 *
 * The replacement is deliberately "Uncategorized" rather than a guess at the
 * right bucket. Every category that carries weight would be wrong to assume:
 * "Cash & Equivalents" would silently add the account to cash on hand and the
 * runway, "Intercompany" to the elimination, and "Cost of Goods Sold" would
 * move it above the gross-profit line. Uncategorized affects only the grouping
 * heading, never a total, and the response says to set the Sub-Type.
 */
export function reclassifiedDefaults(change: TypeChange): { subType: string; category: string } | null {
  return change.kind === "reclassify" ? { subType: "", category: "Uncategorized" } : null;
}

/**
 * The integrity statement for a reclassification, from the account's own
 * posted totals. Everything here is derived, never stored (CLAUDE.md rule 3).
 *
 * `debit` and `credit` are invariant — a type change moves no amount — which
 * is why the trial balance cannot stop footing. The two signed balances show
 * the normal-balance flip: the same rows read one way under the old type and
 * the other way under the new one.
 */
export function typeChangeIntegrity(
  change: TypeChange,
  totals: { debitUsd: number; creditUsd: number; postedLines: number },
) {
  if (change.kind === "unchanged") return null;
  const signed = (type: string) =>
    isCreditNormal(type) ? totals.creditUsd - totals.debitUsd : totals.debitUsd - totals.creditUsd;
  const fromStatement = statementForType(change.from);
  const toStatement = statementForType(change.to);
  return {
    previousType: change.from,
    type: change.to,
    linesReclassified: totals.postedLines,
    // Unchanged by the reclassification; stated so the caller can see that.
    totalDebitUsd: round2(totals.debitUsd),
    totalCreditUsd: round2(totals.creditUsd),
    balanceUsdUnderPreviousType: round2(signed(change.from)),
    balanceUsdUnderNewType: round2(signed(change.to)),
    normalBalanceFlipped: isCreditNormal(change.from) !== isCreditNormal(change.to),
    movedBetweenStatements: fromStatement !== toStatement,
    fromStatement,
    toStatement,
    // Σdebit = Σcredit over every posted line is what makes the trial balance
    // foot and the Balance Sheet balance, and no type can change either sum.
    trialBalanceUnaffected: true,
    priorPeriodsRestated: totals.postedLines > 0,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
