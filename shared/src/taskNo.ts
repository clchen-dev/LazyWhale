/**
 * The task a typed text names when it is nothing but a task's number: 5, 任务 5, 任务5, Task-5, task 5, task/5, M-5, m5. Else null
 * ("PR 5" and "5 个" are words to search for).
 */
export const taskOfWords = (q: string): string | null => {
  const m = /^(?:任务\s*|task[\s/-]*|m-?)?(\d{1,9})$/i.exec(q.trim());
  return m ? `M-${Number(m[1])}` : null;
};
