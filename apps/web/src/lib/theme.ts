import { useEffect, useState } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'vs.theme';

function read(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function systemDark() { return window.matchMedia('(prefers-color-scheme: dark)').matches; }

export function resolvedTheme(pref: ThemePref): 'light' | 'dark' {
  return pref === 'system' ? (systemDark() ? 'dark' : 'light') : pref;
}

/** Stamp the resolved theme on <html> so every token switches in one place. */
export function applyTheme(pref: ThemePref = read()) {
  const t = resolvedTheme(pref);
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0a0b0d' : '#f5f6f8');
}

export function useTheme() {
  const [pref, setPref] = useState<ThemePref>(read);
  const [resolved, setResolved] = useState(() => resolvedTheme(read()));
  useEffect(() => {
    applyTheme(pref);
    setResolved(resolvedTheme(pref));
    const m = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => { if (pref === 'system') { applyTheme('system'); setResolved(resolvedTheme('system')); } };
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [pref]);
  const set = (p: ThemePref) => {
    try { localStorage.setItem(KEY, p); } catch { /* per-tab only */ }
    setPref(p);
  };
  return { pref, resolved, setPref: set };
}
