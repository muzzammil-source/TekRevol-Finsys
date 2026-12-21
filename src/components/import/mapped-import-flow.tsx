import React, { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  useBulkImportAccounts, useBulkImportContacts, useBulkImportJournalEntries,
  useImportBankStatement, useListAccounts, useListBankAccounts, useListContacts, useListEntities,
  type ApiError, type BulkImportSummary,
} from '@workspace/api-client-react';
import { SurfaceCard } from '@/components/layout';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { entityLabel } from '@/lib/constants';
import { useToast } from '@/hooks/use-toast';
import { AlertTriangle, CheckCircle2, Download, FileUp, Upload } from 'lucide-react';
import {
  applyMapping, autoMap, groupSummary, validateAgainstContext, validateRows,
  type ImportTypeDef, type RowProblem,
} from '@/lib/import-types';

// Steps 2 and 3 of the Import hub (2026-12-05): browse a file, then map its
// columns onto the chosen type's fields and run the import.
//
// The file is parsed IN THE BROWSER with SheetJS, which reads CSV and XLSX
// alike, so the mapping grid and the preview work on the user's real rows
// before anything is sent. Each type then dispatches to the endpoint that
// already owns that data:
//   COA        -> POST /api/accounts/bulk
//   Customers  -> POST /api/contacts/bulk   (contactType: Customer)
//   Vendors    -> POST /api/contacts/bulk   (contactType: Vendor)
//   Journal    -> POST /api/journal-entries/bulk
//   Bank       -> POST /api/bank-transactions/import (the file itself, with
//                 the mapping, because that parser also handles OFX/QBO and
//                 does the duplicate-hashing)
// Nothing here re-implements a rule the server enforces; the preview only
// catches what it can without a round trip.

const NONE = '__none__';

function problemsByRow(problems: RowProblem[]) {
  const map = new Map<number, string[]>();
  for (const p of problems) {
    if (!map.has(p.row)) map.set(p.row, []);
    map.get(p.row)!.push(p.reason);
  }
  return map;
}

