import type { LookResult, PluginContext } from '@lazywhale/plugin-sdk';
import type { Raw } from './slack.ts';

/*
 * Slack through its Web API with the user's own key (LazyWhale holds it and makes each call), instead of a Claude run. The
 * same three searches the Claude prompt makes: messages that @mention the user, one-to-one DMs (is:dm), and the user's
 * own messages. The same Raw rows come of it, so look() treats both ways alike. About 1-3 s a look and no Claude tokens.
 */

export type SlackCall = <T>(method: string, params: Record<string, string | number>, signal?: AbortSignal) => Promise<T>;
/** Slack's Web API for one of the plugin's connectors. */
export const slackCall = (ctx: PluginContext, connector: 'slack' | 'channels'): SlackCall => (method, params, signal) =>
  ctx.apps.get(connector, `/api/${method}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`, undefined, signal);
type Channels = NonNullable<NonNullable<LookResult['names']>['channels']>;

interface Match {
  ts: string; text: string; user?: string; username?: string; permalink?: string;
  channel: { id: string; name: string; is_im?: boolean; is_mpim?: boolean; user?: string };
}

/** How far back a search goes at most, however long LazyWhale was off. */
const MAX_DAYS = 30;
/** Pages of 100 read at most per search. */
export const MAX_PAGES = 10;
/** The day to search from: two days back, or the day before the last look when that is longer ago (a weekend with the computer shut). */
export const searchDay = (last: number | null, now = Date.now()) =>
  new Date(Math.max(now - MAX_DAYS * 864e5, Math.min(now - 2 * 864e5, (last ?? now) - 864e5))).toISOString().slice(0, 10);

/** Newest first; at most `pages` pages of 100. `full` is false when Slack had more pages than were read. */
async function search(call: SlackCall, query: string, pages: number, signal?: AbortSignal): Promise<Match[] & { full?: boolean }> {
  const out: Match[] & { full?: boolean } = [];
  out.full = false;
  for (let page = 1; page <= pages; page++) {
    const r = await call<{ messages: { matches: Match[]; paging?: { pages: number } } }>('search.messages', { query, sort: 'timestamp', sort_dir: 'desc', count: 100, page }, signal);
    out.push(...r.messages.matches);
    if (page >= (r.messages.paging?.pages ?? 1)) { out.full = true; break; }
  }
  return out;
}

/**
 * From which message time (epoch seconds) a search's results hold every message there is. The search goes back by
 * calendar day in the user's time zone, so only the last 10 hours are certain to be inside it in any zone; a result
 * list cut off at its page limit is complete only down to its oldest message.
 */
const completeFrom = (r: Match[] & { full?: boolean }) => {
  const sure = Date.now() / 1000 - 10 * 3600;
  return r.full ? sure : Math.max(sure, Math.min(...r.map((m) => Number(m.ts))));
};

/** Display names and bot flags by user id, kept from look to look in the state (names rarely change), the newest MAX_PEOPLE. */
export type People = { [id: string]: { name: string; bot: boolean } };
const MAX_PEOPLE = 1000;
export const keepPeople = (p: People): People => Object.fromEntries(Object.entries(p).slice(-MAX_PEOPLE));

/** Adds the ones not known yet to `known`. */
export async function people(call: SlackCall, known: People, ids: (string | undefined)[], signal?: AbortSignal): Promise<People> {
  for (const id of new Set(ids)) {
    if (!id || known[id]) continue;
    try {
      const r = await call<{ user: { real_name?: string; name?: string; is_bot?: boolean; profile?: { display_name?: string } } }>('users.info', { user: id }, signal);
      known[id] = { name: r.user.real_name || r.user.profile?.display_name || r.user.name || id, bot: !!r.user.is_bot };
    } catch { signal?.throwIfAborted(); /* unknown id: shown as the id */ }
  }
  return known;
}

