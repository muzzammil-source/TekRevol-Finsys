#!/usr/bin/env node
/**
 * Removes every entity and the books hanging off it, for a clean restart.
 *
 *   node scripts/reset-entities.mjs --confirm
 *   DB_PATH=/data/finance.db node scripts/reset-entities.mjs --confirm
 *
 * This deliberately goes around the guard on DELETE /api/entities/:id,
 * which refuses an entity that still has journal entries or bank accounts
 * ("deleting an entity never deletes its books"). That guard is right for
 * day-to-day use; this script exists for the one case it blocks — wiping a
 * ledger on purpose to start again.
 *
 * NOTHING IT DOES CAN BE UNDONE. It takes its own verified backup first,
 * through SQLite's online backup API rather than a file copy (a copy of the
 * .db alone misses an un-checkpointed WAL, and can catch a page mid-write).
 *
 * What it KEEPS, deliberately:
 *   users / sessions   — you still need to sign in
 *   exchange_rates     — configuration, not books
 *   contacts           — not entity-owned; their entityId is SET NULL by the
 *                        schema, so they survive as Shared. Pass
 *                        --contacts to remove them too.
 *   split_rules        — configuration. Their lines are entity-scoped and
 *                        CASCADE away, which leaves a rule with no lines, so
 *                        rules left empty are removed as well.
 *
 * Order matters: every FK is honoured rather than switched off, so a
 * mistake aborts the transaction instead of leaving the file half-wiped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// better-sqlite3 lives in the `server` workspace, not the repo root, so
// resolve from there first and fall back to a plain resolve (which is what
// works when this runs from inside server/, as it does on Railway).
const require = createRequire(import.meta.url);
let Database;
for (const spec of ['../server/node_modules/better-sqlite3', './server/node_modules/better-sqlite3', 'better-sqlite3']) {
  try { Database = require(spec); break; } catch { /* try the next one */ }
}
if (!Database) {
  console.error('better-sqlite3 not found. Run this from the repo root or from server/.');
  process.exit(1);
}

const args = new Set(process.argv.slice(2));
const CONFIRMED = args.has('--confirm');
const DROP_CONTACTS = args.has('--contacts');

const DB_PATH = process.env.DB_PATH
  || (process.env.NODE_ENV === 'production'
    ? path.resolve('server/finance.db')
    : path.resolve('server/finance.dev.db'));

if (!fs.existsSync(DB_PATH)) {
  console.error(`No database at ${DB_PATH}`);
  process.exit(1);
}

const COUNTED = [
  'entities', 'accounts', 'brands', 'journal_entries', 'journal_lines',
  'journal_line_allocations', 'bank_accounts', 'bank_transactions',
  'plaid_items', 'plaid_accounts', 'bank_statements', 'import_batches',
  'split_rules', 'split_rule_lines', 'contacts', 'users', 'exchange_rates',
];

const counts = (db) => Object.fromEntries(COUNTED.map((t) => {
  try { return [t, db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n]; } catch { return [t, null]; }
}));
const show = (label, c) => {
  console.log(`\n${label}`);
  for (const [t, n] of Object.entries(c)) if (n !== null) console.log(`  ${t.padEnd(26)} ${n}`);
};

const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');

const before = counts(db);
show(`BEFORE  (${DB_PATH})`, before);

if (!CONFIRMED) {
  console.log('\nDry run. Nothing was changed. Re-run with --confirm to apply.');
  db.close();
  process.exit(0);
}

// --- backup, verified before a single row is touched ----------------------
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backupDir = path.join(path.dirname(DB_PATH), 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const backupPath = path.join(backupDir, `pre-entity-wipe-${stamp}.db`);

await db.backup(backupPath);
{
  const check = new Database(backupPath, { readonly: true });
  const ok = check.prepare('PRAGMA integrity_check').get().integrity_check;
  const entities = check.prepare('SELECT COUNT(*) n FROM entities').get().n;
  check.close();
  if (ok !== 'ok') {
    console.error(`\nBackup failed integrity_check (${ok}) — refusing to delete anything.`);
    db.close();
    process.exit(1);
  }
  console.log(`\nbackup: ${backupPath}  (integrity ok, ${entities} entities)`);
}

// --- the wipe, one transaction -------------------------------------------
// Children before parents, so no FK is ever violated mid-way.
const ORDER = [
  'journal_line_allocations',
  'reconciliation_matches',
  'reconciliations',
  'payment_records',
  'journal_lines',
  'bank_transactions',
  'bank_statements',
  'plaid_accounts',
  'plaid_items',
  'bills',
  'invoices',
  'intercompany_recharges',
  'categorization_rules',
  'accounting_periods',
  'bank_accounts',
  'journal_entries',
  'import_batches',
  'accounts',
  'split_rule_lines',
  'user_entities',
  'brands',
  'entities',
];

const deleted = {};
db.transaction(() => {
  // journal_lines are immutable while their entry says Posted
  // (trg_journal_lines_immutable_when_posted_del). Flip every entry to
  // Draft first — the same sequencing the bank-feed undo and the manual-JV
  // delete use. Inside this transaction, so a later failure rolls the
  // statuses back with everything else.
  deleted['journal_entries (unposted first)'] = db
    .prepare("UPDATE journal_entries SET status = 'Draft' WHERE status = 'Posted'")
    .run().changes;
  if (DROP_CONTACTS) {
    // Before journal_entries, because a contact points at its opening-balance
    // entry; the schema SET NULLs it, but order keeps the intent explicit.
    deleted.contacts = db.prepare('DELETE FROM contacts').run().changes;
  }
  for (const t of ORDER) {
    try { deleted[t] = db.prepare(`DELETE FROM ${t}`).run().changes; }
    catch (err) {
      if (/no such table/.test(err.message)) continue;
      throw new Error(`failed clearing ${t}: ${err.message}`);
    }
  }
  // A split rule whose lines were entity-scoped is meaningless now.
  try { deleted.split_rules = db.prepare('DELETE FROM split_rules WHERE NOT EXISTS (SELECT 1 FROM split_rule_lines l WHERE l.ruleId = split_rules.id)').run().changes; } catch {}
})();

console.log('\nrows deleted');
for (const [t, n] of Object.entries(deleted)) if (n) console.log(`  ${t.padEnd(26)} ${n}`);

// --- prove it ------------------------------------------------------------
const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
db.pragma('wal_checkpoint(TRUNCATE)');
const after = counts(db);
db.close();

show('AFTER', after);
console.log(`\nforeign_key_check: ${fkViolations.length === 0 ? 'clean' : JSON.stringify(fkViolations)}`);
console.log(`integrity_check:   ${integrity}`);

const mustBeZero = ['entities', 'accounts', 'brands', 'journal_entries', 'journal_lines',
  'bank_accounts', 'bank_transactions', 'plaid_items', 'plaid_accounts', 'import_batches'];
const leftovers = mustBeZero.filter((t) => after[t]);
const usersKept = after.users;

if (leftovers.length || fkViolations.length || integrity !== 'ok') {
  console.error(`\nNOT CLEAN — ${leftovers.join(', ') || 'see checks above'}`);
  console.error(`Restore with:  cp "${backupPath}" "${DB_PATH}"   (stop the server first)`);
  process.exit(1);
}
console.log(`\nClean. ${usersKept} user account(s) kept so you can still sign in.`);
console.log(`Restore point: ${backupPath}`);
