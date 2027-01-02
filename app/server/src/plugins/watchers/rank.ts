import type { SignalBucket, SignalKind, SignalSource } from '@ws/shared';

/*
 * How much a message needs you, the same way for every source, so the Messages tab and the notifications can rank
 * them together: a priority (0-100) when it arrives, and a bucket from what has happened to it since.
 *
 * Priority: the source and kind (a Slack DM or mention first: someone is waiting on you now), plus urgency in the
 * text (hotfix, urgent, P0, P1, sev0/1, prod down). An app without a line of its own goes by the kind.
 */

const BASE: Record<string, number> = {
  'slack:dm': 90, 'slack:mention': 85, 'slack:reply': 75,
  'github:review_request': 70, 'github:mention': 62, 'github:comment': 55, 'github:assigned': 60, 'github:pr_activity': 30,
  'jira:assigned': 65, 'jira:mention': 65, 'jira:comment': 50,
  'confluence:mention': 60, 'confluence:comment': 45,
};
/** A kind from an app that has no line of its own above. */
const BY_KIND: Record<SignalKind, number> = {
  dm: 90, review_request: 70, assigned: 62, mention: 62, comment: 50, pr_activity: 30,
  // Mail from a person: to you about like a ticket assigned to you; a reply in your thread like a Slack thread reply,
  // a little lower (mail is slower); only copied, like a comment.
  mail: 66, reply: 62, cc: 48,
  // A message in a channel LazyWhale reads in full is not addressed to you: never a notification by itself.
  channel: 20,
};
const URGENT = /\b(hotfix|urgent|asap|blocker|P0|P1|sev[ -]?[01]|prod(uction)? (is )?down|outage)\b|紧急|线上故障/i;

/** 0-100: the source and kind, plus 15 when the title or text says it is urgent. */
export function priorityOf(s: { source: SignalSource; kind: SignalKind; title: string; text: string }): number {
  const base = BASE[`${s.source}:${s.kind}`] ?? BY_KIND[s.kind] ?? 40;
  return Math.min(100, base + (URGENT.test(`${s.title}\n${s.text}`) ? 15 : 0));
}

/** At or above this, a new message raises a desktop notification. */
export const NOTIFY_AT = 60;

/** A task that is over: what it was made for is settled. */
const ENDED = new Set(['done', 'dropped', 'archived']);

/**
 * Where it sits now. done: you answered it, it went away, or the task it went to is over. lazywhale: a task has it and is
 * still open (running, asleep, or waiting on you: what it needs from you is a card on 等你, not this message).
 * A note (LazyWhale read it, nobody waits on an answer) is fyi, whatever its kind.
 * Otherwise by what it is: you when someone waits on you (a DM, a review request, an assignment, an email to you, or a
 * task LazyWhale suggests and you have not started); check for a mention, comment, reply or an email you are copied on; fyi
 * for the rest.
 */
export function bucketOf(s: { kind: SignalKind; state: string; verdict?: string | null; task?: string | null }, taskState?: string | null): SignalBucket {
  if (s.state === 'handled' || s.state === 'seen') return 'done';
  if (s.task && taskState) {
    if (ENDED.has(taskState)) return 'done';
    if (taskState !== 'proposed') return 'lazywhale';
  }
  // LazyWhale read it and judged that nobody waits on an answer (a note): it is to know about, also when it is a DM. Before
  // this the kind alone decided, so the same DM was "a glance is enough" on the 等你 page and "someone is waiting on
  // you" here. A message LazyWhale has not judged (not dispatched yet, or the dispatch failed) is still placed by its kind.
  if (s.state === 'note' && s.verdict === 'note') return 'fyi';
  if (s.kind === 'dm' || s.kind === 'mail' || s.kind === 'review_request' || s.kind === 'assigned' || s.state === 'task' || s.verdict === 'task') return 'you';
  if (s.kind === 'mention' || s.kind === 'reply' || s.kind === 'comment' || s.kind === 'cc') return 'check';
  return 'fyi';
}
