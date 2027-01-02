import { definePlugin, type Handled, type LookResult, type Message, type PluginContext } from '@lazywhale/plugin-sdk';

/*
 * Gmail: mail that needs the user, read through Claude Code's claude.ai Gmail connector (no Google token on this Mac).
 * Each look is one read (ctx.apps.ask): LazyWhale runs it with the Gmail tools that search and read, and nothing else; it
 * never sends, drafts, labels or trashes mail itself, and a session that tries is held by the gate (mail.* classes).
 * A look finds:
 *   1. inbox mail of the last two days, or since the last look when that is longer ago (promotions, social and forums left out), with each new message's text;
 *   2. the user's own sent mail of the last three days: the threads he takes part in, and what he already answered.
 * The rules here, not the model's labels, decide what counts: a message from a person (not in signals.gmailIgnoreFrom:
 * notifications, no-reply, Jira, GitHub, Slack mail), with the user in To ("mail") or Cc ("cc"), or a new message in a
 * thread he wrote in ("reply"). A thread is one conversation (source key gmail:<threadId>); a message counts once by
 * its id; the cursor moves only when the look is stored.
 */

/** Where the last look ended. `threads`: the threads the user wrote in, and when he last did (ms); kept 7 days. */
export interface State { cursor: string; threads: { [thread: string]: number } }
type L = PluginContext['tr'];
const KEEP_MS = 7 * 864e5;
/** Overlap with the last look: a message up to this much older than the cursor still counts (its id decides). */
const OVERLAP_MS = 15 * 60_000;
/** The most messages one look asks for. A full list means some may be left out: the cursor then moves only past them. */
export const MAX_MESSAGES = 60;

export interface RawMail {
  threadId: string; id: string; from: string; fromName?: string | null; to?: string[]; cc?: string[];
  subject?: string; date?: string; internalDate?: string | number | null; labels?: string[]; text?: string; url?: string | null;
}
export interface RawSent { threadId: string; id: string; date?: string; internalDate?: string | number | null }
export interface Raw { messages?: RawMail[]; sent?: RawSent[] }

const ID = /^[0-9a-f]{8,32}$/i;
const SKIP_LABELS = new Set(['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS', 'SPAM', 'TRASH', 'DRAFT']);

