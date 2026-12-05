// The Import hub's data types (2026-12-05).
//
// One definition per importable thing: the target fields a row maps onto,
// the header names worth auto-matching, a sample template, and the row
// validation the preview runs before anything is sent. The hub reads this
// and nothing else, so adding a sixth type is a matter of adding an entry
// here — not another screen.
//
// Matching is whole-word and case-insensitive, the same rule
// src/lib/csv-column-mapping.ts uses for bank statements: a substring test
// on short aliases ("in", "dr", "cr") false-matches inside real words.

export type ImportFieldKind = 'text' | 'number' | 'date' | 'enum';

export type ImportField = {
  key: string;
  label: string;
  required?: boolean;
  kind?: ImportFieldKind;
  /** Header names, besides the label, that should auto-map to this field. */
  aliases?: string[];
  /** For 'enum': the accepted values, case-insensitive. */
  options?: string[];
  hint?: string;
};

export type ImportTypeId = 'coa' | 'journal-entries' | 'customers' | 'bank' | 'vendors';

export type ImportTypeDef = {
  id: ImportTypeId;
  label: string;
  blurb: string;
  /** What a successful import creates, for the confirm step. */
  creates: string;
  fields: ImportField[];
  sample: Record<string, string>[];
  /** Row-level checks beyond required/kind, returning a reason or null. */
  validateRow?: (row: Record<string, string>) => string | null;
  /** Shown above the mapping grid when the type needs extra context. */
  note?: string;
};

