import { useCallback, useEffect, useState } from 'react';
import { postDesktopMessage } from '../lib/desktop';

export type ThemePreference = 'dark' | 'light' | 'system';

export interface UiPreferences {
  theme: ThemePreference;
  editorFontSize: number;
  terminalFontSize: number;
}

const STORAGE_KEY = 'agy_ui_prefs_v1';

const DEFAULT_PREFS: UiPreferences = {
  theme: 'dark',
  editorFontSize: 12,
  terminalFontSize: 12.5,
};

function loadInitialPrefs(): UiPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    const theme: ThemePreference =
      parsed.theme === 'light' || parsed.theme === 'system' || parsed.theme === 'dark'
        ? parsed.theme
        : 'dark';
    const editorFontSize =
      typeof parsed.editorFontSize === 'number' &&
      parsed.editorFontSize >= 10 &&
      parsed.editorFontSize <= 20
        ? parsed.editorFontSize
        : 12;
    const terminalFontSize =
      typeof parsed.terminalFontSize === 'number' &&
      parsed.terminalFontSize >= 10 &&
      parsed.terminalFontSize <= 20
        ? parsed.terminalFontSize
        : 12.5;
    return { theme, editorFontSize, terminalFontSize };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function useUiPreferences() {
  const [prefs, setPrefs] = useState<UiPreferences>(loadInitialPrefs);
  const [systemLight, setSystemLight] = useState(() => {
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const mql = window.matchMedia?.('(prefers-color-scheme: light)');
    if (!mql) return;
    const onChange = (ev: MediaQueryListEvent) => setSystemLight(ev.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const resolvedTheme: 'dark' | 'light' =
    prefs.theme === 'system' ? (systemLight ? 'light' : 'dark') : prefs.theme;

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.style.colorScheme = resolvedTheme;
    postDesktopMessage({ type: 'theme', theme: resolvedTheme });
  }, [resolvedTheme]);

  const updatePrefs = useCallback((patch: Partial<UiPreferences>) => {
    setPrefs((prev) => {
      const next: UiPreferences = { ...prev, ...patch };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  return {
    prefs,
    resolvedTheme,
    updatePrefs,
  };
}
