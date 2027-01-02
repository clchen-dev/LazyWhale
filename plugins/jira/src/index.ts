import { definePlugin, type Handled, type LookResult, type Message, type PluginContext } from '@lazywhale/plugin-sdk';

/*
 * Jira: tickets newly assigned to the user, and comments that @mention them or land on their tickets. Two ways, whichever
 * LazyWhale has (ctx.apps.via): the REST API with the user's token (two searches, ~0.4 s each), or Claude's Atlassian
 * connection (one short Claude run, at most every signals.jiraClaudeEveryMin). The same messages come of either.
 */

/** Where the last look ended, and when Claude was last asked. */
export interface State { cursor: string; claudeAt?: string }
type Fields = Record<string, unknown>;
interface Where { tr: PluginContext['tr']; site: string }

interface Issue { key: string; fields: Fields; changelog?: { histories?: { created: string; items?: { field?: string; fieldId?: string }[] }[] } }
async function search(apps: PluginContext['apps'], jql: string, fields: string[], signal?: AbortSignal, o: { expand?: string; page?: number } = {}): Promise<Issue[]> {
  const out: Issue[] = [];
  let next: string | undefined;
  do {
    const r = await apps.get<{ issues?: Issue[]; nextPageToken?: string }>('jira', '/rest/api/3/search/jql', { jql, fields, maxResults: o.page ?? 100, ...(o.expand ? { expand: o.expand } : {}), ...(next ? { nextPageToken: next } : {}) }, signal);
    out.push(...(r.issues ?? []));
    next = r.nextPageToken;
  } while (next && out.length < 300);
  return out;
}

/** Jira's "2026-11-03T09:12:33.123+0000" → ISO. */
const iso = (s: unknown) => new Date(String(s).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')).toISOString();

/** Plain text of an ADF body; mentions keep their display text. */
function adfText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: string; text?: string; attrs?: { text?: string }; content?: unknown[] };
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'mention') return n.attrs?.text ?? '@someone';
  if (n.type === 'hardBreak') return '\n';
  const inner = (n.content ?? []).map(adfText).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(n.type ?? '') ? inner + '\n' : inner;
}
function mentionsMe(node: unknown, me: string): boolean {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some((n) => mentionsMe(n, me));
  const n = node as { type?: string; attrs?: { id?: string }; content?: unknown };
  if (n.type === 'mention' && !!me && n.attrs?.id === me) return true;
  return mentionsMe(n.content, me);
}

const browse = (w: Where, key: string) => `https://${w.site}/browse/${key}`;

const name = (u: unknown) => (u as { displayName?: string } | null)?.displayName ?? null;
/** When a ticket was assigned to the user: its newest assignee change (it is assigned to him now), else its creation. */
export function assignedAt(i: Pick<Issue, 'fields' | 'changelog'>): string | null {
  const changes = (i.changelog?.histories ?? []).filter((h) => (h.items ?? []).some((x) => x.fieldId === 'assignee' || x.field === 'assignee'));
  const newest = changes.map((h) => h.created).sort((a, b) => Date.parse(iso(a)) - Date.parse(iso(b))).at(-1);
  return newest ?? (i.fields.created ? String(i.fields.created) : null);
}

/**
 * An assignment counts once: its id is the ticket plus when it was assigned (the newest assignee change, or when the
 * ticket was created), not its last update, so a look whose window still covers the assignment does not count a
 * later comment as a second one. Without that time (an older connector answer), the last update is used.
 */
