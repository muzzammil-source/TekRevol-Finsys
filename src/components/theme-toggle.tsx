import React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type Theme } from '@/lib/theme';

// Day / Night switcher (2026-12-21). Lives in the sidebar footer, which is
// the one surface present on every screen -- this app has no global top
// header; each page renders its own PageHeader.
//
// Three segments rather than a single toggle, because the preference is a
// tri-state: "System" has to be reachable, and a two-way switch gives no
// way back to it once the user has picked a side.

const OPTIONS: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Day', icon: Sun },
  { value: 'dark', label: 'Night', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, resolved, setTheme } = useTheme();

  return (
    <div
      className="flex items-center gap-0.5 rounded-md border border-border bg-muted/50 p-0.5"
      role="radiogroup"
      aria-label="Colour theme"
      data-theme-toggle
      data-theme-choice={theme}
      data-theme-resolved={resolved}
    >
      {OPTIONS.map((o) => {
        const active = theme === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={`${o.label} theme`}
            title={
              o.value === 'system'
                ? `Follow the system setting (currently ${resolved})`
                : `${o.label} theme`
            }
            onClick={() => setTheme(o.value)}
            data-theme-option={o.value}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              active
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <o.icon className="size-3.5 shrink-0" aria-hidden />
            {!compact && <span>{o.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
