import { RateLimited, SignInNeeded, type LookResult, type Message, type PluginContext } from '@lazywhale/plugin-sdk';
import { keepPeople, people, slackCall, type People, type SlackCall } from './search.ts';
import { permalink, tsTime, type State as Slack } from './slack.ts';

/*
 * Slack channels read in full (signals.slackChannels): every message and every thread reply of a watched
 * channel becomes a message of kind `channel` with the channel's category, whoever it is for. An alert channel is the
 * first use: its posts are from a bot and mention nobody, so the other look (slack.ts), which finds what is
 * addressed to the user, never sees them.
 *
 * Read with the Web API only (conversations.history and conversations.replies, user token with channels:history and
 * groups:history): no model reads the channel, so nothing is left out or reworded. One look per channel:
 *   - the top-level messages after the channel's cursor (history from there, forward): those are new;
 *   - every SCAN_EVERY_S, the last DAY_S of top-level messages listed again: a thread whose latest reply is newer
 *     than what was read from it has new replies (replies), at most THREADS_PER_LOOK threads a look, the ones waiting
 *     longest first. A new post's own replies are seen at once.
 * A reply in a thread whose first message is older than DAY_S is not seen here. A busy channel (an alert channel has
 * hundreds of posts and echoes a day) is why both listings page until Slack has no more, not a fixed few pages.
 *
 * The first look at a channel only records where it stands: nothing that was already there comes in. A message that
 * @mentions the user, or a person's reply in a thread the Slack look already follows for them, is left to that
 * one, so it still counts and notifies as a mention or a reply. Both store a message once, by channel and ts.
 */

const DAY_S = 24 * 3600;
/** Pages of 200 a look reads for new messages, and for the listing of the last day. */
const NEW_PAGES = 5;
const SCAN_PAGES = 15;
const SCAN_EVERY_S = 5 * 60;
const THREADS_PER_LOOK = 12;
/** Where each channel stands: the newest top-level message seen, and per thread the newest reply read. */
type Places = { [channel: string]: { top: string; threads: { [thread: string]: string }; scanAt?: number } };
export interface State { at: Places; people: People }

interface Attachment { pretext?: string; title?: string; text?: string; fallback?: string; fields?: { title?: string; value?: string }[] }
export interface ChannelMsg {
  ts: string; text?: string; user?: string; bot_id?: string; username?: string; subtype?: string; thread_ts?: string;
  reply_count?: number; latest_reply?: string; attachments?: Attachment[]; bot_profile?: { name?: string };
}
interface Watched { id: string; name: string | null; category: string }

/** Housekeeping lines of a channel: nobody wrote them. */
const NOISE = new Set(['channel_join', 'channel_leave', 'channel_topic', 'channel_purpose', 'channel_name', 'channel_archive', 'channel_unarchive', 'pinned_item', 'unpinned_item']);

/** What a message says: its text and what its attachments carry (an alert bot puts nearly everything there). */
export function messageText(m: ChannelMsg): string {
  const lines: string[] = [];
  const add = (t?: string) => { const x = (t ?? '').trim(); if (x && !lines.some((l) => l.includes(x))) lines.push(x); };
  add(m.text);
  for (const a of m.attachments ?? []) {
    add(a.pretext); add(a.title); add(a.text || a.fallback);
    for (const f of a.fields ?? []) add(f.title && f.value ? `${f.title}: ${f.value}` : f.value);
  }
  return lines.join('\n').slice(0, 1500);
}

const num = (ts: string | undefined) => Number(ts ?? 0);
const newer = (a: string, b: string | undefined) => (num(b) > num(a) ? b! : a);

