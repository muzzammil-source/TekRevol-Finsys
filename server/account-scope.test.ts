import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attributionFallbackEntity,
  classifyScopeChange,
  scopeChangeBlocker,
  type AccountHistoryFacts,
} from "./account-scope";

const facts = (over: Partial<AccountHistoryFacts> = {}): AccountHistoryFacts => ({
  postedLines: 0,
  postingEntityIds: [],
  bankFeedEntityIds: [],
  isIntercompanyClearing: false,
  ...over,
});

test("classifies the four directions", () => {
  assert.deepEqual(classifyScopeChange(7, 7), { kind: "unchanged" });
  assert.deepEqual(classifyScopeChange(null, null), { kind: "unchanged" });
  assert.deepEqual(classifyScopeChange(7, null), { kind: "widen", from: 7 });
  assert.deepEqual(classifyScopeChange(null, 7), { kind: "narrow", to: 7 });
  assert.deepEqual(classifyScopeChange(7, 9), { kind: "move", from: 7, to: 9 });
});

test("widening is allowed even with a long posted history", () => {
  // The point of the whole change: Specific -> Shared moves no figure,
  // because no report reads accounts.entityId.
  const change = classifyScopeChange(7, null);
  assert.equal(
    scopeChangeBlocker(change, facts({ postedLines: 4213, postingEntityIds: [7], bankFeedEntityIds: [7] })),
    null,
  );
});

test("widening a clean account is allowed too", () => {
  assert.equal(scopeChangeBlocker(classifyScopeChange(7, null), facts()), null);
});

test("an intercompany clearing head may not become Shared", () => {
  const blocker = scopeChangeBlocker(classifyScopeChange(7, null), facts({ isIntercompanyClearing: true }));
  assert.ok(blocker && /Intercompany Clearing/.test(blocker));
});

test("an intercompany clearing head with no history is still refused", () => {
  // Not about history: its entity is what the intercompany report reads.
  assert.ok(scopeChangeBlocker(classifyScopeChange(7, null), facts({ isIntercompanyClearing: true, postedLines: 0 })));
});

test("narrowing to the only entity that has posted is allowed", () => {
  const change = classifyScopeChange(null, 7);
  assert.equal(scopeChangeBlocker(change, facts({ postedLines: 12, postingEntityIds: [7] })), null);
});

test("narrowing an untouched Shared account is allowed", () => {
  assert.equal(scopeChangeBlocker(classifyScopeChange(null, 7), facts()), null);
});

test("narrowing is refused when another entity has posted here", () => {
  const change = classifyScopeChange(null, 7);
  const blocker = scopeChangeBlocker(change, facts({ postedLines: 12, postingEntityIds: [7, 9] }));
  assert.ok(blocker && /1 other entity/.test(blocker));
});

test("narrowing is refused when another entity's bank feed points here", () => {
  // A feed with no posted lines yet still books to its own entity.
  const blocker = scopeChangeBlocker(classifyScopeChange(null, 7), facts({ bankFeedEntityIds: [9] }));
  assert.ok(blocker);
});

test("moving between two entities is refused once anything is posted", () => {
  const blocker = scopeChangeBlocker(classifyScopeChange(7, 9), facts({ postedLines: 1, postingEntityIds: [7] }));
  assert.ok(blocker && /1 posted journal line/.test(blocker));
});

test("moving an unused account between entities is allowed", () => {
  assert.equal(scopeChangeBlocker(classifyScopeChange(7, 9), facts()), null);
});

test("an unchanged scope is never blocked", () => {
  assert.equal(
    scopeChangeBlocker(classifyScopeChange(7, 7), facts({ postedLines: 99, isIntercompanyClearing: true })),
    null,
  );
});

test("only a widening carries a previous entity to attribute to", () => {
  assert.equal(attributionFallbackEntity(classifyScopeChange(7, null)), 7);
  assert.equal(attributionFallbackEntity(classifyScopeChange(null, 7)), null);
  assert.equal(attributionFallbackEntity(classifyScopeChange(7, 9)), null);
  assert.equal(attributionFallbackEntity(classifyScopeChange(7, 7)), null);
});

// --- Main Type -------------------------------------------------------------

import {
  classifyTypeChange,
  isCreditNormal,
  reclassifiedDefaults,
  statementForType,
  typeChangeBlocker,
  typeChangeIntegrity,
  type AccountTypeFacts,
} from "./account-scope";

const tfacts = (over: Partial<AccountTypeFacts> = {}): AccountTypeFacts => ({
  postedLines: 0,
  hasBankFeed: false,
  category: "",
  subType: "",
  ...over,
});

test("a type change with posted history is allowed", () => {
  // The reclassification is the point; posted lines are not a reason to refuse.
  assert.equal(
    typeChangeBlocker(classifyTypeChange("Liability", "Expense"), tfacts({ postedLines: 130 })),
    null,
  );
});

test("an unchanged type is never blocked", () => {
  assert.equal(
    typeChangeBlocker(classifyTypeChange("Asset", "Asset"), tfacts({ hasBankFeed: true, category: "Cash & Equivalents" })),
    null,
  );
});

test("an account with a bank feed may not leave Asset", () => {
  const b = typeChangeBlocker(classifyTypeChange("Asset", "Expense"), tfacts({ hasBankFeed: true }));
  assert.ok(b && /bank feed/.test(b));
});

test("a bank feed does not block a change between two non-Asset types", () => {
  // Can't happen today, but the rule should be about leaving Asset, not about
  // owning a feed.
  assert.equal(typeChangeBlocker(classifyTypeChange("Liability", "Expense"), tfacts({ hasBankFeed: true })), null);
});

