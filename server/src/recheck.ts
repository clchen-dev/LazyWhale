import { PR_CLASSES, classOf } from './core/actions.ts';
import type { Freshness } from '@ws/shared';
import { config, ME } from './config.ts';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { prOf, saveFresh } from './freshness.ts';
import { L, lang } from './i18n.ts';

const RECHECKED_ZH = 'Agent 刚重新核对';
/** The wording before 2027: still in stored notes. */
const RECHECKED_ZH_OLD = 'session 刚重新核对';
const RECHECKED_EN = 'The session just rechecked';
/** True for the note a session's own re-check left on a card, in either language (stored notes keep their language). */
export const isSessionRecheck = (note: string | null | undefined) => !!note && (note.startsWith(RECHECKED_ZH) || note.startsWith(RECHECKED_ZH_OLD) || note.startsWith(RECHECKED_EN));

/*
 * Cards wait for hours (a request at 2 a.m. is read at 9). Before the user acts on one, the 重新核对 button asks the
 * task's session to look at the source again (the Slack thread, the ticket, the PR) and either confirm the draft still
 * fits, send a new version (the card is replaced), or withdraw it (someone already handled it). The session answers
 * with one line per card; that line goes on the card. Kept in kv `recheck.<task>` until the session's turn ends.
 *
 * Asked for one card by hand (`withdraw`), the card is taken back at that moment: once you doubt a draft enough to
 * send it back, it should not sit there as something you could still approve. The session is told the card is gone
 * and makes the call again if it is still wanted, which is a new card. No card is lost that way: when the session's
 * answer brings no new card and does not say the action is dropped, or no answer comes within LOST_AFTER_MS, the old
 * card is put back with a line saying so.
 */

/**
 * A PR not opened yet has no number, so its link is GitHub's compare page of its head onto its base (what the PR will
 * hold). Null when the command does not name the repository, the base and the head.
 */
