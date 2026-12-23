import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';

// Workspace mode (2026-12-23). Two ways of using the same books:
//
//   accounting  — the statutory book of record: Dashboard, Banking, COA,
//                 GL, Trial Balance, Journal Entry, Import, Directory and
//                 the statutory statements. This is the default and is
//                 what every existing route belongs to.
//   reporting   — Custom Reporting: user-built reports over the same data.
//
// The mode changes which navigation the sidebar OFFERS. It does not gate
// routes: every accounting URL keeps working while Custom Reporting is
// selected, and vice versa. Hiding a route behind a UI mode would turn a
// bookmark into a dead link, and the mode is a convenience, not a
// permission — the server's RBAC table is what actually decides access.
//
// Deliberately separate from the theme (src/lib/theme.tsx): they persist
// under different keys and neither reads the other, so switching workspace
// never disturbs Day/Night and vice versa.

export type WorkspaceMode = 'accounting' | 'reporting';

export const WORKSPACE_STORAGE_KEY = 'finsys-workspace';

const MODES: WorkspaceMode[] = ['accounting', 'reporting'];

export function isWorkspaceMode(value: unknown): value is WorkspaceMode {
  return typeof value === 'string' && (MODES as string[]).includes(value);
}

/** Where each mode lands when you switch into it. */
export const MODE_HOME: Record<WorkspaceMode, string> = {
  accounting: '/',
  reporting: '/reporting',
};

/** The mode a path belongs to, so a deep link selects the right one. */
export function modeForPath(path: string): WorkspaceMode {
  return path === '/reporting' || path.startsWith('/reporting/') ? 'reporting' : 'accounting';
}

export function readStoredMode(): WorkspaceMode {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    return isWorkspaceMode(raw) ? raw : 'accounting';
  } catch {
    return 'accounting';
  }
}

type WorkspaceContextValue = {
  mode: WorkspaceMode;
  /** Switch mode and navigate to that mode's home. */
  setMode: (mode: WorkspaceMode) => void;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [location, navigate] = useLocation();
  const [stored, setStored] = useState<WorkspaceMode>(() => readStoredMode());

  // The URL wins over the stored preference. Opening a Custom Reporting
  // link in a fresh tab has to show the reporting sidebar, whatever was
  // last chosen in some other tab.
  const fromPath = modeForPath(location);
  const mode = fromPath === 'reporting' ? 'reporting' : stored;

  // Keep the stored preference in step with where the user actually is, so
  // the next visit opens where they left off.
  useEffect(() => {
    if (fromPath !== stored && fromPath === 'reporting') setStored('reporting');
  }, [fromPath, stored]);

  useEffect(() => {
    try {
      window.localStorage.setItem(WORKSPACE_STORAGE_KEY, mode);
    } catch {
      // Storage blocked — the choice still holds for this session.
    }
  }, [mode]);

  const setMode = useCallback(
    (next: WorkspaceMode) => {
      setStored(next);
      // Only move if the current page does not already belong to the mode
      // being selected, so switching back does not throw away the screen
      // the user was on.
      if (modeForPath(window.location.pathname) !== next) navigate(MODE_HOME[next]);
    },
    [navigate],
  );

  const value = useMemo<WorkspaceContextValue>(() => ({ mode, setMode }), [mode, setMode]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside <WorkspaceProvider>');
  return ctx;
}
