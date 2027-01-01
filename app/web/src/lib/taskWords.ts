import { lang } from './lang';

/**
 * LazyWhale's own number for a task, M-4, as people read it: 任务 4 / Task-4. The number itself stays in the data, in
 * branches, paths and links, so one inside those is left alone, and so is one in a command (--task M-4).
 */
export const taskWords = (s: string): string => s.replace(/(?<![\w-])--?[\w-]+[ =]M-\d+|(?:(任务|[Tt]ask)\s*)?(?<![\w/.\-])M-(\d+)(?![\w/-])/g, (m, word: string | undefined, n: string | undefined) => {
  if (n === undefined) return m;
  const w = word ?? (lang() === 'zh' ? '任务' : 'Task');
  return `${w}${w === '任务' ? ' ' : '-'}${n}`;
});