export const assignedMessage = (w: Where, i: { key: string; summary: string; priority: string | null; status: string | null; reporter: string | null; updated: string; assignedAt?: string | null }): Message => ({
  id: `jira:assigned:${i.key}:${String(i.assignedAt || i.updated).slice(0, 16)}`, kind: 'assigned',
  title: w.tr('wasAssignedToYou', { key: i.key, summary: i.summary }), text: [i.priority, i.status].filter(Boolean).join(' · '),
  url: browse(w, i.key), author: i.reporter, at: iso(i.updated), sourceKey: `jira:${i.key}`,
});
const commentMessage = (w: Where, c: { key: string; summary: string; id: string; author: string | null; at: string; text: string; mention: boolean }): Message => ({
  id: `jira:comment:${c.key}:${c.id}`, kind: c.mention ? 'mention' : 'comment',
  title: w.tr('otherYesOther', { author: c.author, hasAuthor: c.author != null, hasMention: !!c.mention, key: c.key, summary: c.summary }),
  text: c.text.slice(0, 1500), url: `${browse(w, c.key)}?focusedCommentId=${c.id}`, author: c.author, at: c.at, sourceKey: `jira:${c.key}`,
});

/** What the answer of Claude's connection holds. */
interface PolledIssue { key: string; summary: string; status: string | null; priority: string | null; reporter: string | null; updated: string; assignedAt?: string | null }
interface PolledComment { key: string; summary: string; mineTicket: boolean; id: string; author: string | null; authorId: string | null; created: string; text: string; mentionsMe: boolean }

/**
 * One call: tickets newly assigned to the user, and comments since `since` on tickets that mention them or are theirs.
 */
async function askClaude(ctx: PluginContext, me: string, mins: number, since: string, signal?: AbortSignal): Promise<{ assigned: PolledIssue[]; comments: PolledComment[] }> {
  const ME = ctx.env.me;
  const r = await ctx.apps.ask<{ assigned?: PolledIssue[]; comments?: PolledComment[] }>('jira', `Two Jira searches for ${ME} (Jira accountId ${me || 'unknown: use currentUser()'}):
1. JQL: assignee = currentUser() AND (assignee CHANGED TO currentUser() AFTER "-${mins}m" OR created >= "-${mins}m"); fields summary, status, priority, reporter, updated, created; expand changelog.
2. JQL: updated >= "-${mins}m" AND (text ~ currentUser() OR assignee = currentUser()); fields summary, assignee, comment. For every comment created after ${since}, read its author, time and text (get the issue's comments when the search does not include them all).

Reply with only this JSON:
{"assigned": [{"key": "INC-1", "summary": "…", "status": "…", "priority": "…", "reporter": "display name", "updated": "ISO time", "assignedAt": "the time of the newest assignee change in its changelog, or its created time if it has none, exactly as Jira gives it"}],
 "comments": [{"key": "INC-1", "summary": "…", "mineTicket": true if the ticket's assignee is ${ME}, "id": "comment id", "author": "display name", "authorId": "accountId", "created": "ISO time", "text": "the comment as plain text, at most 1500 characters", "mentionsMe": true if the comment @mentions accountId ${me || "the current user"}}]}
Empty lists when nothing matches. Copy keys, ids and times exactly.`, signal);
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);
  return { assigned: arr<PolledIssue>(r.assigned).filter((i) => typeof i?.key === 'string'), comments: arr<PolledComment>(r.comments).filter((c) => typeof c?.key === 'string' && c.id != null) };
}

