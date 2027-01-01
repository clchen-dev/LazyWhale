import { definePlugin, type LookResult, type Message, type PluginContext } from '@lazywhale/plugin-sdk';

/*
 * Confluence: pages and comments that @mention the user, and comments other people leave on pages they created. Two
 * ways, whichever LazyWhale has (ctx.apps.via): the REST API with the user's Atlassian token, or Claude's Atlassian
 * connection (one short Claude run, at most every signals.jiraClaudeEveryMin). A page or comment counts once
 * by its id, however often it is edited later; the cursor moves only when the look is stored.
 */

/** Where the last look ended, and when Claude was last asked. */
export interface State { cursor: string; claudeAt?: string }

/** One hit, the same shape from REST and from the connector. */
export interface Hit {
  what: 'mention' | 'comment';
  id: string;
  /** The page it is on (for a comment, its page; for a mention in a page, the page itself). */
  pageId: string;
  pageTitle: string;
  url: string;
  author: string | null;
  authorId: string | null;
  at: string;
  text: string;
  /** For a comment: whether the page is the user's own. */
  pageMine?: boolean;
}

/** Turns hits into messages: mentions of the user, and other people's comments on their pages. Their own are left out. */
export function toMessages(l: PluginContext['l'], hits: Hit[], me: string | null): Message[] {
  const out: Message[] = [];
  const seen = new Set<string>();
  // A comment that @mentions the user is one message, the mention.
  for (const h of [...hits].sort((a, b) => Number(a.what === 'comment') - Number(b.what === 'comment'))) {
    if (!h.id || seen.has(h.id)) continue;
    if (me && h.authorId === me) continue;
    if (h.what === 'comment' && !h.pageMine) continue;
    seen.add(h.id);
    const who = h.author ?? l('有人', 'Someone');
    out.push({
      id: `confluence:${h.what}:${h.id}`, kind: h.what,
      title: h.what === 'mention' ? l(`${who} 在 Confluence「${h.pageTitle}」中 @了你`, `${who} mentioned you on the Confluence page "${h.pageTitle}"`)
        : l(`${who} 评论了你的 Confluence 页面「${h.pageTitle}」`, `${who} commented on your Confluence page "${h.pageTitle}"`),
      text: h.text.replace(/\s+/g, ' ').trim().slice(0, 1500), url: h.url, author: h.author, at: h.at, sourceKey: `confluence:${h.pageId}`,
    });
  }
  return out;
}

const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

export interface Content {
  id: string; type: string; title: string;
  _links?: { webui?: string };
  history?: { createdBy?: { accountId?: string; displayName?: string }; createdDate?: string; lastUpdated?: { by?: { accountId?: string; displayName?: string }; when?: string } };
  container?: { id: string; title: string; _links?: { webui?: string }; history?: { createdBy?: { accountId?: string } } };
  body?: { view?: { value?: string } };
}

/** Pages of search results read at most per query (50 each); more is logged, never silently cut. */
export const MAX_PAGES = 20;

/**
 * Every result of one CQL search, newest first, page by page (`_links.next`). The comment search is site-wide, so a
 * busy window can hold far more than one page; reading only the first 50 lost comments on the user's pages for good.
 * `get`: what a test gives instead of the REST call.
 */
export async function findAll(cql: string, get: (path: string) => Promise<{ results?: Content[]; _links?: { next?: string } }>, signal?: AbortSignal, warn: (m: string) => void = console.warn): Promise<Content[]> {
  const out: Content[] = [];
  let path: string | undefined = `/wiki/rest/api/content/search?cql=${encodeURIComponent(`${cql} ORDER BY lastmodified DESC`)}&limit=50&expand=${encodeURIComponent('history,history.lastUpdated,container,container.history,body.view')}`;
  for (let page = 0; path; page++) {
    if (page >= MAX_PAGES) { warn(`Confluence: more than ${MAX_PAGES * 50} results for "${cql}"; the oldest were not read`); break; }
    if (signal?.aborted) throw new Error('stopped');
    const r = await get(path);
    out.push(...(r.results ?? []));
    // `next` is relative to the wiki's REST base ("/rest/api/content/search?…&cursor=…").
    const next = r._links?.next;
    path = next ? (next.startsWith('/wiki/') ? next : `/wiki${next}`) : undefined;
  }
  return out;
}

