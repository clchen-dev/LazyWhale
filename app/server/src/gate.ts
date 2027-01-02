import { RELEASE_LINE } from '@ws/shared';
import { clearStuck, dismiss, isStuck, markStuck, stuckIds } from './cardMarks.ts';
import { evaluate, grantOn, hintOf, note, ruleOfGrant, ruleOn, ruleTitle, type AutoAnswer } from './autoRules.ts';
import { match as planMatch, used as planUsed, RULE as PLAN_RULE } from './plans.ts';
import { queuedActions } from './core/slots.ts';
import { prodAccessReason } from './core/prodGuard.ts';
import { neverRuns } from './core/neverRun.ts';
import { getSettings } from './settings.ts';
import { checkoutPlaceReason, lineMismatch } from './core/checkoutPlace.ts';
import { reviewFormReason } from './adapters/github.ts';
import { harnessStampReason, stampOf } from './core/harnessStamp.ts';
import { tr } from './i18n.ts';
import { names } from './slackNames.ts';
import { createHash } from 'node:crypto';
import { freshOf } from './freshness.ts';
import { digestOf } from './reviewDigest.ts';
import { cardTicket, keyOfAction } from './cardTicket.ts';
import { recheckOf, targetUrl } from './recheck.ts';
import { actionWhat, commandOf, isPrClose } from './core/actionWhat.ts';
import { samePatchOf } from './prFollow.ts';
import { restorable } from './cards.ts';
import { log } from './inbox.ts';
import { touched } from './follow.ts';
import { gitDir, secretsInCall } from './secrets.ts';
import { homedir } from 'node:os';
import { backfill as backfillOrder, before, idsOf, implied, lastOut, notOut, premiseChanged, undecided, unsent, waitingAfter } from './order.ts';
import type { ActionChoice, ActionItem, ActionState, Level, QueueItem } from '@ws/shared';
import { config, ME } from './config.ts';
import { db, kv, now } from './db.ts';
import { isRateLimit, pause as pauseGithub, pausedUntil as githubPausedUntil } from './core/ghLimit.ts';
import { changed } from './bus.ts';
import { kindOf, label as labelKind } from './catalogLive.ts';
import { PREFIX, addedCall, judgeLocal, passAdded, siteOnCard, sorted, type AddedCall } from './core/addedTools.ts';
import { PR_CLASSES, REVIEW_CLASSES, ceilingOf, classOf, isUnseen, neutral, refusal } from './core/actions.ts';
import { classifyCall, clip, looksLikeWrite, str, toCall, type Classified } from './core/classify.ts';
import { isLimited, outsideRefusal } from './core/outside.ts';
import { noteShadow } from './core/gateShadow.ts';
import { classifyLegacy } from './gateLegacy.ts';
import { simpleCommands } from './core/shellParts.ts';
import { implicitWrite, pushFacts } from './core/explicit.ts';
import { writesWhatItSends } from './core/sentFiles.ts';
import { guardWhale, notePages, secondLook, shellWrite, writesToWhale as whaleWrite } from './core/gateHarden.ts';
import { registerBuiltInActionAdapters } from './adapters/index.ts';
import { logger } from './core/log.ts';

const gateLog = logger('gate');

registerBuiltInActionAdapters();

/*
 * The action gate. Every tool call of a LazyWhale session passes the PreToolUse hook; outward writes (a chat message, a
 * ticket comment, a review, a push, a land job…) are held here as actions until the user decides. What a call is comes
 * from the action adapters (core/classify.ts, app/server/src/adapters/), as a neutral class (core/actions.ts) plus the
 * adapter that would carry it out; the decision is made here, on the class. The session cannot route
 * around it: the hook runs before every tool, in every permission mode. A held call is refused with the action id;
 * once approved, LazyWhale tells the session to make the call again, and the hook lets that one call through.
 *
 * What goes out with no card is decided by the auto rules (autoRules.ts): a table of
 * rules, each with its own switch, checked by code on the call. Nothing is earned by a count of approvals. A rule
 * that is off still answers, and its answer is kept on the card to compare with what you decide.
 */

export type { Classified } from './core/classify.ts';

/** `account`: the added account a connector write names; the same write by another account is another action. */
export const fingerprint = (task: string | null, actionClass: string, target: string | null, account: string | null = null) =>
  createHash('sha1').update(`${task}|${actionClass}|${target ?? ''}${account ? `|as ${account.toLowerCase()}` : ''}`).digest('hex').slice(0, 16);

// ---------- rows ----------

interface Row {
  origin?: string | null; kind?: string | null; background?: string | null; does?: string | null;
  id: string; n: number; task: string | null; session: string | null; tool: string; class: string; adapter: string | null; target: string | null;
  summary: string; payload: string; call_payload: string | null; declared: string | null; call_input: string | null; command: string | null; brief: string | null; choice: string | null; chosen: string | null; fingerprint: string; confidence: number | null; claims: string | null; why: string | null;
  ceiling: Level; reason: string; auto_rule: string | null; auto_would: number | null; auto_why: string | null; state: ActionState; edited_payload: string | null;
  reject_reason: string | null; result: string | null; created_at: string; decided_at: string | null; executed_at: string | null;
  pr: string | null; head: string | null; patch: string | null; follows: string | null; prior: string | null; news: string | null;
  system: string | null; account: string | null;
  needs: string | null; asks?: string | null; replaced_by: string | null;
}
/**
 * Whether what the session declared is another text than what the call sends. A session mostly declares the command
 * (`gh pr comment 12 --body-file x.md`), with or without the text after it, and the card shows the file's text: that
 * is the same thing said twice, not a difference. So the command is taken off, and what is left counts only when it
 * is a text of its own (at least half as long as what goes out) of which under 70% of the words are in what goes out.
 */
export function differs(declared: string | null, payload: string, command: string | null): boolean {
  if (!declared) return false;
  let d = declared.trim();
  const first = d.split('\n')[0]!.trim();
  if (command && (command.trim().startsWith(first) || first.startsWith(command.trim().slice(0, 40))) || /^(gh|git|curl|acli|jira)\s/.test(first)) d = d.slice(d.indexOf('\n') < 0 ? d.length : d.indexOf('\n')).trim();
  const words = (s: string) => s.toLowerCase().match(/[a-z0-9_]{3,}|[\u4e00-\u9fff]/g) ?? [];
  const dw = words(d), pw = new Set(words(payload));
  if (dw.length < 8 || d.length < payload.length / 2) return false;
  return dw.filter((w) => pw.has(w)).length / dw.length < 0.7;
}

/** A brief as shown: Slack ids named. */
const showBrief = (b: string | null) => {
  if (!b) return null;
  const x = JSON.parse(b) as import('@ws/shared').ActionBrief;
  return { ...x, ...(x.hint ? { hint: names(x.hint) } : {}), ...(x.summary ? { summary: names(x.summary) } : {}), ...(x.points ? { points: x.points.map((p) => names(p)) } : {}), ...(x.risk ? { risk: names(x.risk) } : {}), reason: names(x.reason), related: x.related ? names(x.related) : x.related };
};

/**
 * What this task already sent to the same place (the same thread, ticket or PR), the last time: a card for a reminder
 * shows it, so it reads as a follow-up to that and not as the same message again.
 */
function earlierOf(r: Row): ActionItem['earlier'] {
  const e = db.prepare("SELECT id, executed_at, payload, edited_payload, result FROM actions WHERE fingerprint = ? AND n < ? AND state = 'executed' ORDER BY n DESC LIMIT 1").get(r.fingerprint, r.n) as
    { id: string; executed_at: string | null; payload: string; edited_payload: string | null; result: string | null } | undefined;
  if (!e) return null;
  // The connector's answer is JSON inside JSON: the link's slashes come escaped once or twice.
  const link = /https:\/\/[^"\s]*slack\.com\/archives\/[^"\s]+/.exec((e.result ?? '').replace(/\\/g, ''))?.[0] ?? null;
  return { id: e.id, at: e.executed_at, text: names(e.edited_payload ?? e.payload).slice(0, 400), url: link };
}

/** The card's first line, "verb · object" (core/actionWhat.ts), with Slack ids as names. */
const whatOf = (r: Row) => actionWhat({
  class: classOf(r.class), tool: r.tool, target: r.target, command: r.command, payload: r.payload, pr: r.pr,
  targetUrl: targetUrl({ class: r.class, adapter: r.adapter, target: r.target, command: r.command, task: r.task }), names: (x) => names(x),
});

/** The ticket line of the card: left out when no single ticket is certain. */
const ticketOf = (r: Row): Pick<ActionItem, 'ticket'> => {
  const d = r.task && PR_CLASSES.includes(classOf(r.class)) ? digestOf(r.task) : null;
  const t = cardTicket(keyOfAction(r, d?.actionIds.includes(r.id) ? d.ticket : null), r.state === 'pending');
  return t ? { ticket: t } : {};
};

/** A Slack message with the ids in it as names (what its readers see); nothing when it reads the same. */
const shownAs = (r: Row): { payloadShown?: string } => {
  if (r.adapter !== 'slack') return {};
  const text = r.edited_payload ?? r.payload;
  const named = names(text);
  return named !== text ? { payloadShown: named } : {};
};

const toItem = (r: Row): ActionItem => ({
  id: r.id, taskId: r.task, sessionId: r.session, tool: r.tool, actionClass: r.class, adapter: r.adapter, target: r.target, targetLabel: names(r.target), summary: names(r.summary),
  payload: r.payload, declared: differs(r.declared, r.payload, r.command) ? r.declared : null, ...(r.background ? { background: names(r.background) } : {}), ...(r.does ? { does: names(r.does) } : {}), command: r.command, brief: showBrief(r.brief), choice: r.choice ? JSON.parse(r.choice) : null, chosen: r.chosen, fresh: r.state === 'pending' ? freshOf(`action:${r.id}`) : undefined, confidence: r.confidence, claims: r.claims ? JSON.parse(r.claims) : [], why: r.why, ceiling: r.ceiling,
  reason: r.reason, ...(r.state === 'pending' ? { auto: hintOf(r) } : {}), state: r.state, editedPayload: r.edited_payload, ...shownAs(r),
  rejectReason: r.reject_reason, result: r.result, createdAt: r.created_at, decidedAt: r.decided_at, executedAt: r.executed_at,
  targetUrl: targetUrl({ class: r.class, adapter: r.adapter, target: r.target, command: r.command, task: r.task }),
  what: whatOf(r), ...((k) => (k ? { kind: k } : {}))(kindOf(r.kind ?? null)), ...((m) => (m ? { lineMismatch: m } : {}))(r.class.startsWith('code.push') ? lineMismatch(commandOf(r), r.target) : null), ...ticketOf(r), ...(r.origin === 'follow' ? { followUp: true } : {}), earlier: r.state === 'pending' ? earlierOf(r) : null,
  ...((w) => (w ? { site: w.site } : {}))(r.state === 'pending' && r.task ? siteOnCard(r.tool, r.payload) : null),
  rechecking: r.state === 'pending' && !!r.task && !!recheckOf(r.task)?.ids.includes(r.id),
  digest: r.task && PR_CLASSES.includes(classOf(r.class)) && !isPrClose(r) ? (() => { const d = digestOf(r.task); return d?.actionIds.includes(r.id) ? d : null; })() : null,
  prior: r.prior ? JSON.parse(r.prior) : null, samePatchAs: samePatchOf(r), follows: r.follows,
  news: r.news ? JSON.parse(r.news) : null, restorable: restorable(r), stuck: r.state === 'expired' && isStuck(`action:${r.id}`),
  ...orderOf(r), ...answersOf(r), ...(r.account ? { account: r.account } : {}),
});
/**
 * The questions a waiting card rests on. Named by the session
 * (`needs_answer`), and also found by LazyWhale: an open question of the same task whose id the brief names ("question
 * ask-ae30b33e still has to settle which lines get ports"). On M-247 a Jira edit could be approved while the question
 * that decided its content stood open beside it, and only a line of prose said so.
 */
function answersOf(r: Row): Pick<ActionItem, 'needsAnswer'> {
  if (r.state !== 'pending' || !r.task) return {};
  const ids = new Set<string>(idsOf(r.asks));
  for (const m of `${r.brief ?? ''}`.matchAll(/\bask-[0-9a-f]{8}\b/g)) ids.add(m[0]);
  if (!ids.size) return {};
  const rows = db.prepare(`SELECT id, question, status FROM asks WHERE task = ? AND id IN (${[...ids].map(() => '?').join(',')})`).all(r.task, ...ids) as { id: string; question: string; status: string }[];
  return rows.length ? { needsAnswer: rows.map((x) => ({ id: x.id, question: names(x.question), open: x.status === 'open' })) } : {};
}
/** The waiting cards of a task that rest on this question, for the note the session gets with its answer. */
export function restingOn(task: string, askId: string): { id: string; summary: string }[] {
  return (db.prepare("SELECT * FROM actions WHERE task = ? AND state = 'pending'").all(task) as Row[])
    .filter((r) => answersOf(r).needsAnswer?.some((x) => x.id === askId)).map((r) => ({ id: r.id, summary: r.summary }));
}
/** The cards a waiting card goes out after (order.ts): which still hold it, and whether one of them changed under it. */
function orderOf(r: Row): Pick<ActionItem, 'after' | 'blockedBy' | 'premiseChanged' | 'waitsFor'> {
  if (r.state !== 'pending' && r.state !== 'approved') return {};
  const b = before(r.needs, r.id);
  if (!b.length) return {};
  const after = b.map((x) => ({ id: x.id, state: x.state, ...(x.failed ? { failed: true } : {}) }));
  // Approved: what it still waits for before its call is let through.
  return r.state === 'approved' ? { after, waitsFor: unsent(b) } : { after, blockedBy: undecided(b), premiseChanged: premiseChanged(b) };
}
/** The cards that went after `id` and still wait, as a sentence for the session when `id` did not go out as it stood. */
const afterNote = (id: string, what: string) => {
  const w = waitingAfter(id);
  return w.length ? ` ${w.map((x) => `${x.id} (${x.summary})`).join(', ')} ${w.length === 1 ? 'was' : 'were'} to go out after it and still ${w.length === 1 ? 'waits' : 'wait'} for ${ME}: ${what}` : '';
};
try { backfillOrder(); } catch { /* a database from before the column: the next start does it */ }

