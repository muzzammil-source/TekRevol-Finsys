#!/usr/bin/env node
/**
 * Deletes a precisely-scoped cluster of journal entries — the entries one
 * import created, identified by when they were created, for imports that
 * ran before importBatchId was stamped (see scripts/reset-entities.mjs for
 * the blunt instrument, and /api/import-batches/:id/undo for the proper
 * one that newer imports get).
 *
 *   node scripts/delete-entry-cluster.mjs --created-like "2026-12-08 01:23"
 *   node scripts/delete-entry-cluster.mjs --created-like "2026-12-08 01:23" --confirm
 *
 * Dry run unless --confirm. It prints exactly what it matched and every
 * reason it would refuse, writes a verified backup before touching a row,
 * and does the whole delete in one transaction.
 *
 * Scope, narrowed three ways so it cannot reach a hand-typed entry:
 *   createdAt LIKE '<prefix>%'      the import's own minute
 *   source     = ManualJournal      --source to change
 *   importBatchId IS NULL           an import that recorded a batch is
 *                                   undone through the API instead
 *
 * What it refuses rather than breaks:
 *   - a line in a completed reconciliation (reconciliation_matches)
 *   - an entry with a payment record against it
 *   - a locked accounting period
 *   - a bank_transactions row pointing at one of these entries. That
 *     column is NOT a foreign key, so PRAGMA foreign_key_check would miss
 *     it and the feed would be left pointing at a dead id.
 *
 * It deletes; it does not reverse. There is no audit log, so nothing will
 * record that the entries existed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let Database;
for (const spec of ['../server/node_modules/better-sqlite3', './server/node_modules/better-sqlite3', 'better-sqlite3']) {
  try { Database = require(spec); break; } catch { /* next */ }
}
if (!Database) {
  console.error('better-sqlite3 not found. Run from the repo root or from server/.');
  process.exit(1);
}

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const CONFIRMED = argv.includes('--confirm');
const CREATED_LIKE = flag('created-like');
const SOURCE = flag('source', 'ManualJournal');

if (!CREATED_LIKE) {
  console.error('Required: --created-like "YYYY-MM-DD HH:MM"  (the createdAt prefix of the cluster)');
  process.exit(1);
}

const DB_PATH = process.env.DB_PATH
  || (process.env.NODE_ENV === 'production' ? path.resolve('server/finance.db') : path.resolve('server/finance.dev.db'));
if (!fs.existsSync(DB_PATH)) { console.error(`No database at ${DB_PATH}`); process.exit(1); }

const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');

// ---- what matches -------------------------------------------------------
const WHERE = `createdAt LIKE ? AND source = ? AND importBatchId IS NULL`;
const params = [`${CREATED_LIKE}%`, SOURCE];
const entries = db.prepare(`SELECT id, entryNumber, entityId, transactionDate, status, createdAt FROM journal_entries WHERE ${WHERE} ORDER BY id`).all(...params);

console.log(`database : ${DB_PATH}`);
console.log(`scope    : createdAt LIKE '${CREATED_LIKE}%' AND source = '${SOURCE}' AND importBatchId IS NULL`);
console.log(`matched  : ${entries.length} journal entr${entries.length === 1 ? 'y' : 'ies'}`);
if (entries.length === 0) { db.close(); process.exit(0); }

const ids = entries.map((e) => e.id);
const ph = ids.map(() => '?').join(',');
const one = (sql, ...a) => db.prepare(sql).get(...a);

