// The page's light or dark look (Settings → General, and the sun/moon button at the top of the left column). 'system' follows the
// machine; 'light' and 'dark' fix it. Kept in this browser (localStorage), not on the server: a look belongs to the
// screen you are at. index.html sets <html data-theme> before the page paints, so there is no flash; styles.css reads it.
import { useSyncExternalStore } from 'react';

export type Theme = 'system' | 'light' | 'dark';
const KEY = 'lazywhale.theme';
const read = (): Theme => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } };

let current: Theme = read();
const subs = new Set<() => void>();
const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
darkQuery?.addEventListener('change', () => subs.forEach((f) => f()));

// data-mode: the look in effect, light or dark; the UI style's stylesheet (app/server/src/themes.ts) keys on it.
const apply = () => {
  const root = document.documentElement;
  if (current === 'system') delete root.dataset.theme; else root.dataset.theme = current;
  root.dataset.mode = isDark() ? 'dark' : 'light';
};
darkQuery?.addEventListener('change', apply);

export const theme = (): Theme => current;
/** Whether the page is drawn dark right now: the fixed choice, or the system's when it follows it. */
export const isDark = (): boolean => (current === 'system' ? darkQuery?.matches ?? false : current === 'dark');
export function setTheme(t: Theme) {
  current = t;
  try { if (t === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch { /* private window */ }
  apply();
  subs.forEach((f) => f());
}
const sub = (f: () => void) => { subs.add(f); return () => subs.delete(f); };
export const useTheme = (): Theme => useSyncExternalStore(sub, () => current);
export const useDark = (): boolean => useSyncExternalStore(sub, isDark);

apply();
