/*
 * Message text shortened for a prompt or a task's goal, with its links kept.
 *
 * Slack writes a link as <url|label>, and for a pasted URL the label is the URL again: six PR links are 660
 * characters, so a cut at 220 (or 600) dropped most of them and the task opened from the message never saw those PRs
 * (11-26, M-506: three of six). Links are the part of a message that cannot be guessed back.
 */

const URL = /https?:\/\/[^\s<>|)\]]+/g;

/** Slack's <url|label> and <url> as plain text: the URL, with the label in front when it says something else. */
export const plainLinks = (s: string) => s
  .replace(/<(https?:\/\/[^|>\s]+)\|([^>]*)>/g, (_m, u: string, l: string) => (!l.trim() || u.endsWith(l.trim()) ? u : `${l.trim()} (${u})`))
  .replace(/<(https?:\/\/[^>\s]+)>/g, '$1');

/** One line of at most about `n` characters. Links the cut would lose follow it, so none is dropped (up to 20). */
export function clip(s: string, n: number): string {
  const t = plainLinks(s).replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  // Not in the middle of a link: a half URL reads as a wrong one.
  const head = t.slice(0, n - 1).replace(/https?:\/\/\S*$/, '').trimEnd();
  const kept = new Set(head.match(URL) ?? []);
  const lost = [...new Set(t.match(URL) ?? [])].filter((u) => !kept.has(u)).slice(0, 20);
  // A link at the very end keeps a space before the mark, so the mark is not read as part of it.
  return `${head}${/https?:\/\/\S+$/.test(head) ? ' ' : ''}…${lost.length ? ` [links: ${lost.join(' ')}]` : ''}`;
}
