import { lang, say } from './lang';

/** How this language writes a task's number, and the word it has for a task ("Task", 任务), to find one already written. */
let of = '', word = '', find = /x/g;
function ready() {
  if (of === lang()) return;
  of = lang();
  word = say('common.taskNumber', { n: '' }).replace(/[\s\-–#:.]+$/, '');
  const words = [...new Set([word, '任务', 'Task', 'task'])].filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  find = new RegExp(`(?<![\\w-])--?[\\w-]+[ =]M-\\d+|(?:(${words.join('|')})\\s*)?(?<![\\w/.\\-])M-(\\d+)(?![\\w/-])`, 'g');
}

/**
 * LazyWhale's own number for a task, M-4, as people read it: 任务 4 / Task-4. The number itself stays in the data, in
 * branches, paths and links, so one inside those is left alone, and so is one in a command (--task M-4). A text written
 * in another language keeps its word.
 */
export const taskWords = (s: string): string => {
  ready();
  return s.replace(find, (m, had: string | undefined, n: string | undefined) => {
    if (n === undefined) return m;
    if (had === undefined || had === word) return say('common.taskNumber', { n });
    return had === '任务' ? `任务 ${n}` : `${had}-${n}`;
  });
};
