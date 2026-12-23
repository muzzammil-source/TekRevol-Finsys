import React, { useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { format } from 'date-fns';
import {
  useCustomReports, useCustomReport, useCustomReportResolve, useCustomReportMetrics,
  useCreateCustomReport, useDeleteCustomReport,
  useCreateReportSection, useUpdateReportSection, useDeleteReportSection,
  useCreateReportRow, useUpdateReportRow, useDeleteReportRow,
  useListAccounts, useListEntities,
  type CustomReportSection, type ResolvedCustomReportRow,
} from '@workspace/api-client-react';
import { PageContent, PageHeader } from '@/components/layout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { GLAccountSelect } from '@/components/gl-account-select';
import { useToast } from '@/hooks/use-toast';
import { entityLabel } from '@/lib/constants';
import { useAuth } from '@/lib/auth';
import { formatMoney, BASE_CURRENCY } from '@/lib/money';
import { AlertTriangle, ArrowLeft, Download, Hand, Pencil, Plus, RefreshCw, Activity, Trash2 } from 'lucide-react';

// Custom Reporting (2026-12-23).
//
// The thing this screen has to get across, every time: WHICH FIGURES ARE
// THE BOOKS AND WHICH ARE SOMEBODY'S TYPING. A custom report mixes the two
// on purpose -- that is its reason to exist -- so a live value and a manual
// one must never look alike. Hence the badge on every row, the "entered by
// / at" stamp on manual values, and the banner when a report contains any
// manual figure at all.
//
// Nothing here computes a figure. Everything numeric comes from
// GET /api/custom-reports/:id/resolve, which recomputes server-side on each
// call and stores nothing (CLAUDE.md product rule 3).

const PERIOD_PRESETS = [
  { key: 'ytd', label: 'Year to date' },
  { key: 'q', label: 'This quarter' },
  { key: 'm', label: 'This month' },
] as const;

function presetRange(key: string): { periodStart: string; periodEnd: string } {
  const now = new Date();
  const end = format(now, 'yyyy-MM-dd');
  if (key === 'm') return { periodStart: format(new Date(now.getFullYear(), now.getMonth(), 1), 'yyyy-MM-dd'), periodEnd: end };
  if (key === 'q') {
    const qStart = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1);
    return { periodStart: format(qStart, 'yyyy-MM-dd'), periodEnd: end };
  }
  return { periodStart: `${now.getFullYear()}-01-01`, periodEnd: end };
}