export function MappedImportFlow({ def, onDone }: { def: ImportTypeDef; onDone?: () => void }) {
  const { toast } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [entityId, setEntityId] = useState('');
  const [bankAccountId, setBankAccountId] = useState('');
  const [summary, setSummary] = useState<BulkImportSummary | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  const { data: entitiesData } = useListEntities();
  const entities = useMemo(() => (entitiesData || []) as any[], [entitiesData]);
  const { data: bankAccountsData } = useListBankAccounts();
  const bankAccounts = useMemo(() => (bankAccountsData || []) as any[], [bankAccountsData]);
  // Needed so the preview can tell whether a named account, entity or
  // contact actually exists — the server's checks, run before upload.
  const { data: accountsData } = useListAccounts();
  const { data: contactsData } = useListContacts();

  const importAccounts = useBulkImportAccounts();
  const importContacts = useBulkImportContacts();
  const importJournal = useBulkImportJournalEntries();
  const importBank = useImportBankStatement();
  const busy = importAccounts.isPending || importContacts.isPending || importJournal.isPending || importBank.isPending;

  const problems = useMemo(() => {
    if (!rows.length) return [];
    const ctx = {
      accounts: (accountsData || []) as any[],
      entities: entities as any[],
      contacts: (contactsData || []) as any[],
      defaultEntityId: entityId ? entities.find((e) => String(e.id) === entityId)?.name : undefined,
    };
    // Shape first, then everything that needs the database or the grouping.
    return [...validateRows(def, mapping, rows), ...validateAgainstContext(def, mapping, rows, ctx)];
  }, [def, mapping, rows, accountsData, contactsData, entities, entityId]);

  const grouping = useMemo(
    () => (def.id === 'journal-entries' && rows.length ? groupSummary(mapping, rows) : null),
    [def.id, mapping, rows],
  );
  const byRow = useMemo(() => problemsByRow(problems), [problems]);
  const missingRequired = def.fields.filter((f) => f.required && !mapping[f.key]);
  const needsEntity = def.id === 'journal-entries' || def.id === 'customers';
  const canRun = rows.length > 0
    && missingRequired.length === 0
    && problems.length === 0
    && (def.id !== 'bank' || !!bankAccountId)
    && (!needsEntity || !!entityId || !!mapping.entity);

  // ---- Step 2: the file -------------------------------------------------
  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    if (!picked) return;
    setParseError(null);
    setSummary(null);
    try {
      const buf = await picked.arrayBuffer();
      // raw:false so dates and numbers arrive as the strings the user sees,
      // which is what the mapping preview and the server parsers expect.
      const wb = XLSX.read(buf, { type: 'array', cellDates: false, raw: false });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      if (!sheet) throw new Error('That file has no readable sheet');
      const parsed = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false });
      if (parsed.length === 0) throw new Error('No data rows found under the header');
      const cols = Object.keys(parsed[0]);
      setFile(picked);
      setHeaders(cols);
      setRows(parsed);
      setMapping(autoMap(def, cols));
    } catch (err: any) {
      setParseError(err.message || 'Could not read that file');
      setFile(null);
      setHeaders([]);
      setRows([]);
    } finally {
      // so picking the same file again still fires onChange
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const downloadTemplate = () => {
    const ws = XLSX.utils.json_to_sheet(
      def.sample.map((r) => Object.fromEntries(def.fields.map((f) => [f.label, r[f.key] ?? '']))),
    );
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, def.label.slice(0, 31));
    XLSX.writeFile(wb, `${def.id}-template.xlsx`);
  };

  const reset = () => {
    setFile(null); setHeaders([]); setRows([]); setMapping({}); setSummary(null); setParseError(null);
  };

  // ---- Step 3: run it ---------------------------------------------------
  // `partial` is a parameter rather than state: the partial button has to
  // act on this click, and a setState would not be readable until the next
  // render.
  const run = (partial = false) => {
    if (!canRun && !partial) return;
    const mapped = rows.map((r) => applyMapping(mapping, r));
    const done = (res: BulkImportSummary, noun: string) => {
      setSummary(res);
      onDone?.();
      toast({
        title: res.failedCount ? `Imported with ${res.failedCount} problem(s)` : `Imported ${res.successCount} ${noun}`,
        description: res.entriesCreated ? `${res.entriesCreated} journal entr${res.entriesCreated === 1 ? 'y' : 'ies'} posted.` : undefined,
        variant: res.failedCount ? 'destructive' : undefined,
      });
    };
    const failed = (err: ApiError) => {
      // The server answers { error, errors: [{row, reason}] }. Showing only
      // the sentence leaves the user with a count and no idea which rows —
      // keep the detail and render it like a finished import's problems.
      const detail = err.details;
      if (detail?.errors?.length) {
        setSummary({
          totalRows: rows.length,
          successCount: 0,
          failedCount: detail.errors.length,
          errors: detail.errors,
          warnings: detail.warnings ?? [],
        });
      }
      toast({ title: 'Import failed', description: err.message, variant: 'destructive' });
    };

    if (def.id === 'coa') {
      // This endpoint takes the sheet's own column names.
      const payload = mapped.map((r) => ({
        'Account Name': r.name, 'Main Type': r.type, 'Sub-Type': r.subType ?? '',
        code: r.code ?? '', 'Parent Account': r.parentAccount ?? '',
      }));
      importAccounts.mutate({ rows: payload } as any, { onSuccess: (res: any) => done(res, 'accounts'), onError: failed });
      return;
    }
    if (def.id === 'customers' || def.id === 'vendors') {
      importContacts.mutate(
        { rows: mapped, contactType: def.id === 'customers' ? 'Customer' : 'Vendor', entityId: entityId ? Number(entityId) : null },
        { onSuccess: (res) => done(res, def.id), onError: failed },
      );
      return;
    }
    if (def.id === 'journal-entries') {
      importJournal.mutate(
        { rows: mapped, entityId: entityId ? Number(entityId) : null, allowPartial: partial },
        { onSuccess: (res) => done(res, 'lines'), onError: failed },
      );
      return;
    }
    if (def.id === 'bank' && file) {
      // The bank parser reads the FILE (it also handles OFX/QBO and does the
      // duplicate hashing), so it gets the mapping rather than the rows.
      importBank.mutate(
        {
          bankAccountId: Number(bankAccountId),
          file,
          columnMapping: {
            dateColumn: mapping.date,
            descriptionColumn: mapping.description,
            ...(mapping.amount ? { amountColumn: mapping.amount } : {}),
            ...(mapping.debit ? { debitColumn: mapping.debit } : {}),
            ...(mapping.credit ? { creditColumn: mapping.credit } : {}),
            hasHeaderRow: true,
          },
        } as any,
        {
          onSuccess: (res: any) => done(
            { totalRows: rows.length, successCount: res.inserted ?? 0, failedCount: (res.errors || []).length, errors: res.errors || [], warnings: res.duplicatesSkipped ? [{ row: 0, reason: `${res.duplicatesSkipped} duplicate row(s) skipped` }] : [] },
            'transactions',
          ),
          onError: failed,
        },
      );
    }
  };

  // ---- render -----------------------------------------------------------
  if (summary) {
    return (
      <SurfaceCard>
        <div className="mb-3 flex items-center gap-2">
          {summary.failedCount ? <AlertTriangle className="size-5 text-amber-600" /> : <CheckCircle2 className="size-5 text-emerald-600" />}
          <h3 className="text-sm font-semibold">{def.label} import finished</h3>
        </div>
        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="rounded-md border p-3"><div className="text-2xl font-bold">{summary.totalRows}</div><div className="text-xs text-muted-foreground">Rows read</div></div>
          <div className="rounded-md border p-3"><div className="text-2xl font-bold text-emerald-700">{summary.successCount}</div><div className="text-xs text-muted-foreground">Imported</div></div>
          <div className="rounded-md border p-3"><div className="text-2xl font-bold text-rose-700">{summary.failedCount}</div><div className="text-xs text-muted-foreground">Failed</div></div>
        </div>
        {summary.entriesCreated != null && (
          <p className="mt-3 text-xs text-muted-foreground">{summary.entriesCreated} journal entr{summary.entriesCreated === 1 ? 'y' : 'ies'} posted{summary.entryNumbers?.length ? `: ${summary.entryNumbers.slice(0, 6).join(', ')}${summary.entryNumbers.length > 6 ? '…' : ''}` : ''}.</p>
        )}
        {(summary.errors.length > 0 || (summary.warnings?.length ?? 0) > 0) && (
          <div className="mt-3 max-h-56 overflow-y-auto rounded-md border text-xs">
            {summary.errors.map((e, i) => (
              <div key={`e${i}`} className="border-b px-3 py-1.5 last:border-0"><span className="font-mono text-rose-700">Row {e.row}</span> — {e.reason}</div>
            ))}
            {(summary.warnings || []).map((w, i) => (
              <div key={`w${i}`} className="border-b px-3 py-1.5 text-muted-foreground last:border-0"><span className="font-mono">{w.row ? `Row ${w.row}` : 'Note'}</span> — {w.reason}</div>
            ))}
          </div>
        )}
        <div className="mt-4 flex gap-2">
          <Button variant="outline" onClick={reset}>Import another file</Button>
        </div>
      </SurfaceCard>
    );
  }

  return (
    <>
      {/* ---- Step 2: browse ---- */}
      <SurfaceCard>
        <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Step 2 — Choose a file</div>
        <p className="mb-3 text-sm text-muted-foreground">{def.blurb} CSV or XLSX.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => fileInput.current?.click()} data-pick-import-file>
            <Upload className="mr-2 size-4" /> {file ? 'Choose a different file' : 'Browse…'}
          </Button>
          <Button variant="outline" onClick={downloadTemplate} data-download-template>
            <Download className="mr-2 size-4" /> Sample template
          </Button>
          {file && <span className="text-xs text-muted-foreground"><FileUp className="mr-1 inline size-3.5" />{file.name} · {rows.length} row(s)</span>}
        </div>
        <input ref={fileInput} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={handleFile} />
        {parseError && <p className="mt-3 text-xs text-rose-700" data-parse-error>{parseError}</p>}
        {def.note && <p className="mt-3 rounded border bg-muted/30 px-2 py-1.5 text-[11px] text-muted-foreground">{def.note}</p>}
      </SurfaceCard>

      {/* ---- Step 3: map, check, run ---- */}
      {rows.length > 0 && (
        <>
          <SurfaceCard>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Step 3 — Match the columns</div>
            <p className="mb-3 text-sm text-muted-foreground">
              Matched {Object.values(mapping).filter(Boolean).length} of {def.fields.length} fields automatically. Change any of them below.
            </p>

            {(def.id === 'bank' || needsEntity) && (
              <div className="mb-4 flex flex-wrap gap-3">
                {def.id === 'bank' && (
                  <label className="block w-64">
                    <span className="mb-1 block text-xs font-medium">Bank account <span className="text-rose-600">*</span></span>
                    <Select value={bankAccountId} onValueChange={setBankAccountId}>
                      <SelectTrigger className="h-9 text-xs" aria-label="Bank account"><SelectValue placeholder="Which account?" /></SelectTrigger>
                      <SelectContent>
                        {bankAccounts.map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </label>
                )}
                {needsEntity && (
                  <label className="block w-64">
                    <span className="mb-1 block text-xs font-medium">
                      Entity{mapping.entity ? ' (fallback)' : def.id === 'customers' ? ' *' : ''}
                    </span>
                    <Select value={entityId} onValueChange={setEntityId}>
                      <SelectTrigger className="h-9 text-xs" aria-label="Entity"><SelectValue placeholder={mapping.entity ? 'Used when the column is blank' : 'Pick an entity'} /></SelectTrigger>
                      <SelectContent>
                        {entities.map((e) => <SelectItem key={e.id} value={String(e.id)}>{entityLabel(e.name)}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </label>
                )}
              </div>
            )}

            <div className="overflow-x-auto">
              <Table className="min-w-[620px]">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-xs">Field in FinSys</TableHead>
                    <TableHead className="text-xs">Column in your file</TableHead>
                    <TableHead className="text-xs">First value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {def.fields.map((f) => {
                    const chosen = mapping[f.key] || '';
                    const firstValue = chosen ? String(rows[0]?.[chosen] ?? '') : '';
                    return (
                      <TableRow key={f.key} data-map-field={f.key}>
                        <TableCell className="align-top">
                          <div className="text-xs font-medium">
                            {f.label}{f.required && <span className="ml-1 text-rose-600">*</span>}
                          </div>
                          {f.hint && <div className="text-[11px] text-muted-foreground">{f.hint}</div>}
                        </TableCell>
                        <TableCell className="align-top">
                          <Select
                            value={chosen || NONE}
                            onValueChange={(v) => setMapping((m) => ({ ...m, [f.key]: v === NONE ? '' : v }))}
                          >
                            <SelectTrigger className="h-8 w-full text-xs" aria-label={`Column for ${f.label}`}>
                              <SelectValue placeholder="— not mapped —" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NONE}>— not mapped —</SelectItem>
                              {headers.map((h) => <SelectItem key={h} value={h}>{h}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell className="align-top font-mono text-[11px] text-muted-foreground">
                          {chosen ? (firstValue || <span className="text-muted-foreground/50">(blank)</span>) : <span className="text-muted-foreground/50">—</span>}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </SurfaceCard>

          {/* preview + validation */}
          <SurfaceCard padded={false}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Preview — first 5 rows</div>
              {grouping && (
                <span className="text-[11px] text-muted-foreground" data-grouping-summary>
                  {rows.length} line(s) → <strong>{grouping.entries}</strong> entr{grouping.entries === 1 ? 'y' : 'ies'}
                  {grouping.withoutReference > 0 && <> · {grouping.withoutReference} line(s) have no Reference, grouped by date + description</>}
                </span>
              )}
              {problems.length === 0 ? (
                <Badge variant="outline" className="border-transparent bg-emerald-50 text-[10px] text-emerald-800">
                  <CheckCircle2 className="mr-1 size-3" /> {rows.length} row(s) look valid
                </Badge>
              ) : (
                <Badge variant="outline" className="border-transparent bg-rose-50 text-[10px] text-rose-800" data-validation-problems>
                  <AlertTriangle className="mr-1 size-3" /> {problems.length} problem(s) in {byRow.size} row(s)
                </Badge>
              )}
            </div>
            <div className="overflow-x-auto">
              <Table className="min-w-[620px]">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="w-12 text-xs">Row</TableHead>
                    {def.fields.map((f) => <TableHead key={f.key} className="text-xs whitespace-nowrap">{f.label}</TableHead>)}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.slice(0, 5).map((raw, i) => {
                    const row = applyMapping(mapping, raw);
                    const rowNum = i + 2;
                    const rowProblems = byRow.get(rowNum);
                    return (
                      <TableRow key={i} className={rowProblems ? 'bg-rose-50/50' : undefined}>
                        <TableCell className="font-mono text-[11px] text-muted-foreground">{rowNum}</TableCell>
                        {def.fields.map((f) => (
                          <TableCell key={f.key} className="text-xs whitespace-nowrap">
                            {row[f.key] || <span className="text-muted-foreground/50">—</span>}
                          </TableCell>
                        ))}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            {problems.length > 0 && (
              <div className="max-h-44 overflow-y-auto border-t text-xs">
                {problems.slice(0, 50).map((p, i) => (
                  <div key={i} className="border-b px-4 py-1.5 last:border-0">
                    <span className="font-mono text-rose-700">Row {p.row}</span> — {p.reason}
                  </div>
                ))}
                {problems.length > 50 && <div className="px-4 py-1.5 text-muted-foreground">…and {problems.length - 50} more.</div>}
              </div>
            )}
          </SurfaceCard>

          <SurfaceCard>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-muted-foreground">
                {missingRequired.length > 0
                  ? <>Map {missingRequired.map((f) => f.label).join(', ')} to continue.</>
                  : problems.length > 0
                    ? <>Fix the {problems.length} problem(s) above, or correct the mapping.</>
                    : def.id === 'bank' && !bankAccountId
                      ? <>Pick the bank account these lines belong to.</>
                      : needsEntity && !entityId && !mapping.entity
                        ? <>Pick an entity, or map an Entity column.</>
                        : <>Ready: {rows.length} row(s) will become {def.creates}.</>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={reset} disabled={busy}>Start over</Button>
                {def.id === 'journal-entries' && problems.length > 0 && missingRequired.length === 0 && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => run(true)}
                    data-run-partial
                  >
                    {busy ? 'Importing…' : 'Import the entries that are valid'}
                  </Button>
                )}
                <Button onClick={() => run(false)} disabled={!canRun || busy} data-run-import>
                  {busy ? 'Importing…' : `Import ${rows.length} row(s)`}
                </Button>
              </div>
            </div>
          </SurfaceCard>
        </>
      )}
    </>
  );
}