test("a Cash & Equivalents account may not leave Asset", () => {
  const b = typeChangeBlocker(classifyTypeChange("Asset", "Expense"), tfacts({ category: "Cash & Equivalents" }));
  assert.ok(b && /cash on hand/.test(b));
});

test("the cash guard ignores case and spacing", () => {
  assert.ok(typeChangeBlocker(classifyTypeChange("Asset", "Expense"), tfacts({ category: "  cash &   equivalents " })));
});

test("an intercompany clearing account may move between Asset and Liability but no further", () => {
  const ic = tfacts({ subType: "Intercompany Clearing" });
  assert.equal(typeChangeBlocker(classifyTypeChange("Asset", "Liability"), ic), null);
  assert.ok(typeChangeBlocker(classifyTypeChange("Liability", "Expense"), ic));
  assert.ok(typeChangeBlocker(classifyTypeChange("Asset", "Equity"), ic));
});

test("statements and normal balance sides", () => {
  assert.equal(statementForType("Asset"), "Balance Sheet");
  assert.equal(statementForType("Liability"), "Balance Sheet");
  assert.equal(statementForType("Equity"), "Balance Sheet");
  assert.equal(statementForType("Revenue"), "Profit & Loss");
  assert.equal(statementForType("Expense"), "Profit & Loss");
  for (const t of ["Revenue", "Liability", "Equity"]) assert.equal(isCreditNormal(t), true);
  for (const t of ["Asset", "Expense"]) assert.equal(isCreditNormal(t), false);
});

test("a reclassification clears the Sub-Type and never guesses a weighted category", () => {
  const d = reclassifiedDefaults(classifyTypeChange("Liability", "Expense"));
  assert.deepEqual(d, { subType: "", category: "Uncategorized" });
  // Never one of the categories that changes a total.
  assert.notEqual(d!.category, "Cash & Equivalents");
  assert.notEqual(d!.category, "Cost of Goods Sold");
  assert.notEqual(d!.category, "Intercompany");
  assert.equal(reclassifiedDefaults(classifyTypeChange("Expense", "Expense")), null);
});

test("Liability -> Expense flips the sign and moves statements, leaving debits and credits alone", () => {
  // A liability carrying a 50,000 credit balance.
  const i = typeChangeIntegrity(classifyTypeChange("Liability", "Expense"), {
    debitUsd: 10000,
    creditUsd: 60000,
    postedLines: 130,
  })!;
  assert.equal(i.totalDebitUsd, 10000);
  assert.equal(i.totalCreditUsd, 60000);
  assert.equal(i.balanceUsdUnderPreviousType, 50000); // credit-normal
  assert.equal(i.balanceUsdUnderNewType, -50000); // debit-normal
  assert.equal(i.normalBalanceFlipped, true);
  assert.equal(i.movedBetweenStatements, true);
  assert.equal(i.fromStatement, "Balance Sheet");
  assert.equal(i.toStatement, "Profit & Loss");
  assert.equal(i.linesReclassified, 130);
  assert.equal(i.priorPeriodsRestated, true);
  assert.equal(i.trialBalanceUnaffected, true);
});

test("the balance sheet still balances: what leaves one side arrives in retained earnings", () => {
  // Liabilities fall by the credit balance; the P&L gains an expense of
  // -50,000, so Retained Earnings (revenue - expenses) RISES by 50,000.
  // Equity + Liabilities is unchanged, which is why A = L + E survives.
  const i = typeChangeIntegrity(classifyTypeChange("Liability", "Expense"), {
    debitUsd: 10000,
    creditUsd: 60000,
    postedLines: 130,
  })!;
  const liabilitiesRemoved = i.balanceUsdUnderPreviousType; // 50000
  const expenseAdded = i.balanceUsdUnderNewType; // -50000
  const retainedEarningsDelta = -expenseAdded; // +50000
  assert.equal(retainedEarningsDelta - liabilitiesRemoved, 0);
});

test("a same-side reclassification does not flip the sign", () => {
  // Expense -> Asset: both debit-normal, but it leaves the P&L.
  const i = typeChangeIntegrity(classifyTypeChange("Expense", "Asset"), {
    debitUsd: 4200,
    creditUsd: 0,
    postedLines: 3,
  })!;
  assert.equal(i.normalBalanceFlipped, false);
  assert.equal(i.balanceUsdUnderPreviousType, 4200);
  assert.equal(i.balanceUsdUnderNewType, 4200);
  assert.equal(i.movedBetweenStatements, true);
});

test("a reclassification within one statement is reported as such", () => {
  const i = typeChangeIntegrity(classifyTypeChange("Liability", "Equity"), {
    debitUsd: 0,
    creditUsd: 1000,
    postedLines: 2,
  })!;
  assert.equal(i.movedBetweenStatements, false);
  assert.equal(i.normalBalanceFlipped, false);
  assert.equal(i.fromStatement, "Balance Sheet");
});

test("an account with no history reports nothing restated", () => {
  const i = typeChangeIntegrity(classifyTypeChange("Liability", "Expense"), {
    debitUsd: 0,
    creditUsd: 0,
    postedLines: 0,
  })!;
  assert.equal(i.priorPeriodsRestated, false);
  assert.equal(i.linesReclassified, 0);
});

test("no integrity report when the type did not change", () => {
  assert.equal(typeChangeIntegrity(classifyTypeChange("Asset", "Asset"), { debitUsd: 1, creditUsd: 1, postedLines: 1 }), null);
});