async function viaApi(ctx: PluginContext, me: string, mins: number, signal?: AbortSignal): Promise<Hit[]> {
  const site = `https://${ctx.config.get<string>('signals.jiraSite')}/wiki`;
  const get = (path: string) => ctx.apps.get<{ results?: Content[]; _links?: { next?: string } }>('confluence', path, undefined, signal);
  const [mentions, comments] = await Promise.all([
    findAll(`mention = currentUser() AND lastmodified >= now("-${mins}m")`, get, signal, ctx.log.warn),
    findAll(`type = comment AND creator != currentUser() AND lastmodified >= now("-${mins}m")`, get, signal, ctx.log.warn),
  ]);
  const hit = (c: Content, what: Hit['what']): Hit => {
    const onPage = c.type === 'comment' && c.container ? c.container : null;
    const by = c.type === 'comment' ? c.history?.createdBy : c.history?.lastUpdated?.by ?? c.history?.createdBy;
    return {
      what, id: c.id, pageId: onPage?.id ?? c.id, pageTitle: onPage?.title ?? c.title,
      url: `${site}${c._links?.webui ?? onPage?._links?.webui ?? ''}`,
      author: by?.displayName ?? null, authorId: by?.accountId ?? null,
      at: (c.type === 'comment' ? c.history?.createdDate : c.history?.lastUpdated?.when) ?? new Date().toISOString(),
      text: strip(c.body?.view?.value ?? '').slice(0, 1500),
      pageMine: !!me && onPage?.history?.createdBy?.accountId === me,
    };
  };
  return [...mentions.map((c) => hit(c, 'mention')), ...comments.map((c) => hit(c, 'comment'))];
}

async function viaClaude(ctx: PluginContext, me: string, mins: number, signal?: AbortSignal): Promise<Hit[]> {
  const ME = ctx.env.me;
  const r = await ctx.apps.ask<{ hits?: Hit[] }>('confluence', `Two Confluence CQL searches for ${ME} (accountId ${me || 'unknown: use currentUser()'}). Read every page of results of each (50 a page, follow the next page until there is none), not only the first:
1. mention = currentUser() AND lastmodified >= now("-${mins}m") ORDER BY lastmodified DESC  → each result is a "mention"
2. type = comment AND creator != currentUser() AND lastmodified >= now("-${mins}m") ORDER BY lastmodified DESC  → each result is a "comment"; read its page's creator. Only comments whose page ${me ? `was created by accountId ${me}` : 'the current user created'} matter: leave out the others.
Reply with only this JSON:
{"hits": [{"what": "mention" or "comment", "id": "the content id", "pageId": "the page id (for a comment, its page)", "pageTitle": "…", "url": "the full web link", "author": "who wrote it (display name)", "authorId": "their accountId", "at": "ISO time it was written", "text": "the text as plain text, at most 1500 characters (for a page mention: the paragraph that mentions ${ME})", "pageMine": true if the page was created by accountId ${me || 'the current user'}}]}
An empty list when nothing matches. Copy ids and times exactly.`, signal);
  return (Array.isArray(r.hits) ? r.hits : []).filter((h) => (h?.what === 'mention' || h?.what === 'comment') && h.id != null)
    .map((h) => ({ ...h, id: String(h.id), pageId: String(h.pageId ?? h.id), pageTitle: String(h.pageTitle ?? ''), url: String(h.url ?? ''), text: String(h.text ?? '') }));
}

/** `hits`: what a test gives instead of reading Confluence. */
export async function look(ctx: PluginContext, last: State | null, signal?: AbortSignal, hits?: Hit[]): Promise<LookResult> {
  const me = ctx.config.get<string>('me.jiraAccountId');
  const started = new Date().toISOString();
  // First look: a day back, as baseline (stored as already seen, nothing notified).
  const mins = Math.ceil((Date.now() - (last ? Date.parse(last.cursor) : Date.now() - 864e5)) / 60_000) + 2;
  const claude = !hits && await ctx.apps.via('confluence') === 'claude';
  if (claude && last?.claudeAt && Date.now() - Date.parse(last.claudeAt) < ctx.config.get<number>('signals.jiraClaudeEveryMin') * 60_000) return { skip: true, messages: [], baseline: false, state: last as never };
  const found = hits ?? await (claude ? viaClaude : viaApi)(ctx, me, mins, signal);
  const claudeAt = claude ? started : last?.claudeAt;
  return { messages: toMessages(ctx.l, found, me || null), baseline: !last, state: { cursor: started, ...(claudeAt ? { claudeAt } : {}) } satisfies State };
}

export default definePlugin({
  activate(ctx) {
    ctx.connectors.provide('confluence', {
      test: async (signal) => { const me = await ctx.apps.get<{ displayName?: string; email?: string }>('confluence', '/wiki/rest/api/user/current', undefined, signal); return { account: me.displayName || me.email || 'Confluence' }; },
      look: (from, signal) => look(ctx, from as State | null, signal),
    });
  },
});
