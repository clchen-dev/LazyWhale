import type { SignalKind, SignalSource } from '@ws/shared';
import type { Handled } from '@lazywhale/plugin-sdk';
export type { Handled };

/*
 * The shapes a look at an app (core/appConnectors.ts) hands to the message watchers
 * (plugins/watchers). They live here, so that the core never imports the watchers.
 */

/**
 * One look of the watch hub: stop when `signal` aborts; `attempt` counts the tries since the last success.
 * `waiting`: the look is about to wait in line for a model slot; its deadline is paused (up to the hub's WAIT_MAX_MS).
 * `started`: it got the slot; its deadline counts from now. So time spent in line is not held against a look.
 */
export interface LookContext { signal: AbortSignal; attempt: number; waiting?: () => void; started?: () => void }

/**
 * What one look found. `skip`: the source did not look this time (Jira through Claude Code waits 10 minutes between
 * looks); nothing changes. `commit`: moves the source's cursor (what it has seen, where its next search starts); called
 * only once these signals are stored, so a look that fails or is stopped part way is simply done again.
 */
/** What is still in Slack, for spotting a message its sender deleted (or edited the mention out of): keys `channel/ts`, complete from these times (epoch seconds). */
export interface Present { keys: Set<string>; dmFrom: number; mentionFrom: number }

/** `active`: you did something there since the last look (sent a message), so a reply may come soon; the next look comes sooner. */
export interface PollResult { signals: NewSignal[]; baseline: boolean; active?: boolean; handled?: Handled[]; present?: Present; skip?: boolean; commit?: () => void }

export interface NewSignal { id: string; source: SignalSource; kind: SignalKind; title: string; text: string; url: string | null; author: string | null; at: string; sourceKey: string | null; /** A watched channel's category (signals.slackChannels). */ category?: string | null; /** Written by a bot or an app, where the reader can tell. */ bot?: boolean }

