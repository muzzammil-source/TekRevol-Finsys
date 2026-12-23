# API reference

All routes are served by `server/index.ts` under `/api`. JSON in, JSON out.
**Authentication is required** (since 2026-09-17): every route except
`GET /api/auth/status`, `POST /api/auth/login` and `POST /api/auth/bootstrap`
needs a session cookie (`finsys_session`, httpOnly, SameSite=Lax). Access is
checked server-side by role and entity — see *Authentication & access* below.
Errors: `401 {code:"UNAUTHENTICATED"}`, `403 {code:"FORBIDDEN"|"ENTITY_FORBIDDEN"|"ENTITY_REQUIRED"|"PASSWORD_CHANGE_REQUIRED"}`, `429` on login throttle.

## Authentication & access

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/api/auth/status` | — | `{ needsSetup }` — true while no users exist |
| POST | `/api/auth/bootstrap` | `{ fullName, email, password }` | First-run only: creates the first Admin and signs in (409 once any user exists) |
| POST | `/api/auth/login` | `{ email, password }` | Sets the session cookie. 5 failures per email+IP → locked 15 min |
| POST | `/api/auth/logout` | — | Ends the session |
| GET | `/api/auth/me` | — | `{ user, capabilities[] }` (allowed while a temporary password is pending) |
| POST | `/api/auth/change-password` | `{ currentPassword, newPassword }` | Clears the temporary flag; signs out other sessions |
| POST | `/api/auth/forgot-password` | `{ email }` | Public. Emails a one-hour, single-use reset link. Always `{ ok: true }` — never reveals whether the address exists. 5 per email+IP per 15 min. Without SMTP configured the link is logged to the server console instead |
| POST | `/api/auth/reset-password` | `{ token, password }` | Public. Consumes the token, applies the password policy, ends every session for that user, then signs in with a fresh one. 400 if the token is unknown, used or expired |
| GET/POST | `/api/users` | `{ fullName, email, password, role, allEntities, entityIds[] }` | Admin only |
| PUT | `/api/users/:id` | `{ fullName?, email?, role?, allEntities?, entityIds?, status? }` | Admin only; can't demote/disable the last active Admin or disable yourself |
| POST | `/api/users/:id/reset-password` | `{ password }` | Admin only; forces a change at next sign-in, ends sessions |
| PUT | `/api/bank-transactions/:id/stage` | `{ accountId?, chargedToEntityId?, contactId?, splits? }` or `{ clear: true }` | "Save for review" — Bookkeeper and up; no ledger effect |

Passwords: ≥ 10 characters with a letter and a number. Capabilities by role:

| Capability | Admin | Manager | Bookkeeper | Auditor |
|---|:-:|:-:|:-:|:-:|
| read | ✓ | ✓ | ✓ | ✓ |
| stage (categorize / split / From-To, save for review) | ✓ | ✓ | ✓ | |
| import (statements) | ✓ | ✓ | ✓ | |
| contacts.write (no opening balances) | ✓ | ✓ | ✓ | |
| post (post / unpost / bulk, opening balances) | ✓ | ✓ | | |
| coa.write | ✓ | ✓ | | |
| admin (users, entities, exchange rates, periods, Plaid, legacy AP/AR) | ✓ | | | |

Entity isolation: users without All Entities only see their entities' rows (lists filtered server-side; Shared structure visible, but Shared records can't be created/changed). Statutory reports need `?entityId=` of an accessible entity (auto-filled when the user has exactly one); consolidated views and management analytics require all-entity access. Posting checks the bank entity and every charged-to entity. The authoritative rule list is `RULES` in `server/auth.ts` — unlisted routes are Admin + all-entities only.

The frontend never calls these directly: it uses the hooks in
`packages/api-client-react/src/index.ts`. When you add a route, add the hook.

Month parameters are `YYYY-MM`. Dates are `YYYY-MM-DD`. Amounts are numbers;
`usdAmount` is the reporting figure.

---

## Chart of accounts

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/accounts` | `?type=Asset\|Liability\|Equity\|Revenue\|Expense&entityId=` | `useListAccounts` |
| POST | `/api/accounts` | `{ name, type, subType, entityId (number or null = Shared — key required), parentId?, code? }` — 400 on invalid type/parent; `code` optional (auto from the type's band when blank), 409 if a supplied code is already used | `useCreateAccount` |
| PUT | `/api/accounts/:id` | same shape + `isActive?`; omitted fields keep current values. **409** if a `type` or `entityId` change is refused (see below), or if sub-accounts would no longer match | `useUpdateAccount` |
| DELETE | `/api/accounts/:id` | — **409** with a reason if the account is used (journal lines, sub-accounts, bank feed, rules, bills, invoices, payments) | `useDeleteAccount` |
| POST | `/api/accounts/bulk` | array of rows (Excel import): `Account Name`, `Main Type`, `Sub-Type`, optional `Account Code`, optional `Parent Account` (code or exact name, may be later in the file) → `{ totalRows, successCount, failedCount, errors, warnings }` | `useBulkImportAccounts` |
| POST | `/api/accounts/bulk-delete` | `{ ids: number[] }` → `{ deleted, skipped: [{ id, name, reason }] }` — deletes only unused accounts, children before parents | `useBulkDeleteAccounts` |
| GET | `/api/accounts/balances` (see also `/api/reports/general-ledger`, whose `accounts[]` carry the head's own `entityId`, `null` = Shared, and whose `lines[]` carry `transactionType` + `splitAccounts[]` — the other accounts on the same entry, for the QuickBooks-style Split column, 2026-10-12) | `?asOfDate&currency&entityId` → raw debit − credit per account. With `entityId`: that entity's + Shared accounts, and **every balance (Shared included) counts only that entity's postings** (403 without access); without it, consolidated over the user's visible entities | `useListAccountBalances` |
| GET | `/api/accounts/:id/register` | `?entityId` (optional, limits lines to that entity) → `{ account, lines[] }` with `runningBalanceUSD` (debit − credit, at each line's rate) | `useAccountRegister(id, opts, entityId)` |

Error bodies are `{ error: "…" }`; the client (`apiFetch`) surfaces that message directly.

Account fields: `id`, `code`, `category`, `name`, `type` (`Asset` \| `Liability` \|
`Equity` \| `Revenue` \| `Expense`), `subType`, `description`, `currency`,
`entityId`, `isActive`, `parentId`. See `docs/DATA-MODEL.md` for the rules.

## Customers & Vendors (sub-ledger)

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/contacts` | `?entityId=` (own + Shared) `&type=Customer\|Vendor&includeInactive=true` → contacts with derived `receivedUSD`, `paidUSD`, `outstandingUSD`, `postedLineCount`, `lastActivityDate` | `useListContacts` |
| POST | `/api/contacts` | `{ name, contactType, entityId (number or null — key required), email?, projectName? (customers only; ignored for vendors) }` — 409 on duplicate; 400 if a **Customer** is Shared (`entityId: null`) — customers belong to exactly one entity, only vendors may be Shared | `useCreateContact` |
| POST | `/api/contacts/bulk` | `{ rows: [...], contactType?, entityId? }` → `{ totalRows, successCount, failedCount, errors[], warnings[] }` (2026-12-05). Bulk customer/vendor import. Rows already present (case-insensitive `name` + type + entity, the same key as `ux_contacts_name_type_entity`) are **skipped as warnings**, so re-importing an overlapping sheet is safe. A Customer must name one entity; a Vendor may be Shared. **Opening balances are not imported** — those post a journal entry, which needs `post`. Capability `contacts.write` | `useBulkImportContacts` |
| PUT | `/api/contacts/:id` | `{ name?, contactType?, entityId?, email?, projectName?, isActive? }` — 409 if type/entity changes on a contact with ledger lines; 400 if the change would make a Shared customer (legacy Shared customers stay editable) | `useUpdateContact` |
| DELETE | `/api/contacts/:id` | — 409 if the contact has ledger lines | `useDeleteContact` |
| GET | `/api/contacts/:id/ledger` | → `{ contact, lines[] }` — Statement of Account: Posted tagged lines (USD per line) with `affectsBalance` (Receivables/Payables line) and `runningBalanceUSD` | `useContactLedger` |
| GET | `/api/reports/subledger` | `?accountId&entityId&asOfDate&netTermsDays` → AR/AP control account itemized by customer/vendor (+ "Unassigned" for untagged lines): `{ account, items[], controlBalanceUSD, itemsTotalUSD, reconciles }`. Each item also carries `aging { current, d1_30, d31_60, d61_90, d90_plus }`, with `agingTotals` and `agingReconciles` alongside (2026-10-12) | `useSubledger` |

`fetchContactLedger(contactId)` (non-hook, same endpoint) is used for bulk ledger export: the Contacts page fetches every contact in view and `src/lib/ledger-export.ts` builds the Excel (SheetJS, summary + one sheet per contact) or PDF (`jspdf` + `jspdf-autotable`) statement client-side — opening balance, dated posted lines, debit/credit and running/closing balance. No export endpoint; figures are the same derived ledger.

Contact create/update also accept `openingBalance` (number, entity functional currency) and `openingBalanceDate` (as-of date). A non-zero opening balance requires an entity (400 for Shared). The balance fields returned per contact include `openingBalance`, `openingBalanceCurrency`, `openingBalanceDate`, `openingBalanceEntryId`; `outstandingUSD` is the Current Balance. Updating re-posts the opening entry only when amount/date (or type/entity) changes; deleting a contact whose only activity is its opening balance removes that entry too. Trial Balance rows now include `category`; Balance Sheet account rows include `accountId`.

**Currency on amount fields (2026-12-21).** Two different bases appear in these payloads and the field names are the only thing that distinguishes them, so read them carefully:

- `GET /api/accounts/:id/register` returns each line's `debit` / `credit` **as entered**, with that line's own `currency` and `exchangeRate`, plus `runningBalanceUSD` — the server's translation at each line's own stamped rate. A register can therefore mix currencies down the Debit column while the Balance column stays USD.
- `GET /api/reports/general-ledger` returns `debit` / `credit` **already translated to USD** (`r.debit * rate`). Its new `sourceCurrency` field (2026-12-21) names the currency the line was *entered* in — it must never be used to label those figures, which are USD.
- `GET /api/reports/subledger` returns both: native `debit`/`credit` with `currency`, and explicit `debitUSD`/`creditUSD`.

Nothing in the UI converts; display helpers in `src/lib/money.ts` only label what the server sends.

**Changing an account's Main Type (2026-12-21).** Posted history no longer blocks it. No report stores a line's type — `queryPostedLines` selects `a.type IN (...)` and `summarizeByAccount` takes the normal-balance side from the live row — so changing the type reclassifies every posted line in the account at once, with no backfill. Debits and credits are untouched, so the trial balance still foots; and what leaves one side of A = L + E arrives in Retained Earnings on the other, so the Balance Sheet still balances. **Prior periods are restated**: a statement printed before the change will not match one printed after it.

Three changes are still refused with **409**: an account a bank feed posts into, or one whose category is `Cash & Equivalents`, leaving `Asset` (cash on hand, the cash-flow statement and the runway are computed from those); and an `Intercompany Clearing` account becoming anything but `Asset` or `Liability` (the report pairs Due From with Due To by type).

When the type changes and the caller supplies neither `subType` nor `category`, the Sub-Type is **cleared** and the category set to `Uncategorized` — keeping the old one would leave, say, a Liability's `Payables` heading on a P&L row. It is not a guess at the right bucket, because every category that carries weight (`Cash & Equivalents`, `Intercompany`, `Cost of Goods Sold`) would change a total if assumed wrongly. Send a `subType` with the change to set it in one call.

A response whose type changed carries a `typeChange` object: `{ previousType, type, linesReclassified, totalDebitUsd, totalCreditUsd, balanceUsdUnderPreviousType, balanceUsdUnderNewType, normalBalanceFlipped, movedBetweenStatements, fromStatement, toStatement, trialBalanceUnaffected, priorPeriodsRestated, note, subTypeCleared, categoryNowUncategorized, setSubTypeHint }`. The two signed balances show the normal-balance flip on the same unchanged rows.

**Changing an account's entity (2026-12-17).** `PUT /api/accounts/:id` treats the three directions differently, because entity attribution is carried by `journal_entries.entityId` and `bank_accounts.entityId` — never by `accounts.entityId` — so widening an account's scope moves no historical figure:

- **Specific → Shared (widening)** is allowed even with posted history. The one refusal is an `Intercompany Clearing` head, which the intercompany report attributes by its owning entity.
- **Shared → Specific (narrowing)** is allowed only when the target entity is the sole entity with activity here (posted or draft lines, and bank feeds). Otherwise **409**.
- **One entity → another** is still refused with **409** once anything is posted.

A response whose entity actually changed carries an additional `entityScopeChange` object: `{ kind: "widen"|"narrow"|"move", previousEntityId, entityId, postedLinesPreserved, postingEntityIds[], bankFeedsPreserved, entriesAttributed }`. `entriesAttributed` counts journal entries that had no usable entity of their own (NULL, or pointing at a deleted entity) and were stamped with the account's previous entity in the same transaction as the update — normally 0, since `journal_entries.entityId` is NOT NULL.

Entity-scoped cash figures (`/api/reports/cash-flow`, `/api/reports/cash-flow-trend`, `/api/reports/executive`) now **include** Shared cash heads and scope their amounts by `je.entityId`, rather than matching `accounts.entityId = ?` and dropping them. Consolidated figures are unchanged; a single-entity view that previously ignored an already-Shared cash account now counts that entity's own postings to it.

`GET /api/reports/balance-sheet` account rows additionally carry `parentId`, `hasChildren`, `summaryOnly` and `rollupAmount` / `rollupUsdAmount`, which is what lets the statement draw a parent/sub-account hierarchy. `amount` is the account's OWN balance and the section totals sum those, so a `summaryOnly` row — an ancestor with no postings of its own, present only to carry its place in the tree — contributes 0. As of 2026-12-16 `equity` also returns an `accounts` array (the posted equity accounts, same row shape); those sum by their own amounts to `equity.ownersEquity`, and `equity.total` remains `ownersEquity + retainedEarnings` — Retained Earnings is computed, never posted, so it is not among them.

Bank-feed posting accepts an optional payee: `POST /api/bank-transactions/:id/post` `{ …, contactId? }`, `POST /api/bank-transactions/bulk-post` items `{ …, contactId? }`, and `POST /api/bank-transactions/:id/post-split` lines `{ accountId, entityId, amount, contactId? }`. The General Ledger report returns `contactId`, `contactName`, `contactType` per line.

## Departments

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/departments` | — | `useListDepartments` |
| POST | `/api/departments` | `{ name }` | `useCreateDepartment` |

Names are unique, case-insensitive.

## Revenue

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/revenue` | `?month=YYYY-MM` | `useListRevenue` |
| GET | `/api/revenue/clients` | — | (client list for autocomplete) |
| POST | `/api/revenue` | revenue object | `useCreateRevenue` |
| PUT | `/api/revenue/:id` | revenue object | `useUpdateRevenue` |
| DELETE | `/api/revenue/:id` | — | `useDeleteRevenue` |
| POST | `/api/revenue/bulk` | array of rows | `useBulkImportRevenue` |
| POST | `/api/revenue/bulk-delete` | `{ ids: number[] }` | `useBulkDeleteRevenue` |

Revenue fields: `date`, `brand`, `projectName`, `client`, `revenueType`
(`Fresh` \| `Recurring` \| `Upsell`), `originalCurrency`, `originalAmount`,
`exchangeRate`, `usdAmount`, `actualMonth`, `cashReceivedIn`, `notes`.

## Expenses

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/expenses` | `?month=YYYY-MM` | `useListExpenses` |
| POST | `/api/expenses` | expense object | `useCreateExpense` |
| PUT | `/api/expenses/:id` | expense object | `useUpdateExpense` |
| DELETE | `/api/expenses/:id` | — | `useDeleteExpense` |
| POST | `/api/expenses/bulk` | array of rows | `useBulkImportExpenses` |
| POST | `/api/expenses/bulk-delete` | `{ ids: number[] }` | `useBulkDeleteExpenses` |

Expense fields: `date`, `vendor`, `expenseCategory`, `expenseHead`,
`description`, `department`, `accountId`, `originalCurrency`, `originalAmount`,
`exchangeRate`, `usdAmount`, `paidByEntity`, `paidFromBank`, `costOwner`,
`allocationMethod`, `caPct`, `txPct`, `uaePct`, `pkPct`, `buzzPct`,
`actualMonth`, `notes`.

## Exchange rates

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/exchange-rates` | `?month=YYYY-MM` | `useListExchangeRates` |
| POST | `/api/exchange-rates` | rate object (upsert) | `useUpsertExchangeRate` |
| DELETE | `/api/exchange-rates/:id` | — | `useDeleteExchangeRate` |

Unique on `(currency, effectiveMonth)`. POST upserts.

## Allocation rules

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/allocation-rules` | — | `useListAllocationRules` |
| POST | `/api/allocation-rules` | rule object | `useCreateAllocationRule` |
| PUT | `/api/allocation-rules/:id` | rule object | `useUpdateAllocationRule` |
| DELETE | `/api/allocation-rules/:id` | — | `useDeleteAllocationRule` |

Rule fields: `name`, `description`, `caPct`, `txPct`, `uaePct`, `pkPct`,
`buzzPct`. Percentages are not validated to total 100.

## Intercompany transactions

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/intercompany-transactions` | `?month=YYYY-MM` | `useListIntercompanyTransactions` |
| POST | `/api/intercompany-transactions` | transaction object | `useCreateIntercompanyTransaction` |
| PUT | `/api/intercompany-transactions/:id` | transaction object | `useUpdateIntercompanyTransaction` |
| DELETE | `/api/intercompany-transactions/:id` | — | `useDeleteIntercompanyTransaction` |

Fields: `fromEntity`, `toEntity`, `date`, `originalCurrency`, `originalAmount`,
`exchangeRate`, `usdAmount`, `description`.

## Reports (all derived — read only)

| Method | Path | Params | Hook |
|---|---|---|---|
| GET | `/api/dashboard` | `?month`, `?brand` | `useGetDashboard` |
| GET | `/api/monthly-trend` | — | `useGetMonthlyTrend` |
| GET | `/api/consolidated-pl` | `?month` | `useGetConsolidatedPL` |
| GET | `/api/brand-pl` | `?entity` (required), `?month` | `useGetBrandPL` |
| GET | `/api/monthly-pl` | `?year`, `?brand` | `useGetMonthlyPL` |
| GET | `/api/allocation` | `?month` | `useGetAllocationReport` |
| GET | `/api/intercompany` | `?month` | `useGetIntercompany` |
| GET | `/api/bank-spending` | `?month` | `useGetBankSpending` |

These endpoints compute from the transactional tables on every request. Never
add a route that reads a stored report total.

## Banking (Plaid + manual)

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/plaid/status` | — | `usePlaidStatus` |
| GET | `/api/plaid/items` | — | `usePlaidItems` |
| GET | `/api/plaid/accounts` | — | `usePlaidAccounts` |
| GET | `/api/plaid/transactions` | `?limit=50` | `usePlaidTransactions` |
| GET | `/api/plaid/items/:id/unposted` | — | `usePlaidUnpostedTransactions` |
| PATCH | `/api/plaid/items/:id/transactions/review` | `{ transactionIds, reviewStatus }` | `useUpdatePlaidTransactionReview` |
| POST | `/api/plaid/link-token` | — | `useCreatePlaidLinkToken` |
| POST | `/api/plaid/exchange` | `{ publicToken, institution }` | `useExchangePlaidPublicToken` |
| POST | `/api/plaid/manual-items` | `{ institutionName, country, icon }` | `useCreateManualPlaidItem` |
| POST | `/api/plaid/items/:id/sync` | — | `useSyncPlaidItem` |
| DELETE | `/api/plaid/items/:id` | — | `useDeletePlaidItem` |
| GET | `/api/plaid/items/:id/statements` | — | `usePlaidStatements` |
| POST | `/api/plaid/items/:id/statements` | multipart `statement` file | `useUploadPlaidStatement` |
| GET | `/api/plaid/statements/:id/download` | — | (direct link) |

`reviewStatus` is `pending` \| `posted` \| `excluded`. Reviewing a transaction
records a status only — it does **not** create an expense record. Wiring review
to posting is roadmap work.

`/api/plaid/status` reports whether Plaid credentials are configured; manual bank
profiles work regardless.

## General Ledger — entities, brands, journal entries (Phase 1.1/1.3)

These tables have existed since Phase 1.1/1.3 but had no REST surface until the
Bank Transactions Hub UI needed one — see `.claude/PHASE_TRACKER.md` for the
rest of the six-phase gap this is a partial start on.

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/entities` | — | `useListEntities` |
| POST | `/api/entities` | `{ name, country, functionalCurrency }` → entity + `intercompanyAccountsCreated`. Creates the same-named brand and reciprocal "Due From / Due To Affiliates — …" accounts with every existing entity, in both sets of books (one transaction) | `useCreateEntity` |
| PUT | `/api/entities/:id` | `{ name?, country?, functionalCurrency? }` — renaming also renames the brand and other entities' auto-named "… — <old name>" clearing accounts | `useUpdateEntity` |
| DELETE | `/api/entities/:id` | — 400 if it has journal entries / bank accounts or other entities have posted against it; otherwise removes its brand, its accounts and other entities' clearing accounts for it → `{ ok, intercompanyAccountsRemoved }` | `useDeleteEntity` |
| GET | `/api/brands` | `?entityId=` | `useListBrands` |
| GET | `/api/reports/cash-flow-trend` | `?entityId&startDate&endDate&currency&granularity=day\|month` → `{ openingPosition, series: [{ bucket, cashIn, cashOut, net, position }] }`. Debits on Cash & Equivalents accounts are cash in, credits cash out (same account set as `/cash-flow`); `position` is the running balance seeded from before the range. Empty buckets are included so a curve never skips a period | `useCashFlowTrend` |
| GET | `/api/backups` | → `{ directory, enabled, intervalHours, keep, backups: [{ name, bytes, createdAt }] }` — the automatic daily snapshots (2026-10-20). Admin + all entities, since a snapshot is the whole book of record plus the users table |
| POST | `/api/backups/run` | Takes a snapshot immediately through SQLite's online backup API, integrity-checks it, prunes old ones → `{ name, bytes, createdAt, durationMs, pruned[] }` |
| GET | `/api/backups/:name/download` | Streams one snapshot. Only names the server itself produced are served, so the path cannot be walked. This is the way to get a copy off the host without shell access |
| POST | `/api/imports/quickbooks/preview` | multipart: `file` (QuickBooks "Transaction Detail by Account" CSV) + `entityId` (capability `import`). **Writes no ledger rows** — parses, pairs each transaction's printed halves back into one entry, and returns `{ batchId, entries[], quarantine[], accounts[], warnings[], duplicateCount, newAccountCount }`. `accounts[]` carries the existing match or a *suggested* type with a confidence flag; `entries[]` carry `importRowHash` and `duplicateOf` (2026-10-13) |
| POST | `/api/imports/quickbooks/:id/commit` | `{ accounts: [{ name, accountId? , create?: { type, subType?, code? } }] }` (capability `import`) — creates the confirmed accounts and writes the batch as **Draft** journal entries, skipping anything whose `importRowHash` is already in the books. 400 if any account name has no decision |
| POST | `/api/import-batches/:id/post` | Draft → Posted for the whole batch (capability `post`). **400 while `quarantineCount > 0`**; the balance trigger still gates each entry |
| POST | `/api/import-batches/:id/discard` | Deletes the batch's draft entries (capability `import`); refused once posted |
| POST | `/api/import-batches/:id/undo` | → `{ batchId, status: 'DISCARDED', deletedEntries, entryNumbers[] }` (2026-12-10). **Deletes every journal entry the batch created, posted ones included**, with their lines and allocations, then marks the batch `DISCARDED`. The counterpart of `/discard`, which only removes Drafts and refuses a POSTED batch. Refused `409` if any of the batch's lines is in a completed reconciliation, and `400` once there is nothing left to undo; a locked period on any entry aborts it. Entries are flipped to Draft inside the transaction first, because posted lines are immutable. Capability `post`, entity-checked | `useUndoImportBatch` |
| GET | `/api/import-batches` / `/api/import-batches/:id` | Batch list / one batch with its parsed payload and entries (capability `read`, entity-filtered) |
| GET | `/api/reports/intercompany-balances` | `?asOfDate` → owner × counterparty matrix read from the `subType = 'Intercompany Clearing'` heads (2026-10-12): `{ entities[], cells[], mismatches[], groupNetUSD, eliminates }`. A cell is debit − credit on that pair's heads, so **positive = the owner is owed**; it carries `mirrorNetUSD` (what the other side's books say) and `difference`, which must be zero. Capability `read`, all-entity users only | `useIntercompanyBalances` |
| GET | `/api/plaid/status` | → `{ configured, ready, configError, env, products, countryCodes, linkedItems }` — why Plaid can't be used, when it can't | `usePlaidStatus` |
| POST | `/api/plaid/link-token` | Creates a Link token (`client_user_id` = signed-in user). Errors return `{ message, errorCode, errorType, requestId }`; a config problem is a 500 with `errorCode: "CONFIGURATION"` | `useCreatePlaidLinkToken` |
| POST | `/api/plaid/exchange` (alias `/api/plaid/exchange-token`) | `{ publicToken, institution }` → saves the item + accounts; same error shape | `useExchangePlaidPublicToken` |
| GET | `/api/exchange-rates/resolve` | `?currency&date` → `{ rate, found, source, effectiveMonth, period }` from the configured `exchange_rates` table (never an external feed) — what the Journal Entry screen pre-fills | `useResolveExchangeRate` / `fetchExchangeRate` |
| POST | `/api/journal-entries` | Manual journal entry: `{ transactionDate, reference?, description?, lines: [{ accountId, entityId, debit, credit, description?, currency?, exchangeRate? }] }` (capability `post`). `debit`/`credit` are NATIVE amounts in the line's `currency` (default USD); `exchangeRate` overrides the configured month rate (400 if a non-USD line has neither). Balancing — overall and per entity — is on the **converted USD** amounts; the line stores native amount + `currency` + `exchangeRate` + `amountUSD`. Each line is one-sided and > 0; total debits = total credits; **each entity's lines must balance on their own**; a line's account must be that entity's own or Shared; period must be unlocked. Posts one `source='ManualJournal'` entry per entity, sharing the reference → `{ ok, journalEntries[], entryNumbers[] }` Each line may also carry `contactId` — the From / To party picked on that line, which is what the Customer/Vendor sub-ledger balances are derived from (2026-10-21). | `useCreateJournalEntry` |
| GET | `/api/journal-entries/:id` | — → the entry plus `lines[]` (each with the account's `code` / `accountName` / `accountEntityId`, and the line's own `debit`, `credit`, `currency`, `exchangeRate`, `memo`) (2026-10-21). Read on demand by the JV screen to pre-fill the form when correcting an entry — the list endpoint returns headers only and the GL report is grouped by account, so neither can rebuild a sheet. Capability `read`, entity-checked | `fetchJournalEntry` (not a hook) |
| POST | `/api/journal-entries/bulk` | `{ rows: [...], entityId?, allowPartial? }` → `{ totalRows, successCount, failedCount, entriesCreated, entryNumbers[], batchId, errors[], warnings[] }` (2026-12-05). Records an `import_batches` row (`source: 'Spreadsheet'`) and stamps every entry's `importBatchId`, so the file can be undone as a unit (2026-12-10). Bulk import from a mapped spreadsheet. Rows are **lines**; the server groups them into entries by `Reference` (else date + description), resolves Account / Entity / Contact columns by code, id or name, and runs each group through the same `prepareManualJournalSheet()` a hand-entered sheet gets. Dates are normalised with the QuickBooks importer's `parseDate` (ISO, `01/31/2026`, `31-Jan-2026`…); a slash date that could be read either way is taken as **month first** and reported in `warnings`. **All-or-nothing** unless `allowPartial`. On refusal the `400` body carries the per-row `errors[]`, not just the count. Capability `post` | `useBulkImportJournalEntries` |
| PUT | `/api/journal-entries/:id` | the same sheet `POST` takes → `{ ok, updated: true, journalEntry }` (2026-11-18). Edits a **manual JV in place**, posted or not: the entry keeps its id and `entryNumber`, its lines are replaced and its header fields updated, in one transaction. Refused `409` for any source other than `ManualJournal` (the message names the screen that owns it), and `400` if the sheet is unbalanced or spans more than one entity (an entry is one entity's book). Inside the transaction the entry is flipped to `Draft` so the immutability triggers allow the line swap, then re-posted — where the balance trigger re-checks it. Capability `post`, entity-checked | `useUpdateJournalEntry` |
| DELETE | `/api/journal-entries/:id` | → `{ deleted: true, entryId, entryNumber, wasPosted }` (2026-11-18). Deletes a **manual JV**, draft or posted, with its lines and monthly allocations, in one transaction. A posted entry's figures leave every balance and report immediately, and nothing records that it existed. Refused `409` for any other source. Capability `post`, entity-checked | `useDeleteJournalEntry` |
| GET | `/api/split-rules` | Reusable multi-entity split templates with their lines (`read`) | `useListSplitRules` |
| POST/PUT/DELETE | `/api/split-rules[/:id]` | Create / edit / delete a rule (Admin + all entities). Percentages are 4 dp and must total exactly 100; an entity may appear once. Rules are configuration only — no posting references them | `useCreateSplitRule` / `useUpdateSplitRule` / `useDeleteSplitRule` |
| GET | `/api/journal-entries` | `?entityId=&brandId=&status=` | `useListJournalEntries` |

`entities`/`brands` use numeric ids, distinct from the string entity codes
(`CA`, `TX`, …) in `src/lib/constants.ts` — see that file's `ENTITIES`. These
three endpoints are read-only; there is still no way to create a journal entry
directly (posting only happens through the bank-transactions/AP/AR flows
below).

## Bank Transactions Hub (Phase 1.2/1.3 GL staging + posting engine)

Distinct from the legacy `/api/plaid/*` connections further down this file —
this is the double-entry-aware staging layer (`bank_accounts`,
`bank_transactions`, `categorization_rules`) that posts into `journal_entries`.

| Method | Path | Params / body | Hook |
|---|---|---|---|
| GET | `/api/bank-accounts` | `?entityId=` | `useListBankAccounts` |
| POST | `/api/bank-accounts` | `{ name, entityId, bankName, accountNumberLast4?, currency?, connectionType?, plaidAccountId? }` | `useCreateBankAccount` |
| PUT | `/api/bank-accounts/:id` | same shape | — |
| DELETE | `/api/bank-accounts/:id` | — | — |
| GET | `/api/bank-transactions` | `?bankAccountId=&status=` — posted rows also carry derived `categoryAccounts: [{ accountId, code, name }]` (non-bank lines of the linked journal entry), `contacts: [{ id, name, contactType }]` (contacts tagged on the posted lines — the From/To column) and `chargedToEntities: [{ entityId, name }]` (entities bearing the cost, read across the `[SPLIT-BT…]` batch, so a cross-entity charge names the other entity) | `useListBankTransactions` |
| GET | `/api/bank-transactions/unposted` | `?bankAccountId=` — rows include `suggestedCategorization` | `useUnpostedBankTransactions` |
| PATCH | `/api/bank-transactions/:id/status` | `{ status: PENDING\|POSTED\|IGNORED }` | — |
| POST | `/api/bank-transactions/import` | multipart, field `statement` (CSV/OFX/QBO) + `bankAccountId` + optional `columnMapping` JSON | `useImportBankStatement` |
| POST | `/api/bank-transactions/plaid-sync` | `{ bankAccountId }` | `useSyncPlaidBankAccount` |
| POST | `/api/bank-transactions/:id/post` | `{ accountId?, entityId?, brandId?, postingDate?, description?, reference? }` | `usePostBankTransaction` |
| POST | `/api/bank-transactions/bulk-post` | `{ items: [{ bankTransactionId, accountId?, entityId?, brandId? }] }` | `useBulkPostBankTransactions` |
| POST | `/api/bank-transactions/bulk-ignore` | `{ ids: number[] }` → `{ ignored, ignoredIds[], skipped: [{ id, reason }] }` (2026-10-20). Clears rows out of the pending feed by setting status `IGNORED` — **not** a delete, so the row's deduplication hash still blocks the same transaction being re-imported. Only rows that are `PENDING` **and** have no `journalEntryId` are touched; anything posted is refused and returned in `skipped`, never silently detached from its entry. Capability `post`, entity-filtered |
| POST | `/api/bank-transactions/:id/unpost` | — → `{ unposted: true, entryId, removedJournalEntryIds[] }`. Reverses a posting: deletes the journal entry (and, for a cross-entity charge, every sibling entry sharing its `[SPLIT-BT…]` reference tag), then returns the feed row to `PENDING` with `journalEntryId` cleared. Refused if the row isn't posted, if it is part of a completed reconciliation, or if any affected entry falls in a locked period. Capability `post`, entity-checked |
| POST | `/api/bank-transactions/bulk-unpost` | `{ ids: number[] }` → `{ unposted, items: [{ bankTransactionId, removedJournalEntryIds[] }], removedJournalEntryCount }` (2026-10-21). Batch form of the above, **all-or-nothing**: every id is validated and reverted inside a single SQLite transaction, so one unusable id (already pending, reconciled, locked period, no access) aborts the whole batch with `{ error, unposted: 0 }` and writes nothing. Capability `post`, entity-checked per row |
| GET | `/api/categorization-rules` | — | `useListCategorizationRules` |
| POST/PUT/DELETE | `/api/categorization-rules[/:id]` | `{ matchPattern, matchType, targetAccountId, targetBrandId?, targetEntityId, priority?, isActive? }` | — (no hook yet — rule management UI doesn't exist) |

`bank_transactions.amount` is signed: positive = credit/money in, negative =
debit/money out. Posting resolves the bank's GL cash account from
`bank_accounts.glAccountId`, falling back to the entity's single seeded "Cash
& Equivalents" account.

## Static

`GET *` — in production only, serves `dist/public/index.html` so client-side
routes resolve on refresh.

---

## Conventions for new endpoints

- Group the route with its domain siblings in `server/index.ts`.
- Filter by `month` with a query parameter, never a path segment.
- Return plain arrays for list endpoints and plain objects for single records.
- Bulk import takes a bare array; bulk delete takes `{ ids: [] }`.
- Add the hook and invalidate the affected query keys in the same change.
- Update this file.

---

## Custom Reporting (2026-12-23)

User-built reports over the same posted ledger the statutory statements
read. Rows source their figure either **live** from the books or from a
number the user typed.

**The invariant:** a live row's figure is computed on every request and
stored nowhere. `custom_report_rows` has no column to cache one in, and no
endpoint accepts one. Only `GET …/resolve` produces numbers (CLAUDE.md
product rule 3). The rules live in `server/custom-report.ts`, which is pure
and tested in `server/custom-report.test.ts`.

| Method | Path | Capability |
|---|---|---|
| GET | `/api/custom-reports/metrics` | read |
| GET | `/api/custom-reports` | read |
| GET | `/api/custom-reports/:id` | read |
| GET | `/api/custom-reports/:id/resolve` | read |
| POST / PUT / DELETE | `/api/custom-reports[/:id]` | coa.write |
| POST | `/api/custom-reports/:id/sections` | coa.write |
| PUT / DELETE | `/api/custom-report-sections/:sectionId` | coa.write |
| POST | `/api/custom-reports/:id/rows` | coa.write |
| PUT / DELETE | `/api/custom-report-rows/:rowId` | coa.write |

Writes use `coa.write` (Admin + Manager): a report definition is reporting
structure, which is what that capability already gates elsewhere. A
Bookkeeper or Auditor can open and export a report, not redefine it.

**Entity scope.** A report carries its own scope in `custom_reports.entityId`
(`NULL` = consolidated), so these routes carry no `entityQuery` marker —
they check the report's own scope with `assertEntityAccess`. A consolidated
report resolves, for a restricted user, over only the entities that user may
see (`reportEntityIds()`), so it can never show an entity they could not
open directly. A report scoped to an entity they cannot access is left out
of the list and 403s on read.

### `GET /api/custom-reports/:id/resolve`

The only endpoint that returns figures. Response:

```jsonc
{
  "report":   { "id": 1, "name": "Q4 Board Pack", "entityId": 43, "entityName": "Rep Co", … },
  "entityScope": "all" | [43],
  "currency": "USD",            // stated, so the basis never has to be inferred
  "resolvedAt": "2026-12-23T…", // these figures are as of NOW, and are not stored
  "sections": [{ "id": 1, "label": "Income", "subtotal": true,
                 "subtotalValue": 150000, "rows": [ … ] }],
  "orphanRows": [ … ],          // rows whose section was deleted — never dropped
  "grandTotal": 150000,
  "hasErrors": false
}
```

Each resolved row adds `value`, `resolvedFrom` (`live` | `manual` |
`unresolved`), `error`, `valueUpdatedBy`, and the account/metric labels.

**Nothing is ever reported as a figure it is not.** A row that cannot
resolve — a deleted account, an unknown metric, a manual row nobody has
filled in — comes back with `value: null` and an `error`, never `0.00`, and
is left out of its subtotal. A section whose rows all failed subtotals to
`null` rather than zero, and `hasErrors` flags the report so a partial total
never looks authoritative.

**Period basis per row.** A P&L account or metric (`statement: "pnl"`) is
the movement between `periodStart` and `periodEnd`; a Balance Sheet one
(`"bs"`) is the position as at `periodEnd`. Figures are summed on each
account type's normal-balance side, the same convention the statutory
statements use, so a custom report and the Balance Sheet agree. Verified on
a fixture: assets 92,000 = liabilities 0 + equity 92,000.

`GET /api/custom-reports/metrics` returns the catalogue (`revenue`,
`expenses`, `grossProfit`, `netIncome`, `totalAssets`, `totalLiabilities`,
`totalEquity`, `cashOnHand`) so no client hardcodes the list.
