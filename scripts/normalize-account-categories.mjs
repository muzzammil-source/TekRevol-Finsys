#!/usr/bin/env node
/**
 * Audit (and optionally correct) account categories that predate the
 * normalisation added in 3e70781.
 *
 * WHY THIS EXISTS
 * ---------------
 * The P&L splits COGS from Operating Expenses on an exact match against
 * "Cost of Goods Sold". Anything else falls through to Operating. Writes
 * now canonicalise the category on the way in, but rows stored BEFORE that
 * keep whatever they were given — so an account categorised "cogs" or
 * "Cost of Sales" is still read as an operating cost today, which
 * overstates Gross Profit while leaving Net Operating Income correct.
 *
 * It also finds the other half of the same problem: a category left STALE
 * after its Sub-Type changed. The Edit Account form sends no category
 * field, so until 2026-12-13 switching an account's Sub-Type to COGS left
 * the old category in place and the P&L kept it under Operating Expenses.
 * Sub-Type is the field the UI edits, so this treats a known subType as
 * authoritative over a disagreeing stored category -- see
 * proposedCategory() for why that is the opposite of the server's rule.
 *
 * This script finds those rows. It is a REPORT by default and changes
 * nothing. Read the report, decide, then re-run with --confirm.
 *
 * USAGE
 *   node scripts/normalize-account-categories.mjs                      # report only
 *   node scripts/normalize-account-categories.mjs --db /data/finance.db # pick the file
 *   node scripts/normalize-account-categories.mjs --cogs-only          # only COGS moves
 *   node scripts/normalize-account-categories.mjs --confirm            # apply (backs up first)
 *
 * WHAT --confirm DOES
 *   1. Takes a verified snapshot through SQLite's online backup API and
 *      integrity-checks it. Refuses to continue if that fails.
 *   2. Updates ONLY the `category` column, ONLY on the rows listed in the
 *      report. Never touches type, subType, code, name, parentId, or any
 *      journal row. No transaction is re-posted and no balance moves —
 *      reports re-derive from the corrected category on next read.
 *   3. Re-runs the audit and prints what is left.
 *
 * NOTE ON THE ALIAS TABLE: it mirrors CATEGORY_ALIASES in server/index.ts.
 * It is duplicated rather than imported because this script must run under
 * plain node on a production box where devDependencies (tsx) are pruned —
 * the same reason src/lib/import-types.ts mirrors the server's date parser.
 * If you change one, change the other.
 */

import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";

const require = createRequire(import.meta.url);

// ---- resolve better-sqlite3 from wherever this workspace keeps it ----
function loadDatabase() {
  const candidates = [
    path.resolve(process.cwd(), "server/node_modules/better-sqlite3"),
    path.resolve(process.cwd(), "../server/node_modules/better-sqlite3"),
    path.resolve(process.cwd(), "node_modules/better-sqlite3"),
    "better-sqlite3",
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* try the next one */
    }
  }
  console.error(
    "Could not load better-sqlite3. Run this from the repo root, or from the\n" +
      "directory that holds node_modules (on Railway: /app).",
  );
  process.exit(1);
}

// ---- mirror of CATEGORY_ALIASES / SUBTYPE_TO_CATEGORY in server/index.ts ----
const COGS_CATEGORY = "Cost of Goods Sold";

const normalizeCategoryKey = (raw) => (raw || "").trim().replace(/\s+/g, " ").toLowerCase();

const CATEGORY_ALIASES = {
  "cogs": COGS_CATEGORY,
  "cost of goods sold": COGS_CATEGORY,
  "cost of goods": COGS_CATEGORY,
  "costs of goods sold": COGS_CATEGORY,
  "cost of sales": COGS_CATEGORY,
  "cost of sale": COGS_CATEGORY,
  "cost of revenue": COGS_CATEGORY,
  "cost of services": COGS_CATEGORY,
  "direct costs": COGS_CATEGORY,
  "direct cost": COGS_CATEGORY,
  "cost of goods sold (cogs)": COGS_CATEGORY,
  "operating expenses": "Operating Expenses",
  "operating expense": "Operating Expenses",
  "opex": "Operating Expenses",
  "overhead": "Operating Expenses",
  "cash & equivalents": "Cash & Equivalents",
  "cash and equivalents": "Cash & Equivalents",
  "cash and cash equivalents": "Cash & Equivalents",
  "fixed assets": "Fixed Assets",
  "fixed asset": "Fixed Assets",
  "receivables": "Receivables",
  "accounts receivable": "Receivables",
  "payables": "Payables",
  "accounts payable": "Payables",
  "intercompany": "Intercompany",
  "equity": "Equity",
  "sales revenue": "Sales Revenue",
  "operating revenue": "Sales Revenue",
  "other revenue": "Other Revenue",
  "uncategorized": "Uncategorized",
};

