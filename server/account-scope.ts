// Deciding whether an account may change which entity owns it, and what has
// to happen to its history first. Pure functions, no database and no
// Express, so the rules can be tested directly (CLAUDE.md §2) — they govern
// whether posted history stays attributable, which is not something to work
// out by reading a route.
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
