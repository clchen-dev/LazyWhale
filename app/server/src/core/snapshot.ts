import { cardTicket, keyOfTask } from '../cardTicket.ts';
import type { Snapshot } from '@ws/shared';
import { getSettings } from '../settings.ts';
import * as tasks from '../tasks.ts';
import * as gate from '../gate.ts';
import * as sessions from '../sessions.ts';
import * as ledger from '../ledger.ts';
import * as memory from '../memory.ts';
import { getStatus } from '../collectors/status.ts';
import { inboxStatus } from '../inbox.ts';
import { templateInfo } from '../templates.ts';
import { listAllChat } from '../taskChat.ts';
import { watchersView } from './contracts.ts';

/*
 * What the page loads at once and keeps current over /ws (index.ts pushes the slices that changed). It carries what
 * the lists show, not every word: a task's goal and summary are cut (its page loads the task in full), a message in
 * the folded Done group keeps the start of its text, and decided actions come in their short form (gate.ts
 * recentActions). The budget for the whole is 600 KB (core/budget.ts, app/server/test/system/perf.mts).
 */
export const clip = (text: string | null | undefined, n: number) => (text && text.length > n ? `${text.slice(0, n).trimEnd()}…` : text ?? '');

/** The slices pushed live, each on its own (`templates` comes only with the whole snapshot). */
export const SLICES = ['settings', 'tasks', 'queue', 'actions', 'sessions', 'status', 'dispatch', 'orphans', 'signals', 'conversations', 'watch'] as const;
export type Slice = (typeof SLICES)[number];

/**
 * Which slices a change can touch (the topic given to changed() in bus.ts). A topic not listed rebuilds every slice,
 * so a new topic is never missed, only slower.
 */
const TOUCHES: Record<string, Slice[]> = {
  work: ['tasks'],
  // A message's group follows its task's state (watchers/rank.ts bucketOf), so a task change rebuilds the messages.
  tasks: ['tasks', 'queue', 'signals'], queue: ['tasks', 'queue'], events: ['tasks'], resources: ['tasks'],
  sessions: ['sessions', 'tasks', 'queue', 'signals'], actions: ['actions', 'queue', 'tasks'],
  status: ['status'], memory: ['status'], orphans: ['orphans'], dispatch: ['dispatch'],
  signals: ['signals', 'conversations', 'watch', 'queue', 'tasks', 'status'], 'signal-watch': ['watch', 'status'], watch: ['watch', 'status', 'tasks'],
};
export const slicesFor = (topic: string): readonly Slice[] => TOUCHES[topic] ?? SLICES;

/** Builds only the slices asked for (all of them by default), with the whole snapshot's shape. */
export function buildSlices(want: ReadonlySet<Slice> = new Set(SLICES)): Partial<Snapshot> {
  const out: Partial<Snapshot> = {};
  if (want.has('tasks') || want.has('queue')) {
    const queue = tasks.buildQueue();
    tasks.refreshStates(queue);
    // A question or a permission says which ticket it is about (an action card's own item does).
    if (want.has('queue')) out.queue = queue.map((q) => {
      if (q.kind !== 'question' && q.kind !== 'permission') return q;
      const t = cardTicket(keyOfTask(q.task), true);
      return t ? { ...q, ticket: t } : q;
    });
    if (want.has('tasks')) out.tasks = tasks.listTasks(queue).map((t) => ({ ...t, goal: clip(t.goal, 300), summary: t.summary ? clip(t.summary, 400) : t.summary }));
  }
  if (want.has('settings')) out.settings = getSettings();
  if (want.has('actions')) out.actions = gate.recentActions();
  if (want.has('sessions')) out.sessions = sessions.listSessions();
  if (want.has('status')) out.status = { ...getStatus(), inbox: inboxStatus(), memory: memory.status() };
  if (want.has('dispatch')) out.dispatch = listAllChat();
  if (want.has('orphans')) out.orphans = ledger.getOrphans();
  if (want.has('signals') || want.has('conversations') || want.has('watch')) {
    const w = watchersView();
    if (want.has('signals')) out.signals = w.signals.map((x) => (x.bucket === 'done' ? { ...x, text: clip(x.text, 280) } : x));
    if (want.has('conversations')) out.conversations = w.conversations;
    if (want.has('watch')) out.watch = w.watch;
  }
  return out;
}

export const buildSnapshot = (): Snapshot => ({ ...(buildSlices() as Snapshot), templates: templateInfo() });