export const getAction = (id: string) => { const r = db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as Row | undefined; return r ? toItem(r) : null; };
export const actionsFor = (task: string) => (db.prepare('SELECT * FROM actions WHERE task = ? ORDER BY n DESC').all(task) as Row[]).map(toItem);
/**
 * The short form for the snapshot (ActionItem.lean): what the LazyWhale page's lists show of an action already decided. Its
 * text, brief and claims stay on the server until a card or a task page asks for the action.
 */
// (No `what` here: the snapshot is near its size budget, and these rows are history that the page lists by class.)
const leanItem = (r: Row): ActionItem => ({
  id: r.id, taskId: r.task, sessionId: r.session, tool: r.tool, actionClass: r.class, adapter: r.adapter, target: r.target, targetLabel: names(r.target), summary: names(r.summary),
  payload: '', command: null, brief: null, choice: null, chosen: r.chosen, confidence: r.confidence, claims: [], why: null, ceiling: r.ceiling,
  reason: '', state: r.state, editedPayload: null, rejectReason: null, result: null,
  createdAt: r.created_at, decidedAt: r.decided_at, executedAt: r.executed_at, follows: r.follows, restorable: false, lean: true, ...(r.state === 'approved' ? orderOf(r) : {}),
  targetUrl: targetUrl({ class: r.class, adapter: r.adapter, target: r.target, command: r.command, task: r.task }),
  stuck: r.state === 'expired' && isStuck(`action:${r.id}`),
});
/**
 * What the LazyWhale page shows of actions: the pending ones and the cards LazyWhale took down (whole), and what ran without your
 * decision in the last days ("What I already did for you", short form). Everything else is on its task's page.
 */
/** How many of the last day's settled actions the 最近完成 view lists (the snapshot has a size budget). */
const DONE_SHOWN = 30;
export const recentActions = () => {
  expireApproved();
  // Also, in the short form: what you approved and is being carried out, and the latest of what was decided in the
  // last day (the 处理中 and 最近完成 views of the waiting list).
  // What ran without your decision is a record, not something that waits: the newest ones only, like 最近完成.
  let auto = 0;
  const listed = (db.prepare("SELECT * FROM actions WHERE state = 'pending' OR (created_at > ? AND (decided_at IS NULL OR news IS NOT NULL)) ORDER BY n DESC LIMIT 200").all(new Date(Date.now() - 3 * 864e5).toISOString()) as Row[])
    .flatMap((r) => (r.state === 'pending' || restorable(r) ? [toItem(r)] : r.state === 'executed' && !r.decided_at && auto++ < DONE_SHOWN ? [leanItem(r)] : []));
  const have = new Set(listed.map((a) => a.id));
  const more = [
    ...(db.prepare("SELECT * FROM actions WHERE state = 'approved' ORDER BY n DESC LIMIT 50").all() as Row[]),
    ...(db.prepare("SELECT * FROM actions WHERE decided_at > ? AND state NOT IN ('pending','approved') ORDER BY decided_at DESC LIMIT ?").all(new Date(Date.now() - 864e5).toISOString(), DONE_SHOWN) as Row[]),
  ].filter((r) => !have.has(r.id)).map(leanItem);
  // An approval that was not run stays on the list until you retry it or give up, however old and however many
  // decisions came after it (it used to drop out with the last day's 30).
  const shown = new Set([...have, ...more.map((a) => a.id)]);
  const stuck = stuckIds().map((q) => q.replace(/^action:/, '')).filter((id) => !shown.has(id))
    .map((id) => db.prepare("SELECT * FROM actions WHERE id = ? AND state = 'expired'").get(id) as Row | undefined).filter((r): r is Row => !!r).map(leanItem);
  return [...listed, ...more, ...stuck];
};

/**
 * An approval is good for one call within 30 minutes. One that was not used is expired, and marked so it goes back to
 * your waiting list with a retry (cardMarks 'stuck') instead of ending where nobody looks.
 */
export function expireApproved() {
  const late = db.prepare("SELECT id FROM actions WHERE state = 'approved' AND decided_at < ?").all(new Date(Date.now() - 30 * 60_000).toISOString()) as { id: string }[];
  // An approval whose "make the call now" still waits for a free session slot has not reached the session: its
  // 30 minutes start when the message is typed in (delivered, below).
  const waiting = late.length ? queuedActions() : new Set<string>();
  // Kept through a GitHub rate limit: its time starts again when LazyWhale says the call can be made (resumeGithubWrites).
  const kept = new Set(late.length ? keptForGithub() : []);
  for (const { id } of late) {
    if (waiting.has(id) || kept.has(id)) continue;
    // Held behind cards that are not out yet (order.ts): it stays approved, and its 30 minutes start when the last
    // of them went out.
    const row = db.prepare("SELECT id, needs FROM actions WHERE id = ? AND needs IS NOT NULL AND needs != '[]'").get(id) as { id: string; needs: string } | undefined;
    if (row) {
      const b = before(row.needs, row.id);
      if (notOut(b).length || lastOut(b) > new Date(Date.now() - 30 * 60_000).toISOString()) continue;
    }
    db.prepare("UPDATE actions SET state = 'expired' WHERE id = ? AND state = 'approved'").run(id);
    markStuck(`action:${id}`);
  }
}

/** The message that tells the session an action is approved was typed in: the approval's 30 minutes start now. */
export function delivered(id: string) {
  const r = db.prepare("UPDATE actions SET decided_at = ? WHERE id = ? AND state = 'approved'").run(now(), id);
  if (r.changes) changed('actions');
}

// ---------- proposals (propose_action) ----------