/** The Slack rows of one poll, in the shape Claude's answer has. */
export async function searchAll(call: SlackCall, me: string, known: People, signal?: AbortSignal, last: number | null = null): Promise<{ rows: Raw[]; present: NonNullable<LookResult['present']>; channels: Channels; cut: boolean }> {
  const since = searchDay(last);
  const [mentions, dms, mine] = await Promise.all([
    search(call, `<@${me}> after:${since}`, MAX_PAGES, signal),
    search(call, `is:dm after:${since}`, MAX_PAGES, signal),
    search(call, `from:<@${me}> after:${since}`, 1, signal),
  ]);
  const tagged: [Raw['kind'], Match][] = [
    ...mentions.map((m) => ['mention', m] as [Raw['kind'], Match]),
    // is:dm also returns group DMs; a group DM only counts when it @mentions the user (search 1 has those).
    ...dms.filter((m) => m.channel.is_im).map((m) => ['dm', m] as [Raw['kind'], Match]),
    ...mine.map((m) => ['mine', m] as [Raw['kind'], Match]),
  ];
  const who = await people(call, known, [...tagged.map(([, m]) => m.user), ...tagged.map(([, m]) => (m.channel.is_im ? m.channel.user : undefined))], signal);
  // Search results name their channels, and a DM's other person: the page shows those instead of the ids.
  const channels: Channels = tagged.map(([, m]) => ({ id: m.channel.id, name: m.channel.is_im || m.channel.is_mpim ? undefined : m.channel.name, dmWith: m.channel.is_im && m.channel.user ? who[m.channel.user]?.name : null }));
  const rows: Raw[] = tagged.map(([kind, m]) => {
    const p = m.user ? who[m.user] : undefined;
    return {
      kind,
      channel: m.channel.is_im ? 'DM' : m.channel.is_mpim ? 'Group DM' : `#${m.channel.name}`,
      channelId: m.channel.id,
      author: p?.name ?? m.username ?? m.user ?? '?',
      authorId: m.user,
      // In a one-to-one DM the channel's user is the other participant.
      withId: m.channel.is_im ? (m.channel.user ?? m.channel.name) : undefined,
      text: (m.text ?? '').slice(0, 600),
      at: new Date(Number(m.ts) * 1000).toISOString(),
      ts: m.ts,
      threadTs: null, // look() reads it from the permalink
      url: m.permalink ?? null,
      bot: !m.user || !!p?.bot,
    };
  });
  const present = { keys: [...new Set([...mentions, ...dms].map((m) => `${m.channel.id}/${m.ts}`))], dmFrom: completeFrom(dms), mentionFrom: completeFrom(mentions) };
  return { rows, present, channels, cut: !mentions.full || !dms.full };
}

/**
 * New replies in threads the user takes part in (conversations.replies), as 'reply' rows. Needs the token to have a
 * history scope (channels:history, groups:history, im:history, mpim:history); a thread it cannot read is left out
 * and the error says which scope is missing.
 */
export async function replies(call: SlackCall, known: People, threads: { channel: string; threadTs: string; after: string }[], signal?: AbortSignal): Promise<{ rows: Raw[]; error: string | null }> {
  const rows: Raw[] = [];
  let error: string | null = null;
  for (const t of threads) {
    try {
      const r = await call<{ messages: { ts: string; text?: string; user?: string; bot_id?: string; thread_ts?: string }[] }>('conversations.replies', { channel: t.channel, ts: t.threadTs, oldest: t.after, inclusive: 'false', limit: 50 }, signal);
      const who = await people(call, known, r.messages.map((m) => m.user), signal);
      for (const m of r.messages) {
        if (Number(m.ts) <= Number(t.after)) continue;
        rows.push({
          kind: 'reply', channel: t.channel.startsWith('D') ? 'DM' : '', channelId: t.channel, author: (m.user && who[m.user]?.name) || m.user || '?', authorId: m.user,
          text: (m.text ?? '').slice(0, 600), at: new Date(Number(m.ts) * 1000).toISOString(), ts: m.ts, threadTs: t.threadTs, url: null, bot: !!m.bot_id || (!!m.user && !!who[m.user]?.bot),
        });
      }
    } catch (e) { signal?.throwIfAborted(); error = (e as Error).message; }
  }
  return { rows, error };
}