function newPrUrl(a: { target: string | null; command: string | null }): string | null {
  const cmd = a.command ?? '';
  const repo = /^([\w.-]+\/[\w.-]+):/.exec(a.target ?? '')?.[1] ?? /(?:^|\s)(?:-R|--repo)[ =]["']?([\w.-]+\/[\w.-]+)/.exec(cmd)?.[1];
  const base = /(?:--base|-B)[ =]["']?([^\s"']+)/.exec(cmd)?.[1];
  const head = /(?:--head|-H)[ =]["']?([^\s"']+)/.exec(cmd)?.[1];
  return repo && base && head ? `https://github.com/${repo}/compare/${base}...${head}` : null;
}

/** Where an action's target lives, as a link the user can open: a Slack thread or DM, a Jira issue, a PR. */
export function targetUrl(a: { class: string; adapter?: string | null; target: string | null; command: string | null; task: string | null }): string | null {
  const t = a.target ?? '';
  if (/^chat\./.test(a.class) && a.adapter === 'slack') {
    const m = /^([CDG][A-Z0-9]+)(?:\/(\d+)\.(\d+))?/.exec(t);
    if (m) return m[2] ? `https://${config.signals.slackDomain}/archives/${m[1]}/p${m[2]}${m[3]}` : `https://${config.signals.slackDomain}/archives/${m[1]}`;
    const u = /^(U[A-Z0-9]+)/.exec(t);
    return u ? `https://${config.signals.slackDomain}/team/${u[1]}` : null;
  }
  if (classOf(a.class) === 'code.open') return newPrUrl(a);
  if (PR_CLASSES.includes(classOf(a.class))) { const pr = prOf(a); return pr ? `https://github.com/${pr.repo}/pull/${pr.n}` : null; }
  // A Gmail message, thread or draft id opens that mail; a list of recipients has no page.
  if (/^mail\./.test(a.class) && a.adapter !== null) return /^[0-9a-f]{8,32}$/i.test(t) ? `https://mail.google.com/mail/u/0/#all/${t}` : null;
  const key = /\b[A-Z][A-Z0-9]+-\d+\b/.exec(t)?.[0];
  if (key && /^ticket\./.test(a.class) && a.adapter === 'jira') return `https://${config.signals.jiraSite}/browse/${key}`;
  if (/^https?:\/\//.test(t)) return t;
  return null;
}

interface Pending { at: string; ids: string[]; /** The cards were withdrawn when the recheck was asked for. */ withdrawn?: boolean }
const LOST_AFTER_MS = 20 * 60_000;
const WITHDRAWN_ZH = '你让 Agent 重新核对：卡片先撤回，如果仍需发送，Agent 会重新提交', WITHDRAWN_EN = 'You asked the session to recheck: the card was taken back; the session puts it up again if it is still needed';
const key = (task: string) => `recheck.${task}`;
export const recheckOf = (task: string) => kv.get<Pending>(key(task)) ?? null;

/** Asks each task's session to re-check its waiting cards against the source. Returns the tasks asked. */
/** `send`: how the task's session is told (a test's stand-in). */
export async function recheck(actionIds: string[], opts: { withdraw?: boolean; send?: (task: string, msg: string) => Promise<unknown> } = {}): Promise<string[]> {
  type Row = { id: string; task: string | null; class: string; adapter: string | null; target: string | null; summary: string; command: string | null };
  const rows: Row[] = actionIds.length
    ? db.prepare(`SELECT id, task, class, adapter, target, summary, command FROM actions WHERE state = 'pending' AND id IN (${actionIds.map(() => '?').join(',')})`).all(...actionIds) as Row[]
    : [];
  const byTask = new Map<string, typeof rows>();
  for (const r of rows) if (r.task) byTask.set(r.task, [...(byTask.get(r.task) ?? []), r]);
  const { sendToTask } = await import('./tasks.ts');
  const asked: string[] = [];
  for (const [task, list] of byTask) {
    const lines = list.map((a) => `- ${a.id} (${a.class}) ${a.summary}${targetUrl(a) ? ` — ${targetUrl(a)}` : ''}`).join('\n');
    const msg = `LazyWhale: ${ME} is about to decide on these waiting cards, some drafted hours ago. Before they do, look at each source again now (read the Slack thread / ticket / PR as it is now, including replies after your draft):
${lines}
${opts.withdraw
    ? `LazyWhale has TAKEN THESE CARDS BACK: none of them can be approved any more. For each one: if it is still needed, make the call again now, with the same content or with what the new information changes (it becomes a new card for ${ME}); if someone already handled it or it is no longer needed, do nothing.
Then reply with exactly one line per card, starting with its id: "A-123: resubmitted — <what you kept or changed, ${lang() === 'zh' ? 'Chinese' : 'English'}, short>" or "A-123: dropped — <why>". Nothing else in that reply.`
    : `For each one: if someone already handled it or it is no longer needed, call withdraw_action. If new information changes what you would send, make the call again with the new content (the card is replaced). If it still fits, leave it.
Then reply with exactly one line per card, starting with its id: "A-123: current — <why, ${lang() === 'zh' ? 'Chinese' : 'English'}, short>", "A-123: updated — <what changed>", or "A-123: withdrawn — <why>". Nothing else in that reply.`}`;
    try {
      kv.set(key(task), { at: now(), ids: list.map((a) => a.id), withdrawn: !!opts.withdraw });
      await (opts.send ? opts.send(task, msg) : sendToTask(task, msg, { fromWhale: true }));
      asked.push(task);
      // Only once the session has the message: a card is never taken back for a recheck nobody was asked to do.
      if (opts.withdraw) {
        const { taskEvent } = await import('./tasks.ts');
        for (const a of list) {
          db.prepare("UPDATE actions SET state = 'withdrawn', decided_at = ?, reject_reason = ? WHERE id = ? AND state = 'pending'").run(now(), L(WITHDRAWN_ZH, WITHDRAWN_EN), a.id);
          taskEvent(task, 'action', L(`${a.id} 已撤回，等 Agent 重新核对`, `${a.id} taken back while the session rechecks`), a.summary);
        }
      }
    } catch (e) {
      kv.set(key(task), null);
      for (const a of list) saveFresh(`action:${a.id}`, { status: 'unknown', note: L(`未能让 Agent 重新核对：${(e as Error).message}`, `Could not get the session to recheck: ${(e as Error).message}`), at: now() });
    }
  }
  changed('actions');
  changed('queue');
  return asked;
}

/** The session's turn after a re-check ended: put its line on each card. Called from the Stop hook. */
export function recheckReply(task: string, reply: string) {
  const p = recheckOf(task);
  if (!p) return false;
  kv.set(key(task), null);
  if (p.withdrawn) { settleWithdrawn(task, p, reply); changed('actions'); changed('queue'); return true; }
  for (const id of p.ids) {
    // Only punctuation and spaces are skipped around the verdict: \\W would also eat Chinese text, which is not \\w in a JS regex.
    const m = new RegExp(`^[ \\t*_\`>•·-]*${id}[ \\t*_\`:：]*(current|updated|withdrawn)\\b[ \\t*_\`:：,，.。—–-]*(.*)$`, 'im').exec(reply);
    const f: Freshness = m
      ? { status: m[1].toLowerCase() === 'current' ? 'ok' : 'stale', note: L(`${RECHECKED_ZH}：${m[1].toLowerCase() === 'current' ? '仍然适用' : m[1].toLowerCase() === 'updated' ? '已更新为新版本' : '已撤回'}${m[2] ? `，${m[2].trim().slice(0, 200)}` : ''}`,
          `${RECHECKED_EN}: ${m[1].toLowerCase() === 'current' ? 'still fits' : m[1].toLowerCase() === 'updated' ? 'replaced with a new version' : 'withdrawn'}${m[2] ? `. ${m[2].trim().slice(0, 200)}` : ''}`), at: now() }
      : { status: 'unknown', note: L(`Agent 已核对，但没有按格式回复：${reply.replace(/\s+/g, ' ').slice(0, 160)}`, `The session rechecked but did not reply in the expected format: ${reply.replace(/\s+/g, ' ').slice(0, 160)}`), at: now() };
    saveFresh(`action:${id}`, f);
  }
  changed('actions');
  changed('queue');
  return true;
}

/** A card of the same task, class and target made after `id` (what the session put up in its place), the newest. */
const successor = (id: string) => db.prepare(`SELECT b.id, b.state FROM actions a JOIN actions b ON b.fingerprint = a.fingerprint AND b.n > a.n
  WHERE a.id = ? AND b.state NOT IN ('refused','superseded') ORDER BY b.n DESC LIMIT 1`).get(id) as { id: string; state: string } | undefined;

/**
 * After a recheck that took the cards back: the session's line goes on the new card it made; a card it dropped is
 * noted on the task. A card with neither (no new card, and no word that it is dropped) is put back as it was, with a
 * line saying so: asking for a recheck must never make a card disappear. `reply` null: no answer came in time.
 */
function settleWithdrawn(task: string, p: Pending, reply: string | null) {
  void import('./tasks.ts').then(({ taskEvent }) => {
    for (const id of p.ids) {
      const m = reply ? new RegExp(`^[ \\t*_\`>•·-]*${id}[ \\t*_\`:：]*(resubmitted|dropped|current|updated|withdrawn)\\b[ \\t*_\`:：,，.。—–-]*(.*)$`, 'im').exec(reply) : null;
      const said = m?.[1]?.toLowerCase();
      const why = m?.[2]?.trim().slice(0, 200) ?? '';
      const next = successor(id);
      if (next) {
        saveFresh(`action:${next.id}`, { status: 'ok', at: now(), note: L(`${RECHECKED_ZH}：已重新提交（原卡片 ${id}）${why ? `，${why}` : ''}`, `${RECHECKED_EN}: put up again (it was ${id})${why ? `. ${why}` : ''}`) });
        continue;
      }
      if (said === 'dropped' || said === 'withdrawn') { taskEvent(task, 'action', L(`${id} 核对后无需发送`, `${id}: not needed after the recheck`), why || null); continue; }
      // Nothing took its place and nobody said it is dropped: back it comes.
      const back = db.prepare("UPDATE actions SET state = 'pending', decided_at = NULL, reject_reason = NULL WHERE id = ? AND state = 'withdrawn'").run(id).changes > 0;
      if (!back) continue;
      saveFresh(`action:${id}`, { status: 'unknown', at: now(), note: reply === null
        ? L('已让 Agent 重新核对，但它一直没有回应：卡片已恢复，内容未经核对', 'The session was asked to recheck and never answered: the card is back, unchecked')
        : L(`Agent 核对后没有重新提交，也没有说明无需发送：卡片已恢复。它的回复：${reply.replace(/\s+/g, ' ').slice(0, 160)}`, `The session rechecked but neither put it up again nor said it is dropped: the card is back. Its reply: ${reply.replace(/\s+/g, ' ').slice(0, 160)}`) });
      taskEvent(task, 'action', L(`${id} 已放回「待处理」（重新核对没有结果）`, `${id} is back on your list (the recheck gave no result)`), null);
    }
    changed('actions'); changed('queue');
  });
}

/** Rechecks that took cards back and never got an answer (the session died, or its turn never ended): settled as unanswered. */
export function sweepRechecks(at = Date.now()) {
  for (const r of db.prepare("SELECT key, value FROM kv WHERE key LIKE 'recheck.%'").all() as { key: string; value: string }[]) {
    let p: Pending | null = null;
    try { p = JSON.parse(r.value) as Pending | null; } catch { /* not ours */ }
    if (!p?.withdrawn || at - Date.parse(p.at) < LOST_AFTER_MS) continue;
    kv.set(r.key, null);
    settleWithdrawn(r.key.slice('recheck.'.length), p, null);
  }
}