/** The badge that keeps a typed number from passing as a derived one. */
function SourceBadge({ row }: { row: ResolvedCustomReportRow }) {
  if (row.resolvedFrom === 'manual') {
    return (
      <Badge variant="outline" className="gap-1 border-amber-200 bg-amber-50 text-amber-800" data-source-badge="manual">
        <Hand className="size-2.5" aria-hidden /> Manual
      </Badge>
    );
  }
  if (row.resolvedFrom === 'live') {
    return (
      <Badge variant="outline" className="gap-1 border-emerald-200 bg-emerald-50 text-emerald-800" data-source-badge="live">
        <Activity className="size-2.5" aria-hidden /> Live
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 border-border text-muted-foreground" data-source-badge="unresolved">
      <AlertTriangle className="size-2.5" aria-hidden /> Unset
    </Badge>
  );
}

function rowSourceLabel(row: ResolvedCustomReportRow): string {
  if (row.source === 'manual') return 'Entered by hand';
  if (row.liveKind === 'account') return row.accountCode ? `${row.accountCode} - ${row.accountName}` : 'Account';
  if (row.liveKind === 'metric') return row.metricLabel || String(row.metricKey);
  return '-';
}

export function CustomReportsHub() {
  const { can } = useAuth();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const { data: reports, isLoading } = useCustomReports();
  const { data: entities } = useListEntities();
  const create = useCreateCustomReport();
  const del = useDeleteCustomReport();
  const [open, setOpen] = useState(false);
  const mayEdit = can('coa.write');

  const [draft, setDraft] = useState(() => ({ name: '', description: '', entityId: '' as string, ...presetRange('ytd') }));

  const submit = async () => {
    try {
      const made: any = await create.mutateAsync({ ...draft, entityId: draft.entityId ? Number(draft.entityId) : null } as any);
      setOpen(false);
      setDraft({ name: '', description: '', entityId: '', ...presetRange('ytd') });
      toast({ title: 'Report created', description: `"${made.name}" is ready to build.` });
      navigate(`/reporting/${made.id}`);
    } catch (e: any) {
      toast({ title: 'Could not create the report', description: e?.details?.error || e.message, variant: 'destructive' });
    }
  };

  return (
    <>
      <PageHeader
        title="Custom Reporting"
        description="Build a report over the same posted ledger the statutory statements read - with room for figures you enter yourself."
      >
        {mayEdit && (
          <Button size="sm" onClick={() => setOpen(true)} data-new-report>
            <Plus className="mr-1.5 size-4" /> New report
          </Button>
        )}
      </PageHeader>

      <PageContent>
        {isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : !reports?.length ? (
          <Card className="border-border shadow-sm">
            <CardContent className="flex flex-col items-center gap-2 py-14 text-center">
              <div className="text-sm font-medium text-foreground">No custom reports yet</div>
              <p className="max-w-md text-[13px] text-muted-foreground">
                A custom report is a set of rows you define. Each row either reads a figure live from the ledger -
                an account balance or a KPI - or holds a number you type in. Live rows are recomputed every time
                the report is opened.
              </p>
              {mayEdit && (
                <Button size="sm" className="mt-2" onClick={() => setOpen(true)}>
                  <Plus className="mr-1.5 size-4" /> Create the first one
                </Button>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-report-list>
            {reports.map((r) => (
              <Card key={r.id} className="flex flex-col border-border shadow-sm transition-colors hover:border-ring" data-report-card={r.id}>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="truncate text-sm font-semibold">
                        <Link href={`/reporting/${r.id}`} className="hover:underline">{r.name}</Link>
                      </CardTitle>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">{r.periodStart} to {r.periodEnd}</p>
                    </div>
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {r.entityId ? entityLabel(r.entityName || `Entity ${r.entityId}`) : 'All entities'}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col justify-between gap-3">
                  <p className="line-clamp-2 text-[12px] text-muted-foreground">
                    {r.description || <span className="italic text-muted-foreground/70">No description</span>}
                  </p>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>{r.rowCount ?? 0} row{(r.rowCount ?? 0) === 1 ? '' : 's'}</span>
                    <div className="flex items-center gap-1">
                      <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-[11px]">
                        <Link href={`/reporting/${r.id}`}>Open</Link>
                      </Button>
                      {mayEdit && (
                        <Button
                          size="sm" variant="ghost"
                          className="h-7 px-2 text-[11px] text-destructive hover:text-destructive"
                          data-delete-report={r.id}
                          onClick={async () => {
                            if (!window.confirm(`Delete "${r.name}"? This removes the report definition. Nothing in the ledger is touched.`)) return;
                            await del.mutateAsync(r.id);
                            toast({ title: 'Report deleted' });
                          }}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </PageContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>New custom report</DialogTitle>
            <DialogDescription>The period and entity set the scope every live row is computed against.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Name</Label>
              <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Q4 Board Pack" data-report-name />
            </div>
            <div>
              <Label className="text-xs">Description <span className="text-muted-foreground">(optional)</span></Label>
              <Textarea rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Period start</Label>
                <Input type="date" value={draft.periodStart} onChange={(e) => setDraft({ ...draft, periodStart: e.target.value })} />
              </div>
              <div>
                <Label className="text-xs">Period end</Label>
                <Input type="date" value={draft.periodEnd} onChange={(e) => setDraft({ ...draft, periodEnd: e.target.value })} />
              </div>
            </div>
            <div className="flex gap-1">
              {PERIOD_PRESETS.map((p) => (
                <Button key={p.key} type="button" size="sm" variant="outline" className="h-7 text-[11px]"
                  onClick={() => setDraft({ ...draft, ...presetRange(p.key) })}>
                  {p.label}
                </Button>
              ))}
            </div>
            <div>
              <Label className="text-xs">Entity scope</Label>
              <Select value={draft.entityId || '__all'} onValueChange={(v) => setDraft({ ...draft, entityId: v === '__all' ? '' : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all">All entities (consolidated)</SelectItem>
                  {(entities || []).map((e: any) => (
                    <SelectItem key={e.id} value={String(e.id)}>{entityLabel(e.name)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={submit} disabled={create.isPending || !draft.name.trim()} data-create-report>
              {create.isPending ? 'Creating...' : 'Create report'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function CustomReportView({ params }: { params?: { id?: string } }) {
  const id = Number(params?.id);
  const { can } = useAuth();
  const { toast } = useToast();
  const mayEdit = can('coa.write');

  const definition = useCustomReport(id);
  const resolved = useCustomReportResolve(id);
  const { data: metricData } = useCustomReportMetrics();
  const { data: accounts } = useListAccounts();
  const createSection = useCreateReportSection();
  const deleteSection = useDeleteReportSection();
  const updateSection = useUpdateReportSection();
  const deleteRow = useDeleteReportRow();

  const [editingRow, setEditingRow] = useState<any | null>(null);
  const [addingToSection, setAddingToSection] = useState<number | null>(null);

  const report = resolved.data?.report ?? definition.data?.report;
  const sections = resolved.data?.sections ?? [];
  const metrics = metricData?.metrics ?? [];

  const manualCount = useMemo(
    () => sections.flatMap((s) => s.rows).concat(resolved.data?.orphanRows ?? [])
      .filter((r) => r.resolvedFrom === 'manual').length,
    [sections, resolved.data],
  );

  const exportCsv = () => {
    if (!resolved.data) return;
    // The export carries the SOURCE and the note, not just the number -- a
    // spreadsheet that drops the live/manual distinction is exactly how a
    // typed figure ends up quoted as if it came from the ledger.
    const rows: string[][] = [['Section', 'Row', 'Source', 'Basis', `Value (${BASE_CURRENCY})`, 'Note', 'Entered by', 'Entered at']];
    const line = (sectionLabel: string, r: ResolvedCustomReportRow) => [
      sectionLabel, r.label,
      r.resolvedFrom === 'manual' ? 'Manual' : r.resolvedFrom === 'live' ? 'Live' : 'Unresolved',
      rowSourceLabel(r),
      r.value === null ? '' : String(r.value),
      r.note || '', r.valueUpdatedBy || '', r.valueUpdatedAt || '',
    ];
    for (const s of resolved.data.sections) {
      for (const r of s.rows) rows.push(line(s.label, r));
      rows.push([s.label, `${s.label} subtotal`, '', '', s.subtotalValue === null ? '' : String(s.subtotalValue), '', '', '']);
    }
    // Orphans are on the screen, so they belong in the file. Leaving them
    // out would drop a row the reader can see -- and the manual ones are
    // exactly the rows nobody should lose track of.
    for (const r of resolved.data.orphanRows) rows.push(line('Unassigned', r));
    rows.push(['', 'TOTAL', '', '', resolved.data.grandTotal === null ? '' : String(resolved.data.grandTotal), '', '', '']);
    const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(report?.name || 'custom-report').replace(/[^\w.-]+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (definition.isLoading) return <PageContent><Skeleton className="h-64 w-full" /></PageContent>;
  if (!report) {
    return (
      <PageContent>
        <Card className="border-border"><CardContent className="py-12 text-center text-sm text-muted-foreground">
          That report no longer exists. <Link href="/reporting" className="underline">Back to Custom Reporting</Link>
        </CardContent></Card>
      </PageContent>
    );
  }

  return (
    <>
      <PageHeader
        title={report.name}
        description={
          <>
            {report.periodStart} to {report.periodEnd} ·{' '}
            {report.entityId ? entityLabel(report.entityName || `Entity ${report.entityId}`) : 'All entities, consolidated'} ·
            {' '}figures in {BASE_CURRENCY}
            {report.description ? <> · {report.description}</> : null}
          </>
        }
      >
        <Button asChild size="sm" variant="outline">
          <Link href="/reporting"><ArrowLeft className="mr-1.5 size-4" /> All reports</Link>
        </Button>
        <Button size="sm" variant="outline" onClick={() => resolved.refetch()} disabled={resolved.isFetching} data-refresh>
          <RefreshCw className={`mr-1.5 size-4 ${resolved.isFetching ? 'animate-spin' : ''}`} /> Refresh
        </Button>
        <Button size="sm" variant="outline" onClick={exportCsv} disabled={!resolved.data} data-export-csv>
          <Download className="mr-1.5 size-4" /> Export CSV
        </Button>
      </PageHeader>

      <PageContent>
        {manualCount > 0 && (
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800" data-manual-warning>
            <Hand className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {manualCount} figure{manualCount === 1 ? '' : 's'} in this report {manualCount === 1 ? 'was' : 'were'} entered
              by hand and {manualCount === 1 ? 'does' : 'do'} not come from the ledger. Each is badged
              <strong className="mx-1">Manual</strong>below, with whoever entered it.
            </span>
          </div>
        )}
        {resolved.data?.hasErrors && (
          <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700" data-error-warning>
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>Some rows could not produce a figure. They are shown blank rather than as 0.00, and are left out of the subtotals.</span>
          </div>
        )}

        {resolved.isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <Card className="border-border shadow-sm">
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Row</TableHead>
                    <TableHead className="text-xs">Source</TableHead>
                    <TableHead className="text-xs">Basis</TableHead>
                    <TableHead className="text-xs text-right">Value ({BASE_CURRENCY})</TableHead>
                    {mayEdit && <TableHead className="w-[90px] text-xs text-right">Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sections.map((section) => (
                    <React.Fragment key={section.id}>
                      <TableRow className="bg-muted/50 hover:bg-muted/50">
                        <TableCell colSpan={mayEdit ? 5 : 4} className="py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground" data-section-label>
                              {section.label}
                              {!section.subtotal && <span className="ml-2 font-normal normal-case">(memo - excluded from the total)</span>}
                            </span>
                            {mayEdit && (
                              <div className="flex items-center gap-1">
                                <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]"
                                  onClick={() => setAddingToSection(section.id)} data-add-row={section.id}>
                                  <Plus className="mr-1 size-3" /> Row
                                </Button>
                                <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]"
                                  title={section.subtotal ? 'Exclude this section from the grand total' : 'Include this section in the grand total'}
                                  onClick={() => updateSection.mutateAsync({ id: section.id, subtotal: !section.subtotal })}>
                                  {section.subtotal ? 'Make memo' : 'Count in total'}
                                </Button>
                                <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px] text-destructive hover:text-destructive"
                                  onClick={async () => {
                                    if (!window.confirm(`Delete the "${section.label}" heading? Its rows are kept and move to Unassigned.`)) return;
                                    await deleteSection.mutateAsync(section.id);
                                  }}>
                                  <Trash2 className="size-3" />
                                </Button>
                              </div>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>

                      {section.rows.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={mayEdit ? 5 : 4} className="py-3 text-center text-[12px] text-muted-foreground">
                            No rows in this section yet
                          </TableCell>
                        </TableRow>
                      ) : section.rows.map((row) => (
                        <ReportRowCells key={row.id} row={row} mayEdit={mayEdit}
                          onEdit={() => setEditingRow(row)}
                          onDelete={async () => {
                            if (!window.confirm(`Delete the row "${row.label}"?`)) return;
                            await deleteRow.mutateAsync(row.id);
                          }} />
                      ))}

                      <TableRow className="border-t-2">
                        <TableCell colSpan={3} className="py-2 text-[12px] font-semibold text-foreground">{section.label} subtotal</TableCell>
                        <TableCell className="py-2 text-right font-mono text-[13px] font-semibold tabular-nums" data-section-subtotal={section.id}>
                          {section.subtotalValue === null
                            ? <span className="text-muted-foreground/70">-</span>
                            : formatMoney(section.subtotalValue, BASE_CURRENCY)}
                        </TableCell>
                        {mayEdit && <TableCell />}
                      </TableRow>
                    </React.Fragment>
                  ))}

                  {!!resolved.data?.orphanRows?.length && (
                    <>
                      <TableRow className="bg-muted/50 hover:bg-muted/50">
                        <TableCell colSpan={mayEdit ? 5 : 4} className="py-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Unassigned - kept after their section was deleted
                          </span>
                        </TableCell>
                      </TableRow>
                      {resolved.data.orphanRows.map((row) => (
                        <ReportRowCells key={row.id} row={row} mayEdit={mayEdit}
                          onEdit={() => setEditingRow(row)}
                          onDelete={async () => { await deleteRow.mutateAsync(row.id); }} />
                      ))}
                    </>
                  )}

                  <TableRow className="border-t-2 bg-muted/30 hover:bg-muted/30">
                    <TableCell colSpan={3} className="py-3 text-[13px] font-bold text-foreground">Total</TableCell>
                    <TableCell className="py-3 text-right font-mono text-[14px] font-bold tabular-nums" data-grand-total>
                      {resolved.data?.grandTotal === null || resolved.data?.grandTotal === undefined
                        ? <span className="text-muted-foreground/70">-</span>
                        : formatMoney(resolved.data.grandTotal, BASE_CURRENCY)}
                    </TableCell>
                    {mayEdit && <TableCell />}
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}

        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-muted-foreground">
            {resolved.data?.resolvedAt && <>Live figures computed {format(new Date(resolved.data.resolvedAt), 'd MMM yyyy, HH:mm')} - nothing on this screen is stored.</>}
          </p>
          {mayEdit && (
            <Button size="sm" variant="outline"
              onClick={() => createSection.mutateAsync({ reportId: id, label: `Section ${sections.length + 1}` })}
              data-add-section>
              <Plus className="mr-1.5 size-4" /> Add section
            </Button>
          )}
        </div>
      </PageContent>

      {(editingRow || addingToSection !== null) && (
        <RowEditor
          reportId={id} row={editingRow} sectionId={addingToSection}
          sections={sections} accounts={accounts || []} metrics={metrics}
          onClose={() => { setEditingRow(null); setAddingToSection(null); }}
          onSaved={(what) => toast({ title: what })}
        />
      )}
    </>
  );
}

function ReportRowCells({ row, mayEdit, onEdit, onDelete }: {
  row: ResolvedCustomReportRow; mayEdit: boolean; onEdit: () => void; onDelete: () => void;
}) {
  return (
    <TableRow data-report-row={row.id} data-row-source={row.resolvedFrom}>
      <TableCell className="text-[13px]">
        <div className="font-medium text-foreground">{row.label}</div>
        {row.note && <div className="mt-0.5 text-[11px] italic text-muted-foreground">{row.note}</div>}
        {row.error && <div className="mt-0.5 text-[11px] text-red-700" data-row-error>{row.error}</div>}
      </TableCell>
      <TableCell>
        <SourceBadge row={row} />
        {row.resolvedFrom === 'manual' && row.valueUpdatedAt && (
          <div className="mt-0.5 text-[10px] text-muted-foreground" data-manual-stamp>
            {row.valueUpdatedBy ? `${row.valueUpdatedBy}, ` : ''}{format(new Date(row.valueUpdatedAt), 'd MMM yyyy')}
          </div>
        )}
      </TableCell>
      <TableCell className="text-[12px] text-muted-foreground">{rowSourceLabel(row)}</TableCell>
      <TableCell className="text-right font-mono text-[13px] tabular-nums">
        {row.value === null
          ? <span className="text-muted-foreground/70" title={row.error || 'No figure'}>-</span>
          : <span className={row.value < 0 ? 'text-red-700' : undefined}>{formatMoney(row.value, BASE_CURRENCY)}</span>}
      </TableCell>
      {mayEdit && (
        <TableCell className="text-right">
          <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onEdit} data-edit-row={row.id}>
            <Pencil className="size-3.5" />
          </Button>
          <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-destructive hover:text-destructive" onClick={onDelete}>
            <Trash2 className="size-3.5" />
          </Button>
        </TableCell>
      )}
    </TableRow>
  );
}

function RowEditor({ reportId, row, sectionId, sections, accounts, metrics, onClose, onSaved }: {
  reportId: number;
  row: any | null;
  sectionId: number | null;
  sections: CustomReportSection[];
  accounts: any[];
  metrics: { key: string; label: string; group: string; description: string }[];
  onClose: () => void;
  onSaved: (what: string) => void;
}) {
  const { toast } = useToast();
  const createRow = useCreateReportRow();
  const updateRow = useUpdateReportRow();
  const [form, setForm] = useState(() => ({
    label: row?.label ?? '',
    source: (row?.source ?? 'live') as 'live' | 'manual',
    liveKind: (row?.liveKind ?? 'account') as 'account' | 'metric',
    accountId: row?.accountId ? String(row.accountId) : '',
    metricKey: row?.metricKey ?? '',
    manualValue: row?.manualValue === null || row?.manualValue === undefined ? '' : String(row.manualValue),
    note: row?.note ?? '',
    signMode: (row?.signMode ?? 'natural') as 'natural' | 'raw' | 'negate',
    sectionId: String(row?.sectionId ?? sectionId ?? sections[0]?.id ?? ''),
  }));

  const save = async () => {
    const payload: any = {
      label: form.label,
      source: form.source,
      note: form.note,
      signMode: form.signMode,
      sectionId: form.sectionId ? Number(form.sectionId) : null,
      liveKind: form.source === 'live' ? form.liveKind : null,
      accountId: form.source === 'live' && form.liveKind === 'account' ? Number(form.accountId) : null,
      metricKey: form.source === 'live' && form.liveKind === 'metric' ? form.metricKey : null,
      manualValue: form.source === 'manual' && form.manualValue !== '' ? Number(form.manualValue) : null,
    };
    try {
      if (row) await updateRow.mutateAsync({ id: row.id, ...payload });
      else await createRow.mutateAsync({ reportId, ...payload });
      onSaved(row ? 'Row updated' : 'Row added');
      onClose();
    } catch (e: any) {
      toast({ title: 'Could not save the row', description: e?.details?.error || e.message, variant: 'destructive' });
    }
  };

  const byGroup = useMemo(() => {
    const map = new Map<string, typeof metrics>();
    for (const m of metrics) map.set(m.group, [...(map.get(m.group) || []), m]);
    return [...map.entries()];
  }, [metrics]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{row ? 'Edit row' : 'Add row'}</DialogTitle>
          <DialogDescription>
            A live row is recomputed from the ledger every time the report is opened. A manual row keeps the number
            you type until you change it.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <Label className="text-xs">Label</Label>
            <Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })}
              placeholder="Recurring revenue" data-row-label />
          </div>

          <div>
            <Label className="text-xs">Section</Label>
            <Select value={form.sectionId || '__none'} onValueChange={(v) => setForm({ ...form, sectionId: v === '__none' ? '' : v })}>
              <SelectTrigger><SelectValue placeholder="Unassigned" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">Unassigned</SelectItem>
                {sections.map((s) => <SelectItem key={s.id} value={String(s.id)}>{s.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-xs">Where the figure comes from</Label>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {(['live', 'manual'] as const).map((s) => (
                <button key={s} type="button" onClick={() => setForm({ ...form, source: s })}
                  data-source-option={s}
                  className={`rounded-md border px-3 py-2 text-left text-[12px] transition-colors ${
                    form.source === s ? 'border-foreground bg-muted/40' : 'border-border hover:bg-muted/30'
                  }`}>
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    {s === 'live' ? <Activity className="size-3" /> : <Hand className="size-3" />}
                    {s === 'live' ? 'Live from FinSys' : 'Entered by hand'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {s === 'live' ? 'An account balance or a KPI' : 'A number this report carries'}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {form.source === 'live' ? (
            <>
              <div>
                <Label className="text-xs">Read</Label>
                <Select value={form.liveKind} onValueChange={(v) => setForm({ ...form, liveKind: v as any })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="account">A chart-of-accounts balance</SelectItem>
                    <SelectItem value="metric">A reporting metric</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {form.liveKind === 'account' ? (
                <div>
                  <Label className="text-xs">Account</Label>
                  <GLAccountSelect accounts={accounts} value={form.accountId}
                    onChange={(v) => setForm({ ...form, accountId: v })} />
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    A P&amp;L account reads as the movement inside the report's period; a Balance Sheet account
                    reads as its position at the period end.
                  </p>
                </div>
              ) : (
                <div>
                  <Label className="text-xs">Metric</Label>
                  <Select value={form.metricKey} onValueChange={(v) => setForm({ ...form, metricKey: v })}>
                    <SelectTrigger data-metric-select><SelectValue placeholder="Pick a metric" /></SelectTrigger>
                    <SelectContent>
                      {byGroup.map(([group, items]) => (
                        <React.Fragment key={group}>
                          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{group}</div>
                          {items.map((m) => <SelectItem key={m.key} value={m.key}>{m.label}</SelectItem>)}
                        </React.Fragment>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </>
          ) : (
            <div>
              <Label className="text-xs">Value ({BASE_CURRENCY})</Label>
              <Input type="number" step="0.01" value={form.manualValue}
                onChange={(e) => setForm({ ...form, manualValue: e.target.value })}
                placeholder="Leave blank to fill in later" data-manual-value />
              <p className="mt-1 text-[11px] text-muted-foreground">
                Saved with your name and the time, and badged <strong>Manual</strong> wherever it appears.
              </p>
            </div>
          )}

          <div>
            <Label className="text-xs">Sign</Label>
            <Select value={form.signMode} onValueChange={(v) => setForm({ ...form, signMode: v as any })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="natural">Natural - revenue and income read positive</SelectItem>
                <SelectItem value="negate">Flip - show the opposite sign</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-xs">Note <span className="text-muted-foreground">(optional)</span></Label>
            <Textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })}
              placeholder="Where this came from, or why it is entered by hand" data-row-note />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={!form.label.trim() || createRow.isPending || updateRow.isPending} data-save-row>
            {row ? 'Save row' : 'Add row'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
