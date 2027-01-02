import type { ActionState } from '@ws/shared';
import { db } from './db.ts';
import { sqlList } from './core/actions.ts';

/*
 * Cards that go out after other cards.
 *
 * A session knows which of its outward writes rest on which: the message that says "all three reviews are in" goes out
 * after the three reviews, a PR after its push. It says so with propose_action's `after` (action ids of the same
 * task), kept on the action as `needs`. One rule follows, the same for every kind of task and wherever a card with a
 * choice stands:
 *   - a card cannot be approved while one it goes after still waits for you (it can be rejected; on a choice, any
 *     option but the one that sends can be picked). The server refuses it (gate.ts decide), not only the page;
 *   - once approved, its call is let through only when those before it went out and worked (gate.ts, the approved
 *     call): the gate marks an action executed when it lets the call through, so "went out" here also asks for the
 *     call's answer (PostToolUse) and that it was not a failure. Until then the card stays approved, and its 30
 *     minutes start when the last one before it went out. A failed call that the session makes again is a new card:
 *     what went after the failed one goes after that (`latest`);
 *   - when one before it will not go out as it stood (rejected, withdrawn, out of date, or approved with your edit),
 *     nothing holds it any more and the card says its premise changed: you read it before you approve it.
 * All of a card's `needs` count, never "any one of them". No state is added to an action for this.
 * A session that says nothing gets the one relation LazyWhale knew before: a message, mail, ticket or page write put up
 * while two or more reviews of the task wait goes after those reviews (`implied`).
 */

/** A comment, review or approval on one PR (reviewDigest.ts groups the same classes). */
const VERDICTS = ['code.comment', 'code.review', 'code.approve'];
/** What is written from the reviews when the session does not say: messages, mail, ticket and page writes. */
const FOLLOWS = /^(chat|mail|ticket|doc)\./;
/** It will not go out as it stood. */
const GONE: ActionState[] = ['rejected', 'redirected', 'withdrawn', 'stale', 'ignored', 'expired', 'refused'];

/** `sent`: the call went out and worked. `failed`: it went out and came back as a failure. */
export interface Before { id: string; state: ActionState; edited: boolean; summary: string; sent: boolean; failed: boolean; result: string | null; executedAt: string | null }
interface R { id: string; n: number; state: ActionState; edited_payload: string | null; replaced_by: string | null; task: string | null; summary: string; fingerprint: string; result: string | null; executed_at: string | null }

const COLS = 'id, n, state, edited_payload, replaced_by, task, summary, fingerprint, result, executed_at';
const one = (id: string) => db.prepare(`SELECT ${COLS} FROM actions WHERE id = ?`).get(id) as R | undefined;
const isFailed = (r: R) => r.state === 'executed' && (r.result ?? '').startsWith('failed:');
/**
 * A call's answer that never came (a hook lost with its session; about 1 in 100) is not held against it for ever:
 * after this long with no failure reported, the call counts as out.
 */
const NO_ANSWER_MS = 10 * 60_000;
const isSent = (r: R) => r.state === 'executed' && !isFailed(r) && (r.result != null || Date.now() - Date.parse(r.executed_at ?? '') > NO_ANSWER_MS);
/**
 * The card as it is now: a card the session replaced with new content stands for its newest version, and a call that
 * failed stands for the session's next try of it (the same task, kind and target, made later), when there is one.
 */
function latest(id: string, self?: string): R | null {
  let r = one(id);
  for (let i = 0; i < 20 && r; i++) {
    const next = r.state === 'superseded' && r.replaced_by ? one(r.replaced_by)
      : isFailed(r) ? db.prepare(`SELECT ${COLS} FROM actions WHERE task = ? AND fingerprint = ? AND n > ? AND state != 'refused' AND id != ? ORDER BY n DESC LIMIT 1`).get(r.task, r.fingerprint, r.n, self ?? '') as R | undefined
      : undefined;
    if (!next) break;
    r = next;
  }
  return r ?? null;
}

