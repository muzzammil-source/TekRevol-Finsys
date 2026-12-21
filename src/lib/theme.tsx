import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

// Day / Night theme (2026-12-21).
//
// The token layer this drives already existed: src/index.css has carried a
// full `.dark { --background: ... }` block since the shadcn setup, and
// `@custom-variant dark (&:is(.dark *))` is declared at the top. Nothing
// ever added the class, so every one of those values was dead. This module
// is the piece that was missing, not a new colour system.
//
// Three states, not two. "system" is its own stored value rather than the
// absence of one, so a reader who deliberately wants to follow the OS keeps
// following it when their OS flips at sunset — whereas a stored "light"
// means light at midnight too. That distinction is the whole reason the
// preference is a tri-state.

export type Theme = 'light' | 'dark' | 'system';
/** What is actually painted — "system" resolves to one of these. */
export type ResolvedTheme = 'light' | 'dark';

/** Shared with the inline boot script in index.html. Keep the two in step. */
export const THEME_STORAGE_KEY = 'finsys-theme';

const THEMES: Theme[] = ['light', 'dark', 'system'];

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as string[]).includes(value);
}

/** The OS preference, or 'light' where it cannot be read. */
export function systemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function resolveTheme(theme: Theme, system: ResolvedTheme): ResolvedTheme {
  return theme === 'system' ? system : theme;
}

/** The stored preference, or 'system' when nothing valid is stored. */
export function readStoredTheme(): Theme {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(raw) ? raw : 'system';
  } catch {
    // Private mode, or storage disabled. Not a reason to fail to render.
    return 'system';
  }
}

/**
 * Put the resolved theme on <html>. Also sets `color-scheme`, which is what
 * makes the browser's own chrome — form controls, the scrollbar gutter, the
 * canvas behind an overscroll — follow the theme. Without it a dark page
 * keeps white scrollbars and white select dropdowns.
 */
export function applyTheme(resolved: ResolvedTheme) {
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;
  root.dataset.theme = resolved;
}

type ThemeContextValue = {
  /** What the user chose: light, dark, or follow the system. */
  theme: Theme;
  /** What is painted right now. */
  resolved: ResolvedTheme;
  setTheme: (theme: Theme) => void;
  /** Light -> Dark -> Light. Leaves "system" by picking the opposite of what is on screen. */
  toggle: () => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  // Read synchronously on the first render, not in an effect: an effect runs
  // after paint, which is exactly the flash this is meant to avoid. The
  // boot script in index.html has already set the class by this point; this
  // just agrees with it.
  const [theme, setThemeState] = useState<Theme>(() => readStoredTheme());
  const [system, setSystem] = useState<ResolvedTheme>(() => systemTheme());

  // Follow the OS while the preference is "system".
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystem(e.matches ? 'dark' : 'light');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Another tab changed the preference — keep the windows in step.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY && isTheme(e.newValue)) setThemeState(e.newValue);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const resolved = resolveTheme(theme, system);

  useEffect(() => {
    applyTheme(resolved);
  }, [resolved]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Not fatal: the choice holds for this session, it just will not persist.
    }
  }, []);

  const toggle = useCallback(() => {
    // Toggling from "system" picks the opposite of what is currently shown,
    // which is what the single click visibly means.
    setTheme(resolveTheme(theme, system) === 'dark' ? 'light' : 'dark');
  }, [theme, system, setTheme]);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolved, setTheme, toggle }),
    [theme, resolved, setTheme, toggle],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
