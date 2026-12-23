import React from 'react';
import { BookOpenCheck, LayoutGrid } from 'lucide-react';
import { useWorkspace, type WorkspaceMode } from '@/lib/workspace';

// Workspace switcher (2026-12-23). Sits directly under the branding, and
// is built to the same shape as ThemeToggle so the two read as one family
// of controls — one notch tighter, since this one carries longer labels
// and should not outweigh the product name above it.

const OPTIONS: { value: WorkspaceMode; label: string; hint: string; icon: typeof LayoutGrid }[] = [
  {
    value: 'accounting',
    label: 'Accounting',
    hint: 'Statutory books — ledger, banking and the statements',
    icon: BookOpenCheck,
  },
  {
    value: 'reporting',
    label: 'Reporting',
    hint: 'Custom Reporting — build your own reports over the same data',
    icon: LayoutGrid,
  },
];

export function WorkspaceSwitcher() {
  const { mode, setMode } = useWorkspace();

  return (
    <div
      className="flex items-center gap-0.5 rounded-md border border-border bg-muted/50 p-0.5"
      role="radiogroup"
      aria-label="Workspace"
      data-workspace-switcher
      data-workspace-mode={mode}
    >
      {OPTIONS.map((o) => {
        const active = mode === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={o.hint}
            onClick={() => setMode(o.value)}
            data-workspace-option={o.value}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded px-1.5 py-[3px] text-[10.5px] font-medium transition-colors ${
              active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <o.icon className="size-3 shrink-0" aria-hidden />
            <span>{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}