export const idsOf = (needs: string | null | undefined): string[] => { try { const v = needs ? JSON.parse(needs) as unknown : []; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };

/** The cards this one goes after, as they are now. */
export function before(needs: string | null | undefined, self?: string): Before[] {
  const out = new Map<string, Before>();
  for (const id of idsOf(needs)) { const r = latest(id, self); if (r && r.id !== self) out.set(r.id, { id: r.id, state: r.state, edited: !!r.edited_payload, summary: r.summary, sent: isSent(r), failed: isFailed(r), result: r.result, executedAt: r.executed_at }); }
  return [...out.values()];
}
/** Those still waiting for you: while there is one, this card cannot be approved. */
export const undecided = (b: Before[]) => b.filter((x) => x.state === 'pending').map((x) => x.id);
/**
 * Those not out yet: still to be decided or sent, on their way (let through, no answer yet), or failed. While there
 * is one, this card's approved call is not let through. One that will never go out (rejected, withdrawn) holds nothing.
 */
export const notOut = (b: Before[]) => b.filter((x) => x.state === 'pending' || x.state === 'approved' || (x.state === 'executed' && !x.sent));
export const unsent = (b: Before[]) => notOut(b).map((x) => x.id);
/** When the last of them went out: an approval held behind them has its 30 minutes from then. */
export const lastOut = (b: Before[]) => b.reduce((m, x) => (x.sent && x.executedAt && x.executedAt > m ? x.executedAt : m), '');
/** One of them will not go out as it stood: what this card says may no longer hold. */
export const premiseChanged = (b: Before[]) => b.some((x) => GONE.includes(x.state) || (x.edited && (x.state === 'approved' || x.state === 'executed')));

/** What a session gave as `after`: action ids of its own task. `bad` says, for the session, what is wrong with the others. */
export function clean(task: string | null, ids: string[]): { ids: string[]; bad: string[] } {
  const ok: string[] = [], bad: string[] = [];
  for (const raw of [...new Set(ids.map((s) => s.trim()).filter(Boolean))]) {
    const r = /^A-\d+$/.test(raw) ? one(raw) : undefined;
    if (!r) bad.push(`${raw} is not an action id (they look like A-12, as the gate gave them when it held the call)`);
    else if (!task || r.task !== task) bad.push(`${raw} is not an action of this task`);
    else ok.push(raw);
  }
  return { ids: ok, bad };
}

/** With nothing said by the session: a message or a ticket write goes after the task's reviews that wait, when there are two or more. */
export function implied(task: string | null, cls: string, belowN?: number): string[] {
  if (!task || !FOLLOWS.test(cls)) return [];
  const ids = (db.prepare(`SELECT id FROM actions WHERE task = ? AND state = 'pending' AND class IN (${sqlList(VERDICTS)}) AND n < ? ORDER BY n`).all(task, belowN ?? Number.MAX_SAFE_INTEGER) as { id: string }[]).map((r) => r.id);
  return ids.length >= 2 ? ids : [];
}

/** The waiting cards of the same task that go after this one. */
export function waitingAfter(id: string): { id: string; summary: string }[] {
  const a = one(id);
  if (!a?.task) return [];
  const rows = db.prepare("SELECT id, summary, needs FROM actions WHERE task = ? AND state = 'pending' AND needs IS NOT NULL AND needs != '[]' AND id != ?").all(a.task, id) as { id: string; summary: string; needs: string }[];
  return rows.filter((r) => before(r.needs, r.id).some((b) => b.id === id)).map((r) => ({ id: r.id, summary: r.summary }));
}

/** Cards that waited when this was added: they get the relation LazyWhale already showed for them (a review's message). Once per card. */
export function backfill(): number {
  const rows = db.prepare("SELECT id, n, task, class FROM actions WHERE state = 'pending' AND needs IS NULL").all() as { id: string; n: number; task: string | null; class: string }[];
  for (const r of rows) db.prepare('UPDATE actions SET needs = ? WHERE id = ?').run(JSON.stringify(implied(r.task, r.class, r.n)), r.id);
  return rows.length;
}