const SUBTYPE_TO_CATEGORY = {
  "Bank": "Cash & Equivalents",
  "Current Assets": "Cash & Equivalents",
  "Fixed Assets": "Fixed Assets",
  "Receivables": "Receivables",
  "Accounts Payable": "Payables",
  "Accrued Liabilities": "Payables",
  "Intercompany Clearing": "Intercompany",
  "Equity": "Equity",
  "Operating Revenue": "Sales Revenue",
  "Other Revenue": "Other Revenue",
  "COGS": COGS_CATEGORY,
  "Operating Expense": "Operating Expenses",
};

const SUBTYPE_TO_CATEGORY_BY_KEY = Object.fromEntries(
  Object.entries(SUBTYPE_TO_CATEGORY).map(([k, v]) => [normalizeCategoryKey(k), v]),
);

function canonicalCategory(raw) {
  const key = normalizeCategoryKey(raw);
  if (!key) return "";
  return CATEGORY_ALIASES[key] || (raw || "").trim().replace(/\s+/g, " ");
}

function deriveCategory(subType, explicitCategory) {
  const explicit = canonicalCategory(explicitCategory || "");
  if (explicit) return explicit;
  const fromSubType = SUBTYPE_TO_CATEGORY_BY_KEY[normalizeCategoryKey(subType)];
  if (fromSubType) return fromSubType;
  return canonicalCategory(subType) || "Uncategorized";
}

/**
 * What an account's category SHOULD be, for audit purposes.
 *
 * This deliberately differs from the server's deriveCategory(): there, an
 * explicitly supplied category wins over the subType, which is right for a
 * caller setting both on purpose (the bulk importer). For an audit of rows
 * already on disk it is exactly backwards, and the first version of this
 * script was wrong because of it.
 *
 * Sub-Type is the field the Chart of Accounts UI actually edits; category
 * is derived bookkeeping that the user never sees or sets. So a row whose
 * subType maps to a known category and whose stored category disagrees is
 * a STALE CATEGORY, and the subType is the truth. That is the whole class
 * of bug this script exists to find -- an account with Sub-Type "COGS"
 * sitting under Operating Expenses on the P&L. Deriving the proposal the
 * server's way returns the stale category unchanged and reports nothing.
 *
 * Where the subType maps to nothing known, there is no better source, so
 * the stored category is kept and merely canonicalised.
 */
function proposedCategory(subType, storedCategory) {
  const fromSubType = SUBTYPE_TO_CATEGORY_BY_KEY[normalizeCategoryKey(subType)];
  if (fromSubType) return fromSubType;
  return canonicalCategory(storedCategory) || canonicalCategory(subType) || "Uncategorized";
}

// ---- args ----
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const valueOf = (f, dflt) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const CONFIRM = has("--confirm");
const COGS_ONLY = has("--cogs-only");
const DB_PATH = path.resolve(
  valueOf("--db", process.env.DB_PATH || "server/finance.dev.db"),
);

if (has("--help") || has("-h")) {
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("*/")[0]);
  process.exit(0);
}

if (!fs.existsSync(DB_PATH)) {
  console.error(`No database at ${DB_PATH}\nPass --db <path> (production: /data/finance.db).`);
  process.exit(1);
}

const Database = loadDatabase();
const db = new Database(DB_PATH);
db.pragma("foreign_keys = ON");

const money = (n) =>
  (n < 0 ? "-" : "") +
  "$" +
  Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Posted USD actually sitting on an account. Shown so you can see how much
 * moves between COGS and Operating Expenses if you apply the change — the
 * whole point of reviewing rather than running a blind UPDATE.
 */
