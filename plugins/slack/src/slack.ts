import type { Handled, LookResult, Message, PluginContext } from '@lazywhale/plugin-sdk';
import { keepPeople, replies, searchAll, slackCall, type People } from './search.ts';

/*
 * Slack, the most urgent source: someone may be waiting on the user right now. Two ways, whichever
 * LazyWhale has (ctx.apps.via): Claude's Slack connection (no Slack token on this Mac, each look one short Claude run that
 * may only search and read), or the Web API with the user's token (search.ts). A look finds:
 *   1. messages that @mention the user, 2. one-to-one DMs to them, 3. what they sent themselves (it marks earlier messages
 *      handled), and, every signals.slackThreadsEveryMin,
 *   4. new replies in the threads they take part in: threads they wrote in, or where they were mentioned or messaged, the
 *      newest signals.slackThreadsMax of the last three days. A reply there does not need to @mention them.
 * Slack's search filters by day only, so the last two days are searched; a message counts once by channel + ts (LazyWhale's
 * inbox keeps the ids).
 */

/**
 * `seen`: the messages already counted ("C123/1793740503.074829"), the newest 2000. `threads`: those the user takes part
 * in → the newest message ts seen there and its last activity. `threadsAt`: when they were last read (ms).
 * `sentTs`: the newest message of the user's own. `note`: why the last read of threads got no replies.
 */
export interface State { seen: string[]; threads: Threads; threadsAt: number; sentTs: string | null; people: People; note?: string }
export type Threads = { [thread: string]: { last: string; active: number } };

export interface Raw { kind: 'dm' | 'mention' | 'mine' | 'reply'; channel: string; channelId: string; author: string; authorId?: string; withId?: string; text: string; at: string; ts: string; threadTs: string | null; url: string | null; bot: boolean }

/** The threads to read for new replies this time: the most recently active ones. */
export function threadsToRead(all: Threads, max: number): { channel: string; threadTs: string; after: string }[] {
  const since = Date.now() / 1000 - 3 * 86400;
  return Object.entries(all).filter(([, v]) => v.active > since).sort((a, b) => b[1].active - a[1].active).slice(0, max)
    .map(([k, v]) => { const [channel, threadTs] = k.split('/'); return { channel: channel!, threadTs: threadTs!, after: v.last }; });
}

function prompt(me: string, threads: { channel: string; threadTs: string; after: string }[]) {
  const since = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  return `The Slack connector may take a few seconds to connect; if its tools aren't listed yet, load them with ToolSearch and try again.
Use the Slack search tool (public and private) three times, sorted by timestamp, newest first, include_context false, limit 20, response_format detailed:
1) keywords ["<@${me}>"], filters "after:${since}" — messages that @mention me
2) filters "after:${since}", channel_types "im" — one-to-one DMs (both sides; I sort out who wrote what)
3) filters "from:<@${me}> after:${since}" — messages I sent (DMs, group DMs, channels, threads)
For searches 1 and 2, drop group-DM and channel messages that don't @mention me, and duplicates.
Keep every message from search 3 as kind "mine" (at most 30, newest first).${threads.length ? `
4) Read each of these threads with the Slack read-thread tool (channel_id, message_ts = the thread ts) and keep only its messages with a Message_ts greater than the given "after", as kind "reply" (also mine and bot ones; I sort them out):
${threads.map((t) => `   - channel ${t.channel}, thread ${t.threadTs}, after ${t.after}`).join('\n')}` : ''}
Reply with ONLY a compact JSON array (no prose, no spaces or line breaks between objects), newest first, at most 90 objects.
A message I sent (kind "mine") is ONLY {"kind":"mine","url":"its permalink","withId":"for a one-to-one DM, the other participant's user ID from the Participants: line, else null"}.
Every other message is:
{"kind":"dm" for a one-to-one DM, "mention" for an @mention, "reply" for a thread message from step 4,"channel":"#name or 'DM'","author":"display name from the From: line","authorId":"the user ID in the From: line (U...)","withId":"for a one-to-one DM, the other participant's user ID from the Participants: line, else null","text":"the message text as written, keeping every mention exactly as printed (<@U...|name>), max 600 chars","url":"the permalink, or null if there is none","threadTs":"the thread_ts in the permalink if it has one (for a reply: the thread ts you read), else null","bot":true if marked [BOT] or an app else false}
and ONLY when its url is null also "channelId":"the channel ID","ts":"Message_ts".`;
}

/**
 * When a Slack message was sent, from its ts (seconds since 1970, UTC). The time the small model writes is not used:
 * the search prints US Central time as "CST", and Haiku has written that as China time (+08:00), 14 hours early.
 */
export const tsTime = (ts: string) => new Date(Number(ts) * 1000).toISOString();
const TS = /^\d{10}\.\d{6}$/;
export const permalink = (domain: string, channel: string, ts: string, threadTs: string | null) =>
  `https://${domain}/archives/${channel}/p${ts.replace('.', '')}${threadTs && threadTs !== ts ? `?thread_ts=${threadTs}&cid=${channel}` : ''}`;

