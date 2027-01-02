import { format, parse, type Node, type Values } from './message.ts';
export { format, names, parse, type Node, type Value, type Values } from './message.ts';

/** What a language file says about itself, under "$language". */
export interface LanguageInfo {
  /** Its name in the language itself: 简体中文. */
  name: string;
  /** Its name in English, for the models that are asked to write in it: Simplified Chinese. */
  english: string;
  /** For dates, numbers and plurals: zh-CN. */
  locale: string;
}
/** A text in every language there is; what a language lacks is shown in English. */
export interface Text { en: string; [code: string]: string }
/** That text in one language. */
export const pickText = (t: Text, code: string): string => t[code] ?? t.en;
export type LanguageFile = { $language: LanguageInfo } & Record<string, unknown>;

/** A code as a file name: en, zh, pt-br. */
export const isCode = (s: unknown): s is string => typeof s === 'string' && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(s);

/** A language file as read from disk, or why it cannot be used. Texts that are not strings, or do not parse, are left out and named. */
export function check(raw: unknown): { file: LanguageFile; problems: string[] } | { file: null; problems: string[] } {
  const r = raw as Record<string, unknown> | null;
  const l = r && typeof r === 'object' && !Array.isArray(r) ? r.$language as Partial<LanguageInfo> | undefined : undefined;
  if (!r || !l || typeof l.name !== 'string' || typeof l.english !== 'string' || typeof l.locale !== 'string') return { file: null, problems: ['"$language" needs name, english and locale'] };
  try { new Intl.PluralRules(l.locale); } catch { return { file: null, problems: [`"${l.locale}" is not a locale`] }; }
  // The name goes into prompts and into the list in Settings: one short line.
  const line = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 40);
  const file = { $language: { name: line(l.name), english: line(l.english), locale: l.locale } } as LanguageFile, problems: string[] = [];
  for (const [k, v] of Object.entries(r)) {
    if (k === '$language') continue;
    if (typeof v !== 'string') { problems.push(`${k}: not a text`); continue; }
    try { parse(v); file[k] = v; } catch (e) { problems.push(`${k}: ${(e as Error).message}`); }
  }
  return { file, problems };
}

/** Texts by key in one language; what it lacks comes from the next file (English last). Parsed once, when first used. */
export function texts(files: readonly LanguageFile[]): (key: string, values?: Values) => string {
  const ready = new Map<string, { nodes: Node[]; locale: string }>();
  return (key, values = {}) => {
    let m = ready.get(key);
    if (!m) {
      const from = files.find((f) => Object.hasOwn(f, key) && typeof f[key] === 'string' && key !== '$language');
      // An unknown key shows as itself: wrong, but the page stays up. The language test fails on one.
      m = from ? { nodes: parse(from[key] as string), locale: from.$language.locale } : { nodes: [key], locale: 'en' };
      ready.set(key, m);
    }
    return format(m.nodes, values, m.locale);
  };
}