/** New assignments, and comments that @mention the user or land on their tickets, since the last look. */
export async function look(ctx: PluginContext, last: State | null, signal?: AbortSignal): Promise<LookResult> {
  let me = ctx.config.get<string>('me.jiraAccountId');
  const w: Where = { tr: ctx.tr, site: ctx.config.get<string>('signals.jiraSite') };
  const ignore = ctx.config.get<string[]>('signals.jiraIgnore').map((x) => new RegExp(x, 'i'));
  const started = new Date().toISOString();
  // First look: a day back, as baseline (shown as already seen, nothing is started or notified).
  const since = last?.cursor ?? new Date(Date.now() - 864e5).toISOString();
  const mins = Math.ceil((Date.now() - Date.parse(since)) / 60_000) + 2;
  const floor = new Date(Date.parse(since) - 120_000).toISOString();
  const messages: Message[] = [], handled: Handled[] = [];
  /** One comment, however it was read. `mention`, `mine`: it names the user; the ticket is theirs. */
  const comment = (c: { key: string; summary: string; id: string; author: string | null; at: string; text: string; own: boolean; mention: boolean; mine: boolean }) => {
    if (c.at < floor) return;
    if (c.own) { handled.push({ kind: 'jira', key: c.key, at: c.at }); return; }
    if (ignore.some((re) => re.test(c.text)) || (!c.mention && !c.mine)) return;
    messages.push(commentMessage(w, c));
  };

  if (await ctx.apps.via('jira') === 'claude') {
    if (last?.claudeAt && Date.now() - Date.parse(last.claudeAt) < ctx.config.get<number>('signals.jiraClaudeEveryMin') * 60_000) return { skip: true, messages: [], baseline: false, state: last as never };
    const p = await askClaude(ctx, me, mins, since, signal);
    messages.push(...p.assigned.map((i) => assignedMessage(w, { ...i, summary: String(i.summary ?? '') })));
    for (const c of p.comments) {
      comment({ key: c.key, summary: String(c.summary ?? ''), id: String(c.id), author: c.author ?? null, at: iso(c.created), text: String(c.text ?? '').trim(), own: !!c.authorId && c.authorId === me, mention: !!c.mentionsMe, mine: !!c.mineTicket });
    }
    return { messages, baseline: !last, handled, state: { cursor: started, claudeAt: started } satisfies State };
  }

  // Not in the configuration: Jira says whose key it is. Without it every comment would be left out in silence.
  if (!me) me = (await ctx.apps.get<{ accountId?: string }>('jira', '/rest/api/3/myself', undefined, signal)).accountId ?? '';
  if (!me) throw new Error('Jira did not say which account the API token belongs to (/rest/api/3/myself); set me.jiraAccountId');
  const assigned = await search(ctx.apps, `assignee = currentUser() AND (assignee CHANGED TO currentUser() AFTER "-${mins}m" OR created >= "-${mins}m")`,
    ['summary', 'status', 'reporter', 'priority', 'updated', 'created'], signal, { expand: 'changelog' });
  for (const i of assigned) {
    const f = i.fields;
    messages.push(assignedMessage(w, { key: i.key, summary: String(f.summary ?? ''), priority: (f.priority as { name?: string } | null)?.name ?? null, status: (f.status as { name?: string } | null)?.name ?? null, reporter: name(f.reporter), updated: String(f.updated), assignedAt: assignedAt(i) }));
  }

  // `text ~ currentUser()` matches @mentions of you in comments and descriptions (checked against a full scan, 11-03).
  const touched = await search(ctx.apps, `updated >= "-${mins}m" AND (text ~ currentUser() OR assignee = currentUser())`, ['summary', 'comment', 'assignee'], signal, { page: 25 /* with all their comments: a page has to fit in one answer */ });
  for (const i of touched) {
    const f = i.fields;
    const mine = !!me && (f.assignee as { accountId?: string } | null)?.accountId === me;
    const first = f.comment as { comments?: Fields[]; total?: number } | undefined;
    let comments = first?.comments ?? [];
    if ((first?.total ?? comments.length) > comments.length) comments = (await ctx.apps.get<{ comments: Fields[] }>('jira', `/rest/api/3/issue/${i.key}/comment?orderBy=-created&maxResults=20`, undefined, signal)).comments;
    for (const c of comments) {
      comment({ key: i.key, summary: String(f.summary ?? ''), id: String(c.id), author: name(c.author), at: iso(c.created), text: adfText(c.body).trim(), own: !!me && (c.author as { accountId?: string } | undefined)?.accountId === me, mention: mentionsMe(c.body, me), mine });
    }
  }
  return { messages, baseline: !last, handled, state: { cursor: started, ...(last?.claudeAt ? { claudeAt: last.claudeAt } : {}) } satisfies State };
}

export default definePlugin({
  activate(ctx) {
    ctx.connectors.provide('jira', {
      test: async (signal) => { const me = await ctx.apps.get<{ displayName?: string; emailAddress?: string }>('jira', '/rest/api/3/myself', undefined, signal); return { account: me.displayName || me.emailAddress || 'Jira' }; },
      look: (from, signal) => look(ctx, from as State | null, signal),
    });
  },
});
