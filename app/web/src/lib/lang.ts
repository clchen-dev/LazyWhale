import { useSyncExternalStore } from 'react';

export type Lang = 'en' | 'zh';

let current: Lang = (() => { try { return localStorage.getItem('lazywhale.lang') === 'en' ? 'en' : 'zh'; } catch { return 'zh'; } })();
const subs = new Set<() => void>();

export const lang = (): Lang => current;
export function setLang(l: Lang) {
  if (l === current) return;
  current = l;
  try { localStorage.setItem('lazywhale.lang', l); } catch { /* private window */ }
  subs.forEach((f) => f());
}
/** Re-renders when the language changes. The app shell remounts on it, so components only need tr(). */
export const useLang = (): Lang => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => current);
