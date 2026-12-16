// Building a balance-sheet style account hierarchy out of the flat rows the
// reports API returns. Kept here, free of React and of any import that
// reaches the DOM, so it can be unit tested without rendering anything
// (CLAUDE.md §2) — the arithmetic below decides what a parent account
// appears to be worth, so it is worth testing directly.
//
// The API returns one row per posted account plus, for any ancestor with no
// postings of its own, a `summaryOnly` row carrying nothing but its place in
// the tree. Every row's `amount` is its OWN balance, and section totals sum
// those own amounts — which is why a parent row displaying its subtree total
// cannot double count.

export type AccountTreeRow = {
  accountId: number;
  code: string;
  name: string;
  category: string;
  amount: number;
  parentId: number | null;
  summaryOnly?: boolean;
};

export type AccountNode = AccountTreeRow & {
  depth: number;
  children: AccountNode[];
  /** Own amount plus every descendant's own amount. */
  subtotal: number;
};

/**
 * A parent's subtotal is derived from the rows actually present rather than
 * read from the API's `rollupAmount`, so the figure on a collapsed parent
 * always equals what appears when it is expanded. The two agree except
 * where a section has had rows removed — consolidated intercompany
 * eliminations drop clearing accounts — and there, deriving is the correct
 * side to be on.
 *
 * Every input row comes back exactly once, so summing the roots' subtotals
 * reproduces the section total.
 */
export function buildAccountTree(rows: AccountTreeRow[]): AccountNode[] {
  const byId = new Map<number, AccountNode>();
  for (const r of rows) byId.set(r.accountId, { ...r, depth: 0, children: [], subtotal: r.amount });

  const roots: AccountNode[] = [];
  for (const node of byId.values()) {
    const parent = node.parentId != null ? byId.get(node.parentId) : undefined;
    // An account whose parent is not in this section — a different account
    // type, or a row an elimination removed — is shown at the top level
    // rather than dropped.
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  const byCode = (a: AccountNode, b: AccountNode) => a.code.localeCompare(b.code);
  const seen = new Set<number>();
  const settle = (node: AccountNode, depth: number): number => {
    node.depth = depth;
    node.children.sort(byCode);
    // Drop any child already placed elsewhere in the tree. This is what
    // stops a parentId cycle from recursing until the stack blows, and it
    // has to cut the back-edge on the way DOWN — clearing the children of
    // an already-seen node instead would empty the list of whichever
    // ancestor the cycle points back to, losing rows that belong in the
    // section. validateParentAssignment should make a cycle impossible;
    // this makes a bad row render oddly rather than fatally.
    node.children = node.children.filter((c) => !seen.has(c.accountId));
    node.subtotal = node.children.reduce((sum, c) => {
      seen.add(c.accountId);
      return sum + settle(c, depth + 1);
    }, node.amount);
    return node.subtotal;
  };
  roots.sort(byCode);
  for (const r of roots) seen.add(r.accountId);
  for (const r of roots) settle(r, 0);

  // Anything a cycle left unreachable still has to appear once, or the
  // visible rows would stop adding up to the section total.
  for (const node of byId.values()) {
    if (!seen.has(node.accountId)) {
      seen.add(node.accountId);
      roots.push(node);
      settle(node, 0);
    }
  }
  return roots;
}

/** The rows to render, given which parents are currently expanded. */
export function flattenVisible(nodes: AccountNode[], expanded: Set<number>): AccountNode[] {
  const out: AccountNode[] = [];
  const walk = (list: AccountNode[]) => {
    for (const n of list) {
      out.push(n);
      if (n.children.length > 0 && expanded.has(n.accountId)) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

/** Every node, parents before their children, regardless of expansion. */
export function flattenAll(nodes: AccountNode[]): AccountNode[] {
  const out: AccountNode[] = [];
  const walk = (list: AccountNode[]) => {
    for (const n of list) {
      out.push(n);
      walk(n.children);
    }
  };
  walk(nodes);
  return out;
}
