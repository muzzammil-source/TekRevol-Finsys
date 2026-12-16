import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAccountTree, flattenVisible, flattenAll, type AccountTreeRow } from './account-tree';

const row = (
  accountId: number,
  code: string,
  name: string,
  amount: number,
  parentId: number | null = null,
  summaryOnly = false,
): AccountTreeRow => ({ accountId, code, name, category: 'Bank', amount, parentId, summaryOnly });

// The shape the Balance Sheet actually sees: a summary-only parent, a parent
// that also has its own postings, three levels, and a standalone account.
const SECTION: AccountTreeRow[] = [
  row(1, '1030', 'Cash & Bank', 0, null, true),
  row(2, '1040', 'EIB Current', 50000, 1),
  row(3, '1050', 'Petty Cash', -3000, 1),
  row(4, '1060', 'Due from Affiliate', 1000),
  row(5, '1070', 'Due from CA', 25000, 4),
  row(6, '1080', 'Due from CA - Project X', 5000, 5),
  row(7, '1090', 'Equipment', 14000),
];

const SECTION_TOTAL = SECTION.reduce((s, r) => s + r.amount, 0); // 92,000

test('a parent subtotal is its own balance plus every descendant', () => {
  const roots = buildAccountTree(SECTION);
  const byCode = new Map(flattenAll(roots).map((n) => [n.code, n]));
  assert.equal(byCode.get('1030')!.subtotal, 47000); // 0 + 50,000 - 3,000
  assert.equal(byCode.get('1060')!.subtotal, 31000); // own 1,000 + 25,000 + 5,000
  assert.equal(byCode.get('1070')!.subtotal, 30000); // own 25,000 + 5,000
});

test('the roots add up to the section total, so totals are never double counted', () => {
  const roots = buildAccountTree(SECTION);
  assert.equal(roots.reduce((s, n) => s + n.subtotal, 0), SECTION_TOTAL);
});

test('every row appears exactly once', () => {
  const all = flattenAll(buildAccountTree(SECTION));
  assert.equal(all.length, SECTION.length);
  assert.equal(new Set(all.map((n) => n.accountId)).size, SECTION.length);
  assert.equal(all.reduce((s, n) => s + n.amount, 0), SECTION_TOTAL);
});

test('a standalone account is a root with no children, and reads as its own balance', () => {
  const equipment = buildAccountTree(SECTION).find((n) => n.code === '1090')!;
  assert.equal(equipment.children.length, 0);
  assert.equal(equipment.depth, 0);
  assert.equal(equipment.subtotal, equipment.amount);
});

test('depth follows the nesting, three levels deep', () => {
  const byCode = new Map(flattenAll(buildAccountTree(SECTION)).map((n) => [n.code, n]));
  assert.equal(byCode.get('1060')!.depth, 0);
  assert.equal(byCode.get('1070')!.depth, 1);
  assert.equal(byCode.get('1080')!.depth, 2);
});

test('children sort by account code, not by insertion order', () => {
  const shuffled = [SECTION[2], SECTION[0], SECTION[1]].map((r) => ({ ...r }));
  const cash = buildAccountTree(shuffled).find((n) => n.code === '1030')!;
  assert.deepEqual(cash.children.map((c) => c.code), ['1040', '1050']);
});

test('an account whose parent is missing from the section is kept at the top level', () => {
  // What an intercompany elimination leaves behind: the parent row is gone
  // from this section but the child still has to be reported somewhere.
  const orphaned = SECTION.filter((r) => r.accountId !== 4);
  const roots = buildAccountTree(orphaned);
  assert.ok(roots.some((n) => n.code === '1070'), 'orphaned child is promoted to a root');
  assert.equal(
    roots.reduce((s, n) => s + n.subtotal, 0),
    orphaned.reduce((s, r) => s + r.amount, 0),
    'and the section still foots',
  );
});

test('collapsed shows only roots; expanding reveals one level at a time', () => {
  const roots = buildAccountTree(SECTION);
  assert.deepEqual(
    flattenVisible(roots, new Set()).map((n) => n.code),
    ['1030', '1060', '1090'],
  );
  assert.deepEqual(
    flattenVisible(roots, new Set([4])).map((n) => n.code),
    ['1030', '1060', '1070', '1090'],
  );
  assert.deepEqual(
    flattenVisible(roots, new Set([4, 5])).map((n) => n.code),
    ['1030', '1060', '1070', '1080', '1090'],
  );
});

test('a parentId cycle neither hangs nor loses a row', () => {
  const cyclic: AccountTreeRow[] = [
    { ...row(10, '9010', 'A', 100), parentId: 11 },
    { ...row(11, '9020', 'B', 200), parentId: 10 },
    row(12, '9030', 'Standalone', 5),
  ];
  const roots = buildAccountTree(cyclic);
  const all = flattenAll(roots);
  assert.equal(new Set(all.map((n) => n.accountId)).size, 3, 'every account still appears');
  assert.equal(all.reduce((s, n) => s + n.amount, 0), 305);
});

test('an empty section produces no rows rather than throwing', () => {
  assert.deepEqual(buildAccountTree([]), []);
  assert.deepEqual(flattenVisible([], new Set()), []);
});