/** `slack`: the state of the plugin's other look. `call`: the Slack Web API, given by a test. `at`: now, in seconds. */
export async function lookChannels(ctx: PluginContext, last: State | null, signal?: AbortSignal, slack?: Slack | null, call?: SlackCall, at = Date.now() / 1000): Promise<LookResult> {
  const channels = ctx.config.get<Watched[]>('signals.slackChannels'), { tr } = ctx;
  if (!channels.length) return { skip: true, messages: [], baseline: false, state: last ?? {} };
  if (!call) {
    if (await ctx.apps.via('channels') !== 'token') throw new Error(tr('readingChannelsNeedsThe'));
    call = slackCall(ctx, 'channels');
  }
  const slackApi = call;
  const state = last?.at ?? {};
  const next: Places = {};
  const domain = ctx.config.get<string>('signals.slackDomain');
  const followed = slack?.threads ?? {};
  const me = ctx.config.get<string>('me.slackUserId');
  const found: { c: (typeof channels)[number]; m: ChannelMsg; thread: string | null }[] = [];
  let cut: string | null = null;
  /** Every top-level message newer than `oldest`, whatever order Slack pages them in; `full` is false when it had more than `pages` pages. */
  const history = async (channel: string, oldest: string, pages: number) => {
    const out: ChannelMsg[] = [];
    let cursor = '', full = true, forward = true;
    for (let page = 0; ; page++) {
      const r = await slackApi<{ messages: ChannelMsg[]; has_more?: boolean; response_metadata?: { next_cursor?: string } }>('conversations.history',
        { channel, oldest, limit: 200, ...(cursor ? { cursor } : {}) }, signal);
      // With `oldest` set Slack hands out the oldest page first; told from the first two pages rather than assumed.
      if (page === 1 && out.length && r.messages.length) forward = Math.max(...r.messages.map((m) => num(m.ts))) > Math.max(...out.map((m) => num(m.ts)));
      out.push(...r.messages);
      cursor = r.response_metadata?.next_cursor ?? '';
      if (!r.has_more || !cursor) break;
      if (page + 1 >= pages) { full = false; break; }
    }
    return { msgs: out.filter((m) => !m.thread_ts || m.thread_ts === m.ts), full, forward };
  };
  const readOne = async (c: (typeof channels)[number]) => {
    const was = state[c.id];
    if (!was) {
      // First look: remember where the channel and its threads stand, bring nothing in.
      const newest = await slackApi<{ messages: ChannelMsg[] }>('conversations.history', { channel: c.id, limit: 1 }, signal);
      const scan = await history(c.id, (at - DAY_S).toFixed(6), SCAN_PAGES);
      const threads: Record<string, string> = {};
      for (const m of scan.msgs) if (m.latest_reply) threads[m.ts] = m.latest_reply;
      next[c.id] = { top: newest.messages[0]?.ts ?? at.toFixed(6), threads, scanAt: at };
      return;
    }
    const now = { top: was.top, threads: { ...was.threads }, scanAt: was.scanAt ?? 0 };
    // New top-level messages: from where the last look ended, forward.
    const fresh = await history(c.id, was.top, NEW_PAGES);
    for (const m of fresh.msgs) if (num(m.ts) > num(was.top)) { now.top = newer(now.top, m.ts); if (!NOISE.has(m.subtype ?? '')) found.push({ c, m, thread: null }); }
    // More arrived than one look reads. Paged forward, the rest comes with the next look; paged backward, what lies
    // between was skipped, and the watcher's chip says so.
    if (!fresh.full && !fresh.forward) cut = tr('hadMoreNewMessages', { name: c.name ?? c.id });
    // Threads: every SCAN_EVERY_S the last day of top-level messages is listed again, to see which got new replies.
    let behind: ChannelMsg[] = fresh.msgs.filter((m) => m.latest_reply);
    if (at - now.scanAt >= SCAN_EVERY_S) {
      const scan = await history(c.id, (at - DAY_S).toFixed(6), SCAN_PAGES);
      behind = scan.msgs.filter((m) => m.latest_reply);
      now.scanAt = at;
      for (const k of Object.keys(now.threads)) if (num(k) < at - DAY_S) delete now.threads[k];
    }
    // The ones waiting longest first; what does not fit waits for the next look (it stays behind until it is read).
    behind = behind.filter((m) => num(m.latest_reply) > num(now.threads[m.ts] ?? m.ts)).sort((a, b) => num(a.latest_reply) - num(b.latest_reply));
    if (behind.length > THREADS_PER_LOOK) now.scanAt = 0;
    for (const t of behind.slice(0, THREADS_PER_LOOK)) {
      const after = now.threads[t.ts] ?? t.ts;
      const r = await slackApi<{ messages: ChannelMsg[] }>('conversations.replies', { channel: c.id, ts: t.ts, oldest: after, inclusive: 'false', limit: 100 }, signal);
      let read = after;
      for (const m of r.messages) {
        if (m.ts === t.ts || num(m.ts) <= num(after)) continue;
        read = newer(read, m.ts);
        if (!NOISE.has(m.subtype ?? '')) found.push({ c, m, thread: t.ts });
      }
      now.threads[t.ts] = read;
    }
    next[c.id] = now;
  };
  // One that cannot be read (archived, left, or Slack asks to slow down) keeps its place and does not stop the others.
  const failed: { name: string; error: Error }[] = [];
  for (const c of channels) {
    const before = found.length;
    try { await readOne(c); } catch (e) {
      signal?.throwIfAborted();
      if (e instanceof SignInNeeded) throw e;
      found.length = before;
      if (state[c.id]) next[c.id] = state[c.id]!;
      failed.push({ name: `#${c.name ?? c.id}`, error: e as Error });
      if (e instanceof RateLimited) { for (const x of channels.slice(channels.indexOf(c) + 1)) if (state[x.id]) next[x.id] = state[x.id]!; break; }
    }
  }
  if (failed.length && failed.length === channels.length) throw failed[0]!.error;
  if (failed.length) cut = tr('channelNotRead', { names: failed.map((f) => f.name).join(', '), error: failed[0]!.error.message.slice(0, 160) });
  const who = await people(slackApi, { ...slack?.people, ...last?.people }, found.map((f) => f.m.user), signal);
  const messages: Message[] = [];
  for (const { c, m, thread } of found) {
    const text = messageText(m);
    const bot = !m.user || !!m.bot_id || !!who[m.user]?.bot;
    // Their own, and what is addressed to them, belong to the other look (see the head of this file).
    if (m.user === me) continue;
    if (!bot && me && text.includes(`<@${me}>`)) continue;
    if (!bot && thread && followed[`${c.id}/${thread}`]) continue;
    const author = (m.user && who[m.user]?.name) || m.bot_profile?.name || m.username || m.user || 'bot';
    const where = `#${c.name ?? c.id}`;
    messages.push({
      id: `slack:${c.id}/${m.ts}`, kind: 'channel', category: c.category, bot,
      title: thread ? tr('repliedInAThread', { author, where }) : tr('postedIn', { author, where }),
      text, url: permalink(domain, c.id, m.ts, thread), author, at: tsTime(m.ts), sourceKey: `slack:${c.id}/${thread ?? m.ts}`,
    });
  }
  messages.sort((a, b) => a.at.localeCompare(b.at));
  const mine = Object.fromEntries(found.flatMap(({ m }) => (m.user && who[m.user] ? [[m.user, who[m.user]!]] : [])));
  // A channel taken out of the settings is forgotten: put back later, it starts from where it stands then.
  return {
    messages, baseline: false, note: cut ?? undefined, state: { at: next, people: keepPeople({ ...last?.people, ...mine }) } satisfies State,
    names: { people: mine, channels: channels.flatMap((c) => (c.name ? [{ id: c.id, name: c.name }] : [])) },
  };
}