/** The address in "Name <a@b>" or "a@b", lower case. */
export const addr = (s: string | null | undefined) => (/<([^>]+)>/.exec(s ?? '')?.[1] ?? s ?? '').trim().toLowerCase();
/** When a message was sent: Gmail's internalDate (ms) when the model copied it, else its ISO date. */
export function timeOf(m: { date?: string; internalDate?: string | number | null }): number {
  const n = Number(m.internalDate);
  if (Number.isFinite(n) && n > 1e12) return n;
  const d = Date.parse(m.date ?? '');
  return Number.isFinite(d) ? d : NaN;
}
const viewUrl = (u: string | null | undefined, thread: string) => (u && /^https:\/\/mail\.google\.com\//.test(u) ? u : `https://mail.google.com/mail/u/0/#all/${thread}`);

/** Seconds since 1970 for Gmail's `after:`: two days back, or before the last look when that is longer ago (at most 30 days). */
const searchFrom = (since: number, days: number, now = Date.now()) => Math.floor(Math.max(now - 30 * 864e5, Math.min(now - days * 864e5, since)) / 1000);

export function prompt(me: string, since: number) {
  const sinceIso = new Date(since).toISOString();
  return `The Gmail connector may take a few seconds to connect; if its tools aren't listed yet, load them with ToolSearch and try again. Read only: never send, draft, label, trash or change anything.
I am ${me}. Use the Gmail tools:
1) search_threads, query "in:inbox after:${searchFrom(since, 2)} -category:promotions -category:social -category:forums", pageSize 50, view THREAD_VIEW_MINIMAL. While the answer has a next page token, get that page too, at most 5 pages.
2) search_threads, query "in:sent after:${searchFrom(since, 3)}", pageSize 50, view THREAD_VIEW_METADATA_ONLY.
3) For the threads of search 1 that have a message newer than ${sinceIso} from a person (not from me, not from an address with noreply, no-reply, notification, jira, github, slack or calendar in it), at most 8, newest first: get_thread (messageFormat PLAIN_TEXT) and take each such message's own new text, without the quoted earlier mail and the signature.
Reply with ONLY this JSON, no prose:
{"messages": [the messages of search 1's threads that are newer than ${sinceIso}, oldest first, at most ${MAX_MESSAGES} (leave out older ones: they were read before): {"threadId": "…", "id": "the message id", "from": "the sender address", "fromName": "the sender's display name or null", "to": ["addresses"], "cc": ["addresses"], "subject": "…", "date": "ISO time", "internalDate": "the internalDate exactly", "labels": ["labelIds"], "text": "the text from step 3 (at most 800 characters), else the snippet", "url": "the message's viewUrl"}],
 "sent": [every message of search 2, at most 40: {"threadId": "…", "id": "…", "date": "ISO time", "internalDate": "…"}]}
Copy ids, addresses and times exactly. Empty lists when nothing matches.`;
}

/**
 * Turns one look's rows into messages and what the user already answered. `threads`: the threads he wrote in before
 * this look; `since`: messages older than this (ms) are left alone (they were judged by an earlier look).
 */
export function toMessages(raw: Raw, opts: { tr: PluginContext['tr']; me: string; threads: Record<string, number>; since: number | null; ignore: RegExp[]; now?: number }): { messages: Message[]; handled: Handled[]; threads: Record<string, number> } {
  const me = opts.me.toLowerCase(), { tr, ignore } = opts;
  const threads: Record<string, number> = { ...opts.threads };
  const handled: Handled[] = [];
  const mine = (m: { threadId: string; id: string; date?: string; internalDate?: string | number | null }) => {
    const at = timeOf(m);
    if (!ID.test(String(m.threadId)) || !Number.isFinite(at)) return;
    threads[m.threadId] = Math.max(threads[m.threadId] ?? 0, at);
    handled.push({ kind: 'gmail', thread: m.threadId, at: new Date(at).toISOString() });
  };
  const messages = (Array.isArray(raw.messages) ? raw.messages : []).filter((m) => m && ID.test(String(m.id)) && ID.test(String(m.threadId)));
  for (const s of Array.isArray(raw.sent) ? raw.sent : []) if (s && ID.test(String(s.id))) mine(s);
  for (const m of messages) if (addr(m.from) === me) mine(m);

  const out: Message[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    const from = addr(m.from);
    const at = timeOf(m);
    if (!from || from === me || seen.has(m.id) || !Number.isFinite(at)) continue;
    if (opts.since != null && at < opts.since) continue;
    if (ignore.some((re) => re.test(from))) continue;
    const labels = new Set(m.labels ?? []);
    if ([...labels].some((x) => SKIP_LABELS.has(x))) continue;
    const to = (m.to ?? []).map(addr), cc = (m.cc ?? []).map(addr);
    const inThread = threads[m.threadId] != null;
    // Automated mail Gmail filed under Updates counts only in a thread the user wrote in.
    if (labels.has('CATEGORY_UPDATES') && !inThread) continue;
    const kind = to.includes(me) ? 'mail' : inThread ? 'reply' : cc.includes(me) ? 'cc' : null;
    if (!kind) continue;
    seen.add(m.id);
    const who = String(m.fromName ?? '').replace(/\s*\(.*\)\s*$/, '').trim() || from;
    const subject = String(m.subject ?? '').trim() || tr('noSubject');
    out.push({
      id: `gmail:${m.id}`, kind,
      title: kind === 'mail' ? tr('emailedYou', { who, subject })
        : kind === 'cc' ? tr('copiedYouOn', { who, subject })
          : tr('repliedInAnEmail', { who, subject }),
      text: String(m.text ?? '').replace(/\r/g, '').trim().slice(0, 1500), url: viewUrl(m.url, m.threadId), author: who,
      at: new Date(at).toISOString(), sourceKey: `gmail:${m.threadId}`,
    });
  }
  for (const [k, v] of Object.entries(threads)) if (v < (opts.now ?? Date.now()) - KEEP_MS) delete threads[k];
  return { messages: out, handled, threads };
}

export async function look(ctx: PluginContext, last: State | null, signal?: AbortSignal): Promise<LookResult> {
  const me = ctx.config.get<string>('me.email');
  if (!me) throw new Error(ctx.tr('gmailNeedsYourAddress'));
  const started = new Date().toISOString();
  const since = last ? Date.parse(last.cursor) - OVERLAP_MS : null;
  const raw = await ctx.apps.ask<Raw>('gmail', prompt(me, since ?? Date.now() - 864e5), signal);
  const ignore = ctx.config.get<string[]>('signals.gmailIgnoreFrom').map((x) => new RegExp(x, 'i'));
  const got = toMessages(raw, { tr: ctx.tr, me, threads: last?.threads ?? {}, since, ignore });
  return {
    messages: got.messages, baseline: !last, handled: got.handled,
    // Mail you sent since the last look: a reply may follow soon.
    active: !!last && got.handled.some((h) => h.kind === 'gmail' && Date.parse(h.at) > Date.parse(last.cursor)),
    // The first look is only a baseline (nothing notified), so it never holds the cursor back.
    state: { cursor: last ? nextCursor(raw, started, ctx.log.warn) : started, threads: got.threads } satisfies State,
  };
}

/**
 * Where the next look starts. The model lists new messages oldest first and at most MAX_MESSAGES; a full list may
 * have left newer ones out, so the cursor moves only to the newest message listed (the next look starts there, its
 * id decides what is new), not to the start of this look. Otherwise those messages would fall behind the cursor and
 * be skipped for good.
 */
export function nextCursor(raw: Raw, started: string, warn: (m: string) => void = console.warn): string {
  const msgs = Array.isArray(raw.messages) ? raw.messages : [];
  if (msgs.length < MAX_MESSAGES) return started;
  const newest = Math.max(...msgs.map(timeOf).filter(Number.isFinite));
  if (!Number.isFinite(newest)) return started;
  warn(`Gmail: the look listed ${msgs.length} messages, the most it asks for; the next look starts at the newest one listed`);
  // The next look reads from `cursor - OVERLAP_MS`, so add the overlap back: it starts exactly at the newest message.
  return new Date(Math.min(newest + OVERLAP_MS, Date.parse(started))).toISOString();
}

export default definePlugin({
  activate(ctx) { ctx.connectors.provide('gmail', { look: (from, signal) => look(ctx, from as State | null, signal) }); },
});
