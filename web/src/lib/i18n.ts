// The page's language. English by default; the switch in Settings → General sets it (kept in the server's settings, so
// what LazyWhale and its Claude calls write to you follows too). Every user-facing string is written as tr('中文', 'English').
import { inChinese } from '@ws/shared';
import { lang } from './lang';
import { taskWords } from './taskWords';
export { lang, setLang, useLang, type Lang } from './lang';

/** The Chinese or the English wording, by the current language. */
export const tr = (zh: string, en: string): string => taskWords(lang() === 'zh' ? inChinese(zh) : en);

/** A label map defined once at module level that still follows the language: reads pick the right table each time. */
export const byLang = <T extends Record<string, unknown>>(zh: T, en: T): T =>
  new Proxy(zh, { get: (_, k) => (lang() === 'zh' ? zh : en)[k as keyof T], ownKeys: () => Reflect.ownKeys(zh), getOwnPropertyDescriptor: (_, k) => Reflect.getOwnPropertyDescriptor(lang() === 'zh' ? zh : en, k) }) as T;
