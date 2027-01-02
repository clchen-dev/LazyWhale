import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, isCode, pickText, texts, type LanguageFile, type Text, type Values } from '@lazywhale/language';
import { config } from './config.ts';
import type en from '../../../languages/en.json';
import { logger } from './core/log.ts';

const log = logger('languages');

/*
 * The language files: every text of LazyWhale, by key. The ones it comes with are in languages/, a language of your own
 * goes in <data folder>/languages/<code>.json and shows up in Settings. What a language lacks is shown in English.
 * docs/LANGUAGES.md says how to add one.
 */
export type Key = Exclude<keyof typeof en, '$language'>;
const OWN = join(config.dataDir, 'languages');
/** These are part of LazyWhale; a file of yours with the same code is not used. */
const shipped = read(join(config.root, 'languages'));
let own: Record<string, LanguageFile> = {};
let sayIn = new Map<string, ReturnType<typeof texts>>();
const said = new Set<string>();

function read(dir: string): Record<string, LanguageFile> {
  const out: Record<string, LanguageFile> = {};
  for (const f of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const code = f.replace(/\.json$/, '');
    if (!f.endsWith('.json') || !isCode(code)) continue;
    let r: ReturnType<typeof check>;
    try { r = check(JSON.parse(readFileSync(join(dir, f), 'utf8'))); } catch (e) { r = { file: null, problems: [(e as Error).message] }; }
    const why = r.problems.length ? `language file ${join(dir, f)}: ${r.problems.slice(0, 5).join('; ')}${r.problems.length > 5 ? `; and ${r.problems.length - 5} more` : ''}` : '';
    if (why && !said.has(why)) { said.add(why); log.warn(why); }
    if (r.file) out[code] = r.file;
  }
  return out;
}
/** Your own files as they are now: read at the start, and again when Settings lists the languages. */
export function rereadLanguages(): void {
  own = Object.fromEntries(Object.entries(read(OWN)).filter(([code]) => !shipped[code]));
  sayIn = new Map();
}
rereadLanguages();

export const languageFile = (code: string): LanguageFile | undefined => (isCode(code) ? shipped[code] ?? own[code] : undefined);
export const isLanguage = (code: unknown): code is string => isCode(code) && !!languageFile(code);
/** Chinese and English first, then yours. */
export const languages = () => Object.entries({ zh: shipped.zh!, ...shipped, ...own }).map(([code, f]) => ({ code, name: f.$language.name, english: f.$language.english, own: !shipped[code] }));
/** What your own files say for plugins, under "<plugin id>/<key>"; a plugin's own files come first. */
export const ownLanguages = () => own;

/** One text in one language. */
export function textIn(code: string, key: Key, values?: Values): string {
  let say = sayIn.get(code);
  if (!say) sayIn.set(code, say = texts([languageFile(code), shipped.en].filter((f) => !!f)));
  return say(key, values);
}
/** One text in every language: for what is written down before the language is known, and to recognise it again. */
export const every = (key: Key, values?: Values): Text =>
  Object.fromEntries(languages().map(({ code }) => [code, textIn(code, key, values)])) as Text;
/** Two texts made into one, language by language. */
export const eachLanguage = (a: Text, b: Text, join2: (a: string, b: string) => string): Text =>
  Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((c) => [c, join2(pickText(a, c), pickText(b, c))])) as Text;
