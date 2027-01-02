// Every text of the page is in the language files, by key (docs/LANGUAGES.md): tr('some.key', { values }). English by
// default; the choice in Settings → General is kept in the server's settings, so what LazyWhale and its Claude calls
// write to you follows too.
import { pickText, type Text, type Values } from '@lazywhale/language';
import { lang, say, type Key } from './lang';
import { taskWords } from './taskWords';
export { lang, languageReady, locale, setLang, useLang, type Key } from './lang';

/** The text of this key in the page's language. */
export const tr = (key: Key, values?: Values): string => taskWords(say(key, values));

/** A text that comes in every language (a plugin's name), in the page's. */
export const pick = (t: Text): string => taskWords(pickText(t, lang()));

/** A label map defined once at module level that still follows the language: made again when that changes. */
export function byLanguage<T extends object>(make: () => T): T {
  let of: string | null = null, now = {} as T;
  const map = () => { if (of !== lang()) { now = make(); of = lang(); } return now; };
  return new Proxy({} as T, {
    get: (_, k) => map()[k as keyof T], has: (_, k) => k in map(), ownKeys: () => Reflect.ownKeys(map()),
    getOwnPropertyDescriptor: (_, k) => { const d = Reflect.getOwnPropertyDescriptor(map(), k); return d && { ...d, configurable: true }; },
  });
}