export const IMPORT_TYPES: ImportTypeDef[] = [
  {
    id: 'coa',
    label: 'Chart of Accounts',
    blurb: 'Account names, types and sub-types.',
    creates: 'GL accounts',
    fields: [
      { key: 'name', label: 'Account Name', required: true, aliases: ['account', 'account name', 'title'] },
      { key: 'type', label: 'Main Type', required: true, kind: 'enum', options: ['Asset', 'Liability', 'Equity', 'Revenue', 'Expense'], aliases: ['type', 'account type', 'main type'] },
      { key: 'subType', label: 'Sub-Type', aliases: ['sub type', 'subtype', 'classification', 'detail type'] },
      { key: 'code', label: 'Account Code', hint: 'Optional — numbered automatically when blank', aliases: ['code', 'number', 'account number', 'acct #'] },
      { key: 'parentAccount', label: 'Parent Account', aliases: ['parent', 'parent account', 'parent code'] },
    ],
    sample: [
      { name: 'Operating Bank Account', type: 'Asset', subType: 'Bank', code: '', parentAccount: '' },
      { name: 'Accounts Payable', type: 'Liability', subType: 'Accounts Payable', code: '', parentAccount: '' },
      { name: 'Consulting Revenue', type: 'Revenue', subType: 'Operating Revenue', code: '', parentAccount: '' },
      { name: 'Software Subscriptions', type: 'Expense', subType: 'Operating Expenses', code: '', parentAccount: '' },
    ],
  },
  {
    id: 'journal-entries',
    label: 'Journal Entries',
    blurb: 'Debit and credit lines, grouped into entries.',
    creates: 'posted journal entries',
    note: 'Each row is one LINE. Rows sharing a Reference become one entry; without a Reference, rows sharing a date and description are grouped. Every entry must balance, and every entity on it must balance on its own.',
    fields: [
      { key: 'transactionDate', label: 'Date', required: true, kind: 'date', aliases: ['date', 'transaction date', 'txn date', 'posting date'] },
      { key: 'reference', label: 'Reference', hint: 'Groups rows into one entry', aliases: ['reference', 'ref', 'entry #', 'entry no', 'num', 'journal no'] },
      { key: 'account', label: 'Account', required: true, hint: 'Code or name, must already exist', aliases: ['account', 'account code', 'account name', 'gl account'] },
      { key: 'entity', label: 'Entity', hint: 'Falls back to the entity picked for the file', aliases: ['entity', 'company', 'book'] },
      { key: 'debit', label: 'Debit', kind: 'number', aliases: ['debit', 'dr', 'debit amount'] },
      { key: 'credit', label: 'Credit', kind: 'number', aliases: ['credit', 'cr', 'credit amount'] },
      { key: 'description', label: 'Description', aliases: ['description', 'memo', 'narration', 'memo/description'] },
      { key: 'contact', label: 'From / To', hint: 'Customer or vendor, must already exist', aliases: ['contact', 'name', 'payee', 'from/to', 'customer', 'vendor'] },
      { key: 'currency', label: 'Currency', aliases: ['currency', 'ccy'] },
      { key: 'exchangeRate', label: 'Exchange Rate', kind: 'number', aliases: ['rate', 'exchange rate', 'fx rate'] },
    ],
    sample: [
      { transactionDate: '2026-01-31', reference: 'ADJ-2026-01', account: 'Software Subscriptions', entity: '', debit: '1200.00', credit: '', description: 'January accrual', contact: '', currency: 'USD', exchangeRate: '' },
      { transactionDate: '2026-01-31', reference: 'ADJ-2026-01', account: 'Accounts Payable', entity: '', debit: '', credit: '1200.00', description: 'January accrual', contact: '', currency: 'USD', exchangeRate: '' },
    ],
    validateRow: (row) => {
      const dr = Number(String(row.debit ?? '').replace(/[,$\s]/g, '')) || 0;
      const cr = Number(String(row.credit ?? '').replace(/[,$\s]/g, '')) || 0;
      if (dr === 0 && cr === 0) return 'Enter a debit or a credit';
      if (dr !== 0 && cr !== 0) return 'A line is either a debit or a credit, not both';
      if (dr < 0 || cr < 0) return "Amounts can't be negative";
      return null;
    },
  },
  {
    id: 'customers',
    label: 'Customers',
    blurb: 'Names and emails for the receivables sub-ledger.',
    creates: 'customers',
    note: 'A customer belongs to exactly one entity. Opening balances are not imported — they post a journal entry, so they are entered one customer at a time.',
    fields: [
      { key: 'name', label: 'Customer Name', required: true, aliases: ['name', 'customer', 'customer name', 'display name', 'company'] },
      { key: 'email', label: 'Email', aliases: ['email', 'email address', 'e-mail'] },
      { key: 'entity', label: 'Entity', hint: 'Falls back to the entity picked for the file', aliases: ['entity', 'company', 'book'] },
    ],
    sample: [
      { name: 'Acme Corporation', email: 'ap@acme.example', entity: '' },
      { name: 'Globex Ltd', email: 'billing@globex.example', entity: '' },
    ],
  },
  {
    id: 'bank',
    label: 'Bank Data',
    blurb: 'Statement lines into a bank feed for review.',
    creates: 'pending bank transactions',
    note: 'Imported rows land in the PENDING feed for categorising — nothing is posted to the ledger by this import. Duplicates are skipped by hash, so re-importing an overlapping statement is safe.',
    fields: [
      { key: 'date', label: 'Date', required: true, kind: 'date', aliases: ['date', 'transaction date', 'posted date', 'value date'] },
      { key: 'description', label: 'Description', required: true, aliases: ['description', 'details', 'narrative', 'memo', 'payee', 'particulars'] },
      { key: 'amount', label: 'Amount', kind: 'number', hint: 'Signed: negative is money out. Or map Debit and Credit instead', aliases: ['amount', 'value'] },
      { key: 'debit', label: 'Debit (money out)', kind: 'number', aliases: ['debit', 'withdrawal', 'paid out', 'dr'] },
      { key: 'credit', label: 'Credit (money in)', kind: 'number', aliases: ['credit', 'deposit', 'paid in', 'cr'] },
    ],
    sample: [
      { date: '2026-01-04', description: 'STRIPE PAYOUT', amount: '4210.55', debit: '', credit: '' },
      { date: '2026-01-06', description: 'AWS EMEA', amount: '-318.20', debit: '', credit: '' },
    ],
    validateRow: (row) => {
      const has = (v: unknown) => String(v ?? '').trim() !== '';
      if (!has(row.amount) && !has(row.debit) && !has(row.credit)) return 'Map an Amount, or a Debit/Credit pair';
      return null;
    },
  },
  {
    id: 'vendors',
    label: 'Vendors',
    blurb: 'Names and emails for the payables sub-ledger.',
    creates: 'vendors',
    note: 'A vendor may belong to one entity or be Shared across all of them. Opening balances are not imported.',
    fields: [
      { key: 'name', label: 'Vendor Name', required: true, aliases: ['name', 'vendor', 'vendor name', 'supplier', 'display name', 'company'] },
      { key: 'email', label: 'Email', aliases: ['email', 'email address', 'e-mail'] },
      { key: 'entity', label: 'Entity', hint: 'Blank means Shared across all entities', aliases: ['entity', 'company', 'book'] },
    ],
    sample: [
      { name: 'Hetzner Online', email: 'billing@hetzner.example', entity: '' },
      { name: 'Figma Inc', email: 'ar@figma.example', entity: '' },
    ],
  },
];

