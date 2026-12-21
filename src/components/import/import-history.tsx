import React, { useMemo, useState } from 'react';
import { useImportBatches, useListEntities, useUndoImportBatch } from '@workspace/api-client-react';
import { SurfaceCard } from '@/components/layout';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/lib/auth';
import { entityLabel } from '@/lib/constants';
import { Undo2 } from 'lucide-react';
import { invalidateLedgerDerivedQueries } from '@/lib/ledger-queries';
import { useQueryClient } from '@tanstack/react-query';

// Recent imports, with a way back out (2026-12-10).
//
// Lives on the hub rather than inside one flow, because a batch can now
// come from either importer — the QuickBooks report or a mapped
// spreadsheet — and "undo the file I just loaded" shouldn't depend on
// remembering which one you used.
//
// Undo DELETES the entries; it does not reverse them. An import is working
// data its author just created, not filed history. The confirmation says
// so plainly, because there is no audit log to recover from.
export function ImportHistory() {
  const { data: batches } = useImportBatches();
  const { data: entitiesData } = useListEntities();
  const entities = useMemo(() => (entitiesData || []) as any[], [entitiesData]);
  const undo = useUndoImportBatch();
  const { can } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<any | null>(null);

  const rows = (batches || []) as any[];
  if (rows.length === 0) return null;

  return (
    <>
      <SurfaceCard padded={false}>
        <div className="border-b px-5 py-3 text-[13px] font-semibold">Recent imports</div>
        <div className="overflow-x-auto">
          <Table className="min-w-[720px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-xs">File</TableHead>
                <TableHead className="text-xs">Source</TableHead>
                <TableHead className="text-xs">Entity</TableHead>
                <TableHead className="text-xs">Status</TableHead>
                <TableHead className="text-xs text-right">Rows</TableHead>
                <TableHead className="text-xs text-right">Entries</TableHead>
                <TableHead className="text-xs">When</TableHead>
                <TableHead className="text-xs text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((b) => {
                const undoable = b.status === 'POSTED' || b.status === 'DRAFT';
                return (
                  <TableRow key={b.id} data-import-batch={b.id}>
                    <TableCell className="text-xs">{b.filename || '—'}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{b.source}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {entityLabel(entities.find((e) => e.id === b.entityId)?.name || String(b.entityId))}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-[10px] ${b.status === 'POSTED' ? 'border-transparent bg-emerald-50 text-emerald-800' : b.status === 'DISCARDED' ? 'border-transparent bg-muted text-muted-foreground' : ''}`}>
                        {b.status === 'DISCARDED' ? 'Undone' : b.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs">{b.rowCount}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{b.entryCount}</TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{b.createdAt}</TableCell>
                    <TableCell className="text-right">
                      {can('post') && undoable ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs text-muted-foreground hover:text-rose-700"
                          onClick={() => setConfirming(b)}
                          disabled={undo.isPending}
                          data-undo-batch={b.id}
                        >
                          <Undo2 className="mr-1 size-3.5" /> Undo
                        </Button>
                      ) : <span className="text-[11px] text-muted-foreground">—</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </SurfaceCard>

      <AlertDialog open={!!confirming} onOpenChange={(o) => { if (!o) setConfirming(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo this import?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  This <strong>deletes the {confirming?.entryCount ?? 0} journal entr{confirming?.entryCount === 1 ? 'y' : 'ies'}</strong> this
                  file created, with their lines. Every balance and report they feed changes immediately.
                </p>
                <p className="text-muted-foreground">
                  There is no undo for this, and nothing records that the entries existed. Entries you
                  posted by hand are not touched — only the ones that came from this file.
                </p>
                <p className="rounded border bg-muted/40 px-2 py-1 font-mono text-[11px]">
                  {confirming?.filename || '(no filename)'} · {confirming?.source} · {confirming?.createdAt}
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={undo.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={undo.isPending}
              onClick={(ev) => {
                // Held open until the server answers, so a refusal (a locked
                // period, a reconciled line) is read in place.
                ev.preventDefault();
                const b = confirming;
                undo.mutate({ id: b.id }, {
                  onSuccess: (res) => {
                    setConfirming(null);
                    invalidateLedgerDerivedQueries(queryClient);
                    toast({ title: `Undid import ${b.id}`, description: `${res.deletedEntries} entr${res.deletedEntries === 1 ? 'y' : 'ies'} removed from the ledger.` });
                  },
                  onError: (err: any) => toast({ title: 'Could not undo this import', description: err.message, variant: 'destructive' }),
                });
              }}
            >
              {undo.isPending ? 'Undoing…' : 'Delete these entries'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
