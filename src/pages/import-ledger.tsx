import React, { useState } from 'react';
import { PageContent, PageHeader, SurfaceCard } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { NoAccess } from '@/lib/auth';
import { ArrowLeft, BookOpen, Building2, FileSpreadsheet, Landmark, Users } from 'lucide-react';
import { IMPORT_TYPES, importTypeById, type ImportTypeId } from '@/lib/import-types';
import { MappedImportFlow } from '@/components/import/mapped-import-flow';
import { QuickBooksFlow } from '@/components/import/quickbooks-flow';
import { ImportHistory } from '@/components/import/import-history';

// The Import hub (2026-12-05) — what used to be the "Import Ledger" page.
//
// It was one screen hard-wired to a QuickBooks report. It is now a three
// step flow — pick a data type, choose a file, match the columns — with the
// QuickBooks importer kept intact as one option under Journal Entries,
// since a QB report is not a flat table and has no columns to map.
//
// The route (/accounting/import) and every API it calls are unchanged, so
// existing links and the QuickBooks path keep working exactly as before.

const ICONS: Record<ImportTypeId, React.ComponentType<{ className?: string }>> = {
  coa: BookOpen,
  'journal-entries': FileSpreadsheet,
  customers: Users,
  bank: Landmark,
  vendors: Building2,
};

export default function ImportHub() {
  const { can } = useAuth();
  const [typeId, setTypeId] = useState<ImportTypeId | null>(null);
  // Journal entries have two shapes: a flat table to map, or a QuickBooks
  // "Transaction Detail by Account" report, which is neither flat nor
  // mappable and keeps its own importer.
  const [journalMode, setJournalMode] = useState<'choose' | 'mapped' | 'quickbooks'>('choose');

  if (!can('import')) return <NoAccess what="importing" />;

  const def = typeId ? importTypeById(typeId) : null;
  const back = () => { setTypeId(null); setJournalMode('choose'); };

  return (
    <>
      <PageHeader
        title="Import"
        description={def ? `Import ${def.label.toLowerCase()} from a spreadsheet` : 'Bring accounts, entries, contacts and bank data in from a file'}
      >
        {def && (
          <Button variant="outline" onClick={back} data-import-back>
            <ArrowLeft className="mr-2 size-4" /> Change type
          </Button>
        )}
      </PageHeader>

      <PageContent>
        {/* ---- Step 1: what kind of data? ---- */}
        {!def && (
          <SurfaceCard>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Step 1 — What are you importing?</div>
            <p className="mb-4 text-sm text-muted-foreground">Pick the kind of data in your file.</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {IMPORT_TYPES.map((t) => {
                const Icon = ICONS[t.id];
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTypeId(t.id)}
                    className="rounded-lg border p-4 text-left transition hover:border-primary/50 hover:bg-muted/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-import-type={t.id}
                  >
                    <Icon className="mb-2 size-5 text-muted-foreground" />
                    <div className="text-sm font-semibold">{t.label}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{t.blurb}</div>
                  </button>
                );
              })}
            </div>
          </SurfaceCard>
        )}

        {/* Recent imports live here, not inside one flow: a batch can come
            from either importer, and undoing the file you just loaded
            shouldn't depend on remembering which one you used. */}
        {!def && <ImportHistory />}

        {/* ---- Journal entries: which shape of file? ---- */}
        {def?.id === 'journal-entries' && journalMode === 'choose' && (
          <SurfaceCard>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What kind of journal file?</div>
            <p className="mb-4 text-sm text-muted-foreground">Both post to the General Ledger; they just read different file shapes.</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setJournalMode('mapped')}
                className="rounded-lg border p-4 text-left transition hover:border-primary/50 hover:bg-muted/40"
                data-journal-mode="mapped"
              >
                <FileSpreadsheet className="mb-2 size-5 text-muted-foreground" />
                <div className="text-sm font-semibold">Spreadsheet of lines</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  A flat CSV/XLSX with a row per debit or credit. You match the columns.
                </div>
              </button>
              <button
                type="button"
                onClick={() => setJournalMode('quickbooks')}
                className="rounded-lg border p-4 text-left transition hover:border-primary/50 hover:bg-muted/40"
                data-journal-mode="quickbooks"
              >
                <BookOpen className="mb-2 size-5 text-muted-foreground" />
                <div className="text-sm font-semibold">QuickBooks report</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  A “Transaction Detail by Account” export. Read as-is — no mapping, with an account review and a Draft stage before posting.
                </div>
              </button>
            </div>
          </SurfaceCard>
        )}

        {/* ---- Steps 2 and 3 ---- */}
        {def && def.id !== 'journal-entries' && <MappedImportFlow def={def} />}
        {def?.id === 'journal-entries' && journalMode === 'mapped' && <MappedImportFlow def={def} />}
        {def?.id === 'journal-entries' && journalMode === 'quickbooks' && <QuickBooksFlow />}
      </PageContent>
    </>
  );
}