export function addProposal(p: { session: string | null; task: string | null; actionClass?: string; target?: string; content: string; confidence?: number; claims?: { claim: string; source: string }[]; why?: string; background?: string; does?: string; choice?: ActionChoice | null; after?: string[]; asks?: string[] }) {
  const r = db.prepare('INSERT INTO proposals (session, task, class, target, content, confidence, claims, why, choice, needs, created_at, background, does, asks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(p.session, p.task, p.actionClass ? neutral(p.actionClass)?.cls ?? p.actionClass : null, p.target ?? null, p.content, p.confidence ?? null, JSON.stringify(p.claims ?? []), p.why ?? null, p.choice ? JSON.stringify(p.choice) : null, p.after?.length ? JSON.stringify(p.after) : null, now(), p.background?.trim() || null, p.does?.trim() || null, p.asks?.length ? JSON.stringify(p.asks) : null);
  return Number(r.lastInsertRowid);
}

/** The session's latest unused proposal in the last 30 minutes that fits this call (same class, or same target). */
/**
 * Whether a proposal's target and a call's target name the same thing. Targets come in different shapes
 * ("acme/web-platform#3018" from the session, "3018" from `gh pr review 3018`, "INC-1", a channel id), so
 * compare their identifying tokens: PR or issue numbers, ticket keys, channel ids. Both must have some, and one side's
 * tokens must all be in the other's (a channel matches a thread in it; #3018 never matches #3021).
 */
export function sameTarget(proposal: string, call: string): boolean {
  // Both name a repository ("owner/repo:branch"): another repository is another target, whatever the branch.
  const repo = (s: string) => /^\s*([\w.-]+\/[\w.-]+):/.exec(s)?.[1]?.toLowerCase();
  if (repo(proposal) && repo(call) && repo(proposal) !== repo(call)) return false;
  const ids = (s: string) => new Set((s.match(/[A-Z][A-Z0-9]+-\d+|[A-Z0-9]{9,}|\d+/g) ?? []).map((x) => x.toUpperCase()));
  const a = ids(proposal), b = ids(call);
  if (!a.size || !b.size) return proposal.trim() === call.trim();
  return [...b].every((x) => a.has(x)) || [...a].every((x) => b.has(x));
}

/**
 * The session's proposal for this call: an unused one from the last 30 minutes. With targets on both sides they must
 * name the same thing (a session that proposes three PR reviews and then posts them must get each its own). Without
 * a target on the proposal, only a proposal of the same class, and only when it is the only such one.
 */
function matchProposal(session: string | null, c: Classified) {
  if (!session) return null;
  const rows = db.prepare('SELECT * FROM proposals WHERE session = ? AND used = 0 AND created_at > ? ORDER BY id DESC').all(session, new Date(Date.now() - 30 * 60_000).toISOString()) as
    { id: number; class: string | null; target: string | null; content: string; confidence: number | null; claims: string; why: string | null; choice: string | null; needs: string | null; asks?: string | null; background: string | null; does: string | null }[];
  const classOk = (p: { class: string | null }) => !p.class || p.class === c.actionClass;
  const hits = c.target ? rows.filter((p) => p.target && classOk(p) && sameTarget(p.target, c.target!)) : [];
  // Two proposals for one line in two repositories ("admin-ui → REL.x", "e2e-tests → REL.x") both match by the line:
  // the one that names the call's repository wins.
  const short = /^([\w.-]+)\/([\w.-]+):/.exec(c.target ?? '')?.[2];
  const namesRepo = (t: string) => !!short && new RegExp(`(^|[^\\w.-])${short.replace(/[.]/g, '\\.')}($|[^\\w.-])`, 'i').test(t);
  let hit = hits.find((p) => namesRepo(p.target!)) ?? hits[0];
  if (!hit) {
    const loose = rows.filter((p) => !p.target && classOk(p));
    if (loose.length === 1) hit = loose[0];
  }
  if (hit) db.prepare('UPDATE proposals SET used = 1 WHERE id = ?').run(hit.id);
  return hit ?? null;
}

// ---------- the hook ----------

export interface HookResult { decision: 'allow' | 'deny'; reason?: string; actionId?: string; /** You approved this very call on its card. */ approved?: boolean }

const globRe = (p: string) => new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');

/** A word with no shell meaning: letters, digits and . _ / ~ @ + - (and : in a refspec). */
const PLAIN = /^[\w./~@+-]+$/;
const PLAIN_SPEC = /^[\w./~@+:-]+$/;
/**
 * A push the user's own-branch rule lets through without a card (config `gate.ownBranches`). The whole command must be one
 * plain push, optionally after `cd <dir> &&`: one remote and one `<src>:<dst>` (or `<branch>`) refspec, no flag but
 * -u / --set-upstream / -q / --quiet, no force (`+`), no delete (`:dst`), and a destination branch that matches a pattern.
 * Every word must be plain (no `;`, `$`, quotes, braces or other shell syntax that could carry a second command), and
 * the remote must be one of `gate.ownRemotes` (default origin), not a URL. Release lines (REL.…), master, main and a
 * bare HEAD never pass. Returns the branch, or null (the push waits as usual).
 */
export function ownBranchPush(cmd: string, patterns: string[] = config.gate.ownBranches, remotes: string[] = config.gate.ownRemotes): string | null {
  if (!patterns.length || /\n/.test(cmd.trim())) return null;
  const m = /^\s*(?:cd\s+(\S+)\s+&&\s+)?git\s+push((?:\s+\S+)*)\s*$/.exec(cmd);
  if (!m) return null;
  if (m[1] !== undefined && !PLAIN.test(m[1])) return null;
  const words = m[2]!.trim().split(/\s+/).filter(Boolean);
  if (words.some((w) => !PLAIN_SPEC.test(w))) return null;
  if (words.some((w) => w.startsWith('-') && !['-u', '--set-upstream', '-q', '--quiet'].includes(w))) return null;
  const args = words.filter((w) => !w.startsWith('-'));
  if (args.length !== 2 || !remotes.includes(args[0]!)) return null;
  const spec = args[1]!;
  if (/^[+:]/.test(spec) || (spec.match(/:/g)?.length ?? 0) > 1) return null;
  const dst = (spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec).replace(/^refs\/heads\//, '');
  if (!dst || RELEASE_LINE.test(dst) || /^(master|main|HEAD)$/.test(dst)) return null;
  return patterns.some((p) => globRe(p).test(dst)) ? dst : null;
}

/**
 * PreToolUse for a LazyWhale session. Returns allow, or deny with the reason Claude Code shows the session.
 * `task` may be null for a session that isn't a task's (it is still gated).
 */
/**
 * A shell command that writes to LazyWhale's own HTTP API (deciding a card, answering a question): never from a session.
 * In any spelling of the address (a port in a variable, 127.1, a proxy name), with any client (core/gateHarden.ts).
 */
export const writesToWhale = (cmd: string, port = config.port): boolean => whaleWrite(cmd, port);

/** The tools of Claude Code's artifacts connector that publish or update a page's content (not delete, not its database). */
const ARTIFACT_PUBLISH = /^(publish_files|publish_version|edit_version|create_from_type|upload_asset|copy_asset|copy_file)$/;
/**
 * A Claude artifact page published or updated, which runs without a card (config `gate.artifacts`, "auto" by default):
 * the page's name for the log, or null when the call is not one, the setting is "card", or the page is open to anyone
 * with the link (shared_live "public": what goes there leaves the company, so it waits for you).
 */
export function artifactPublish(tool: string, input: Record<string, unknown>, mode: 'auto' | 'card' = ruleOn('page.publish') ? 'auto' : 'card'): string | null {
  if (mode !== 'auto') return null;
  const call = toCall(tool, input);
  if (call.kind !== 'connector' || !/^claude[-_]artifacts$/i.test(call.server) || !ARTIFACT_PUBLISH.test(call.name)) return null;
  if (str(input.shared_live) === 'public') return null;
  return str(input.artifact_title ?? input.title ?? input.slug) || tr('gate.aNewPage');
}

/** What an allowed call still sends out, for the secret check: a connector tool that sounds like a write, or a curl/wget that posts. */
function allowedOutward(tool: string, input: Record<string, unknown>): string | null {
  if (tool.startsWith(PREFIX)) return str(input);
  const call = toCall(tool, input);
  if (call.kind === 'connector') return call.server !== 'lazywhale' && looksLikeWrite(call.name, call.server) ? str(input) : null;
  if (call.kind === 'shell' && /\b(curl|wget)\b/.test(call.command) && /(-X|--request)\s*(POST|PUT|PATCH|DELETE)|\s(-d|--data[\w-]*|-F|--form|--json|--post-data)\b/i.test(call.command)) return call.command;
  return null;
}

/** A task's own folder, when it has one under the task root (a resident or a blank task elsewhere has none). */
function taskFolder(task: string): string | null {
  const dir = (db.prepare('SELECT workdir FROM tasks WHERE id = ?').get(task) as { workdir: string | null } | undefined)?.workdir;
  return dir && dir.startsWith(config.workspace.taskRoot + '/') ? dir : null;
}

/**
 * A rule a plugin adds to the gate: why this call must not run (a `gh pr create` from a wrongly named branch, a
 * command that reaches production), or null. A rule can only refuse; it never lets a call through that the gate
 * would hold. Rules run before the call is classified; one that throws refuses nothing (it is logged).
 */
export type GateRule = (call: { tool: string; input: Record<string, unknown>; cwd?: string; task: string | null; shell: string }) => string | null | Promise<string | null>;
const rules = new Map<string, GateRule>([
  // Always there: no session connects to production (core/prodGuard.ts).
  ['prod', ({ shell }) => (shell ? prodAccessReason(shell) : null)],
  // The commands the user never lets a session run (core/neverRun.ts).
  ['never-run', ({ shell }) => { const c = shell && neverRuns(shell, getSettings().neverRun); return c ? tr('gate.neverRun', { command: c, yourName: ME }) : null; }],
  // A task's session checks code out only inside the task's own folder (core/checkoutPlace.ts).
  ['checkout-place', ({ shell, cwd, task }) => (shell && task ? checkoutPlaceReason(shell, cwd, taskFolder(task)) : null)],
  // A PR review goes out as `gh pr review`, never through the API (adapters/github.ts reviewFormReason).
  ['review-form', ({ shell }) => (shell ? reviewFormReason(shell) : null)],
  // A review that the land check would not count (no good harness stamp); off unless gate.requireHarnessStamp.
  ['harness-stamp', (c) => harnessStampReason(c)],
]);

/** The simple commands of a shell call that are outward writes on their own (held or refused), by the classifier in use. */
export function outwardParts(tool: string, input: Record<string, unknown>, cwd?: string): string[] {
  const parts = simpleCommands(str(input.command));
  if (parts.length < 2) return [];
  const classify = config.gate.classifier === 'adapters' ? classifyCall : classifyLegacy;
  // A part the classifier cannot read counts as a write (fail closed).
  return parts.filter((p) => {
    // A plain push to your own branch needs no card (ownBranchPush): `git push origin mine && gh pr create …` is one write.
    if (ownBranchPush(p)) return false;
    // What `echo` prints and a commit's message are text: a write named there ("git commit -m 'fix the git push step'") is not one.
    const text = /^\s*(echo|printf)\b|^\s*git\b[^\n]*\bcommit\b/.test(p) ? p.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""') : p;
    // The second look (core/gateHarden.ts) counts too: a write the classifier misses is still a write.
    try { return classify(tool, { ...input, command: text }, cwd).decision !== 'allow' || shellWrite(text) !== null; } catch { return true; }
  });
}

/** The classifier's answer after the second look: what it let through that is a write, and what no card may offer. */
function lookedAgain(c: Classified, self: Classified | null, tool: string, input: Record<string, unknown>, cwd?: string): Classified {
  if (c.decision === 'allow') return (self?.decision === 'gate' ? self : null) ?? secondLook(tool, input, cwd) ?? c;
  if (c.decision !== 'gate') return c;
  const again = secondLook(tool, input, cwd);
  return again?.decision === 'refuse' ? again : c;
}

const sendsWhatItWrites = (file: string) => `LazyWhale rule: a command may not write the file it sends. ${file.split('/').pop()} is written by the same command, so the card would show ${ME} the text from before. Write the file first, as its own call, then send it with a second one.`;

/** Why a call is no plain read or local step: what the classifier, LazyWhale's own guard or the second look makes of it. Null when it sends nothing. */
export function sendsOut(tool: string, input: Record<string, unknown>, cwd?: string): string | null {
  const self = guardWhale(tool, input, cwd);
  if (self) return self.actionClass || 'whale';
  const c = lookedAgain((config.gate.classifier === 'adapters' ? classifyCall : classifyLegacy)(tool, input, cwd), null, tool, input, cwd);
  if (c.decision !== 'allow') return c.actionClass || 'other';
  return allowedOutward(tool, input) === null ? null : 'allowed';
}

/** Whether a command would wait on a card: it sends something out, or may. Makes no card. What cannot be read counts. */
export function goesOut(command: string, cwd?: string): boolean {
  try {
    const c = (config.gate.classifier === 'adapters' ? classifyCall : classifyLegacy)('Bash', { command }, cwd);
    return c.decision === 'gate' || (c.decision === 'allow' && secondLook('Bash', { command }, cwd) !== null);
  } catch { return true; }
}

/**
 * A grant: a plugin's own, narrow permission for a call to go out with no card. It is asked only for a call that would otherwise wait,
 * and never for one that goes out after other cards. `run`: it goes, and this is the reason kept on the action.
 * `hold`: it would have been in the grant's reach and one check failed; the card says which. Null: not its matter.
 * A grant lets nothing through until a plugin adds its row to the Auto rules page (autoRules.ts addRuleRow) and it is on.
 */
export type GateGrant = (call: { task: string | null; tool: string; input: Record<string, unknown>; actionClass: string; adapter: string | null; target: string | null; payload: string }) => { run: string } | { hold: string } | null;
const grants = new Map<string, GateGrant>();
export function addGrant(name: string, grant: GateGrant): () => void {
  grants.set(name, grant);
  return () => { if (grants.get(name) === grant) grants.delete(name); };
}

/**
 * Asks the grants about one call: the first that lets it run and whose auto rule is switched on (autoRules.ts), else
 * one that would have let it run had its rule been on (`off`), else the last reason one of them held it for.
 */
function askGrants(task: string | null, tool: string, input: Record<string, unknown>, c: Classified): { run?: string; hold?: string; off?: boolean; name: string } | null {
  let out: { hold: string; name: string } | null = null;
  let off: { run: string; off: true; name: string } | null = null;
  for (const [name, grant] of grants) {
    let r: ReturnType<GateGrant> = null;
    try { r = grant({ task, tool, input, actionClass: c.actionClass, adapter: c.adapter, target: c.target ?? null, payload: c.payload }); } catch (e) { gateLog.warn(`grant ${name} failed`, e); }
    if (r && 'run' in r) { if (grantOn(name)) return { run: r.run, name }; off ??= { run: r.run, off: true, name }; }
    if (r && 'hold' in r) out = { hold: r.hold, name };
  }
  return off ?? out;
}
/** What a grant's answer means for the card: the rule it belongs to, and whether that rule would have let the call run. */
const grantAnswer = (g: { run?: string; hold?: string; off?: boolean; name: string }): AutoAnswer | null => {
  const rule = ruleOfGrant(g.name);
  if (!rule) return null;
  return g.off ? { rule, would: true, why: tr('gate.theAutoRuleIs', { rule: ruleTitle(rule) }) } : { rule, would: false, why: tr('gate.stillYoursOther', { hold: g.hold, hasHold: g.hold != null }) };
};

export function addRule(name: string, rule: GateRule): () => void {
  rules.set(name, rule);
  return () => { if (rules.get(name) === rule) rules.delete(name); };
}

/**
 * What the hook would make of a call, with nothing recorded and nothing let through: the checks a call passes before
 * it could become a card (plugin rules, LazyWhale's own things, the classifier and its second look, the secret check, one
 * write per command, a target the command names itself), and then the call as the card would show it. For the items
 * of a plan (plans.ts): an item is read here when the plan is handed in, and by the hook again when its call is made.
 */
export async function inspectCall(sessionId: string | null, task: string | null, tool: string, input: Record<string, unknown>, cwd?: string): Promise<{ ok: true; c: Classified } | { ok: false; why: string }> {
  if (tool.startsWith(PREFIX)) return { ok: false, why: 'it is a tool the user added: each call has its own card, or runs without one when they released that tool. Leave it out of the plan and just make the call' };
  const shell = tool === 'Bash' ? str(input.command) : '';
  for (const [name, rule] of rules) {
    let reason: string | null = null;
    try { reason = await rule({ tool, input, cwd, task, shell }); } catch (e) { gateLog.warn(`rule ${name} failed`, e); }
    if (reason) return { ok: false, why: reason };
  }
  const self = guardWhale(tool, input, cwd, sessionId ?? undefined);
  if (self?.decision === 'refuse') return { ok: false, why: self.reason ?? self.summary };
  let c: Classified;
  try { c = config.gate.classifier === 'adapters' ? classifyCall(tool, input, cwd) : classifyLegacy(tool, input, cwd); } catch (e) { return { ok: false, why: `it could not be read (${(e as Error).message})` }; }
  c = lookedAgain(c, self, tool, input, cwd);
  if (c.decision === 'refuse') return { ok: false, why: c.reason ?? 'refused by a hard rule' };
  if (c.decision === 'allow') return { ok: false, why: 'it is not an outward write, so it needs no approval: leave it out of the plan and just run it' };
  const scan = await secretsInCall(tool, input, cwd, c.payload);
  if (scan.findings.length) return { ok: false, why: `it carries a secret (${scan.findings.slice(0, 3).map((f) => `${f.kind} in ${f.where}`).join('; ')}), which never goes out` };
  if (scan.unscanned.length) return { ok: false, why: `the secret check could not read ${scan.unscanned.join(', ')}` };
  if (shell) {
    const writes = outwardParts(tool, input, cwd);
    if (writes.length > 1) return { ok: false, why: `it holds ${writes.length} outward writes in one command; each write is its own item` };
    const fresh = writesWhatItSends(shell, cwd ?? homedir());
    if (fresh) return { ok: false, why: sendsWhatItWrites(fresh) };
    const implicit = await implicitWrite(shell, cwd).catch(() => null);
    if (implicit) return { ok: false, why: implicit };
    if ((c.actionClass === 'code.push' || c.actionClass === 'code.push.force') && c.command === undefined) {
      const facts = await pushFacts(shell, cwd).catch(() => null);
      if (!facts) return { ok: false, why: 'LazyWhale could not work out which repository and branch this push goes to' };
      c = { ...c, target: `${facts.slug}:${facts.dst}`, summary: `${c.actionClass === 'code.push.force' ? 'force push' : 'push'} ${facts.slug.split(' + ').map((x) => x.split('/').pop()!).join(' + ')} → ${facts.dst}`, payload: facts.text, command: c.payload };
    }
  }
  return { ok: true, c: { ...c, callInput: callInput(tool, input, c.payload) } };
}

/** `account`: the email of the added account a `connector` call names (core/accountConnector.ts); null: the primary. */
export async function onPreToolUse(sessionId: string, task: string | null, tool: string, input: Record<string, unknown>, cwd?: string, account: string | null = null): Promise<HookResult> {
  // A tool the user added (core/addedTools.ts): judged here whatever the classifier, by what they released and never by
  // its name. What is let through gets a pass for that one call, for the definition judged here.
  const added = addedCall(tool, task);
  if (added && 'refuse' in added) {
    record(sessionId, task, tool, { decision: 'refuse', actionClass: 'tool.call', adapter: null, target: null, summary: added.refuse, payload: '', ceiling: 'L0', reason: added.refuse }, 'refused', added.refuse);
    return { decision: 'deny', reason: added.refuse };
  }
  // A local tool LazyWhale set up (Chrome): its own rules look at the page as it is now (core/localPreset.ts).
  if (added?.local) {
    added.verdict = await judgeLocal(added, task, input);
    if (added.verdict.do === 'refuse') {
      const { reason, soft } = added.verdict;
      if (!soft) record(sessionId, task, tool, { decision: 'refuse', actionClass: 'tool.call', adapter: null, target: `${added.serverName} · ${added.tool}`, summary: reason, payload: '', ceiling: 'L0', reason }, 'refused', reason);
      return { decision: 'deny', reason };
    }
  }
  const r = await judgeCall(sessionId, task, tool, input, cwd, added, account);
  if (added && r.decision === 'allow') passAdded(sessionId, tool, input, added);
  return r;
}
const addedClass = (a: AddedCall, input: Record<string, unknown>): Classified => a.verdict && a.verdict.do !== 'refuse' ? {
  decision: a.verdict.do === 'ask' ? 'gate' : 'allow', actionClass: 'tool.call', adapter: null, ceiling: 'L0',
  ...(a.verdict.do === 'ask' ? { target: `${a.serverName} · ${a.verdict.site}`, summary: a.verdict.summary, payload: JSON.stringify(sorted(a.verdict.payload), null, 2) } : { target: a.serverName, summary: a.tool, payload: '' }),
} : ({
  decision: a.released ? 'allow' : 'gate', actionClass: 'tool.call', adapter: null, target: `${a.serverName} · ${a.tool}`,
  summary: tr('gate.useOf', { tool: a.tool, serverName: a.serverName }), payload: JSON.stringify(sorted(input), null, 2), ceiling: 'L0',
});
async function judgeCall(sessionId: string, task: string | null, tool: string, input: Record<string, unknown>, cwd: string | undefined, added: AddedCall | null, account: string | null): Promise<HookResult> {
  // A session never decides its own cards: a write to LazyWhale's own API (127.0.0.1:<port>) from a session is refused.
  const shell = tool === 'Bash' || tool === 'Monitor' ? str(input.command) : '';
  for (const [name, rule] of rules) {
    let reason: string | null = null;
    try { reason = await rule({ tool, input, cwd, task, shell }); } catch (e) { gateLog.warn(`rule ${name} failed`, e); }
    if (reason) {
      record(sessionId, task, tool, { decision: 'refuse', actionClass: 'other', adapter: null, target: null, summary: reason, payload: '', ceiling: 'L0', reason }, 'refused', reason);
      return { decision: 'deny', reason };
    }
  }
  // A session acting on LazyWhale itself (core/gateHarden.ts guardWhale): its page API in any spelling, a LazyWhale page in a
  // browser it drives, the gate's hook files, Claude Code's hooks turned off: refused. LazyWhale's own settings: held below.
  const self = guardWhale(tool, input, cwd, sessionId);
  if (self?.decision === 'refuse') {
    record(sessionId, task, tool, self, 'refused', self.reason ?? self.summary);
    return { decision: 'deny', reason: self.reason };
  }
  // Shadow mode (gate.classifier "legacy", until the switch): the classifier from before the adapters decides, the
  // adapters answer beside it, and the two are compared (core/gateShadow.ts, shown on /machine). An adapter that
  // throws answers "held as unknown.write" (fail closed), which the shadow counts as a difference.
  const legacy = classifyLegacy(tool, input, cwd);
  let fresh: Classified;
  try { fresh = classifyCall(tool, input, cwd); } catch (e) {
    fresh = { decision: 'gate', actionClass: 'unknown.write', adapter: null, target: null, summary: tr('gate.adapterError', { message: (e as Error).message }), payload: str(input), ceiling: 'L1' };
  }
  if (!added) noteShadow(tool, task, legacy, fresh);
  let c = added ? addedClass(added, input) : config.gate.classifier === 'adapters' ? fresh : legacy;
  // The second look, for either classifier: what it let through that is still an outward write (an unknown
  // connector's write, a curl to an outside host, a gh write, a push in another form, a nested claude run).
  // What the classifier would put on a card is looked at too: a merge in a spelling it does not know is refused.
  if (!added) c = lookedAgain(c, self, tool, input, cwd);
  // A message from outside started the task and the user has no part in it yet: it only reads (core/outside.ts).
  if (c.decision !== 'refuse' && isLimited(task)) {
    const reason = outsideRefusal(tool, input, c.decision, !!added);
    if (reason) {
      record(sessionId, task, tool, { decision: 'refuse', actionClass: 'other', adapter: c.adapter, target: c.target ?? null, summary: reason, payload: '', ceiling: 'L0', reason }, 'refused', reason);
      return { decision: 'deny', reason };
    }
  }
  // Hard rule, before anything else (even an approved card or a push to your own branch): no secret goes into a file
  // in a repo, a commit, a push, or anything sent out. The card names the kind and where, never the value. A commit or
  // push the check could not read (git failed or timed out) is not let through as clean: it waits as a card.
  let unread: string[] = [];
  if (c.decision !== 'refuse') {
    const scan = await secretsInCall(tool, input, cwd, c.decision === 'gate' ? c.payload : allowedOutward(tool, input), c.decision === 'gate');
    const leaks = scan.findings;
    unread = scan.unscanned;
    if (leaks.length) {
      const list = leaks.slice(0, 5).map((f) => `${f.kind} in ${f.where} (${f.sample})`).join('; ');
      const reason = tr('gate.lazywhaleSecurityRuleSecrets', { list, secretsDir: config.secretsDir });
      record(sessionId, task, tool, { decision: 'refuse', actionClass: 'secret', adapter: c.adapter, target: c.target ?? null, summary: reason, payload: '', ceiling: 'L0', reason }, 'refused', reason);
      return { decision: 'deny', reason };
    }
  }
  if (unread.length && c.decision === 'allow') {
    // The target is the repo the commit is made in, not the folder the call came from: the same commit made again from
    // another folder is the same card, so its approval is found (M-192: four cards for one approved commit).
    c = { decision: 'gate', actionClass: 'code.commit', adapter: 'git', target: cwd || /\bcd\s|\s-C\s/.test(shell) ? gitDir(shell, cwd ?? homedir()) : null, summary: tr('gate.commitTheSecretCheck', { unread: unread.join(tr('common.and')) }), payload: shell || str(input), ceiling: 'L1' };
  }
  // One outward write per command: the gate reads a command as one action, so a second write chained behind the first
  // would go out on the first one's approval (A-1493: two `gh pr review --approve` in one line, one card approved).
  if (shell && c.decision !== 'refuse') {
    const writes = outwardParts(tool, input, cwd);
    if (writes.length > 1) {
      const reason = `LazyWhale rule: one outward write per command. This command has ${writes.length} (${writes.map((w) => clip(w, 60)).join(' | ')}). Run each as its own call, so each gets its own card and ${ME}'s own approval; reads and local steps may stay chained with one of them.`;
      record(sessionId, task, tool, { decision: 'refuse', actionClass: 'code.batch', adapter: c.adapter, target: null, summary: reason, payload: '', ceiling: 'L0', reason }, 'refused', reason);
      return { decision: 'deny', reason };
    }
  }
  // The card and the secret check read a body file as it is now. A command that writes the file first would send another
  // text than the one you read.
  if (shell && c.decision === 'gate') {
    const file = writesWhatItSends(shell, cwd ?? homedir());
    if (file) {
      const reason = sendsWhatItWrites(file);
      record(sessionId, task, tool, { decision: 'refuse', actionClass: 'code.batch', adapter: c.adapter, target: null, summary: reason, payload: '', ceiling: 'L0', reason }, 'refused', reason);
      return { decision: 'deny', reason };
    }
  }
  if (c.decision === 'allow') return { decision: 'allow' };
  // Every place that shows the action says whose account it goes out from.
  if (account && c.decision === 'gate') c = { ...c, account, summary: tr('gate.asAccount', { account, summary: c.summary }) };
  if (c.decision === 'refuse') {
    record(sessionId, task, tool, c, 'refused', c.reason ?? 'Refused by a hard rule.');
    return { decision: 'deny', reason: c.reason };
  }
  // A held write that leaves its target to the folder it runs in (a bare `git push`, a gh write without -R or the PR
  // number) makes no card: the session is told what is missing and the command to run instead (core/explicit.ts).
  // A card approved before this rule (or with it off) still lets its call through: the rule is about new cards.
  const approvedAsIs = !!db.prepare("SELECT 1 FROM actions WHERE fingerprint = ? AND state = 'approved' LIMIT 1").get(fingerprint(task, c.actionClass, c.target, account));
  if (shell && !approvedAsIs) {
    let implicit: string | null = null;
    try { implicit = await implicitWrite(shell, cwd); } catch (e) { gateLog.warn('explicit rule failed', e); }
    if (implicit) {
      record(sessionId, task, tool, { decision: 'refuse', actionClass: 'code.implicit', adapter: c.adapter, target: null, summary: implicit, payload: '', ceiling: 'L0', reason: implicit }, 'refused', implicit);
      return { decision: 'deny', reason: implicit };
    }
  }
  // A push's card says what the command alone does not: the repository, and the commits that would go up. The
  // repository is part of the target, so the same branch name in two repositories is two actions; the commits are
  // part of what you approve, so a commit added after the approval makes a new card.
  if ((c.actionClass === 'code.push' || c.actionClass === 'code.push.force') && shell && c.command === undefined && !approvedAsIs) {
    const facts = await pushFacts(shell, cwd).catch(() => null);
    if (facts) {
      const repo = facts.slug.split(' + ').map((x) => x.split('/').pop()!).join(' + ');
      const n = facts.count === null ? '' : tr('gate.yesCommitOneOther', { count: facts.count, count2: facts.count > 30 });
      c = { ...c, target: `${facts.slug}:${facts.dst}`, summary: `${c.actionClass === 'code.push.force' ? 'force push' : 'push'} ${repo} → ${facts.dst}${n}`, payload: facts.text, command: c.payload };
    }
  }
  const fp = fingerprint(task, c.actionClass, c.target, account);
  // Your own branches (config gate.ownBranches): a plain push there runs without a card. It is logged as its own class, so
  // a card still waiting for the same push is closed by it.
  const own = c.actionClass === 'code.push' && tool === 'Bash' && !unread.length ? ownBranchPush(str(input.command)) : null;
  if (own) {
    const id = record(sessionId, task, tool, { ...c, actionClass: 'code.push.own' }, 'executed', tr('gate.pushToYourOwn', { own }));
    for (const w of db.prepare("SELECT id FROM actions WHERE fingerprint = ? AND state = 'pending'").all(fp) as { id: string }[]) {
      supersede(w.id, id, tr('gate.aPushToYour'));
    }
    return { decision: 'allow', actionId: id };
  }
  // A Claude artifact page (config gate.artifacts): published without a card, logged as its own class.
  const page = c.actionClass === 'unknown.write' && !unread.length ? artifactPublish(tool, input) : null;
  if (page) {
    const id = record(sessionId, task, tool, { ...c, actionClass: 'page.publish', target: page }, 'executed', tr('gate.publishTheArtifactPage', { page }));
    // Only this tool's cards: an unknown write has no target, so the fingerprint alone is every such card of the task.
    for (const w of db.prepare("SELECT id FROM actions WHERE fingerprint = ? AND state = 'pending' AND tool = ?").all(fp, tool) as { id: string }[]) {
      supersede(w.id, id, tr('gate.publishingAnArtifactPage'));
    }
    return { decision: 'allow', actionId: id };
  }
  // Approved and not yet used: this call goes through, once.
  // An approval is good for one call within 30 minutes (LazyWhale tells the session at once; a later call is a new action).
  expireApproved();
  // An added tool's card shows the whole input, so its text alone is compared (as JSON: your edit may be laid out anew).
  c = { ...c, callInput: added ? null : callInput(tool, input, c.payload) };
  const json = (a: string) => { try { return JSON.stringify(sorted(JSON.parse(a))); } catch { return null; } };
  const same = (a: string | null | undefined) => a != null && (added ? json(a) === json(c.payload) : norm(a) === norm(c.payload));
  // The card this call belongs to: the latest for its target. Each different call of an added tool is an action of its
  // own (two searches never replace one another), and only of that very tool (two servers may have one name).
  // So is a connector write with no target: nothing says that it replaces the one before it. Where a class holds many
  // different steps on one thing (trash a mail, mark it read), each tool has its own card.
  const connector = toCall(tool, {}).kind === 'connector';
  const each = !!added || (connector && c.target === null && c.actionClass === 'unknown.write');
  const byTool = connector && ['mail.modify', 'files.write', 'unknown.write'].includes(c.actionClass);
  const cardOf = (where = ''): Row | undefined => {
    if (byTool && !each) return db.prepare(`SELECT * FROM actions WHERE fingerprint = ? AND tool IN (?, ?) ${where} ORDER BY n DESC LIMIT 1`).get(fp, tool, UNSEEN_TOOL) as Row | undefined;
    if (!each) return db.prepare(`SELECT * FROM actions WHERE fingerprint = ? ${where} ORDER BY n DESC LIMIT 1`).get(fp) as Row | undefined;
    return (db.prepare(`SELECT * FROM actions WHERE fingerprint = ? AND tool = ? ${where} ORDER BY n DESC LIMIT 200`).all(fp, tool) as unknown as Row[]).find((a) => same(a.edited_payload) || same(a.call_payload ?? a.payload));
  };
  // An approval is for the tool on the card: copying a file and trashing it may look the same in everything else.
  const sameTool = (a: Row) => a.tool === tool || (toCall(a.tool, {}).kind === 'shell' && toCall(tool, {}).kind === 'shell');
  // A connector call's fields the card does not show (a mail's HTML body or attachments, a Slack broadcast flag) must be
  // the same as in the call you approved.
  const sameInput = (k: string | null, ...shown: (string | null | undefined)[]) => sameCallInput(k, input, shown);
  let ok = cardOf("AND state = 'approved'");
  // The approval ran out before the session made the call (the machine slept, the session was busy) and you have not
  // given up on it: the same call still uses it. Only when that card is the latest for its target and the call is the
  // one you approved; anything else is a new action, as before (gate.stuckResend).
  if (!ok && config.gate.stuckResend) {
    const last = cardOf();
    if (last && last.state === 'expired' && last.tool !== SYSTEM_TOOL && isStuck(`action:${last.id}`)) {
      const asMade = same(last.call_payload) && (last.command == null || (c.command != null && norm(last.command) === norm(c.command)));
      const asEdited = same(last.edited_payload) && (last.command == null || repoOf(last.command) === repoOf(c.command ?? str(input.command)));
      if (last.tool === UNSEEN_TOOL ? same(last.payload) || same(last.edited_payload) : sameTool(last) && (asMade || asEdited) && sameInput(last.call_input, last.payload, last.call_payload, last.edited_payload)) {
        db.prepare("UPDATE actions SET state = 'approved', decided_at = ? WHERE id = ? AND state = 'expired'").run(now(), last.id);
        clearStuck(`action:${last.id}`);
        ok = { ...last, state: 'approved' };
      }
    }
  }
  // What you approved is what goes out: the approved text (or your edit of it). Different text is a new action.
  let replaces: { id: string; why: string } | null = null;
  let voided: Row | null = null;
  if (ok) {
    // When the card shows a body read from the command (a file, a heredoc), the command is compared as well: the same
    // text sent by a different command (another --repo, another directory) is not what was approved. Your edit of the
    // text changes the command too (an inline --body), so then the repository it names must be the same.
    const sameCall = same(ok.call_payload) && (ok.command == null || (c.command != null && norm(ok.command) === norm(c.command)));
    const sameEdit = same(ok.edited_payload) && (ok.command == null || repoOf(ok.command) === repoOf(c.command ?? str(input.command)));
    // A card made from a declaration, for a step the gate could not see (holdUnseen), has no call to compare with:
    // only a call that sends what was declared (or your edit of it) may use its approval.
    const unseen = ok.tool === UNSEEN_TOOL;
    if (unseen ? same(ok.payload) || same(ok.edited_payload) : sameTool(ok) && (sameCall || sameEdit) && sameInput(ok.call_input, ok.payload, ok.call_payload, ok.edited_payload)) {
      // GitHub is refusing this account's calls right now: the call would only fail and use the approval up. It is
      // kept, and LazyWhale says when to make the call (resumeGithubWrites).
      // It goes out after other cards (order.ts): not while one of them is still to be sent. The approval stays.
      const held = notOut(before(ok.needs, ok.id));
      if (held.length) {
        const first = held.map((x) => x.id);
        const how = held.map((x) => x.failed ? `${x.id}'s call failed (${clip((x.result ?? '').replace(/\s+/g, ' '), 160)}): sort that out and make that call again, which puts it up for ${ME} once more`
          : x.state === 'executed' ? `${x.id}'s call has not come back yet: wait for it`
          : x.state === 'approved' ? `${x.id} is approved and not sent: make that call first`
          : `${x.id} still waits for ${ME}: LazyWhale tells you when it is approved`).join('; ');
        return { decision: 'deny', reason: `LazyWhale: action ${ok.id} (${ok.summary}) is approved, and it goes out after ${first.join(', ')}, which ${first.length === 1 ? 'has' : 'have'} not gone out and worked yet. ${how}. Then make this call again, unchanged: its approval stays until then. If it no longer makes sense, call withdraw_action.`, actionId: ok.id };
      }
      const wait = isGithubWrite(ok) ? githubPausedUntil() : 0;
      if (wait) { keepForGithub(ok.id); return { decision: 'deny', reason: githubWaitText(ok.id, wait) }; }
      db.prepare("UPDATE actions SET state = 'executed', executed_at = ? WHERE id = ?").run(now(), ok.id);
      changed('actions');
      return { decision: 'allow', actionId: ok.id, approved: true };
    }
    replaces = { id: ok.id, why: tr('gate.whatTheSessionSent') };
    voided = ok;
  }
  const waiting = cardOf("AND state = 'pending'");
  if (waiting) {
    if ((sameTool(waiting) || waiting.tool === UNSEEN_TOOL) && same(waiting.call_payload ?? waiting.payload) && sameInput(waiting.call_input, waiting.payload, waiting.call_payload)) {
      // The same call again, and a grant's checks pass by now (the session concluded, or recorded its evidence, after
      // the card was made): the card itself goes out.
      const g = !account && !unread.length && !notOut(before(waiting.needs, waiting.id)).length ? askGrants(task, tool, input, c) : null;
      if (g?.run && !g.off) {
        db.prepare("UPDATE actions SET state = 'executed', executed_at = ?, reason = ?, granted = ? WHERE id = ? AND state = 'pending'").run(now(), g.run, g.name, waiting.id);
        if (task) void import('./tasks.ts').then((t) => t.taskEvent(task, 'action', tr('gate.ranByItself', { id: waiting.id, summary: clip(waiting.summary, 90) }), g.run ?? null));
        changed('actions'); changed('queue');
        return { decision: 'allow', actionId: waiting.id };
      }
      // The same for a rule judged from the call: turned on after the card was made, it lets the call through now.
      const r = !account && !unread.length && !g && !notOut(before(waiting.needs, waiting.id)).length
        ? await evaluate({ task, tool, cls: c.actionClass, target: c.target ?? null, payload: c.payload, command: c.command ?? null, callInput: c.callInput ?? null, input, cwd: cwd ?? null, fingerprint: fp, asks: !!waiting.choice }, true).catch(() => null) : null;
      if (r?.would && r.rule && ruleOn(r.rule)) {
        const why = tr('gate.letThroughByThe', { rule: ruleTitle(r.rule), why: r.why });
        const went = db.prepare("UPDATE actions SET state = 'executed', executed_at = ?, reason = ?, granted = ? WHERE id = ? AND state = 'pending'").run(now(), why, r.rule, waiting.id);
        if (went.changes) {
          note(waiting.id, r);
          if (task) void import('./tasks.ts').then((t) => t.taskEvent(task, 'action', tr('gate.ranByItself', { id: waiting.id, summary: clip(waiting.summary, 90) }), why));
          changed('actions'); changed('queue');
          return { decision: 'allow', actionId: waiting.id };
        }
      }
      return { decision: 'deny', reason: heldText(waiting.id, waiting.summary, true), actionId: waiting.id };
    }
    // The session changed what it wants to send: the old card goes, the new version waits in its place.
    replaces = { id: waiting.id, why: tr('gate.theContentChanged') };
  }
  // What the session declared for this call, read once here: whether it goes out after other cards decides below.
  const given = matchProposal(sessionId, c) ?? undefined;
  const declared = idsOf(given?.needs);
  const held = unsent(before(JSON.stringify(declared.length ? declared : implied(task, c.actionClass))));
  // The auto rules (autoRules.ts): asked only here, for a call that would wait, with nothing to go out before it and no
  // approval of another text just lost. A rule that is on and whose conditions hold lets the call through; any other
  // answer is kept on the card, which says what the rule would have done.
  let notGranted = '';
  let auto: AutoAnswer | null = null;
  // An item of a plan you approved (plans.ts): the same call in every field.
  let inPlan: ReturnType<typeof planMatch> = null;
  if (account) {
    // Rules, grants and plans were made for what goes out as the primary account: another account's write is always a card.
    auto = { rule: null, would: false, why: tr('gate.stillYoursAnotherAccount', { account }) };
  } else if (!held.length && !unread.length && !voided) {
    inPlan = planMatch(task, tool, input, c);
    // An item that must not go out yet (its plan is paused, or it goes after an item that has not gone): no card.
    if (inPlan?.wait) return { decision: 'deny', reason: inPlan.wait };
    const item = inPlan && !inPlan.near ? inPlan : null;
    if (item && ruleOn(PLAN_RULE)) {
      const why = tr('gate.itemOfPlanWhich', { number: item.idx, plan: item.plan });
      const id = record(sessionId, task, tool, c, 'executed', why, given);
      db.prepare('UPDATE actions SET granted = ? WHERE id = ?').run(PLAN_RULE, id);
      note(id, { rule: PLAN_RULE, would: true, why });
      planUsed(item, id, true);
      if (replaces) supersede(replaces.id, id, replaces.why);
      return { decision: 'allow', actionId: id };
    }
    // A plugin's grant (addGrant), switched by its rule.
    const g = askGrants(task, tool, input, c);
    if (g?.run && !g.off) {
      const id = record(sessionId, task, tool, c, 'executed', g.run, given);
      db.prepare('UPDATE actions SET granted = ? WHERE id = ?').run(g.name, id);
      if (item) planUsed(item, id, true);
      if (replaces) supersede(replaces.id, id, replaces.why);
      return { decision: 'allow', actionId: id };
    }
    if (g?.hold) notGranted = ` ${g.hold}`;
    auto = g ? grantAnswer(g) : null;
    // A rule judged from the call itself: a mechanical step on the task's own things, or a step you approved before.
    if (!auto) auto = await evaluate({ task, tool, cls: c.actionClass, target: c.target ?? null, payload: c.payload, command: c.command ?? null, callInput: c.callInput ?? null, input, cwd: cwd ?? null, fingerprint: fp, asks: !!given?.choice }, true).catch((e) => { gateLog.warn('auto rules failed', e); return null; });
    if (auto?.would && auto.rule && ruleOn(auto.rule)) {
      const why = tr('gate.letThroughByThe', { rule: ruleTitle(auto.rule), why: auto.why });
      const id = record(sessionId, task, tool, c, 'executed', why, given);
      db.prepare('UPDATE actions SET granted = ? WHERE id = ?').run(auto.rule, id);
      note(id, auto);
      if (item) planUsed(item, id, true);
      if (replaces) supersede(replaces.id, id, replaces.why);
      if (task) void import('./tasks.ts').then((t) => t.taskEvent(task, 'action', tr('gate.ranByItself', { id, summary: clip(c.summary, 90) }), why));
      return { decision: 'allow', actionId: id };
    }
    // What the card says of the plan: an item whose rule is off would have gone out; a call close to an item says
    // what differs, unless another rule already answers for it.
    if (item) auto = { rule: PLAN_RULE, would: true, why: tr('gate.itemOfPlanWhich', { number: item.idx, plan: item.plan }) };
    else if (inPlan?.near && !auto?.would) auto = { rule: PLAN_RULE, would: false, why: inPlan.near };
  } else {
    auto = { rule: null, would: false, why: held.length ? tr('gate.stillYoursItGoes', { held: held.join(tr('common.and')) }) : unread.length ? tr('gate.stillYoursTheSecret') : tr('gate.stillYoursItDiffers') };
  }
  const reason = tr('gate.waitsForYourApproval');
  const why = unread.length ? tr('gate.theSecretCheckCould', { reason, unread: unread.join(tr('common.and')), notGranted }) : reason + notGranted;
  const id = record(sessionId, task, tool, c, 'pending', replaces ? tr('gate.replaces', { why, id: replaces.id, why2: replaces.why }) : why, given);
  note(id, auto);
  if (inPlan && !inPlan.near) planUsed(inPlan, id, false);
  if (replaces) supersede(replaces.id, id, replaces.why);
  // An approval lost to a different text: the session is told so, with the approved call, or it cannot know why.
  const lost = voided ? ` This call is not the one approved as ${voided.id}, so that approval is void and this call waits as a new card. An approval lets through only the approved call, character for character: no added cd, prefix, suffix or changed flag.${verbatim(voided)}` : '';
  return { decision: 'deny', reason: heldText(id, c.summary, false) + lost, actionId: id };
}

/** The tool name of a card made from what a session declared, for a step the gate cannot see as a call. */
export const UNSEEN_TOOL = 'unseen';
/**
 * A session's turn ended with a proposal for something the gate cannot hold (a deploy job clicked in the browser is
 * no tool call the gate recognises). Without a card the session waits for an approval that can never come and the
 * task falls asleep (M-321, 2026-11-18). So the proposal itself becomes the card: pending, never automatic. On
 * approval the session is told as usual; if it then does make a call the gate sees, the approval lets it through.
 * Not when the session already raised a card after the proposal: then the call was seen and only matched differently.
 */
export function holdUnseen(sessionId: string, task: string | null): string[] {
  const rows = db.prepare('SELECT * FROM proposals WHERE session = ? AND used = 0 AND created_at > ? ORDER BY id').all(sessionId, new Date(Date.now() - 30 * 60_000).toISOString()) as
    { id: number; class: string | null; target: string | null; content: string; confidence: number | null; claims: string; why: string | null; choice: string | null; needs: string | null; asks?: string | null; background: string | null; does: string | null; created_at: string }[];
  const made: string[] = [];
  for (const p of rows) {
    // Classes the gate may never see as a call (core/actions.ts `unseen`): done by clicking in a browser, or of no known kind.
    const cls = classOf(p.class);
    if (!isUnseen(cls)) continue;
    if (db.prepare("SELECT 1 FROM actions WHERE session = ? AND created_at >= ? AND state != 'refused'").get(sessionId, p.created_at)) continue;
    db.prepare('UPDATE proposals SET used = 1 WHERE id = ?').run(p.id);
    const c: Classified = { decision: 'gate', actionClass: cls, adapter: null, target: p.target, summary: clip(p.target ? `${cls}: ${p.target}` : p.content, 120), payload: p.content, ceiling: ceilingOf(cls) } as Classified;
    const id = record(sessionId, task, UNSEEN_TOOL, c, 'pending', tr('gate.theGateCannotHold'), p);
    // The gate never saw a call, so there is no call text to compare a later one with.
    db.prepare('UPDATE actions SET call_payload = NULL WHERE id = ?').run(id);
    // The same step declared again (the plan before it changed: another person is asked first, say): the older card
    // leaves your list, or the two would wait side by side for one job (M-562's two land cards, 2026-12-08).
    for (const w of db.prepare("SELECT id, payload FROM actions WHERE fingerprint = ? AND state = 'pending' AND tool = ? AND id != ?").all(fingerprint(task, cls, p.target), UNSEEN_TOOL, id) as { id: string; payload: string }[]) {
      supersede(w.id, id, w.payload === p.content ? tr('gate.theSessionDeclaredThis') : tr('gate.theContentChanged'));
    }
    made.push(id);
  }
  return made;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
/** The repository a gh command names with -R / --repo (null: the one of its folder). */
const repoOf = (cmd: string | null | undefined) => (cmd ? /(?:^|\s)(?:-R|--repo)(?:\s+|=)['"]?([^\s'"]+)/.exec(cmd)?.[1] ?? null : null);
/**
 * A connector call's input as canonical JSON, with every text the card shows (it appears in the payload) replaced by a
 * marker: what is left (a mail's HTML body or attachments, a Slack thread or broadcast flag, any other field) must be
 * the same in the call an approval lets through. Shell calls are compared by their command instead (null).
 */
export function callInput(tool: string, input: Record<string, unknown>, payload: string): string | null {
  if (!tool.startsWith('mcp__')) return null;
  const shown = norm(payload);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.trim() && shown.includes(norm(v)) ? '\u0000shown' : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, walk((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(walk(input));
}
/**
 * Whether a connector call's input is the one a card was made from: every field is the same as in `stored` (its
 * callInput), except the ones the card showed, which may be any text the card showed or your edit of it. So an edit that
 * drops a ticket key from a comment still matches, and a changed HTML body or attachment does not. Shell calls (no
 * stored input) are compared by their command instead.
 */
export function sameCallInput(stored: string | null, input: Record<string, unknown>, shown: (string | null | undefined)[]): boolean {
  if (stored == null) return true;
  const texts = shown.filter((x): x is string => !!x).map(norm);
  const walk = (s: unknown, v: unknown): boolean => {
    if (s === '\u0000shown') return typeof v === 'string' && (!v.trim() || texts.some((t) => t.includes(norm(v))));
    if (Array.isArray(s)) return Array.isArray(v) && v.length === s.length && s.every((x, i) => walk(x, v[i]));
    if (s && typeof s === 'object') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
      const a = Object.keys(s).sort(), b = Object.keys(v).sort();
      return a.length === b.length && a.every((k, i) => k === b[i] && walk((s as Record<string, unknown>)[k], (v as Record<string, unknown>)[k]));
    }
    return s === v;
  };
  try { return walk(JSON.parse(stored), input); } catch { return false; }
}
/** The shell command a card was made from, for the session to repeat as it is (other tools have no one text to quote). */
const verbatim = (r: { tool: string; command: string | null; call_payload: string | null }) => {
  const cmd = r.tool === 'Bash' ? r.command ?? r.call_payload : null;
  return cmd ? ` The approved command, to be sent character for character (no added cd, prefix or suffix; any change needs a new approval):\n\n${cmd}\n` : '';
};

// ---------- outward writes LazyWhale makes itself ----------
// A plugin that wants to write somewhere on its own (ask a ticket's reviewer for a GitHub review, set a Jira field)
// does not run the write: it hands it to holdSystem. The gate treats it like a session's call of the same class: a
// card, the same levels, the same record. Approved, LazyWhale runs it and keeps the outcome, so unlike a session's call it
// is known whether it worked. Rejected, it is not asked again.

export const SYSTEM_TOOL = 'lazywhale';
/** What to run once approved: a program (no shell), or a kind a plugin registered a runner for. */
export type SystemRun = { kind: 'run'; cmd: string; args: string[] } | { kind: string; [k: string]: unknown };
type Runner = (data: SystemRun) => Promise<{ ok: boolean; text: string }>;
const runners = new Map<string, Runner>([['run', async (d) => {
  const { run } = await import('./sh.ts');
  const x = d as { cmd: string; args: string[] };
  const r = await run(x.cmd, x.args, { timeoutMs: 90_000 });
  return { ok: r.code === 0, text: (r.code === 0 ? r.stdout : r.stderr || r.stdout).trim().slice(0, 1500) };
}]]);
/** A plugin's own kind of write (one that is not a program to run). */
export const registerSystemRunner = (kind: string, fn: Runner) => { runners.set(kind, fn); };

const show = (r: SystemRun) => (r.kind === 'run' ? [(r as { cmd: string }).cmd, ...(r as { args: string[] }).args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))].join(' ') : JSON.stringify(r));

/**
 * LazyWhale wants to make an outward write itself. Returns what became of it: `pending` (a card waits for you), `executed`
 * (it ran on a grant, or you approved this very write before), `known` (its card already
 * waits), `rejected` (you said no to this very write: not asked again), `failed` (it ran and did not work).
 * The same task, class and target is one write: asking again never makes a second card.
 * `grant`: a plugin's rule checked by code already let this very write through (its name): it runs with no card
 * while the auto rule that grant belongs to is switched on (autoRules.ts), and is kept as actions.granted.
 */
export async function holdSystem(a: { task: string | null; actionClass: string; adapter: string | null; target: string; summary: string; payload: string; why?: string; run: SystemRun; grant?: string; card?: boolean }): Promise<{ id: string | null; state: 'pending' | 'executed' | 'known' | 'rejected' | 'failed' }> {
  const cls = classOf(a.actionClass);
  const fp = fingerprint(a.task, cls, a.target);
  const prev = db.prepare('SELECT id, state FROM actions WHERE fingerprint = ? AND tool = ? ORDER BY n DESC LIMIT 1').get(fp, SYSTEM_TOOL) as { id: string; state: ActionState } | undefined;
  if (prev) {
    if (prev.state === 'pending' || prev.state === 'approved') return { id: prev.id, state: 'known' };
    if (prev.state === 'executed') return { id: prev.id, state: 'executed' };
    if (prev.state === 'rejected' || prev.state === 'ignored') return { id: prev.id, state: 'rejected' };
    // Failed and waiting for your Retry: known. Failed and given up: not asked again.
    if (prev.state === 'expired') return { id: prev.id, state: isStuck(`action:${prev.id}`) ? 'known' : 'rejected' };
  }
  const refused = refusal(cls);
  if (refused) return { id: null, state: 'rejected' };
  const c: Classified = { decision: 'gate', actionClass: cls, adapter: a.adapter, target: a.target, summary: a.summary, payload: a.payload, ceiling: ceilingOf(cls), command: show(a.run) } as Classified;
  // `card`: the caller's own rule says this one is yours to send. A grant runs only while its auto rule is switched
  // on (autoRules.ts); switched off, the write waits as a card that says so.
  const auto = !a.card && !!a.grant && grantOn(a.grant);
  const why = a.why ?? tr('gate.anOutwardWriteLazywhale');
  const id = record(null, a.task, SYSTEM_TOOL, c, auto ? 'approved' : 'pending', why);
  db.prepare('UPDATE actions SET system = ?, call_payload = NULL, granted = ? WHERE id = ?').run(JSON.stringify(a.run), auto ? a.grant ?? null : null, id);
  { const rule = a.grant ? ruleOfGrant(a.grant) : null; if (rule && !a.card) note(id, auto ? { rule, would: true, why } : { rule, would: true, why: tr('gate.theAutoRuleIs', { rule: ruleTitle(rule) }) }); }
  if (!auto) return { id, state: 'pending' };
  db.prepare('UPDATE actions SET decided_at = ? WHERE id = ?').run(now(), id);
  return { id, state: (await runSystem(id)) ? 'executed' : 'failed' };
}

/** Runs an approved write of LazyWhale's own and keeps the outcome. One that fails goes back to your list with Retry. */
async function runSystem(id: string): Promise<boolean> {
  const r = db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as Row | undefined;
  if (!r?.system || r.state !== 'approved') return false;
  let out: { ok: boolean; text: string };
  try {
    const data = JSON.parse(r.system) as SystemRun;
    const runner = runners.get(data.kind);
    out = runner ? await runner(data) : { ok: false, text: `nothing runs "${data.kind}" (its plugin is off)` };
  } catch (e) { out = { ok: false, text: (e as Error).message }; }
  if (out.ok) {
    db.prepare("UPDATE actions SET state = 'executed', executed_at = ?, result = ? WHERE id = ?").run(now(), out.text, id);
    if (r.task) void import('./tasks.ts').then((t) => t.taskEvent(r.task!, 'action', tr('gate.carriedOutByLazywhale', { id, summary: r.summary }), null));
  } else {
    db.prepare("UPDATE actions SET state = 'expired', result = ? WHERE id = ?").run(tr('gate.itDidNotWork', { text: out.text }).slice(0, 1500), id);
    markStuck(`action:${id}`);
    if (r.task) void import('./tasks.ts').then((t) => t.taskEvent(r.task!, 'action', tr('gate.failedWhenLazywhaleRan', { id, summary: r.summary }), out.text));
  }
  changed('actions');
  return out.ok;
}

/** An older version is out of date: it leaves your queue, and its timeline says which action replaced it. */
function supersede(oldId: string, newId: string, why: string) {
  db.prepare("UPDATE actions SET state = 'superseded', decided_at = ?, reject_reason = ?, replaced_by = ? WHERE id = ?").run(now(), tr('gate.replacedBy', { newId, why }), newId, oldId);
  // What went after the old version goes after the new one (order.ts follows replaced_by); and a new version that
  // says nothing itself goes out after the same cards the old one did.
  db.prepare("UPDATE actions SET needs = (SELECT needs FROM actions WHERE id = ?) WHERE id = ? AND (needs IS NULL OR needs = '[]')").run(oldId, newId);
  // A newer version of a follow-up card (after a recheck, or a rewrite) is still a follow-up card.
  db.prepare("UPDATE actions SET origin = (SELECT origin FROM actions WHERE id = ?) WHERE id = ? AND origin IS NULL").run(oldId, newId);
  changed('actions');
  const a = getAction(oldId);
  if (a?.taskId) void import('./tasks.ts').then((t) => t.taskEvent(a.taskId!, 'action', tr('gate.isVoidReplacedBy', { oldId, newId }), why));
}

/** The session takes back an action it no longer wants (pending, or approved but not yet sent). */
export function withdrawAction(id: string, task: string | null, reason: string): { ok: boolean; error?: string } {
  const a = getAction(id);
  if (!a) return { ok: false, error: `no action ${id}` };
  // Only the task's own session: a call that names no task acts on no card.
  if (!task || a.taskId !== task) return { ok: false, error: `${id} belongs to ${a.taskId}, not ${task ?? 'a session with no task'}` };
  if (a.state !== 'pending' && a.state !== 'approved') return { ok: false, error: `${id} is already ${a.state}` };
  db.prepare("UPDATE actions SET state = 'withdrawn', decided_at = ?, reject_reason = ? WHERE id = ?").run(now(), tr('gate.withdrawnByTheSession', { reason }), id);
  changed('actions');
  if (a.taskId) void import('./tasks.ts').then((t) => t.taskEvent(a.taskId!, 'action', tr('gate.withdrawnByTheSession2', { id }), reason));
  return { ok: true };
}

/** What a session is told about a step the gate cannot see, once it is approved. */
const DONE_HINT = (id: string) => `The gate cannot see this step, so LazyWhale only knows it is done when you say so: right after it, call action_done with id ${id} and the outcome (a job id or a link). If it turns out to be done already or no longer needed, call action_done or withdraw_action instead of doing it.`;

/**
 * The session says a declared step (one the gate cannot see: a click in a browser) was carried out. Only for such a
 * step, and only once you approved it: a call the gate sees is marked done by the call itself.
 */
export function actionDone(id: string, task: string | null, result: string): { ok: boolean; error?: string } {
  const a = getAction(id);
  if (!a) return { ok: false, error: `no action ${id}` };
  // Only the task's own session: a call that names no task acts on no card.
  if (!task || a.taskId !== task) return { ok: false, error: `${id} belongs to ${a.taskId}, not ${task ?? 'a session with no task'}` };
  if (a.state === 'executed') return { ok: true };
  if (a.tool !== UNSEEN_TOOL) return { ok: false, error: `${id} is a call the gate sees itself: make the call and LazyWhale marks it done. action_done is only for steps the gate cannot see` };
  if (a.state === 'pending') return { ok: false, error: `${id} is not approved yet. If you already did this step, say so to ${ME} plainly and call withdraw_action; never do a held step before its approval` };
  if (a.state !== 'approved' && !a.stuck) return { ok: false, error: `${id} is already ${a.state}` };
  settle(id, result.trim().slice(0, 1500) || 'done', tr('gate.theSessionReportedIt'));
  return { ok: true };
}

/** An approved action is known to be done (the session said so, or LazyWhale saw the outcome itself). */
export function settle(id: string, result: string, how: string) {
  const r = db.prepare("UPDATE actions SET state = 'executed', executed_at = ?, result = COALESCE(result, ?) WHERE id = ? AND state IN ('approved', 'expired')").run(now(), result, id);
  if (!r.changes) return;
  clearStuck(`action:${id}`);
  changed('actions');
  const a = getAction(id);
  if (a?.taskId) void import('./tasks.ts').then((t) => t.taskEvent(a.taskId!, 'action', tr('gate.isDone', { id, how, summary: a.summary }), result));
}

/** the user set the card aside (he handled it in the session himself): it leaves his page; the session is not told. */
export function ignoreAction(id: string): { ok: boolean; error?: string } {
  const a = getAction(id);
  if (!a) return { ok: false, error: `no action ${id}` };
  if (a.state !== 'pending' && a.state !== 'approved') return { ok: false, error: `${id} is already ${a.state}` };
  db.prepare("UPDATE actions SET state = 'ignored', decided_at = ?, reject_reason = ? WHERE id = ?").run(now(), tr('common.youIgnoredIt'), id);
  changed('actions');
  if (a.taskId) void import('./tasks.ts').then((t) => t.taskEvent(a.taskId!, 'action', tr('gate.youIgnored', { id }), null));
  return { ok: true };
}

/** Cards still waiting on the user for one task: what a session is told when he talks to it directly. */
export const pendingFor = (task: string) =>
  (db.prepare("SELECT id, summary, class AS cls FROM actions WHERE task = ? AND state = 'pending' ORDER BY n").all(task) as { id: string; summary: string; cls: string }[]);

const heldText = (id: string, summary: string, again: boolean) =>
  `LazyWhale action gate: ${again ? 'still waiting' : 'held'} as ${id} (${summary}) for ${ME}'s approval. Do not retry this exact call; LazyWhale will message you when it is approved or rejected. If what you want to send changes, make the call again with the new content: it replaces ${id} on their page. If you no longer want it, call withdraw_action. Do not wait for this approval before putting up the task's other outward writes: propose and make each remaining one now (every PR of the review, the message that follows it), so each is held as its own card and ${ME} decides them all in one visit. For one that must go out after this one, give ${id} in its propose_action's after. Stop only when everything this task needs approved is on their page.`;

function record(sessionId: string | null, task: string | null, tool: string, c: Classified, state: ActionState, reason: string, given?: NonNullable<ReturnType<typeof matchProposal>>): string {
  const n = ((db.prepare('SELECT MAX(n) AS n FROM actions').get() as { n: number | null }).n ?? 0) + 1;
  const id = `A-${n}`;
  const p = given ?? (state === 'refused' ? null : matchProposal(sessionId, c));
  // The card shows what the call sends, always. The session's proposal, when it says something else, is kept beside it
  // (declared): a long harmless proposal must never stand in for a short different message that is what goes out.
  // Kept whole: the approved call is compared with these, so a cut copy would never match a long call again (a 57 KB
  // Confluence body was voided on every send while only its first 20,000 characters were kept).
  const payload = c.payload;
  const declared = p?.content && norm(p.content) !== norm(c.payload) ? p.content : null;
  db.prepare(`INSERT INTO actions (id, n, task, session, tool, class, adapter, target, summary, payload, call_payload, declared, call_input, command, fingerprint, confidence, claims, why,
    ceiling, earned, would_auto, reason, state, created_at, executed_at, choice) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, n, task, sessionId, tool, c.actionClass, c.adapter, c.target, clip(c.summary), payload, c.payload, declared, c.callInput ?? null, c.command ?? null,
      fingerprint(task, c.actionClass, c.target, c.account ?? null), p?.confidence ?? null, p?.claims ?? null, p?.why ?? null, c.ceiling, '', 0, reason, state, now(), state === 'executed' ? now() : null, p?.choice ?? null);
  if (c.account) db.prepare('UPDATE actions SET account = ? WHERE id = ?').run(c.account, id);
  if (p?.background || p?.does) db.prepare('UPDATE actions SET background = ?, does = ? WHERE id = ?').run(p.background ?? null, p.does ?? null, id);
  if (task) db.prepare('UPDATE actions SET harness = (SELECT harness FROM tasks WHERE id = ?) WHERE id = ?').run(task, id);
  // Which catalog action it is (catalogLive.ts): a label only, nothing is decided by it yet.
  try { labelKind(id); } catch (e) { gateLog.warn('catalog label failed:', e); }
  // The cards it goes out after: what the session said, else the one relation LazyWhale knows itself (order.ts implied).
  if (p?.asks) db.prepare('UPDATE actions SET asks = ? WHERE id = ?').run(p.asks, id);
  { const said = idsOf(p?.needs); db.prepare('UPDATE actions SET needs = ? WHERE id = ?').run(JSON.stringify(said.length ? said : state === 'pending' ? implied(task, c.actionClass, n) : []), id); }
  const st = stampOf(payload) ?? stampOf(payload.replace(/\\n/g, '\n'));
  if (st) db.prepare('UPDATE actions SET stamp_run = ?, stamp_model = ? WHERE id = ?').run(st.run, st.model, id);
  // Made in the turn a follow-up woke the session for: the page keeps it with the follow-ups (follow.ts originFor).
  if (task && state === 'pending' && tool !== SYSTEM_TOOL) void import('./follow.ts').then((f) => { if (f.originFor(task)) { db.prepare("UPDATE actions SET origin = 'follow' WHERE id = ?").run(id); changed('actions'); changed('queue'); } });
  changed('actions');
  if (state !== 'refused') log({ source: 'session', kind: state === 'pending' ? 'held' : 'auto', task, subject: id, payload: { action: id, class: c.actionClass, adapter: c.adapter, target: c.target } });
  // What LazyWhale itself wants to send is plain already (a command and one line of why): no brief is written for it.
  if (state === 'pending' && tool !== SYSTEM_TOOL) void import('./brief.ts').then((b) => b.briefAction(id));
  // A PR review: read the PR itself (head, changed lines, his last review of it); a port with identical changes follows the approval its source got.
  if (state === 'pending' && REVIEW_CLASSES.includes(classOf(c.actionClass))) void import('./prFollow.ts').then((m) => m.annotate(id));
  // A comment on a PR is named with its PR too: a task that commented on a PR is already reviewing it (watchers `taskFor`).
  if (classOf(c.actionClass) === 'code.comment') void import('./prFollow.ts').then((m) => m.namePr(id));
  // Check it against GitHub / Jira / Slack right away, so the card shows its state from the start.
  if (state === 'pending') setTimeout(() => void import('./freshness.ts').then((f) => f.checkCards([`action:${id}`])), 3000);
  if (task) void import('./tasks.ts').then((t) => t.taskEvent(task, 'action', tr('gate.yesYesOther', { id, executed: !(state === 'refused') ? state === 'executed' : '', refused: state === 'refused', summary: clip(c.summary, 90) }), null));
  return id;
}

/** PostToolUse: keep what the approved call returned (its link, if any). */
export function onPostToolUse(sessionId: string, tool: string, response: unknown) {
  // The pages a session's browser has open, so a click on a LazyWhale page is refused (core/gateHarden.ts guardWhale).
  notePages(sessionId, tool, response);
  const r = db.prepare("SELECT * FROM actions WHERE session = ? AND tool = ? AND state = 'executed' AND result IS NULL AND executed_at > ? ORDER BY n DESC LIMIT 1")
    .get(sessionId, tool, new Date(Date.now() - 15 * 60_000).toISOString()) as Row | undefined;
  if (!r) return;
  const text = typeof response === 'string' ? response : JSON.stringify(response ?? '');
  db.prepare('UPDATE actions SET result = ? WHERE id = ?').run(text.slice(0, 1500), r.id);
  changed('actions');
}

// ---------- an approved write GitHub refused for its rate ----------

/*
 * GitHub refuses an account's calls for ten to twenty minutes when requests came too fast, with "API rate limit
 * already exceeded" (core/ghLimit.ts). An approved `gh pr review` or `gh pr create` made in that time failed, the
 * approval was used up, and the session put the same command up again for you to approve a second time (A-1880 and
 * A-1887, A-1923 and A-1934, 11-24). Now the approval is kept: the failed call makes the action approved again, the
 * session's next tries are held back without using it, and when the pause is over LazyWhale tells the session to make the
 * call. After MAX_GH_TRIES refusals it is left as failed, for the session and you to see.
 */
const KEPT = 'gate.githubKept';
const MAX_GH_TRIES = 3;
const keptForGithub = (): string[] => kv.get<string[]>(KEPT) ?? [];
const isGithubWrite = (r: { class: string; adapter: string | null; tool: string; command: string | null }) => r.tool === 'Bash' && (r.adapter === 'github' || (classOf(r.class).startsWith('code.') && /\bgh\s/.test(r.command ?? '')));
function keepForGithub(id: string) {
  const all = keptForGithub();
  if (!all.includes(id)) kv.set(KEPT, [...all, id]);
  // Its 30 minutes do not run while GitHub is the one that makes it wait.
  db.prepare("UPDATE actions SET decided_at = ? WHERE id = ? AND state = 'approved'").run(now(), id);
}
const githubWaitText = (id: string, until: number) => `LazyWhale: GitHub is refusing this account's requests for their rate right now (not for what you sent). Action ${id} stays approved: do not put it up again, do not change the command, and do not try another route (the REST API, a different tool). LazyWhale will tell you when to make the call, around ${new Date(until).toISOString().slice(11, 16)} UTC. Until then, carry on with what does not need it, or end your turn.`;

/** A tool call failed (the PostToolUseFailure hook). The approved action it was gets its outcome; a GitHub rate refusal gives the approval back. */
export function onToolFailure(sessionId: string, tool: string, error: string) {
  // The call the gate let through a moment ago (a command runs for minutes at most), not an older one left without a result.
  const r = db.prepare("SELECT * FROM actions WHERE session = ? AND tool = ? AND state = 'executed' AND result IS NULL AND executed_at > ? ORDER BY n DESC LIMIT 1")
    .get(sessionId, tool, new Date(Date.now() - 5 * 60_000).toISOString()) as Row | undefined;
  if (!r) return;
  const tries = kv.get<Record<string, number>>('gate.githubTries') ?? {};
  if (isGithubWrite(r) && isRateLimit(error) && (tries[r.id] ?? 0) < MAX_GH_TRIES) {
    kv.set('gate.githubTries', { ...tries, [r.id]: (tries[r.id] ?? 0) + 1 });
    db.prepare("UPDATE actions SET state = 'approved', executed_at = NULL, decided_at = ? WHERE id = ?").run(now(), r.id);
    const until = pauseGithub();
    keepForGithub(r.id);
    changed('actions');
    if (r.task) void import('./tasks.ts').then((t) => t.taskEvent(r.task!, 'action', tr('gate.wasRefusedByGithubs', { id: r.id }),
      tr('gate.githubRefusesThisAccounts', { time: new Date(until).toISOString().slice(11, 16) })));
    return;
  }
  // Any other failure is the action's outcome: without it the next call's answer would be recorded as this one's.
  db.prepare('UPDATE actions SET result = ? WHERE id = ?').run(`failed: ${error}`.slice(0, 1500), r.id);
  changed('actions');
}

/** GitHub's pause is over: the sessions whose approved writes were kept are told to make the call now. Every minute. */
export async function resumeGithubWrites(): Promise<string[]> {
  const ids = keptForGithub();
  if (!ids.length || githubPausedUntil()) return [];
  kv.set(KEPT, []);
  const told: string[] = [];
  for (const id of ids) {
    const r = db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as Row | undefined;
    if (!r || r.state !== 'approved') continue;
    db.prepare("UPDATE actions SET decided_at = ? WHERE id = ?").run(now(), id);
    if (r.task) { const t = await import('./tasks.ts'); t.taskEvent(r.task, 'action', tr('gate.githubAnswersAgainThe', { id }), null); t.reopen(r.task, 'lazywhale'); }
    if (r.session) {
      const { sendOrQueue } = await import('./sessions.ts');
      await sendOrQueue(r.session, `LazyWhale: GitHub's rate limit has passed. Action ${id} (${r.summary}) is still approved: make that call now${r.edited_payload ? `, with this text instead of yours (keep the target the same):\n\n${r.edited_payload}` : `, exactly as you made it.${verbatim(r)}`} It goes through once. If GitHub refuses it again for its rate, stop and wait: LazyWhale will tell you again.`, { notify: false, action: id }).catch(() => undefined);
    }
    told.push(id);
  }
  changed('actions');
  return told;
}

// ---------- your decisions ----------

/**
 * the user picked an option on an action's choice. The option that sends approves the action as drafted; any other
 * sends the session back to act on that option ('redirected': neither an approval nor a rejection for promotion).
 */
export async function choose(id: string, option: number, opts: Pick<DecideOpts, 'editedPayload' | 'anyway'> = {}): Promise<{ ok: boolean; error?: string }> {
  const a = getAction(id);
  if (!a) return { ok: false, error: tr('common.noSuchAction') };
  const o = a.choice?.options[option];
  if (!o) return { ok: false, error: tr('gate.hasNoOption', { id, option: option + 1 }) };
  if (a.state !== 'pending') return { ok: false, error: tr('common.isAlready', { id, state: a.state }) };
  if (o.sends) {
    const r = settleDecision(id, 'approve', { ...opts, choiceNote: `On "${a.choice!.question}" they chose "${o.label}".` });
    if (!r.ok) return { ok: false, error: r.error };
    db.prepare('UPDATE actions SET chosen = ? WHERE id = ?').run(o.label, id);
    changed('actions');
    await r.next?.();
    return { ok: true };
  }
  db.prepare("UPDATE actions SET state = 'redirected', chosen = ?, decided_at = ?, reject_reason = ? WHERE id = ?").run(o.label, now(), tr('gate.youChose', { label: o.label }), id);
  changed('actions');
  if (a.taskId) void import('./tasks.ts').then((t) => t.taskEvent(a.taskId!, 'action', tr('gate.notSentYouChose', { id, label: o.label }), null));
  // Your choice puts the task back to work: a finished one is open again.
  if (a.taskId) (await import('./tasks.ts')).reopen(a.taskId, 'lazywhale');
  if (a.sessionId) {
    const { sendOrQueue: sendMessage } = await import('./sessions.ts');
    await sendMessage(a.sessionId, `LazyWhale: on "${a.choice!.question}" ${ME} chose "${o.label}"${o.description ? ` (${o.description})` : ''}, so action ${id} (${a.summary}) is not sent as drafted. Act on their choice now: if it needs an outward action, propose and make it again with new content.${afterNote(id, 'what each says may no longer hold, so withdraw it (withdraw_action) or make its call again with new content.')}`, { notify: false }).catch(() => undefined);
  }
  return { ok: true };
}

interface DecideOpts {
  editedPayload?: string; reason?: string; follows?: { id: string; pr: string };
  /** The option picked on the card's own question (set by `choose` only): without it a card with a question is not approved. */
  choiceNote?: string;
  /** Approve although a question the card rests on is still open: only when the user said so for this card. */
  anyway?: boolean;
}

export async function decide(id: string, decision: 'approve' | 'reject', opts: DecideOpts = {}): Promise<{ ok: boolean; error?: string }> {
  const r = settleDecision(id, decision, opts);
  if (r.next) await r.next();
  return r.error === undefined ? { ok: r.ok } : { ok: r.ok, error: r.error };
}

/**
 * "Approve all": the cards are approved here, all at once and in the order given (one that goes after another of
 * them finds it approved), so the page shows every one of them as approved from the click, whether or not it stays
 * open. Their sessions are told one after another behind the answer: telling a session waits until it took the
 * message, seconds each. A card that cannot be approved is left as it was and named in `failed`; the rest go on.
 */
export function approveAll(ids: string[]): { approved: string[]; failed: { id: string; error: string }[] } {
  const approved: string[] = [], failed: { id: string; error: string }[] = [], tell: (() => Promise<void>)[] = [];
  for (const id of [...new Set(ids)]) {
    const r = settleDecision(id, 'approve', {});
    if (!r.ok) { failed.push({ id, error: r.error ?? '' }); continue; }
    approved.push(id);
    if (r.next) tell.push(r.next);
  }
  void (async () => { for (const t of tell) await t().catch((e) => gateLog.warn('approve all:', e instanceof Error ? e.message : e)); })();
  return { approved, failed };
}

/**
 * A decision in two parts: what is written down at once (the state, the record, the task's timeline), with nothing
 * awaited, and `next`: what follows from it (the task reopened, the session told, a write of LazyWhale's own run).
 */
function settleDecision(id: string, decision: 'approve' | 'reject', opts: DecideOpts): { ok: boolean; error?: string; next?: () => Promise<void> } {
  const a = getAction(id);
  if (!a) return { ok: false, error: tr('common.noSuchAction') };
  // Approving what is already approved is not an error: "approve all" may reach a port that just followed its source.
  if (decision === 'approve' && (a.state === 'approved' || a.state === 'executed')) return { ok: true };
  if (a.state !== 'pending') return { ok: false, error: tr('common.isAlready', { id, state: a.state }) };
  // A card that goes out after others is approved after them (order.ts). Rejecting it is always open.
  if (decision === 'approve' && a.blockedBy?.length) return { ok: false, error: tr('gate.goesOutAfterDecide', { id, blockedBy: a.blockedBy.join(tr('common.and')), n: a.blockedBy.length }) };
  if (decision === 'approve') {
    // What the card sends depends on an answer that is not there yet (answersOf); an approval by rule waits as well.
    const open = a.needsAnswer?.filter((q) => q.open) ?? [];
    if (open.length && !opts.anyway) return { ok: false, error: tr('gate.answerItsQuestionFirst', { id, question: open[0]!.question }) };
    // A card that asks something itself is decided by one of its options, never by a plain approval.
    if (a.choice && opts.choiceNote === undefined) return { ok: false, error: tr('gate.pickOneOfIts', { id }) };
    // An emptied text is not "no edit": the original would go out.
    if (opts.editedPayload !== undefined && !opts.editedPayload.trim()) return { ok: false, error: tr('gate.theTextIsEmpty', { id }) };
  }
  const edited = opts.editedPayload?.trim() && opts.editedPayload.trim() !== a.payload.trim() ? opts.editedPayload.trim() : null;
  // A write of LazyWhale's own runs the exact command on the card: its text cannot be edited into another one.
  if (a.tool === SYSTEM_TOOL && edited) return { ok: false, error: tr('gate.isAFixedCommand', { id }) };
  const f = decision === 'approve' ? opts.follows ?? null : null;
  db.prepare('UPDATE actions SET state = ?, decided_at = ?, edited_payload = ?, reject_reason = ?, follows = ? WHERE id = ?')
    .run(decision === 'approve' ? 'approved' : 'rejected', now(), edited, decision === 'reject' ? opts.reason ?? null : null, f?.id ?? null, id);
  changed('actions');
  // The record of what he decided and why (rejections and edits are what LazyWhale can learn from).
  log({ source: f ? 'lazywhale' : 'you', kind: 'decision', task: a.taskId, subject: id, payload: { action: id, class: a.actionClass, decision, edited: !!edited, reason: opts.reason ?? null, follows: f?.id ?? null, read: a.news?.state ?? null } });
  if (a.taskId && !f) touched(a.taskId);
  if (!f && a.brief?.memory?.length) void import('./memory.ts').then((m) => m.decided(id, decision === 'reject' ? 'reject' : edited ? 'edit' : 'approve'));
  if (a.taskId) void import('./tasks.ts').then((t) => t.taskEvent(a.taskId!, 'action',
    f ? tr('gate.approvedAutomaticallyItsChanges', { id, id2: f.id, pr: f.pr ? f.pr.split('/').pop() : '', hasPr: !!f.pr, summary: a.summary })
      : tr('gate.yesOtherOther', { id, hasEdited: (decision === 'approve') ? !!edited : '', approve: decision === 'approve', summary: a.summary }), decision === 'reject' ? opts.reason ?? null : edited));
  return { ok: true, next: async () => {
  // Your decision puts the task back to work (it sends the action, or redoes it): a finished one is open again.
  // (Not for a write of LazyWhale's own: no session has anything to do for it.)
  if (a.taskId && !f && a.tool !== SYSTEM_TOOL) (await import('./tasks.ts')).reopen(a.taskId, 'lazywhale');
  // A write of LazyWhale's own: nobody to tell, LazyWhale runs it now and keeps the outcome.
  if (a.tool === SYSTEM_TOOL) { if (decision === 'approve') await runSystem(id); return; }
  if (a.sessionId) {
    const { sendOrQueue } = await import('./sessions.ts');
    const msg = decision === 'approve' && a.tool === UNSEEN_TOOL
      ? `LazyWhale: action ${id} (${a.summary}) is approved.${opts.choiceNote ? ` ${opts.choiceNote}` : ''} Do it now${edited ? `, with this text instead of yours (keep the target the same):\n\n${edited}` : ', exactly as you declared it'}, once. ${DONE_HINT(id)}`
      : decision === 'approve'
      ? `LazyWhale: action ${id} (${a.summary}) is approved.${f ? ` (LazyWhale approved it for ${ME}: the PR's changed lines are identical to those of ${f.id}, which they approved with the same verdict.)` : ''}${opts.choiceNote ? ` ${opts.choiceNote}` : ''} Make that call again now${edited ? `, but with this text instead of yours (keep the target the same):\n\n${edited}` : `, exactly as you made it.${verbatim(db.prepare('SELECT tool, command, call_payload FROM actions WHERE id = ?').get(id) as Row)}`} It goes through once. Then continue.${edited ? afterNote(id, 'check each against the changed text, and make its call again with new content if it no longer fits.') : ''}`
      : `LazyWhale: action ${id} (${a.summary}) was rejected by ${ME}.${opts.reason ? ` Their reason: ${opts.reason}` : ''} Do not attempt it again. Adjust (and propose again if it still makes sense) or report back and stop.${afterNote(id, 'what each says may no longer hold, so withdraw it (withdraw_action) or make its call again with new content.')}`;
    // A sleeping session with no free slot gets it when its turn comes; the approval's 30 minutes start then.
    await sendOrQueue(a.sessionId, msg, { notify: false, action: decision === 'approve' ? id : undefined }).catch(() => undefined);
  }
  // His approval of a review also settles the waiting ports of the same task whose changes are identical.
  if (decision === 'approve' && !f && a.taskId && REVIEW_CLASSES.includes(classOf(a.actionClass))) void import('./prFollow.ts').then((m) => m.followTask(a.taskId!));
  } };
}

/**
 * An approval that was not used in time (stuck): approve it again, for another 30 minutes, and tell the session to
 * make the call. Only for an action you approved before; nothing else can be put back this way.
 */
export async function retryApproved(id: string): Promise<{ ok: boolean; error?: string }> {
  const r = db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as Row | undefined;
  if (!r) return { ok: false, error: tr('common.noSuchAction') };
  if (r.state !== 'expired' || !isStuck(`action:${id}`)) return { ok: false, error: tr('gate.isNotAnApproved', { id }) };
  db.prepare("UPDATE actions SET state = 'approved', decided_at = ? WHERE id = ?").run(now(), id);
  clearStuck(`action:${id}`);
  changed('actions');
  if (r.tool === SYSTEM_TOOL) { await runSystem(id); return { ok: true }; }
  // A step the gate cannot see may well have been done: ask before anything is done twice.
  if (r.tool === UNSEEN_TOOL) {
    if (r.task) { const t = await import('./tasks.ts'); t.taskEvent(r.task, 'action', tr('gate.wasNeverReportedDone', { id }), null); t.reopen(r.task, 'lazywhale'); }
    if (r.session) {
      const { sendOrQueue } = await import('./sessions.ts');
      await sendOrQueue(r.session, `LazyWhale: ${ME} approved action ${id} (${r.summary}) earlier and LazyWhale never heard that it was done. First check whether it was (the job list, the PR's state, the page itself): do not do it twice. If it was done, call action_done with id ${id} and the outcome now. If it was not, it is approved again: do it once now. ${DONE_HINT(id)}`, { notify: false, action: id }).catch(() => undefined);
    }
    return { ok: true };
  }
  if (r.task) { const t = await import('./tasks.ts'); t.taskEvent(r.task, 'action', tr('gate.wasApprovedButNot', { id }), null); t.reopen(r.task, 'lazywhale'); }
  if (r.session) {
    const { sendOrQueue } = await import('./sessions.ts');
    await sendOrQueue(r.session, `LazyWhale: action ${id} (${r.summary}) was approved by ${ME} earlier and you did not make the call, so the approval ran out. It is approved again now. Make that call now${r.edited_payload ? `, with this text instead of yours (keep the target the same):\n\n${r.edited_payload}` : `, exactly as you made it.${verbatim(r)}`} It goes through once. Then continue.`, { notify: false, action: id }).catch(() => undefined);
  }
  return { ok: true };
}

/** Give up on a stuck approval: it stays expired and leaves the waiting list. */
export function dismissStuck(id: string): { ok: boolean; error?: string } {
  if (!isStuck(`action:${id}`)) return { ok: false, error: tr('gate.isNotWaitingFor', { id }) };
  dismiss(`action:${id}`);
  changed('actions');
  return { ok: true };
}

/** Give up on several stuck approvals at once; one that is not stuck is named in `failed` and the rest go on. */
export function dismissStuckAll(ids: string[]): { dismissed: string[]; failed: { id: string; error: string }[] } {
  const dismissed: string[] = [], failed: { id: string; error: string }[] = [];
  for (const id of [...new Set(ids)]) {
    if (!isStuck(`action:${id}`)) { failed.push({ id, error: tr('gate.isNotWaitingFor', { id }) }); continue; }
    dismiss(`action:${id}`);
    dismissed.push(id);
  }
  if (dismissed.length) changed('actions');
  return { dismissed, failed };
}

export function pendingQueue(): QueueItem[] {
  return (db.prepare("SELECT * FROM actions WHERE state = 'pending' ORDER BY n").all() as Row[]).map((r) => ({
    id: `action:${r.id}`, kind: 'action', urgency: r.ceiling === 'L0' ? 1 : 2, task: r.task, title: names(r.summary),
    body: names(r.reason), source: r.id, createdAt: r.created_at, meta: { actionId: r.id }, fresh: freshOf(`action:${r.id}`), ...(r.origin === 'follow' ? { followUp: true } : {}),
  }));
}

/** A task is torn down: whatever it still had waiting will never run. */
export function expireFor(task: string) {
  const r = db.prepare("UPDATE actions SET state = 'expired', decided_at = COALESCE(decided_at, ?) WHERE task = ? AND state IN ('pending','approved')").run(now(), task);
  if (r.changes) changed('actions');
}