export const importTypeById = (id: string) => IMPORT_TYPES.find((t) => t.id === id) ?? null;

/** Normalised tokens of a header, for whole-word alias matching. */
function tokens(header: string): string {
  return String(header ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Best-guess mapping of file headers onto a type's fields.
 *
 * Exact match on the label or an alias wins; a header that merely contains
 * an alias as a whole word is the fallback. Each header is used once, so
 * two columns never claim the same field.
 */
export function autoMap(def: ImportTypeDef, headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const taken = new Set<string>();
  const normalised = headers.map((h) => ({ raw: h, t: tokens(h) }));

  for (const pass of ['exact', 'contains'] as const) {
    for (const field of def.fields) {
      if (mapping[field.key]) continue;
      const candidates = [field.label, ...(field.aliases ?? [])].map(tokens);
      const hit = normalised.find(({ raw, t }) => {
        if (taken.has(raw) || !t) return false;
        if (pass === 'exact') return candidates.includes(t);
        // whole-word containment, so "in" never matches "Interest"
        return candidates.some((c) => c && new RegExp(`(^| )${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(t));
      });
      if (hit) {
        mapping[field.key] = hit.raw;
        taken.add(hit.raw);
      }
    }
  }
  return mapping;
}

/** Applies a mapping to a raw row, keyed by field. */
export function applyMapping(mapping: Record<string, string>, row: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [fieldKey, header] of Object.entries(mapping)) {
    if (!header) continue;
    out[fieldKey] = String(row[header] ?? '').trim();
  }
  return out;
}

export type RowProblem = { row: number; reason: string };

/** Everything the preview can catch without the server: required, kind, enum, per-type rules. */
export function validateRows(def: ImportTypeDef, mapping: Record<string, string>, rows: Record<string, unknown>[]): RowProblem[] {
  const problems: RowProblem[] = [];
  rows.forEach((raw, i) => {
    const row = applyMapping(mapping, raw);
    const rowNum = i + 2; // +1 zero-index, +1 header
    for (const field of def.fields) {
      const value = row[field.key] ?? '';
      if (field.required && !value) {
        problems.push({ row: rowNum, reason: `${field.label} is required` });
        continue;
      }
      if (!value) continue;
      if (field.kind === 'number' && !Number.isFinite(Number(value.replace(/[,$\s]/g, '')))) {
        problems.push({ row: rowNum, reason: `${field.label} "${value}" is not a number` });
      }
      if (field.kind === 'date' && Number.isNaN(Date.parse(value))) {
        problems.push({ row: rowNum, reason: `${field.label} "${value}" is not a date` });
      }
      if (field.kind === 'enum' && field.options && !field.options.some((o) => o.toLowerCase() === value.toLowerCase())) {
        problems.push({ row: rowNum, reason: `${field.label} must be one of ${field.options.join(', ')} (got "${value}")` });
      }
    }
    const extra = def.validateRow?.(row);
    if (extra) problems.push({ row: rowNum, reason: extra });
  });
  return problems;
}
