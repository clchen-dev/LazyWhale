import type { SignalKind, SignalSource, WatchId } from '@ws/shared';
import type { Handled, LookResult, OpenReview } from '@lazywhale/plugin-sdk';
import { isLent, sourceOf } from './connectorList.ts';
import { lookLent } from './lentReads.ts';
import { kv } from '../db.ts';
import { tr } from '../i18n.ts';
import type { LookContext, NewSignal, PollResult } from '../signals/types.ts';
import { rememberChannels, rememberPeople } from '../slackNames.ts';

/*
 * Apps whose messages a plugin reads (docs/CONNECTIONS.md). The plugin says who the user is there and what is new since
 * a given place; the place itself is kept here and moves in one transaction with the messages (watchers.ts, ingest), so
 * a plugin that stops half way, or is replaced, neither loses a message nor brings one twice.
 */

interface Source {
  /** The plugin that reads this app, whether it is turned on, and every connector it has. Null: no plugin does. */
  plugin(id: string): { id: string; on: boolean; connectors?: string[] } | null;
  call(plugin: string, id: string, args: unknown, signal?: AbortSignal): Promise<unknown>;
}
let source: Source = { plugin: () => null, call: () => { throw new Error('no plugins'); } };
/** core/extensions.ts gives this. */
export const setAppConnectors = (s: Source) => { source = s; };

/** An app of an agent's account needs no plugin: LazyWhale reads it itself (core/lentReads.ts). */
export const connectorOn = (id: string) => isLent(id) || !!source.plugin(id)?.on;

const KEY = (id: string) => `connector.${id}`;
/** Every open PR that asks for the user's review right now, as of the last look. */
const REVIEWS = 'signals.github.reviewOpen';
export const openReviews = (): OpenReview[] => kv.get<OpenReview[]>(REVIEWS) ?? [];

/** The user's own Slack messages of the last 3 days (channel, thread, ts, the other person of a DM): the check of a waiting card (freshness.ts) sees by it what they already answered by hand. */
export const MINE = 'signals.slack.mine';
export interface MineMsg { channel: string; threadTs: string | null; ts: string; withId: string | null }
/** When Slack was last read. */
export const SLACK_AT = 'signals.slack.cost';
function keepMine(handled: Handled[]) {
  const all = new Map((kv.get<MineMsg[]>(MINE) ?? []).map((m) => [`${m.channel}/${m.ts}`, m]));
  for (const h of handled) if (h.kind === 'slack') all.set(`${h.channel}/${h.ts}`, { channel: h.channel, threadTs: h.threadTs, ts: h.ts, withId: h.withId ?? null });
  kv.set(MINE, [...all.values()].filter((m) => Number(m.ts) > Date.now() / 1000 - 3 * 86400).slice(-400));
}
const NOTE = (id: string) => `connector.${id}.note`;
/** What the last look of a source could not read although it worked; null when nothing. */
export const noteOf = (id: string) => kv.get<string | null>(NOTE(id)) ?? null;

const cursorOf = (id: string) => {
  const cursor = kv.get<string>(`signals.${id}.cursor`), claudeAt = kv.get<string>(`signals.${id}.claudeAt`);
  return cursor ? { cursor, ...(claudeAt ? { claudeAt } : {}) } : null;
};
/** Where a source had got to before its reader became a plugin (until 2026-12): it goes on from there, so nothing is told twice. */
const BEFORE: Record<string, () => unknown> = {
  github: () => {
    const seen = kv.get<string[]>('signals.github.reviewSeen');
    return seen ? { seen, seenAt: kv.get('signals.github.reviewSeenAt') ?? undefined, notesFrom: kv.get('signals.github.notifCursor') ?? undefined } : null;
  },
  gmail: () => {
    const cursor = kv.get<string>('signals.gmail.cursor');
    return cursor ? { cursor, threads: kv.get('signals.gmail.threads') ?? {} } : null;
  },
  slack: () => {
    const seen = kv.get<string[]>('signals.slack.seen');
    return seen ? { seen, threads: kv.get('signals.slack.threads') ?? {}, threadsAt: kv.get('signals.slack.threadsAt') ?? 0, sentTs: (kv.get<MineMsg[]>(MINE) ?? []).map((m) => m.ts).sort().at(-1) ?? null, people: kv.get('signals.slack.people') ?? {} } : null;
  },
  channels: () => { const at = kv.get('signals.slackChannels.pos'); return at ? { at, people: {} } : null; },
  jira: () => cursorOf('jira'), confluence: () => cursorOf('confluence'),
};
const stateOf = (id: string) => kv.get(KEY(id)) ?? BEFORE[id]?.() ?? null;

