import { useSyncExternalStore } from 'react';
import { check, texts, type LanguageFile, type Values } from '@lazywhale/language';
import en from '../../../../languages/en.json';
import zh from '../../../../languages/zh.json';
import { withBase } from './base';

/*
 * The page's language, and its texts (docs/LANGUAGES.md). English and Chinese are part of the page; any other language is
 * fetched from the server when it is chosen, and before the first drawing when it was chosen earlier.
 */
export type Key = Exclude<keyof typeof en, '$language'>;

const KEPT = 'lazywhale.lang';
const files: Record<string, LanguageFile> = { en, zh };
const subs = new Set<() => void>();
let current = 'en', wanted = 'en';
let sayIt = texts([files.en!]);

function use(code: string) {
  current = code;
  sayIt = texts(code === 'en' ? [files.en!] : [files[code]!, files.en!]);
  subs.forEach((f) => f());
}

export const lang = (): string => current;
/** One text in the page's language; what that lacks is shown in English. */
export const say = (key: Key, values?: Values): string => sayIt(key, values);
/** For dates, numbers and money: zh-CN. */
export const locale = (): string => files[current]!.$language.locale;

async function load(code: string): Promise<boolean> {
  if (files[code]) return true;
  try {
    const r = await fetch(withBase(`api/language/${encodeURIComponent(code)}`));
    const { file } = r.ok ? check(await r.json()) : { file: null };
    if (file) files[code] = file;
  } catch { /* the server is away: the page stays as it is */ }
  return !!files[code];
}

export async function setLang(code: string): Promise<void> {
  wanted = code;
  if (code === current) return;
  // Another choice may have come in while this one was on its way.
  if (!(await load(code)) || wanted !== code || code === current) return;
  try { localStorage.setItem(KEPT, code); } catch { /* private window */ }
  use(code);
}

const kept = (() => { try { return localStorage.getItem(KEPT); } catch { return null; } })();
// Nothing chosen yet: the browser's language, until the server says what the setting is.
const first = kept ?? (typeof navigator === 'undefined' ? undefined : navigator.languages?.map((l) => l.slice(0, 2).toLowerCase()).find((l) => files[l]));
if (first && files[first]) use(wanted = first);
/** The language chosen earlier is there; the page is drawn after this. */
export const languageReady: Promise<void> = kept && !files[kept] ? setLang(kept) : Promise.resolve();

/** Re-renders when the language changes. The app shell remounts on it, so components only need tr(). */
export const useLang = (): string => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => current);
