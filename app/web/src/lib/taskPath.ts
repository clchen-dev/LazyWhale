// A task's address shows its number only (/task/5), like the rest of the page; inside, its id is M-5.
// Older addresses (/t/5, /t/M-5: bookmarks, links in chats) open the same task.
export const taskSeg = (id: string): string => id.replace(/^M-(?=\d+$)/, '');
export const taskOfSeg = (seg: string): string => (/^\d+$/.test(seg) ? `M-${seg}` : seg);
/** The task an address (with or without a base before it) shows, or null. */
export const taskOfPath = (path: string): string | null => {
  const m = /\/(?:t|task)\/([^/?#]+)/.exec(path);
  if (!m) return null;
  try { return taskOfSeg(decodeURIComponent(m[1]!)); } catch { return null; }
};
/** The path a page has today, for an older one (/t/M-5, /machine, /connections); any other path as it is. Without the base (lib/base.ts). */
export const todaysPath = (path: string): string => path.replace(/\/(?:t|task)\/(?:M-(?=\d+$))?([^/]+)$/, '/task/$1').replace(/^\/machine$/, '/settings/machine').replace(/^\/connections$/, '/settings/connectors');