const lines = one(`SELECT COUNT(*) n FROM journal_lines WHERE journalEntryId IN (${ph})`, ...ids).n;
const allocs = one(`SELECT COUNT(*) n FROM journal_line_allocations WHERE journalLineId IN (SELECT id FROM journal_lines WHERE journalEntryId IN (${ph}))`, ...ids).n;
const byStatus = db.prepare(`SELECT status, COUNT(*) n FROM journal_entries WHERE ${WHERE} GROUP BY status`).all(...params);
const span = one(`SELECT MIN(createdAt) a, MAX(createdAt) b, MIN(transactionDate) c, MAX(transactionDate) d FROM journal_entries WHERE ${WHERE}`, ...params);
// Spelled out rather than rewriting WHERE with string replaces, which
// double-prefixed the columns.
const entityNames = db.prepare(
  `SELECT e.name, COUNT(*) n FROM journal_entries je
   LEFT JOIN entities e ON e.id = je.entityId
   WHERE je.createdAt LIKE ? AND je.source = ? AND je.importBatchId IS NULL
   GROUP BY e.name`,
).all(...params);

console.log(`lines    : ${lines}   allocations: ${allocs}`);
console.log(`status   : ${byStatus.map((s) => `${s.status}:${s.n}`).join(' ')}`);
console.log(`created  : ${span.a} .. ${span.b}`);
console.log(`dated    : ${span.c} .. ${span.d}`);
console.log(`entities : ${entityNames.map((e) => `${e.name ?? '(none)'}:${e.n}`).join(' ')}`);

// everything in the table that is NOT in scope, so it is obvious what survives
const others = one(`SELECT COUNT(*) n FROM journal_entries WHERE id NOT IN (${ph})`, ...ids).n;
console.log(`untouched: ${others} other journal entr${others === 1 ? 'y' : 'ies'} in this database`);

const tb = () => one(`SELECT ROUND(SUM(l.debit*COALESCE(l.exchangeRate,1)),2) dr, ROUND(SUM(l.credit*COALESCE(l.exchangeRate,1)),2) cr
                      FROM journal_lines l JOIN journal_entries e ON e.id = l.journalEntryId WHERE e.status = 'Posted'`);
const tbBefore = tb();
console.log(`trial balance before: Dr ${tbBefore.dr} / Cr ${tbBefore.cr}`);

// ---- blockers -----------------------------------------------------------
const blockers = [];
const reconciled = one(`SELECT COUNT(*) n FROM reconciliation_matches rm JOIN journal_lines jl ON jl.id = rm.journalLineId WHERE jl.journalEntryId IN (${ph})`, ...ids).n;
if (reconciled) blockers.push(`${reconciled} line(s) are part of a completed reconciliation`);

const payments = one(`SELECT COUNT(*) n FROM payment_records WHERE journalEntryId IN (${ph})`, ...ids).n;
if (payments) blockers.push(`${payments} payment record(s) reference these entries`);

// NOT a foreign key, so nothing else would catch this one.
const feedRefs = one(`SELECT COUNT(*) n FROM bank_transactions WHERE journalEntryId IN (${ph})`, ...ids).n;
if (feedRefs) blockers.push(`${feedRefs} bank transaction(s) point at these entries (unpost them from the banking screen first)`);

const lockedPeriods = db.prepare(
  `SELECT DISTINCT je.entityId, substr(je.transactionDate,1,7) period FROM journal_entries je WHERE je.id IN (${ph})`,
).all(...ids).filter((p) => {
  try {
    const row = one(`SELECT status FROM accounting_periods WHERE entityId = ? AND period = ?`, p.entityId, p.period);
    return row && String(row.status).toLowerCase() === 'locked';
  } catch { return false; }
});
if (lockedPeriods.length) blockers.push(`${lockedPeriods.length} locked period(s): ${lockedPeriods.map((p) => `entity ${p.entityId} ${p.period}`).join(', ')}`);

// informational, not a blocker: the schema nulls these for us
const contactLinks = one(`SELECT COUNT(*) n FROM contacts WHERE openingBalanceEntryId IN (${ph})`, ...ids).n;
if (contactLinks) console.log(`note     : ${contactLinks} contact(s) have an opening-balance link to these entries; the schema sets it to NULL`);

if (blockers.length) {
  console.error('\nREFUSED — nothing was changed:');
  for (const b of blockers) console.error(`  - ${b}`);
  db.close();
  process.exit(1);
}
console.log('blockers : none');

