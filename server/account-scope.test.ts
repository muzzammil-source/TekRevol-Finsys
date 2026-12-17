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
