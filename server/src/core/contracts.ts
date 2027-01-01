import type { Conversation, Settings, Signal, WatchHealth, WatchId } from '@ws/shared';
import { ask, publish, request } from './bus.ts';

/*
 * Every name on the bus, with its types, in one place (docs/PLUGINS.md). The core and the plugins call these helpers
 * instead of each other's modules. A plugin offers a request with `ctx.handle(REQ.x, fn)`; the helper here is how
 * anyone else calls it. A request with no owner (its plugin is off) rejects, or for the `ask` ones returns a default,
 * so the caller decides what "not there" means.
 */

export const REQ = {
  /** dispatcher: LazyWhale answers a message typed in a chat box (`focus`: the task page it was typed on). */
  dispatchMessage: 'dispatch.message',
  /** dispatcher: writes a task's board title from its goal and what the session reported. */
  dispatchRetitle: 'dispatch.retitle',
  /** dispatcher: names a blank task from its first message and picks its kind. */
  dispatchNameBlank: 'dispatch.nameBlank',
  /** dispatcher: where groups of new messages go (a task, a new task, a reply, a note, nowhere). */
  dispatchClassify: 'dispatch.classify',
  /** watchers: route these stored messages now. */
  watchersRoute: 'watchers.route',
  /** watchers: look now (one source, or all); resolves when the looks are done. */
  watchersCheck: 'watchers.check',
  /** watchers: each source's health (sync). */
  watchersHealth: 'watchers.health',
  /** watchers: the messages, their conversations and the health, for the page's snapshot (sync). */
  watchersView: 'watchers.view',
  /** watchers: hide a message (handed: it went to a task). */
  watchersDismiss: 'watchers.dismiss',
  /** heavy: the runs in the heavy line, waiting or running (sync). */
  heavyLine: 'heavy.line',
} as const;

export const TOPIC = {
  /** The settings were saved: payload { before, after }. */
  settingsChanged: 'settings.changed',
  /** New messages were stored by a watcher: payload { source, ids }. */
  messagesArrived: 'messages.arrived',
} as const;

export interface SignalDecision { id: string; intent: 'route' | 'new' | 'ask' | 'note' | 'ignore'; task?: string; with?: string; title?: string; goal?: string; template?: string; priority?: 'now' | 'today' | 'week'; why?: string }
/** Messages about one thing, decided together, with what LazyWhale read around them. */
export interface SignalGroup { id: string; signals: Signal[]; context: string }
export interface WatchersView { signals: Signal[]; conversations: Record<string, Conversation>; watch: WatchHealth[] }

export const dispatchMessage = (text: string, focus: string | null = null) => request<{ ok: boolean }>(REQ.dispatchMessage, text, focus);
export const retitle = (id: string, llm: 'user' | 'background' = 'user') => request<string>(REQ.dispatchRetitle, id, llm);
export const nameBlank = (id: string) => request<{ title: string; template: string } | null>(REQ.dispatchNameBlank, id);
export const classifySignals = (groups: SignalGroup[], history: string[] = []) => request<SignalDecision[]>(REQ.dispatchClassify, groups, history);

export const routeSignals = (ids: string[]) => request<void>(REQ.watchersRoute, ids);
export const checkNow = (source?: WatchId) => request<void>(REQ.watchersCheck, source);
export const watchHealth = (): WatchHealth[] => ask<WatchHealth[]>(REQ.watchersHealth) ?? [];
export const watchersView = (): WatchersView => ask<WatchersView>(REQ.watchersView) ?? { signals: [], conversations: {}, watch: [] };
export const dismissSignal = (id: string, handed = false) => request<void>(REQ.watchersDismiss, id, handed);

/** The runs in the heavy line (plugins/heavy): `startedAt` null while one waits for its turn. Empty when the plugin is off. */
export const heavyLine = (): { pid: number; startedAt: string | null }[] => ask<{ pid: number; startedAt: string | null }[]>(REQ.heavyLine) ?? [];

export const settingsChanged = (before: Settings, after: Settings) => publish(TOPIC.settingsChanged, { before, after });