function postedUsd(accountId) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit * COALESCE(jl.exchangeRate, 1)), 0)
            - COALESCE(SUM(jl.credit * COALESCE(jl.exchangeRate, 1)), 0) AS bal
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journalEntryId
        WHERE jl.accountId = ? AND je.status = 'Posted'`,
    )
    .get(accountId);
  return row?.bal ?? 0;
}

function audit() {
  const rows = db
    .prepare(
      `SELECT a.id, a.code, a.name, a.type, COALESCE(a.subType,'') subType,
              COALESCE(a.category,'') category, a.entityId, COALESCE(a.isActive,1) isActive,
              e.name AS entityName
         FROM accounts a
         LEFT JOIN entities e ON e.id = a.entityId
        ORDER BY a.type, a.code`,
    )
    .all();

  const changes = [];
  for (const r of rows) {
    const proposed = proposedCategory(r.subType, r.category);
    if (proposed === r.category) continue;
    const toCogs = proposed === COGS_CATEGORY && r.category !== COGS_CATEGORY;
    const fromCogs = r.category === COGS_CATEGORY && proposed !== COGS_CATEGORY;
    changes.push({ ...r, proposed, toCogs, fromCogs, usd: postedUsd(r.id) });
  }
  return { total: rows.length, changes };
}

function report(changes, totalAccounts) {
  console.log(`Database : ${DB_PATH}`);
  console.log(`Accounts : ${totalAccounts}`);
  console.log("");

  const toCogs = changes.filter((c) => c.toCogs);
  const fromCogs = changes.filter((c) => c.fromCogs);
  const tidy = changes.filter((c) => !c.toCogs && !c.fromCogs);

  const table = (list) => {
    for (const c of list) {
      const scope = c.entityName ? c.entityName : "Shared";
      const flags = c.isActive ? "" : "  [INACTIVE]";
      console.log(`  ${String(c.code).padEnd(8)} ${String(c.name).slice(0, 34).padEnd(34)} ${scope.padEnd(14)}`);
      const why = SUBTYPE_TO_CATEGORY_BY_KEY[normalizeCategoryKey(c.subType)]
        ? "stale category (Sub-Type is authoritative)"
        : "non-canonical spelling";
      console.log(
        `           subType=${JSON.stringify(c.subType)}  ${JSON.stringify(c.category)} -> ${JSON.stringify(c.proposed)}`,
      );
      console.log(`           reason: ${why}`);
      console.log(`           posted: ${money(c.usd)}${flags}`);
    }
  };

  console.log(`=== WOULD MOVE INTO "${COGS_CATEGORY}" — ${toCogs.length} account(s) ===`);
  if (!toCogs.length) console.log("  (none)");
  else {
    table(toCogs);
    const sum = toCogs.reduce((s, c) => s + c.usd, 0);
    console.log("");
    console.log(`  Gross Profit effect: ${money(sum)} of posted cost moves`);
    console.log(`  from Operating Expenses into COGS. Gross Profit falls by that`);
    console.log(`  amount; Net Operating Income does NOT change.`);
  }
  console.log("");

  if (!COGS_ONLY) {
    console.log(`=== WOULD MOVE OUT OF "${COGS_CATEGORY}" — ${fromCogs.length} account(s) ===`);
    if (!fromCogs.length) console.log("  (none)");
    else {
      console.log("  Review these closely: they are currently counted in COGS and");
      console.log("  would stop being. Nothing in the normaliser should produce this,");
      console.log("  so treat any row here as a signal the alias table is wrong.");
      table(fromCogs);
    }
    console.log("");

    console.log(`=== COSMETIC TIDY-UPS — ${tidy.length} account(s) ===`);
    if (!tidy.length) console.log("  (none)");
    else {
      console.log("  Same bucket either side of the change; spelling only. No report moves.");
      table(tidy);
    }
    console.log("");
  }

  return { toCogs, fromCogs, tidy };
}

function backup() {
  const dir = path.join(path.dirname(DB_PATH), "backups");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const dest = path.join(dir, `pre-category-normalize-${stamp}.db`);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.prepare("VACUUM INTO ?").run(dest);

  const check = new Database(dest, { readonly: true });
  const integrity = check.pragma("integrity_check", { simple: true });
  const fk = check.prepare("PRAGMA foreign_key_check").all();
  const accounts = check.prepare("SELECT COUNT(*) n FROM accounts").get().n;
  check.close();

  if (integrity !== "ok" || fk.length) {
    fs.unlinkSync(dest);
    console.error(`Backup failed its own integrity check (${integrity}, ${fk.length} fk issues). Nothing changed.`);
    process.exit(1);
  }
  console.log(`Backup: ${dest}  (verified, ${accounts} accounts)`);
  return dest;
}

// ---- run ----
const { total, changes } = audit();
const groups = report(changes, total);

const toApply = COGS_ONLY ? groups.toCogs : changes;

if (!toApply.length) {
  console.log("Nothing to change. Every account category is already canonical.");
  db.close();
  process.exit(0);
}

if (!CONFIRM) {
  console.log("---");
  console.log(`DRY RUN — nothing was changed. ${toApply.length} account(s) would be updated.`);
  console.log("Review the list above, then re-run with --confirm to apply:");
  console.log(
    `  node scripts/normalize-account-categories.mjs --db ${DB_PATH}${COGS_ONLY ? " --cogs-only" : ""} --confirm`,
  );
  db.close();
  process.exit(0);
}

console.log("---");
console.log(`Applying ${toApply.length} category correction(s).`);
backup();

const update = db.prepare("UPDATE accounts SET category = ? WHERE id = ?");
const run = db.transaction(() => {
  for (const c of toApply) update.run(c.proposed, c.id);
});
run();

const after = audit();
const remaining = COGS_ONLY ? after.changes.filter((c) => c.toCogs) : after.changes;
const integrity = db.pragma("integrity_check", { simple: true });
const fk = db.prepare("PRAGMA foreign_key_check").all();

console.log("");
console.log(`Updated        : ${toApply.length}`);
console.log(`Still off      : ${remaining.length}`);
console.log(`integrity_check: ${integrity}`);
console.log(`foreign_key    : ${fk.length ? JSON.stringify(fk) : "clean"}`);
console.log("");
console.log("Only the category column changed. No journal entry was touched and no");
console.log("balance was rewritten — the statements re-derive from these categories");
console.log("on the next read, so reload the P&L to see the corrected Gross Profit.");

db.close();
process.exit(remaining.length || integrity !== "ok" || fk.length ? 1 : 0);
