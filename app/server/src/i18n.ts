import { inChinese } from '@ws/shared';
import { getSettings } from './settings.ts';

/*
 * The language LazyWhale writes to the user in: the page's switch (settings.lang), English by default. Text the server
 * writes for the page is L('中文', 'English'); a prompt tells Claude which language to answer in with LANG().
 * What is already stored (timeline lines, summaries, cards) stays in the language it was written in.
 */

export const lang = () => getSettings().lang;
export const L = (zh: string, en: string): string => (lang() === 'zh' ? inChinese(zh) : en);
/** For prompts: "Simplified Chinese" or "English". */
export const LANG = (): string => (lang() === 'zh' ? 'Simplified Chinese' : 'English');