/**
 * Whether a message's text names the user: their Slack user ID, or their full name with or without "@". The mention search
 * finds only messages that tag him, but Haiku sometimes copies the tag `<@U…|Ann Lee>` as plain "Ann Lee"; on
 * 2026-11-23 that kept a review request that tagged him off the page for 23 minutes while its thread's replies came in.
 */
export function namesMe(text: string, me: string, fullName: string): boolean {
  const name = fullName.trim();
  if (me && text.includes(me)) return true;
  // The whole name as words: a short name must not match inside another word ("Al" in "also").
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return !!name && new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

/**
 * Slack is searched for what names the user, by their member id. With none set, or the example's placeholder, every look
 * would search for nobody and find nothing, silently: it fails with what to do instead (the Slack chip shows it).
 */
function memberId(ctx: PluginContext): string {
  const id = ctx.config.get<string>('me.slackUserId');
  if (!id || /^U0+$/.test(id)) {
    throw new Error(ctx.l(`尚未填写 me.slackUserId（当前为「${id || '空'}」）：请在 Slack 中点你的头像 → Profile → ⋯ → Copy member ID，填入配置文件（~/.config/lazywhale/lazywhale.json）的 me.slackUserId，再重启懒鲸`,
      `me.slackUserId is not set (it is "${id || 'empty'}"): in Slack open your profile, ⋯, Copy member ID, put it in the configuration file (~/.config/lazywhale/lazywhale.json) as me.slackUserId, and restart LazyWhale`));
  }
  return id;
}

/** `searched`: the rows of one look, given by a test instead of a Claude run or the Slack API. */
export async function look(ctx: PluginContext, last: State | null, signal?: AbortSignal, searched?: Raw[]): Promise<LookResult> {
  const me = memberId(ctx), myName = ctx.config.get<string>('me.name'), domain = ctx.config.get<string>('signals.slackDomain'), { l } = ctx;
  const prev = last?.seen, threads = last?.threads ?? {}, people: People = { ...last?.people };
  const startedAt = Date.now();
  const readThreads = !!prev && startedAt - (last?.threadsAt ?? 0) >= ctx.config.get<number>('signals.slackThreadsEveryMin') * 60_000 ? threadsToRead(threads, ctx.config.get<number>('signals.slackThreadsMax')) : [];
  const asked = new Map(readThreads.map((t) => [`${t.channel}/${t.threadTs}`, t]));
  // Only the API lists everything in its window, so only it can tell that a message is gone.
  let api: Awaited<ReturnType<typeof searchAll>> | null = null;
  let note = last?.note, data = searched;
  if (!data && await ctx.apps.via('slack') === 'token') {
    const call = slackCall(ctx, 'slack');
    api = await searchAll(call, me, people, signal);
    data = api.rows;
    if (readThreads.length) {
      const rep = await replies(call, people, readThreads, signal);
      data = [...data, ...rep.rows];
      // A token without a history scope reads no thread replies at all: say so on the Slack chip, not only in the log.
      if (rep.error) ctx.log.warn(`thread replies: ${rep.error}`);
      const scope = /missing_scope|not_allowed_token_type/.test(rep.error ?? '');
      note = rep.error ? l(`未能读取 Slack 讨论串回复：${rep.error}${scope ? '（token 需要 channels:history、groups:history、im:history、mpim:history）' : ''}`,
        `Slack thread replies were not read: ${rep.error}${scope ? ' (the token needs channels:history, groups:history, im:history and mpim:history)' : ''}`) : undefined;
    }
  } else if (!data) {
    note = undefined;
    data = await ctx.apps.ask<Raw[]>('slack', prompt(me, readThreads), signal);
  }
  if (!Array.isArray(data)) throw new Error('Slack search gave no list');
  const out: Message[] = [];
  const handled: Handled[] = [];
  const keys = new Set(prev ?? []);
  // Haiku's labels are not trusted: it has called the user's own DM replies "dm" under the other person's name,
  // made up channel IDs and misread the time zone. Channel, ts and time come from the permalink, who wrote it from
  // the From: line's user ID, and a DM must be in a one-to-one channel (D...). A thread reply without a permalink
  // counts only in a thread this look asked for, with a well-formed ts after the one asked from.
  const rows = data.flatMap((m) => {
    // The link is the model's text too: only a Slack https link is kept as it is; anything else gets our own permalink.
    const slackUrl = typeof m?.url === 'string' && /^https:\/\/[\w.-]+\.slack\.com\//.test(m.url) ? m.url : null;
    const p = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/.exec(slackUrl ?? '');
    let channelId: string, ts: string, thread: string | null;
    if (p) {
      channelId = p[1]!; ts = `${p[2]}.${p[3]}`;
      thread = /[?&]thread_ts=([\d.]+)/.exec(slackUrl ?? '')?.[1] ?? (m?.kind === 'reply' ? m.threadTs : null);
    } else if (m?.kind === 'reply' && TS.test(String(m.ts)) && asked.has(`${m.channelId}/${m.threadTs}`) && Number(m.ts) > Number(asked.get(`${m.channelId}/${m.threadTs}`)!.after)) {
      channelId = m.channelId; ts = m.ts; thread = m.threadTs;
    } else return [];
    const mine = m.kind === 'mine' || (m.authorId ? m.authorId === me : m.author === myName);
    return [{ ...m, channelId, ts, at: tsTime(ts), threadTs: thread, url: slackUrl ?? permalink(domain, channelId, ts, thread), mine }];
  });
  const sent = new Set(rows.filter((m) => m.mine).map((m) => `${m.channelId}/${m.ts}`));
  const sentTs = rows.filter((m) => m.mine).map((m) => m.ts).concat(last?.sentTs ?? []).sort((a, b) => Number(a) - Number(b)).at(-1) ?? null;
  // Something you sent since the last look: a reply may follow soon, so the next look comes sooner (the watch hub).
  const active = !!prev && !!sentTs && Number(sentTs) > Number(last?.sentTs ?? 0);

  // Threads to follow: every thread (or top-level message) the user wrote, was mentioned or was messaged in.
  // A thread's `last` (where its next read starts) moves only with what was read from that thread. A search row (a
  // mention, their own message) in a thread already followed only marks it active: replies before it may not be read
  // yet. A thread new this look starts at its earliest row.
  const nextThreads: Threads = { ...threads };
  const touch = (m: (typeof rows)[number]) => {
    const k = `${m.channelId}/${m.threadTs ?? m.ts}`;
    const was = nextThreads[k];
    const read = m.kind === 'reply' && asked.has(k);
    if (m.bot && !read) return;
    const last = !was ? m.ts
      : read ? (Number(was.last) > Number(m.ts) ? was.last : m.ts)
        : threads[k] ? was.last
          : (Number(was.last) < Number(m.ts) ? was.last : m.ts);
    nextThreads[k] = { last, active: m.bot ? (was?.active ?? Number(m.ts)) : Math.max(was?.active ?? 0, Number(m.ts)) };
  };
  // One-to-one DMs are not needed here: search 2 already finds every message in them, threads included.
  for (const m of rows) if (!m.channelId.startsWith('D')) touch(m);
  // A thread read this time is read up to now even when nothing new came (its "after" stays where the reads ended).
  for (const t of readThreads) { const k = `${t.channel}/${t.threadTs}`; if (!nextThreads[k]) nextThreads[k] = { last: t.after, active: Number(t.after) }; }
  for (const [k, v] of Object.entries(nextThreads)) if (v.active < Date.now() / 1000 - 3 * 86400) delete nextThreads[k];

  // A reply that also @mentions the user counts as the mention (stored once, by channel + ts).
  for (const m of [...rows].sort((a, b) => Number(a.kind === 'reply') - Number(b.kind === 'reply'))) {
    if (m.mine) { handled.push({ kind: 'slack', channel: m.channelId, threadTs: m.threadTs && m.threadTs !== m.ts ? m.threadTs : null, ts: m.ts, withId: m.withId && m.withId !== me ? m.withId : null }); continue; }
    if (m.bot) continue;
    const key = `${m.channelId}/${m.ts}`;
    if (sent.has(key) || keys.has(key)) continue;
    const dm = m.channelId.startsWith('D');
    const reply = m.kind === 'reply' && !dm;
    if (!dm && !reply && !namesMe(String(m.text ?? ''), me, myName)) continue;
    keys.add(key);
    const where = m.channel && m.channel !== '' ? m.channel : l('一个讨论串', 'a thread');
    out.push({
      id: `slack:${key}`, kind: dm ? 'dm' : reply ? 'reply' : 'mention',
      title: dm ? l(`${m.author} 私信了你`, `${m.author} messaged you directly`)
        : reply ? l(`${m.author} 在 ${where} 的讨论串中回复`, `${m.author} replied in ${where === 'a thread' ? 'a thread' : `a ${where} thread`} you are in`)
          : l(`${m.author} 在 ${m.channel} @了你`, `${m.author} mentioned you in ${m.channel}`),
      text: String(m.text ?? '').slice(0, 1500), url: m.url ?? null, author: m.author, at: m.at,
      sourceKey: `slack:${m.channelId}/${m.threadTs ?? m.ts}`,
    });
  }
  return {
    messages: out, baseline: !prev, handled, active, note, present: api?.present, names: api ? { people, channels: api.channels } : undefined,
    state: { seen: [...keys].slice(-2000), threads: nextThreads, threadsAt: readThreads.length || !prev ? startedAt : last?.threadsAt ?? 0, sentTs, people: keepPeople(people), ...(note ? { note } : {}) } satisfies State,
  };
}
