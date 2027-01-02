import { pickText, type Text, type Values } from '@lazywhale/language';
import { languageFile, textIn, type Key } from './languages.ts';
import { getSettings } from './settings.ts';
export type { Key } from './languages.ts';

/*
 * The language LazyWhale writes to the user in: the page's switch (settings.lang), this computer's language by default. What the server
 * writes for the page is tr('a.key', { values }) from the language files; a prompt tells Claude which language to answer
 * in with LANG(). What is already stored (timeline lines, summaries, cards) stays in the language it was written in.
 */

export const lang = () => getSettings().lang;
export const tr = (key: Key, values?: Values): string => textIn(lang(), key, values);
/** A text that is there in every language, in the user's. */
export const pick = (t: Text): string => pickText(t, lang());
/** For prompts: "Simplified Chinese", "English". */
export const LANG = (): string => languageFile(lang())?.$language.english ?? 'English';