console.log('\nfirst 5 matched:');
for (const e of entries.slice(0, 5)) console.log(`  ${e.entryNumber}  ${e.transactionDate}  ${e.status}  created ${e.createdAt}`);
if (entries.length > 5) console.log(`  …and ${entries.length - 5} more`);

if (!CONFIRMED) {
  console.log('\nDry run. Nothing was changed. Re-run with --confirm to delete.');
  db.close();
  process.exit(0);
}

// ---- backup, verified, before a single row changes ----------------------
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backupDir = path.join(path.dirname(DB_PATH), 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const backupPath = path.join(backupDir, `pre-cluster-delete-${stamp}.db`);
await db.backup(backupPath);
{
  const c = new Database(backupPath, { readonly: true });
  const okCheck = c.prepare('PRAGMA integrity_check').get().integrity_check;
  const n = c.prepare('SELECT COUNT(*) n FROM journal_entries').get().n;
  c.close();
  if (okCheck !== 'ok') { console.error(`\nBackup failed integrity_check (${okCheck}) — refusing to delete.`); db.close(); process.exit(1); }
  console.log(`\nbackup: ${backupPath}  (integrity ok, ${n} journal entries)`);
}

// ---- delete -------------------------------------------------------------
db.transaction(() => {
  // Posted lines are immutable (trg_journal_lines_immutable_when_posted_del),
  // so these entries leave Posted first — scoped to the matched ids only.
  db.prepare(`UPDATE journal_entries SET status = 'Draft' WHERE id IN (${ph}) AND status = 'Posted'`).run(...ids);
  db.prepare(`DELETE FROM journal_line_allocations WHERE journalLineId IN (SELECT id FROM journal_lines WHERE journalEntryId IN (${ph}))`).run(...ids);
  db.prepare(`DELETE FROM journal_lines WHERE journalEntryId IN (${ph})`).run(...ids);
  db.prepare(`DELETE FROM journal_entries WHERE id IN (${ph})`).run(...ids);
})();

// ---- prove it -----------------------------------------------------------
const left = one(`SELECT COUNT(*) n FROM journal_entries WHERE id IN (${ph})`, ...ids).n;
const orphanLines = one('SELECT COUNT(*) n FROM journal_lines l LEFT JOIN journal_entries e ON e.id = l.journalEntryId WHERE e.id IS NULL').n;
const orphanAllocs = one('SELECT COUNT(*) n FROM journal_line_allocations a LEFT JOIN journal_lines l ON l.id = a.journalLineId WHERE l.id IS NULL').n;
const danglingFeed = one('SELECT COUNT(*) n FROM bank_transactions b LEFT JOIN journal_entries e ON e.id = b.journalEntryId WHERE b.journalEntryId IS NOT NULL AND e.id IS NULL').n;
const fk = db.prepare('PRAGMA foreign_key_check').all();
const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
const remaining = one('SELECT COUNT(*) n FROM journal_entries').n;
db.pragma('wal_checkpoint(TRUNCATE)');
const tbAfter = tb();
db.close();

console.log(`\ndeleted  : ${entries.length} entries, ${lines} lines, ${allocs} allocations`);
console.log(`remaining journal entries: ${remaining}`);
console.log(`trial balance after: Dr ${tbAfter.dr ?? 0} / Cr ${tbAfter.cr ?? 0}`);
console.log(`orphanLines=${orphanLines} orphanAllocs=${orphanAllocs} danglingFeedRefs=${danglingFeed}`);
console.log(`foreign_key_check: ${fk.length === 0 ? 'clean' : JSON.stringify(fk)}`);
console.log(`integrity_check:   ${integrity}`);

const bad = left || orphanLines || orphanAllocs || danglingFeed || fk.length || integrity !== 'ok';
if (bad) {
  console.error(`\nNOT CLEAN. Restore with:  cp "${backupPath}" "${DB_PATH}"   (stop the server first)`);
  process.exit(1);
}
console.log(`\nDone. Restore point: ${backupPath}`);
