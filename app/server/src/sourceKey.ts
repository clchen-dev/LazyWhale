/** A stable key for what a task is about, so the same PR or ticket doesn't get two tasks. */
export function sourceKeyOf(url: string | undefined | null, text = ''): string | null {
  const s = `${url ?? ''} ${text}`;
  const pr = /github\.com\/[^/\s]+\/([^/\s]+)\/pull\/(\d+)/.exec(s);
  if (pr) return `gh:${pr[1]}#${pr[2]}`;
  const jira = /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(url ?? '');
  if (jira) return `jira:${jira[1]}`;
  const slack = /slack\.com\/archives\/([A-Z0-9]+)\/p(\d+)/.exec(url ?? '');
  if (slack) return `slack:${slack[1]}/${slack[2]}`;
  return null;
}