async function call<T>(id: string, args: unknown, signal?: AbortSignal): Promise<T> {
  const p = source.plugin(id);
  if (!p?.on) throw new Error(tr('common.itsPluginIsOff'));
  return await source.call(p.id, id, args, signal) as T;
}

const KINDS: SignalKind[] = ['review_request', 'mention', 'assigned', 'comment', 'dm', 'pr_activity', 'reply', 'mail', 'cc', 'channel'];
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
/** A plugin's message as the inbox keeps it. One that is not whole fails the look: it is a mistake to see, not to skip over. */
function messageOf(source: SignalSource, m: LookResult['messages'][number]): NewSignal {
  const id = str(m?.id, 500), title = str(m?.title, 1000), at = str(m?.at, 40);
  if (!id || !title || !at || Number.isNaN(Date.parse(at)) || !KINDS.includes(m.kind)) throw new Error(`${source}: a message needs id, title, time and a known kind: ${JSON.stringify(m)?.slice(0, 200)}`);
  // The page makes a link of it.
  const url = str(m.url, 4000);
  return { id, source, kind: m.kind, title, text: str(m.text, 20_000) ?? '', url: url && /^https?:\/\//i.test(url) ? url : null, author: str(m.author, 200), at, sourceKey: str(m.sourceKey, 500), ...(typeof m.category === 'string' ? { category: m.category.slice(0, 100) } : {}), ...(typeof m.bot === 'boolean' ? { bot: m.bot } : {}) };
}

/** The looks going on now, so that a read made for one (core/appReads.ts) can say when it waits in line for the model. */
const looking = new Map<string, LookContext>();
export const lookingNow = (id: string) => looking.get(id);

/** How often each source was made to start over: a look that began before the last time must not bring the old place back. */
const fresh = new Map<string, number>();
/** The user connected another account or took it away: the next look starts as the first one did. */
export function forget(id: SignalSource) {
  fresh.set(id, (fresh.get(id) ?? 0) + 1);
  kv.set(KEY(id), null);
  kv.set(NOTE(id), null);
}

export async function lookAt(id: WatchId, ctx?: LookContext): Promise<PollResult> {
  if (ctx) looking.set(id, ctx);
  const from = fresh.get(id);
  const r = await (isLent(id) ? lookLent(id, stateOf(id), ctx) : call<LookResult>(id, { method: 'look', state: stateOf(id), others: Object.fromEntries((source.plugin(id)?.connectors ?? []).filter((c) => c !== id).map((c) => [c, stateOf(c)])) }, ctx?.signal)).finally(() => { if (looking.get(id) === ctx) looking.delete(id); });
  if (r?.skip === true || fresh.get(id) !== from) return { signals: [], baseline: false, skip: true };
  if (!Array.isArray(r?.messages) || r.state === undefined || r.state === null) throw new Error(`${id}: its plugin gave no messages or no state`);
  const handled = Array.isArray(r.handled) ? r.handled as Handled[] : [];
  const { present: p, names } = r;
  return {
    signals: r.messages.map((m) => messageOf(sourceOf(id), m)), baseline: r.baseline === true, handled, active: r.active === true,
    ...(p && Array.isArray(p.keys) && Number.isFinite(p.dmFrom) && Number.isFinite(p.mentionFrom) ? { present: { keys: new Set(p.keys), dmFrom: p.dmFrom, mentionFrom: p.mentionFrom } } : {}),
    commit: () => {
      kv.set(KEY(id), r.state);
      kv.set(NOTE(id), str(r.note, 1000));
      if (Array.isArray(r.openReviews)) kv.set(REVIEWS, r.openReviews);
      if (id === 'slack') { keepMine(handled); kv.set(SLACK_AT, { at: new Date().toISOString() }); }
      if (names?.people && typeof names.people === 'object') rememberPeople(names.people);
      if (Array.isArray(names?.channels)) rememberChannels(names.channels.filter((c) => typeof c?.id === 'string'));
    },
  };
}

/** The account the user has there. Throws with the reason when the app does not answer. */
export async function whoAt(id: SignalSource, signal?: AbortSignal): Promise<string> {
  const r = await call<{ account?: unknown }>(id, { method: 'test' }, signal);
  if (typeof r?.account !== 'string' || !r.account) throw new Error(`${id}: its plugin gave no account`);
  return r.account;
}
