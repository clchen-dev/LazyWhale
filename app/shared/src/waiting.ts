import type { QueueItem } from './index.ts';

/** LazyWhale's name in Chinese text, without the spaces a Latin word has around it there. */
export const inChinese = (zh: string): string => zh.replaceAll('LazyWhale', '懒鲸').replace(/([\u3000-\uffef]) (?=懒鲸)/g, '$1').replace(/懒鲸 (?=[\u3000-\uffef])/g, '懒鲸');

/*
 * What waits on you (the 等你 page): the one rule every count and every page uses.
 * The server (task rows, daily status) and the page (tabs, top bar, board, pet) call the same functions, so their
 * numbers cannot drift apart: before this there were six ways of counting, and a task could say "Needs you" over a
 * page that said nothing waits.
 *
 * Every item has a type (which section of the page it is in) and a level:
 * - block: a task stands still until you act (a decision, a question). This is the number that asks for attention.
 * - read: it is enough to read it (a result from a task, a message LazyWhale has read). A quiet second number.
 * - none: nothing stops if you never look (a suggested task, a card whose next move is someone else's).
 * A card you put aside (稍后) keeps its level but is counted under `later`, not as waiting now.
 */
export type WaitType = 'decide' | 'answer' | 'result' | 'message' | 'suggestion';
export type WaitLevel = 'block' | 'read' | 'none';
export interface WaitCounts { block: number; read: number; later: number }

/** Put aside and not due yet. '' is "no set time". */
export const isDeferred = (q: Pick<QueueItem, 'deferredUntil'>, now: number) => q.deferredUntil !== undefined && (q.deferredUntil === '' || Date.parse(q.deferredUntil) > now);

/**
 * A question its session was waiting on when it was put to sleep. It is stored as a reply card (the only kind that
 * outlives the session's sleep), but it is a question: it blocks, and it cannot be waved away as seen.
 */
export const isParked = (q: Pick<QueueItem, 'kind' | 'meta'>) => q.kind === 'answer' && typeof q.meta?.parked === 'string';

export function waitTypeOf(q: Pick<QueueItem, 'kind' | 'meta'>): WaitType {
  if (q.kind === 'task') return 'suggestion';
  if (q.kind === 'answer') return isParked(q) ? 'answer' : 'result';
  // A Claude login that runs out in some days is a notification; on its last day, and after, it is yours to act on.
  // The daily look at what went out alone: something to read.
  if (q.kind === 'look') return 'result';
  if (q.kind === 'login') return q.meta?.urgent === true ? 'decide' : 'result';
  // Claude's own multiple-choice question arrives as a permission request; it is a question all the same.
  // A sleeping task that waits on you (follow.ts yoursQueue): a question nobody typed.
  if (q.kind === 'yours') return 'answer';
  if (q.kind === 'question' || q.kind === 'screen' || (q.kind === 'permission' && Array.isArray(q.meta?.questions))) return 'answer';
  return 'decide';
}

export function waitLevelOf(q: Pick<QueueItem, 'kind' | 'meta' | 'waitingOn'>): WaitLevel {
  const type = waitTypeOf(q);
  if (type === 'suggestion' || q.waitingOn) return 'none';
  // The list of tasks long asleep: worth a look, but none of them stands still over it.
  if (q.kind === 'yours' && q.meta?.digest === true) return 'read';
  return type === 'result' || type === 'message' ? 'read' : 'block';
}

/**
 * The two numbers, and how many blocking cards are put aside. `notes`: messages LazyWhale has read that nobody waits on;
 * `stuck`: approvals that were never run (they wait for a retry or a give-up). `hidden`: what the page has just
 * decided and not yet heard back about.
 */
/**
 * A message that is yours to read on the 等你 page (待看): LazyWhale found it, no live task has it, and you have not put it
 * away. The Messages tab lists the same message as a record only, so it asks for you in one place. Left out: one a
 * suggested task stands for (that task's card is under 建议), and one still being routed (a minute or two; after ten
 * it shows, so a message whose routing died is not lost).
 */
export function messageToRead(s: { state: string; bucket: string; task: string | null; taskState?: string | null; at: string; receivedAt?: string }, now: number): boolean {
  if (s.bucket !== 'you' && s.bucket !== 'check' && s.bucket !== 'fyi') return false;
  if (s.task && s.taskState === 'proposed') return false;
  if (s.state === 'new') return now - Date.parse(s.receivedAt ?? s.at) > 600_000;
  return true;
}

export function waitCounts(queue: readonly QueueItem[], now: number, o: { task?: string | null; notes?: number; stuck?: number; hidden?: ReadonlySet<string> } = {}): WaitCounts {
  const c: WaitCounts = { block: o.stuck ?? 0, read: o.notes ?? 0, later: 0 };
  for (const q of queue) {
    if (o.task !== undefined && q.task !== o.task) continue;
    if (o.hidden?.has(q.id)) continue;
    const level = waitLevelOf(q);
    if (level === 'none') continue;
    if (isDeferred(q, now)) { if (level === 'block') c.later++; continue; }
    c[level]++;
  }
  return c;
}
