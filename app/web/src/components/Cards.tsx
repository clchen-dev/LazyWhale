// What waits for you: actions the gate holds, questions, teardowns, suggested tasks, screen prompts, answers.
import { TaskLink } from './TaskLink';
import { taskWords } from '../lib/taskWords';
import { DeferButton } from './CallViews';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { type CardTicket, type ResultLink, ACTION_VERBS, isParked, shortBranch, type ActionItem, type DigestPr, type Freshness, type QueueItem, type ReviewDigest, type Signal, type PriorReview } from '@ws/shared';
import { api, errorText } from '../api';
import { focusMemory, hideItem, toast, unhideItem } from '../store';
import { useChoose, useDecide, useIgnore, useNow, useResolve, useSnapshot } from '../queries';
import { useUi } from '../store';
import { fmtAgo, short } from '../lib/format';
import { byLang, tr } from '../lib/i18n';
import { getDraft, useDraft } from '../lib/drafts';
import { discardBox } from '../lib/voice';
import { asPosted, Markdown } from './Markdown';
import { ReplyBox } from './ReplyBox';
import { GoalText } from './GoalText';
import { CronCard } from './CronCard';
import { PlanCard } from './PlanCard';
import { LookCard } from './LookCard';
import { LoginCard } from './LoginExpiry';
import { VoiceTextarea } from './Voice';
import { safeHref } from '../lib/safeHref';
import { Verb, What } from './What';

/*
 * Every card reads the same way from the top. The status line says what kind of card it is and what approving does
 * (the action badges in the order they go out), then LazyWhale's recommendation and whatever needs care; on the right, how
 * far this kind of action is trusted, its age and its id. The line under it says which ticket it is about: key and
 * title as a link, the assignee and the status at its end. The body and the buttons follow.
 */

/** Which ticket the card is about. Nothing when no single ticket is certain. */
export function TicketLine({ t }: { t?: CardTicket | null }) {
  if (!t) return null;
  const cat = t.statusCategory === 'done' ? 'ok' : t.statusCategory === 'indeterminate' ? 'work' : 'off';
  return (
    <div className="card-subj">
      <a className="subj-link" href={safeHref(t.url)} target="_blank" rel="noopener noreferrer" title={tr('打开这张工单', 'Open the ticket')}>
        <span className="mono subj-key">{t.key}</span>{t.title && <span className="subj-title">{taskWords(t.title ?? '')}</span>}
      </a>
      <span className="grow" />
      {t.assignee && <span className="subj-who" title={tr('assignee', 'Assignee')}>{t.assignee}</span>}
      {t.status && <span className={`chip ${cat}`} title={tr('工单的当前状态', "The ticket's status now")}>{t.status}</span>}
    </div>
  );
}

/** LazyWhale's recommendation as one badge; the reason is in the body. */
function Rec({ r, why }: { r: 'approve' | 'edit' | 'reject'; why?: string }) {
  return <span className={`chip rec rec-${r}`} title={why}>{({ approve: tr('建议批准', 'Approve'), edit: tr('建议修改', 'Edit first'), reject: tr('建议拒绝', 'Reject') })[r]}</span>;
}

/** The session's own confidence, as one quiet badge: red under 80%, where a card is rejected about five times as often. */
function Trust({ a }: { a: ActionItem }) {
  const pct = a.confidence === null ? null : Math.round(a.confidence * 100);
  const tip = pct === null ? tr('Agent 没有给出置信度（未调用 propose_action）', 'The session gave no confidence (it did not call propose_action)') : tr(`Agent 自评的置信度：${pct}%`, `The session's own confidence: ${pct}%`);
  return <span className={`trust ${pct !== null && pct < 80 ? 'low' : ''}`} title={tip}>{pct === null ? tr('无自评', 'No rating') : tr(`置信度 ${pct}%`, `${pct}%`)}</span>;
}

/**
 * What the auto rules say about a card that waits (autoRules.ts): the rule that would have let it through and is off
 * (a click opens the switches), the condition that failed, or that no rule can cover this kind of write.
 */
export function AutoChip({ a }: { a: ActionItem }) {
  const h = a.auto;
  if (!h) return null;
  if (h.rule && h.would && !h.on) return (
    <Link to="/settings/$section" params={{ section: 'auto' }} className="chip auto-hint would" title={tr(`自动规则「${h.title}」可以覆盖这张卡片，但目前处于关闭状态。${h.why}。点击查看这条规则最近会放行哪些操作，再决定是否开启。`, `The auto rule "${h.title}" covers this card and is off. ${h.why}. Open it to see what the rule would have let through lately, then decide.`)}>
      {tr(`开启「${h.title}」后：无需批准，直接执行`, `With "${h.title}" on: no card, it runs`)}
    </Link>
  );
  // The rule was turned on after this card was made: the card still waits, and the same call made again goes out.
  if (h.rule && h.would && h.on) return <span className="chip auto-hint" title={tr(`这张卡片在「${h.title}」开启之前就已生成，所以仍在等你。你可以批准它，也可以让 Agent 重新提交：规则已经开启，重新提交后会直接执行。`, `This card was made before "${h.title}" was turned on, so it still waits. Approve it, or have the session make the call again: the rule is on now and lets it through.`)}>{tr(`「${h.title}」已开启`, `"${h.title}" is on now`)}</span>;
  return <span className="chip auto-hint" title={h.rule ? tr(`自动规则「${h.title}」负责这类操作${h.on ? '，已开启' : '，已关闭'}；但这一次不满足它的条件。`, `The auto rule "${h.title}" is about this kind of write${h.on ? ' and is on' : ' and is off'}; this time a condition does not hold.`) : tr('这类对外操作始终由你决定，或者还没有对应的规则。', 'This kind of outward write is always yours to decide, or has no rule yet.')}>{h.why}</span>;
}

/** When LazyWhale last checked this card is still needed, with a button to check again now. */
export function FreshLine({ id, fresh, actionId, rechecking }: { id: string; fresh?: Freshness; actionId?: string; rechecking?: boolean }) {
  const now = useNow(30_000);
  const [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); try { const r = await api.checkCards([id]); const f = r.results[id]; toast(f ? (f.status === 'stale' ? tr(`已过时，自动收起：${f.note}`, `Out of date, put away: ${f.note}`) : tr(`核对完成：${f.note}`, `Checked: ${f.note}`)) : tr('这张卡片已不存在', 'This card is gone')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const icon = !fresh ? '…' : fresh.status === 'ok' ? '✓' : fresh.status === 'stale' ? '✕' : '?';
  return (
    <div className={`fresh small fresh-${fresh?.status ?? 'none'}`}>
      <span aria-hidden>{icon}</span>
      <span>{fresh ? tr(`${fmtAgo(fresh.at, now)}核对：${fresh.note}`, `Checked ${fmtAgo(fresh.at, now)}: ${fresh.note}`) : tr('尚未核对', 'Not checked yet')}</span>
      <button type="button" className="linky plainbtn small" disabled={busy} onClick={() => void check()}>{busy ? tr('核对中…', 'Checking…') : tr('刷新', 'Refresh')}</button>
      {actionId && (rechecking ? <span className="you-ink small">{tr('Agent 正在重新核对…', 'The session is rechecking…')}</span> : <RecheckButton ids={[actionId]} />)}
    </div>
  );
}

/** This card goes out after cards that still wait for you: it cannot be approved yet (the server refuses it too), only rejected. */
export const lockedBy = (a: ActionItem): string[] => (a.state === 'pending' ? a.blockedBy ?? [] : []);
/** The questions to you a waiting card rests on that are still open: answer them first (ActionItem.needsAnswer). */
export const openAsks = (a: ActionItem) => (a.state === 'pending' ? (a.needsAnswer ?? []).filter((x) => x.open) : []);
const LOCK_TITLE = (ids: string[]) => tr(`需要在 ${ids.join('、')} 之后发送：请先决定${ids.length === 1 ? '它' : '它们'}`, `Goes out after ${ids.join(', ')}: decide ${ids.length === 1 ? 'that one' : 'those'} first`);

/**
 * The waiting actions behind these queue items that one click can approve, oldest first (a card goes after the cards
 * it rests on, so that is their order too). Not a card with a choice on it, one a summary card holds or one whose
 * premise changed, and not one that goes out after such a card: those are yours to decide one by one. Null when fewer than two are left.
 */
export function chainOf(items: QueueItem[], actions: Map<string, ActionItem>): ActionItem[] | null {
  const sorted = [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let acts = sorted.map((q) => actions.get(String(q.meta?.actionId ?? ''))).filter((a): a is ActionItem => !!a && a.state === 'pending' && !a.choice && !a.digest && !a.premiseChanged && !openAsks(a).length);
  for (;;) {
    const ids = new Set(acts.map((a) => a.id));
    const next = acts.filter((a) => lockedBy(a).every((id) => ids.has(id)));
    if (next.length === acts.length) break;
    acts = next;
  }
  return acts.length >= 2 ? acts : null;
}
/** 按顺序全部批准: one task's waiting cards, approved one after the other in the order the session made them. */
/**
 * Approves cards in one request: the server approves them all at once, in this order, and tells their sessions
 * afterwards, so every one of them is under 处理中 from the click. Takes the approved ones out of `left`; those that
 * could not be approved are shown again and named.
 */
async function approveMany(ids: string[], left: Set<string>) {
  const r = await api.approveAll(ids);
  for (const id of r.approved) left.delete(id);
  for (const f of r.failed) unhideItem(`action:${f.id}`);
  if (r.failed.length) toast(tr(`已批准 ${r.approved.length} 条；${r.failed.length} 条批准失败：${r.failed[0]!.error}`, `Approved ${r.approved.length}; ${r.failed.length} could not be approved: ${r.failed[0]!.error}`), true);
  else toast(tr(`已批准 ${r.approved.length} 条，Agent 会按顺序发送`, `Approved ${r.approved.length}; the session will send them in order`));
  for (const f of r.failed) left.delete(f.id);
  return r;
}

export function ApproveAllButton({ acts, small = true }: { acts: ActionItem[]; small?: boolean }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!confirm(tr(`按顺序批准 ${acts.map((a) => a.id).join(' → ')}？`, `Approve ${acts.map((a) => a.id).join(' → ')} in order?`))) return;
    setBusy(true);
    // The cards leave the queue at the click; what fails comes back.
    const left = new Set(acts.map((a) => a.id));
    for (const id of left) hideItem(`action:${id}`);
    try { await approveMany(acts.map((a) => a.id), left); } catch (e) { for (const id of left) unhideItem(`action:${id}`); toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <button type="button" className={`btn you ${small ? 'sm' : ''}`} disabled={busy} onClick={() => void go()}>{tr(`全部批准（${acts.length}）`, `Approve all (${acts.length})`)}</button>;
}

/**
 * Sends cards back to their task's session for a recheck against the source (thread, ticket, PR). The cards are taken
 * back at the click: a draft you doubt enough to send back should not sit there as something you could still approve.
 * The session puts up again what is still needed, as new cards; what it drops is noted on the task. A card that gets
 * neither (no answer, or an answer that says nothing about it) comes back by itself.
 */
export function RecheckButton({ ids, label = tr('让 Agent 重新核对', 'Ask the session to recheck'), small = true }: { ids: string[]; label?: string; small?: boolean }) {
  const [busy, setBusy] = useState(false);
  if (!ids.length) return null;
  const go = async () => {
    setBusy(true);
    // Off the page at once, like an approval; what could not be sent back returns.
    for (const id of ids) hideItem(`action:${id}`);
    try {
      const r = await api.recheck(ids, true);
      if (!r.tasks.length) for (const id of ids) unhideItem(`action:${id}`);
      toast(r.tasks.length
        ? tr(`卡片已撤回。${r.tasks.join('、')} 的 Agent 正在重新查看原始消息：仍需发送的会生成新卡片，不需要的会记在任务时间线上`, `The card is taken back. The session of ${r.tasks.join(', ')} is reading the original message again: what is still needed returns as a new card, what is not is noted on the task's timeline`)
        : tr('没有可核对的卡片', 'No cards to recheck'));
    } catch (e) { for (const id of ids) unhideItem(`action:${id}`); toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <button type="button" className={small ? 'linky plainbtn small' : 'btn sm'} disabled={busy} title={tr('卡片会立即撤回。Agent 会重新读取 Slack 讨论串、工单和 PR 的最新内容：仍需发送就重新提交一张新卡片，如果别人已经处理就不再提交。如果它没有回应，这张卡片会自动恢复。', 'The card is taken back at once. The session reads the latest Slack thread / ticket / PR again: it puts the action up again if it is still needed (a new card), and does not if someone already handled it. If it does not answer, this card comes back by itself.')} onClick={() => void go()}>{busy ? tr('正在发送…', 'Sent…') : label}</button>;
}

const LINK_LABEL = (): [RegExp, string][] => [[/slack\.com\/team\//, tr('打开 Slack 私信', 'Open Slack DM contact')], [/slack\.com/, tr('打开 Slack 讨论串', 'Open Slack thread')], [/atlassian\.net/, tr('打开 Jira', 'Open Jira')], [/github\.com/, tr('打开 PR', 'Open PR')]];

/** Classes whose payload is text people read (comments, messages, PR bodies): shown rendered. */
/** Classes whose payload is text a person reads (app/server/src/core/actions.ts `text`): the card renders it. */
const TEXT_CLASS = /^(chat\.(dm|post|canvas)|mail\.(send|draft)|ticket\.(comment|create)|doc\.write|code\.(comment|review|approve|open|edit|issue))$/;

const verdictWord = (v: PriorReview['verdict']) => ({ approve: 'approve', request_changes: 'request changes', comment: tr('评论', 'a comment') })[v];
const prName = (pr: string) => pr.split('/').pop() ?? pr;

/** A re-review: what the user last sent on this PR and what the author pushed since (read from GitHub, no model). */
export function PriorLine({ p }: { p: PriorReview }) {
  const now = useNow(60_000);
  return (
    <div className="prior small">
      <p>
        <b>{tr('再次评审', 'Re-review')}</b>{tr('：', ': ')}
        {tr(`你 ${fmtAgo(p.at, now)}对这个 PR 提交过 ${verdictWord(p.verdict)}（${p.actionId}）。`, `you sent ${verdictWord(p.verdict)} on this PR ${fmtAgo(p.at, now)} (${p.actionId}). `)}
        {p.sameHead ? tr('此后作者没有新的推送。', 'Nothing was pushed since. ') : p.count ? tr(`此后新增 ${p.count} 个提交。`, `${p.count} new ${p.count === 1 ? 'commit' : 'commits'} since. `) : tr('此后分支有变化，但无法确定具体是哪些提交。', 'The branch changed since, but the new commits could not be told apart. ')}
        <span className={p.sameVerdict ? '' : 'you-ink'}>{p.sameVerdict ? tr('本次结论与上次相同。', 'The verdict is the same as last time.') : tr('本次结论与上次不同。', 'The verdict differs from last time.')}</span>
        {p.compareUrl && <> <a className="linky" href={safeHref(p.compareUrl)} target="_blank" rel="noopener noreferrer">{tr('只看这部分差异', 'See only what changed')} ↗</a></>}
      </p>
      {p.commits.length > 0 && <ul>{p.commits.map((c) => <li key={c.sha}><span className="mono dim">{c.sha}</span> {c.title}</li>)}</ul>}
    </div>
  );
}

/** Chips for what LazyWhale found by comparing diffs: this PR changes exactly the same lines as another of the task. */
function PatchChips({ a }: { a: ActionItem }) {
  return (
    <>
      {a.samePatchAs && <span className="chip ok" title={tr('LazyWhale 比对了两个 PR 的改动：增删的行完全一致', 'LazyWhale compared the two diffs itself: the added and removed lines are exactly the same')}>{tr(`改动与 ${prName(a.samePatchAs.pr)} 相同`, `Same changes as ${prName(a.samePatchAs.pr)}`)}</span>}
      {a.follows && <span className="chip ok" title={tr('改动与你批准过的那个完全一致，所以没有再次询问你', 'Its changes are identical to the one you approved, so you were not asked again')}>{tr(`沿用 ${a.follows}`, `Followed ${a.follows}`)}</span>}
      {a.news && a.state === 'pending' && a.news.state !== 'keep' && <span className="chip you" title={a.news.why ?? undefined}>{a.news.state === 'looking' ? tr('有新消息', 'New messages') : a.news.state === 'withdraw' ? tr('LazyWhale：可以不发', 'LazyWhale: not needed') : tr('LazyWhale：需要修改', 'LazyWhale: should change')}</span>}
      {a.prior && <span className={`chip ${a.prior.sameVerdict ? 'off' : 'you'}`}>{a.prior.sameHead ? tr('再次评审 · 无新提交', 'Re-review · no new commits') : tr(`再次评审 · 新增 ${a.prior.count} 个提交`, `Re-review · ${a.prior.count} new`)}</span>}
    </>
  );
}

/**
 * Messages that came in for this card's task while it waited, and what LazyWhale makes of them: still reading, no effect on
 * this card, the card is no longer needed, or what it sends should change. The messages themselves are underneath.
 */
function NewsBlock({ a }: { a: ActionItem }) {
  const n = a.news!;
  const now = useNow(30_000);
  const k = n.items.length;
  const head = n.state === 'looking' ? tr(`有 ${k} 条新消息，LazyWhale 正在查看`, `${k} new ${k === 1 ? 'message' : 'messages'}; LazyWhale is reading`)
    : n.state === 'keep' ? tr(`LazyWhale 已查看${k ? ` ${k} 条新消息` : ''}，这张卡片无需改动`, `LazyWhale read ${k ? `${k} new ${k === 1 ? 'message' : 'messages'}` : 'it'}; this card stands`)
    : n.state === 'withdraw' ? tr('LazyWhale 认为这张卡片不必再发送', 'LazyWhale thinks this card is no longer needed')
    : n.auto ? tr('LazyWhale 已请 Agent 修改，新版本会替换这张卡片', 'LazyWhale asked the session for a new version; it will replace this card')
    : tr('LazyWhale 认为内容需要修改', 'LazyWhale thinks what this sends should change');
  return (
    <div className={`news small news-${n.state}`}>
      <p><b>{n.state === 'keep' ? '✓ ' : ''}{head}</b>{n.why ? tr(`：${n.why}`, `: ${n.why}`) : ''} <span className="dim">{fmtAgo(n.at, now)}</span></p>
      {k > 0 && (
        <details open={n.state !== 'keep'}>
          <summary>{tr(`新消息（${k}）`, `New messages (${k})`)}</summary>
          <ul>{n.items.map((i) => (
            <li key={i.id}>
              <span className="dim">{i.author ?? '?'} · {fmtAgo(i.at, now)}</span>{i.url && <> <a className="linky" href={safeHref(i.url)} target="_blank" rel="noopener noreferrer">↗</a></>}
              <Markdown text={slackText(i.text)} />
            </li>
          ))}</ul>
        </details>
      )}
    </div>
  );
}
/** LazyWhale's read says think twice before sending this as it is. */
const newsWarn = (a: ActionItem) => !!a.news && a.news.state !== 'keep';
const approveLabel = (a: ActionItem) => (newsWarn(a) ? tr('仍然批准', 'Approve anyway') : tr('批准', 'Approve'));
const okToApprove = (a: ActionItem) => !newsWarn(a) || confirm(a.news!.state === 'looking'
  ? tr(`${a.id} 所属的任务刚收到新消息，LazyWhale 还没有看完。确定现在批准吗？`, `The task of ${a.id} just got new messages and LazyWhale has not read them yet. Approve now anyway?`)
  : tr(`LazyWhale 认为 ${a.id} ${a.news!.state === 'withdraw' ? '不必再发送' : '需要修改'}：${a.news!.why ?? ''}\n确定按当前内容批准吗？`, `LazyWhale thinks ${a.id} ${a.news!.state === 'withdraw' ? 'is no longer needed' : 'should change'}: ${a.news!.why ?? ''}\nApprove it as it is anyway?`));

function Restore({ id }: { id: string }) {
  return <button type="button" className="btn sm" onClick={() => void api.restoreAction(id).then(() => toast(tr(`已恢复 ${id}，等你重新决定`, `${id} is back and waits for your decision again`))).catch((e) => toast(errorText(e), true))}>{tr('恢复', 'Put back')}</button>;
}

/*
 * What a card says, top to bottom (12-08). The first lines are the session's own, written for someone who has not
 * followed the task: the situation, and what approving does. Then a decision that is yours, when there is one; what the
 * session found, with where each comes from; the text that goes out, as it is; the buttons. LazyWhale's remark is the last
 * line, and only when it has one. Everything that is mostly "nothing wrong" (the last check, the level earned, what
 * was sent here before, news that changed nothing) is under Details.
 */
const backgroundOf = (a: ActionItem) => a.background ?? a.why ?? null;
const doesOf = (a: ActionItem) => a.does ?? a.brief?.summary ?? a.summary;

/** LazyWhale's remark on a card, or null: its recommendation when that is not "approve", and its hint. */
/** LazyWhale's line names another card by what it says, not by an internal id ("question ask-ae30b33e"). */
const byTitle = (text: string, a: ActionItem) => (a.needsAnswer ?? []).reduce((t, q) => t.replaceAll(q.id, `"${short(q.question, 70)}"`), text);
function whaleText(a: ActionItem): string | null {
  const b = a.brief;
  if (!b) return null;
  const rec = b.recommend === 'approve' ? '' : `${b.recommend === 'edit' ? tr('建议修改后再批准', 'Edit first') : tr('建议拒绝', 'Reject')}${tr('：', ': ')}${b.reason}`;
  const out = [rec, b.hint ?? ''].map((s) => s.trim()).filter(Boolean).join(tr(' ', ' '));
  return out || null;
}

/**
 * A payload a person cannot read as it stands (a JSON body). A Jira document (ADF) is turned into the text it posts
 * as, so the card shows what the comment will say; any other JSON has no readable form and stays folded on the card.
 */
type Adf = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Adf[] };
function adfText(n: Adf, depth = 0): string {
  const kids = (sep = '') => (n.content ?? []).map((c) => adfText(c, depth)).join(sep);
  switch (n.type) {
    case 'doc': return (n.content ?? []).map((c) => adfText(c, depth)).join('\n\n');
    case 'text': {
      const href = n.marks?.find((m) => m.type === 'link')?.attrs?.href;
      const t = n.text ?? '';
      return typeof href === 'string' && href !== t ? `[${t}](${href})` : n.marks?.some((m) => m.type === 'code') ? `\`${t}\`` : t;
    }
    case 'mention': return String(n.attrs?.text ?? '@?');
    case 'hardBreak': return '\n';
    case 'emoji': return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
    case 'inlineCard': return String(n.attrs?.url ?? '');
    case 'heading': return `${'#'.repeat(Number(n.attrs?.level ?? 3))} ${kids()}`;
    case 'codeBlock': return `\`\`\`\n${kids()}\n\`\`\``;
    case 'bulletList': case 'orderedList':
      return (n.content ?? []).map((li, i) => `${'  '.repeat(depth)}${n.type === 'orderedList' ? `${i + 1}.` : '-'} ${(li.content ?? []).map((c) => adfText(c, depth + 1)).join('\n')}`).join('\n');
    case 'blockquote': return kids('\n').split('\n').map((l) => `> ${l}`).join('\n');
    default: return kids(n.type === 'paragraph' ? '' : '\n');
  }
}
export function readable(payload: string): { machine: boolean; text: string | null } {
  const t = payload.trim();
  if (!/^[{[]/.test(t)) return { machine: false, text: null };
  try {
    const j = JSON.parse(t) as Adf;
    if (j && j.type === 'doc' && Array.isArray(j.content)) return { machine: true, text: adfText(j) };
    return { machine: true, text: null };
  } catch { return { machine: false, text: null }; }
}

/**
 * A JSON body that sets fields (a Jira edit: {"fields": {...}} or a flat object) as "field: value" rows, so an edit is
 * read before it is approved; it used to say only "data for a program". Rich text (a Jira document) is shown as the
 * text it posts as. Null when the JSON is not an object of fields.
 */
export function fieldsOf(payload: string): { name: string; value: string }[] | null {
  let j: unknown;
  try { j = JSON.parse(payload.trim()); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const top = j as Record<string, unknown>;
  const src = top.fields && typeof top.fields === 'object' && !Array.isArray(top.fields) ? { ...(top.fields as Record<string, unknown>), ...Object.fromEntries(Object.entries(top).filter(([k]) => k !== 'fields')) } : top;
  const show = (v: unknown): string => {
    if (v === null || v === undefined) return '—';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(show).join(', ');
    const o = v as Record<string, unknown>;
    if (o.type === 'doc' && Array.isArray(o.content)) return adfText(o as Adf);
    for (const k of ['name', 'value', 'displayName', 'key', 'id']) if (typeof o[k] === 'string') return o[k] as string;
    return JSON.stringify(v);
  };
  const out = Object.entries(src).map(([name, v]) => ({ name, value: show(v) }));
  return out.length ? out : null;
}
function FieldTable({ fields }: { fields: { name: string; value: string }[] }) {
  return (
    <table className="tbl fieldtbl">
      <thead><tr><th>{tr('字段', 'Field')}</th><th>{tr('写入的值', 'Value written')}</th></tr></thead>
      <tbody>{fields.map((f) => <tr key={f.name}><td className="mono small">{f.name}</td><td>{f.value.length > 600 || f.value.includes('\n') ? <Markdown text={f.value} /> : f.value}</td></tr>)}</tbody>
    </table>
  );
}

/** What the session found, each with where it comes from. Folded: what goes out is read first, the grounds on demand. */
function Findings({ claims, confidence }: { claims: { claim: string; source: string }[]; confidence: string | null }) {
  if (!claims.length) return null;
  return (
    <details className="findings">
      <summary className="sec-h">{tr('Agent 给出的依据', "The session's grounds")}<span className="dim">{tr(`（${claims.length} 条）`, ` (${claims.length})`)}</span>{confidence && <span className="dim" title={tr('Agent 提出这个操作时的自我评估：它有多大把握认为这一步是正确的，也是你想要的。这个数字不是 LazyWhale 计算的。', 'The session\'s own estimate when it proposed this: how sure it is that the step is right and wanted. LazyWhale did not compute it.')}>{tr(`（它自评的置信度为 ${confidence}）`, ` (it puts its own confidence at ${confidence})`)}</span>}</summary>
      <ul>{claims.map((c, i) => {
        const url = /https?:\/\/\S+/.exec(c.source)?.[0];
        const rest = url ? c.source.replace(url, '').trim() : c.source;
        return <li key={i}>{c.claim}{c.source && <span className="dim src"> — {url ? <a className="linky" href={safeHref(url)} target="_blank" rel="noopener noreferrer">{rest || tr('来源', 'source')} ↗</a> : rest}</span>}</li>;
      })}</ul>
    </details>
  );
}
const pctRange = (list: ActionItem[]): string | null => {
  const p = list.map((a) => a.confidence).filter((c): c is number => c !== null).map((c) => Math.round(c * 100));
  if (!p.length) return null;
  const lo = Math.min(...p), hi = Math.max(...p);
  return lo === hi ? `${lo}%` : `${lo}–${hi}%`;
};

export function ActionCard({ a, showTask = true, inChain = false }: { a: ActionItem; showTask?: boolean; inChain?: boolean }) {
  const decide = useDecide();
  const choose = useChoose();
  const ignore = useIgnore();
  const hidden = useUi((s) => s.hidden.has(`action:${a.id}`));
  // The edit box's text is its draft (lib/drafts.ts): an edit in progress, with what was dictated into it, is still open
  // after a tab switch or a reload. A reject reason that was being written opens its box again the same way.
  const editKey = `edit:${a.id}`;
  const rejectKey = `reject:${a.id}`;
  const [edit, setEdit] = useDraft(editKey);
  const [rejecting, setRejecting] = useState(() => getDraft(rejectKey) !== null);
  const [showRaw, setShowRaw] = useState(false);
  const [full, setFull] = useState(false);
  const [force, setForce] = useState(false);
  const now = useNow(30_000);
  if (hidden && a.state === 'pending') return null;
  const pending = a.state === 'pending';
  const locked = lockedBy(a);
  // Rests on a question that is still open: Approve waits for the answer, unless you say "approve anyway".
  const asks = openAsks(a);
  const held = asks.length > 0 && !force;
  const editing = pending && edit !== null;
  const text = edit ?? a.payload;
  const decided = { onSuccess: () => { discardBox(editKey); discardBox(rejectKey); } };
  const shown = a.editedPayload ?? a.payload;
  // A JSON body is not shown as it stands: the text it posts as when there is one (a Jira document), else folded.
  const rd = readable(shown);
  // A Slack message is shown as Slack shows it: names for ids (from the server), its <url|label> links as links.
  const slack = a.adapter === 'slack' && !rd.machine ? (a.payloadShown ?? shown).replace(/<(https?:\/\/[^|>\s]+)\|([^>]+)>/g, '[$2]($1)').replace(/<(https?:\/\/[^|>\s]+)>/g, '$1').replace(/<!(here|channel|everyone)>/g, '@$1') : null;
  const view = rd.text ?? slack ?? shown;
  const folded = rd.machine && !showRaw && !rd.text;
  const fields = folded ? fieldsOf(shown) : null;
  const long = (showRaw ? shown : view).length > 500 || (showRaw ? shown : view).split('\n').length > 8;
  const isText = TEXT_CLASS.test(a.actionClass);
  const background = backgroundOf(a);
  const lazywhale = pending ? whaleText(a) : null;
  const conflicts = a.brief?.conflicts ?? [];
  return (
    <article className={`card action ${pending ? 'you' : ''}`} aria-label={tr(`操作 ${a.id}`, `Action ${a.id}`)}>
      <header className="card-h">
        {showTask && a.taskId && <TaskLink id={a.taskId} />}
        {a.what
          ? <What w={a.what} title={`${a.kind && !a.kind.custom ? `${a.kind.title} (${a.kind.id})\n` : ''}${a.actionClass}${a.adapter ? ` · ${a.adapter}` : ''}\n${a.summary}`} big />
          : <><span className="chip">{a.actionClass}{a.adapter ? ` · ${a.adapter}` : ''}</span><span className="title">{taskWords(a.summary ?? '')}</span></>}
        {a.kind?.custom && <span className="chip off" title={tr('这个写入操作不在操作目录中（工作区仓库的 .claude/actions）。目录外的操作始终需要你批准；同一形式多次出现后，可以加入目录。', 'This write is in no entry of the action catalog (.claude/actions in the workspace repo). A write outside the catalog always waits for you; a shape that keeps coming back can be added to it.')}>{tr('目录外', 'Not in catalog')}</span>}
        {a.declared && <span className="chip bad" title={tr('Agent 申报的内容与实际要发送的不一致，展开详情可对比两段内容', 'What the session proposed differs from what it sends; open Details to see both')}>{tr('与申报内容不一致', 'Differs from its proposal')}</span>}
        {a.lineMismatch && <span className="chip bad" title={tr(`这次推送是在发布线 ${a.lineMismatch.folderLine} 的目录（ports/${a.lineMismatch.folderLine}/）中执行的，但推送的分支 ${a.lineMismatch.branch} 不属于这条发布线。批准前请确认没有推错。`, `This push runs in the folder of release line ${a.lineMismatch.folderLine} (ports/${a.lineMismatch.folderLine}/), but the branch it pushes, ${a.lineMismatch.branch}, belongs to another line. Check it before you approve.`)}>{tr('目录与分支不属于同一条发布线', 'Folder and branch are different release lines')}</span>}
        <PatchChips a={a} />
        {pending && <AutoChip a={a} />}
        {pending && a.followUp && <span className="chip off" title={tr('这是 LazyWhale 按计划唤醒 Agent 跟进后提出的，并不是对方有新消息', 'The session put this up after a LazyWhale follow-up woke it; nothing new came in from the other side')}>{tr('跟进提醒', 'Follow-up')}</span>}
        {!pending && <span className={`chip ${a.state === 'rejected' || a.state === 'refused' ? 'bad' : a.state === 'executed' ? 'ok' : 'off'}`}>{({ approved: tr('已批准', 'Approved'), rejected: tr('已拒绝', 'Rejected'), executed: tr('已执行', 'Executed'), expired: tr('已过期', 'Expired'), refused: tr('被硬性规则拒绝', 'Refused by hard rule'), superseded: tr('已作废（有新版本）', 'Superseded (newer version)'), withdrawn: a.restorable ? tr('LazyWhale 已撤下', 'Taken down by LazyWhale') : tr('Agent 已撤回', 'Withdrawn by session'), ignored: tr('你已忽略', 'You ignored it'), redirected: tr('你选了其他做法', 'You chose another way'), stale: tr('已过时', 'Out of date'), pending: '' } as const)[a.state]}</span>}
        <span className="grow" />
        <span className="card-when">{fmtAgo(a.createdAt, now)} · <span className="mono">{a.id}</span></span>
      </header>
      {!inChain && <TicketLine t={a.ticket} />}
      {/* News that changes this card is the first thing to read; news that changed nothing is under Details. */}
      {a.news && ((pending && newsWarn(a)) || (!pending && a.restorable)) && <NewsBlock a={a} />}
      {pending && !inChain && a.after && a.after.length > 0 && (locked.length > 0 || a.premiseChanged) && <OrderLine a={a} />}
      {asks.length > 0 && !inChain && (
        <p className="order-line small locked">
          <b>{tr('请先回答：', 'Answer first: ')}</b>
          {asks.map((q) => `"${short(q.question, 90)}"`).join(tr('、', ', '))}
          <span className="you-ink"> {tr('这张卡片的内容取决于这个回答。你回答后，Agent 会据此核对这张卡片。', 'What this card sends depends on the answer. Once you answer, the session checks this card against it.')}</span>
          {!force && <> <button type="button" className="linky plainbtn" onClick={() => setForce(true)}>{tr('不等了，直接批准', 'Approve anyway')}</button></>}
        </p>
      )}
      {a.prior && <PriorLine p={a.prior} />}
      <dl className="lines">
        {background && <><dt>{tr('为什么现在需要', 'Why now')}</dt><dd>{background}</dd></>}
        <dt>{tr('批准后会发生什么', 'What happens')}</dt><dd>{doesOf(a)}</dd>
      </dl>
      {(shown || editing) && (
        <div className="sent">
          <p className="sec-h">
            {isText || rd.text ? tr('将要发送的内容', 'What goes out') : tr('将要执行的内容', 'What runs')}
            {a.targetUrl && <a className="linky small" href={safeHref(a.targetUrl)} target="_blank" rel="noopener noreferrer" title={a.targetLabel ?? a.target ?? undefined}>{LINK_LABEL().find(([re]) => re.test(a.targetUrl!))?.[1] ?? tr('打开原文位置', 'Open original')} ↗</a>}
            {(isText || rd.machine) && !editing && <button type="button" className="linky small plainbtn" onClick={() => setShowRaw((v) => !v)}>{showRaw ? (rd.machine && !rd.text ? tr('收起原文', 'Hide raw text') : tr('查看预览', 'Show preview')) : tr('查看原文', 'Show raw text')}</button>}
          </p>
          {editing ? (
            <VoiceTextarea draft={editKey} className="payload-edit" value={text} onChange={setEdit} rows={Math.min(18, Math.max(4, text.split('\n').length + 1))} aria-label={tr('将要发送的内容', 'Text to send')} />
          ) : folded ? (
            fields ? <FieldTable fields={fields} /> : <p className="dim small">{tr('这是一段供程序读取的数据（JSON），没有可读的预览。点「查看原文」展开。', 'This is data for a program (JSON) with no readable preview. Open it with "Show raw text".')}</p>
          ) : (isText || rd.text) && !showRaw ? (
            <div className={`payload rendered ${long && !full ? 'clamp' : ''}`}><Markdown text={rd.text ?? asPosted(slack ?? shown)} /></div>
          ) : (
            <pre className={`payload ${long && !full ? 'clamp' : ''}`}>{shown}</pre>
          )}
          {long && !editing && !folded && <button type="button" className="linky small plainbtn" onClick={() => setFull((v) => !v)}>{full ? tr('收起', 'Show less') : tr('展开全文', 'Show all of it')}</button>}
        </div>
      )}
      <Findings claims={a.claims} confidence={pctRange([a])} />
      {a.choice && pending && !editing && !rejecting && (
        <div className="choice">
          <p className="choice-q"><span className="choice-tag">{tr('需要你选择', 'Your call')}</span>{a.choice.question}</p>
          {a.choice.options.map((o, i) => (
            <div key={i} className="choice-opt">
              <button className={`btn ${o.recommended && !(o.sends && locked.length) ? 'you' : ''}`} type="button" disabled={o.sends && locked.length > 0} title={o.sends && locked.length ? LOCK_TITLE(locked) : undefined} onClick={() => choose.mutate({ id: a.id, option: i, label: o.label })}>{o.label}</button>
              <span className="dim small">{o.recommended ? tr('Agent 推荐 ·', 'Session recommends · ') : ''}{o.sends ? tr('发送上面这条内容', 'Sends the text above') : tr('不发送这条，Agent 会按此重新处理', 'Does not send this; the session redoes it this way')}{o.description ? ` · ${o.description}` : ''}</span>
            </div>
          ))}
        </div>
      )}
      {a.result && <pre className="payload result">{a.result}</pre>}
      {a.chosen && !pending && <p className="dim small">{tr('你选了：', 'You chose: ')}{a.chosen}</p>}
      {a.rejectReason && <p className="dim small">{a.state === 'rejected' ? tr('拒绝原因：', 'Reject reason: ') : ''}{a.rejectReason}</p>}
      {!pending && (a.restorable || (showTask && a.taskId)) && <div className="btns">{a.restorable && <Restore id={a.id} />}<span className="grow" />{showTask && <GoTask id={a.taskId} />}</div>}
      {pending && (
        <div className="btns">
          {editing ? (
            <>
              <button className="btn you" type="button" disabled={locked.length > 0} title={locked.length ? LOCK_TITLE(locked) : undefined} onClick={() => decide.mutate({ id: a.id, decision: 'approve', editedPayload: text }, decided)}>{tr('按修改后的内容批准', 'Approve as edited')}</button>
              <button className="btn" type="button" onClick={() => discardBox(editKey)}>{tr('取消修改', 'Cancel edit')}</button>
            </>
          ) : rejecting ? (
            <>
              <button className="btn" type="button" onClick={() => { discardBox(rejectKey); setRejecting(false); }}>{tr('取消', 'Never mind')}</button>
              <ReplyBox draft={rejectKey} className="wide" placeholder={tr('说明原因（会转告 Agent，可不填）', 'Why not (the session is told; optional)')} sendLabel={tr('拒绝', 'Reject')} allowEmpty autoFocus
                always onSend={(r, always) => decide.mutateAsync({ id: a.id, decision: 'reject', reason: r, always }, decided).then(() => true, () => false)} />
            </>
          ) : (
            <>
              {!a.choice && <button className={`btn ${newsWarn(a) || locked.length || a.premiseChanged || held ? '' : 'you'}`} type="button" disabled={locked.length > 0 || held} title={locked.length ? LOCK_TITLE(locked) : held ? tr('请先回答上面的问题', 'Answer the question above first') : undefined} onClick={() => { if (okToApprove(a)) decide.mutate({ id: a.id, decision: 'approve' }, decided); }}>{approveLabel(a)}</button>}
              {a.tool !== 'lazywhale' && <button className="btn" type="button" onClick={() => { setFull(true); setEdit(a.payload); }}>{tr('修改后批准', 'Edit, then approve')}</button>}
              <button className="btn" type="button" onClick={() => setRejecting(true)}>{tr('拒绝', 'Reject')}</button>
              <button className="btn quiet" type="button" title={tr('你已经在会话中自行处理：收起卡片，不通知 Agent', 'You already handled it in the session yourself: the card is put away and the session is not told')} onClick={() => ignore.mutate(`action:${a.id}`)}>{tr('我自己处理了', 'Did it myself')}</button>
              <DeferButton id={`action:${a.id}`} />
              <span className="grow" />
              {showTask && <GoTask id={a.taskId} />}
            </>
          )}
        </div>
      )}
      {pending && conflicts.map((c, i) => <p key={i} className="brief-conflict"><b>{tr('LazyWhale：与你之前的说法不一致：', 'LazyWhale: not what you said before: ')}</b>{c.text} <MemoryLink id={c.id} name={c.name} />
        {!editing && !rejecting && <button type="button" className="btn sm bad conflict-reject" disabled={decide.isPending} title={tr('直接拒绝这张卡片，并将这一条作为原因告诉 Agent', 'Reject this card now, and tell the session this as the reason')}
          onClick={() => decide.mutate({ id: a.id, decision: 'reject', reason: tr(`与我之前的说法不一致：${c.text}（记忆 ${c.name}）`, `Not what I said before: ${c.text} (note ${c.name})`) }, decided)}>{tr('以此理由拒绝', 'Reject for this reason')}</button>}</p>)}
      {lazywhale && <p className={`lazywhale-line rec-${a.brief!.recommend}`} title={tr('LazyWhale 让另一个模型审阅了这张卡片。它只看卡片本身，不了解任务的全部经过。', 'LazyWhale read this card with a second model. It saw the card only, not the whole task.')}><b>{tr('LazyWhale 复核：', "LazyWhale's check: ")}</b>{byTitle(lazywhale, a)}</p>}
      <details className="raw">
        <summary className="small">{tr('详情', 'Details')}</summary>
        {pending && <FreshLine id={`action:${a.id}`} fresh={a.fresh} actionId={a.id} rechecking={a.rechecking} />}
        <p className="small dim"><Trust a={a} /> {a.reason}</p>
        {pending && a.after && a.after.length > 0 && !(locked.length > 0 || a.premiseChanged) && <OrderLine a={a} />}
        {pending && a.earlier && (
          <div className="follow-line small">
            <span className="dim">{tr(`你上次在这里发送的内容（${fmtAgo(a.earlier.at, now)}，${a.earlier.id}）：`, `Last sent here (${fmtAgo(a.earlier.at, now)}, ${a.earlier.id}): `)}{a.earlier.url ? <a className="linky" href={safeHref(a.earlier.url)} target="_blank" rel="noopener noreferrer">{short(a.earlier.text, 160)}</a> : short(a.earlier.text, 160)}</span>
          </div>
        )}
        {a.news && pending && !newsWarn(a) && <NewsBlock a={a} />}
        {a.why && a.why !== background && <p className="why">{taskWords(a.why ?? '')}</p>}
        {a.command && <pre className="cmd" title={tr('Agent 将要执行的命令', 'The command the session will run')}>{a.command}</pre>}
        {a.declared && (
          <>
            <p className="small dim">{tr('Agent 申报的是下面这段内容，与实际要发送的不一致：', "The session's proposal said this, which is not what the call sends:")}</p>
            <pre className="payload">{a.declared}</pre>
          </>
        )}
      </details>
    </article>
  );
}

/** That this card goes out after others, and what that means for it now. */
function OrderLine({ a }: { a: ActionItem }) {
  const locked = lockedBy(a);
  return (
    <p className={`order-line small ${locked.length ? 'locked' : a.premiseChanged ? 'moved' : ''}`}>
      <b>{tr('顺序：', 'Order: ')}</b>
      {tr('这张需要在', 'This goes out after ')}{a.after!.map((x, i) => <span key={x.id}>{i > 0 && tr('、', ', ')}<span className="mono">{x.id}</span><span className="dim">{tr(`（${ORDER_STATE(x.state, x.failed)}）`, ` (${ORDER_STATE(x.state, x.failed)})`)}</span></span>)}{tr(' 之后发送。', '.')}
      {locked.length > 0 ? <span className="you-ink"> {tr(`请先决定 ${locked.join('、')}，之后才能批准这张；你现在可以拒绝它。`, `Decide ${locked.join(', ')} first, then this one can be approved; it can be rejected now.`)}</span>
        : a.premiseChanged ? <span className="you-ink"> {tr('前面有卡片被拒绝、撤回或修改，这张的内容可能不再准确，请查看后再批准。', 'One of them was rejected, withdrawn or edited, so what this says may no longer hold: read it before you approve.')}</span>
        : <span className="dim"> {tr('批准后，会等它们成功发出再发送。', 'Once approved it is sent after they went out and worked.')}</span>}
    </p>
  );
}

/**
 * One card for the steps of one piece of work: cards of a task that go out one after the other (a push, the PR text
 * that describes it, the comment that says it is pushed). They are one decision, so they are one card: the situation
 * once, the steps in order, one button. A step opens to its own card, where it can be edited or rejected alone.
 * A decision the session put on one of the steps is the card's decision: an option that sends approves every step.
 */
export function ChainCard({ acts, showTask = true }: { acts: ActionItem[]; showTask?: boolean }) {
  const hiddenSet = useUi((s) => s.hidden);
  const snap = useSnapshot().data;
  const now = useNow(30_000);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rejectKey = `reject-chain:${acts.map((a) => a.id).join(',')}`;
  const [rejecting, setRejecting] = useState(() => getDraft(rejectKey) !== null);
  const live = acts.filter((a) => a.state === 'pending' && !hiddenSet.has(`action:${a.id}`));
  if (!live.length) return null;
  if (live.length === 1) return <ActionCard a={live[0]!} showTask={showTask} />;
  const first = live[0]!;
  const title = snap?.tasks.find((t) => t.id === first.taskId)?.title ?? first.summary;
  const asker = live.find((a) => a.choice) ?? null;
  const background = live.map(backgroundOf).find(Boolean) ?? null;
  const seen = new Set<string>();
  const claims = live.flatMap((a) => a.claims).filter((c) => !seen.has(c.claim) && !!seen.add(c.claim));
  const warn = live.filter(newsWarn);
  const moved = live.filter((a) => a.premiseChanged);
  const ids = live.map((a) => a.id);
  /** Every step, in order; with a decision on one of them, that step goes out by the option picked. */
  const send = async (option?: number) => {
    if (warn.length && !confirm(tr(`${warn.map((a) => a.id).join('、')} 有新消息，LazyWhale 认为可能需要修改或不必再发。仍要全部批准吗？`, `${warn.map((a) => a.id).join(', ')} got new messages and LazyWhale thinks they may need to change or be dropped. Approve all anyway?`))) return;
    if (!confirm(tr(`以你的名义按顺序发送这 ${live.length} 步？\n${ids.join(' → ')}`, `Send these ${live.length} steps under your name, in order?\n${ids.join(' → ')}`))) return;
    setBusy(true);
    const left = new Set(ids);
    for (const id of left) hideItem(`action:${id}`);
    try {
      const at = asker ? live.indexOf(asker) : live.length;
      const before = live.slice(0, at).map((a) => a.id), after = live.slice(at + 1).map((a) => a.id);
      if (before.length && (await approveMany(before, left)).failed.length) throw new Error(tr('前面的步骤未能批准，后面的没有发送', 'An earlier step could not be approved, so the later ones were not sent'));
      if (asker) { await api.choose(asker.id, option!); left.delete(asker.id); }
      if (after.length) await approveMany(after, left);
    } catch (e) { toast(errorText(e), true); } finally { for (const id of left) unhideItem(`action:${id}`); setBusy(false); }
  };
  const other = async (option: number, label: string) => {
    setBusy(true);
    hideItem(`action:${asker!.id}`);
    try { await api.choose(asker!.id, option); toast(tr(`已选择：${label}。Agent 会按此重新处理；其余步骤保留，等待它更新`, `Chose: ${label}. The session redoes it this way; the other steps stay until it updates them`)); }
    catch (e) { unhideItem(`action:${asker!.id}`); toast(errorText(e), true); } finally { setBusy(false); }
  };
  const rejectAll = async (reason: string): Promise<boolean> => {
    setBusy(true);
    const left = new Set(ids);
    for (const id of left) hideItem(`action:${id}`);
    try {
      for (const id of ids) { await api.decide(id, 'reject', { reason }); left.delete(id); }
      toast(tr(`已拒绝 ${ids.length} 步`, `Rejected ${ids.length} steps`));
      discardBox(rejectKey); setRejecting(false);
      return true;
    } catch (e) { toast(errorText(e), true); return false; } finally { for (const id of left) unhideItem(`action:${id}`); setBusy(false); }
  };
  const notes = live.map((a) => ({ a, text: whaleText(a) })).filter((x) => x.text);
  const conflicts = live.flatMap((a) => (a.brief?.conflicts ?? []).map((c) => ({ a, c })));
  return (
    <article className="card action chain you" aria-label={tr(`合并卡片 ${ids.join('、')}`, `Steps ${ids.join(', ')}`)}>
      <header className="card-h">
        {showTask && first.taskId && <TaskLink id={first.taskId} />}
        <span className="title">{title}</span>
        <span className="chip">{tr(`${live.length} 步`, `${live.length} steps`)}</span>
        <span className="grow" />
        <span className="card-when">{fmtAgo(first.createdAt, now)} · <span className="mono">{ids.join(' → ')}</span></span>
      </header>
      <TicketLine t={live.find((a) => a.ticket)?.ticket} />
      {warn.map((a) => <NewsBlock key={a.id} a={a} />)}
      {moved.length > 0 && <p className="order-line small moved"><span className="you-ink">{tr(`${moved.map((a) => a.id).join('、')} 之前有步骤被拒绝、撤回或修改，内容可能不再准确，请展开查看后再发送。`, `A step before ${moved.map((a) => a.id).join(', ')} was rejected, withdrawn or edited, so what it says may no longer hold: open it before you send.`)}</span></p>}
      <dl className="lines">
        {background && <><dt>{tr('背景', 'Background')}</dt><dd>{background}</dd></>}
        <dt>{tr('将要执行', 'Does')}</dt>
        <dd>
          <ol className="steps">{live.map((a) => (
            <li key={a.id}>
              <button type="button" className="plainbtn step" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)} title={tr('展开查看这一步的原文，可以单独修改或拒绝', 'Open this step: its text, and Edit or Reject for it alone')}>
                {a.what && <Verb verb={a.what.verb} />}<span>{doesOf(a)}</span><span className="dim small" aria-hidden>{open === a.id ? ' ▾' : ' ▸'}</span>
              </button>
            </li>
          ))}</ol>
        </dd>
      </dl>
      {open && live.some((a) => a.id === open) && <div className="digest-detail"><ActionCard a={live.find((a) => a.id === open)!} showTask={false} inChain /></div>}
      <Findings claims={claims} confidence={pctRange(live)} />
      {asker && !rejecting && (
        <div className="choice">
          <p className="choice-q"><span className="choice-tag">{tr('需要你选择', 'Your call')}</span>{asker.choice!.question}</p>
          {asker.choice!.options.map((o, i) => (
            <div key={i} className="choice-opt">
              <button className={`btn ${o.recommended ? 'you' : ''}`} type="button" disabled={busy} onClick={() => void (o.sends ? send(i) : other(i, o.label))}>{o.label}</button>
              <span className="dim small">{o.recommended ? tr('Agent 推荐 ·', 'Session recommends · ') : ''}{o.sends ? tr(`按顺序发送这 ${live.length} 步`, `Sends these ${live.length} steps in order`) : tr('不发送这一步，Agent 会按此重新处理', 'Does not send that step; the session redoes it this way')}{o.description ? ` · ${o.description}` : ''}</span>
            </div>
          ))}
        </div>
      )}
      <div className="btns">
        {rejecting ? (
          <>
            <button className="btn" type="button" onClick={() => { discardBox(rejectKey); setRejecting(false); }}>{tr('取消', 'Never mind')}</button>
            <ReplyBox draft={rejectKey} className="wide" placeholder={tr(`说明原因（${live.length} 步都会拒绝，原因会转告 Agent，可不填）`, `Why not (all ${live.length} steps are rejected; the session is told; optional)`)} sendLabel={tr('全部拒绝', 'Reject all')} allowEmpty autoFocus onSend={(r) => rejectAll(r)} />
          </>
        ) : (
          <>
            {!asker && <button className={`btn ${warn.length || moved.length ? '' : 'you'}`} type="button" disabled={busy} onClick={() => void send()}>{tr(`全部批准（${live.length} 步）`, `Approve all (${live.length} steps)`)}</button>}
            <button className="btn" type="button" disabled={busy} onClick={() => setOpen(open ? null : first.id)} title={tr('展开某一步，单独修改或拒绝', 'Open a step to edit or reject it alone')}>{tr('逐步查看', 'Step by step')}</button>
            <button className="btn" type="button" disabled={busy} onClick={() => setRejecting(true)}>{tr('全部拒绝', 'Reject all')}</button>
            <span className="grow" />
            {showTask && <GoTask id={first.taskId} />}
          </>
        )}
      </div>
      {conflicts.map(({ a, c }, i) => <p key={i} className="brief-conflict"><b>{tr(`LazyWhale（${a.id}）：与你之前的说法不一致：`, `LazyWhale (${a.id}): not what you said before: `)}</b>{c.text} <MemoryLink id={c.id} name={c.name} /></p>)}
      {notes.map(({ a, text }) => <p key={a.id} className={`lazywhale-line rec-${a.brief!.recommend}`}><b>LazyWhale{tr(`（${a.id}）：`, ` (${a.id}): `)}</b>{text}</p>)}
    </article>
  );
}

/** The cards of a queue: review digests, steps that are one piece of work as one card, and the rest one by one. */
export function Entries({ items, actions, showTask = true }: { items: QueueItem[]; actions: Map<string, ActionItem>; showTask?: boolean }) {
  return <>{withDigests(items, actions).map((x) => x.kind === 'digest' ? <ReviewDigestCard key={`d:${x.d.task}`} d={x.d} actions={actions} showTask={showTask} />
    : x.kind === 'chain' ? <ChainCard key={`c:${x.acts[0]!.id}`} acts={x.acts} showTask={showTask} />
    : <QueueCard key={x.q.id} item={x.q} action={actions.get(String(x.q.meta?.actionId ?? ''))} showTask={showTask} />)}</>;
}

/**
 * The "Follow up" box on a waiting card: whether its task stays open, and LazyWhale follows it up, once the session's own
 * part is done and what is left is someone else's (the author changes the PR, the other side answers). Unticked, the
 * task ends there and its checkout is cleaned up. It is the task's setting: every card of the task shows the same.
 */
export function FollowBox({ task }: { task: string | null | undefined }) {
  const t = useSnapshot().data?.tasks.find((x) => x.id === task);
  const [busy, setBusy] = useState(false);
  if (!task || !t || t.resident || !['running', 'waiting', 'sleeping'].includes(t.state)) return null;
  const keep = t.follow.keep;
  const set = (on: boolean) => { setBusy(true); void api.follow(task, { keep: on }).catch((e) => toast(errorText(e), true)).finally(() => setBusy(false)); };
  return (
    <label className="follow-box small" title={keep
      ? tr('已勾选：这部分发出后任务继续保留，LazyWhale 会按时继续跟进（代码目录也会保留）。', 'Ticked: after this goes out the task stays, and LazyWhale follows it up when the time comes (its checkout stays too).')
      : tr('未勾选：这部分完成、只剩他人的事项时，任务就会结束并清理；对方再发消息或再次请你评审时，会新建任务。', 'Not ticked: once its part is done and only other people\'s part is left, the task ends and is cleaned up; a new message or review request starts a new task.')}>
      <input type="checkbox" checked={keep} disabled={busy} onChange={(e) => set(e.target.checked)} />
      {tr('跟进', 'Follow up')}
    </label>
  );
}

/** How a card that another goes after stands, in a word. */
const ORDER_STATE = (s: ActionItem['state'], failed?: boolean) => (failed ? tr('发送失败', 'failed to send') : s === 'pending' ? tr('待批准', 'waiting for you') : s === 'approved' ? tr('已批准，尚未发出', 'approved, not sent yet') : s === 'executed' ? tr('已发出', 'sent') : STATE_DONE[s] ?? s);

const VERDICT: Record<DigestPr['verdict'], [string, string]> = byLang(
  { approve: ['Approve', 'ok'], request_changes: ['Request changes', 'bad'], comment: ['仅评论', 'off'] },
  { approve: ['Approve', 'ok'], request_changes: ['Request changes', 'bad'], comment: ['Comment only', 'off'] },
);
const STATE_DONE: Partial<Record<ActionItem['state'], string>> = byLang<Partial<Record<ActionItem['state'], string>>>(
  { approved: '已批准', executed: '已发出', rejected: '已拒绝', withdrawn: '已撤回', ignored: '已忽略', stale: '已过时', superseded: '有新版本', redirected: '已改用其他做法', refused: '被硬性规则拒绝', expired: '已过期' },
  { approved: 'Approved', executed: 'Sent', rejected: 'Rejected', withdrawn: 'Withdrawn', ignored: 'Ignored', stale: 'Out of date', superseded: 'Newer version', redirected: 'Changed approach', refused: 'Refused by hard rule', expired: 'Expired' },
);

/**
 * One card for a review task's PR actions (one ticket, several repos and release branches): the problem, the change,
 * the review's conclusion, every PR by repo and branch with its verdict, and LazyWhale's recommendation.
 */

export function ReviewDigestCard({ d, actions, showTask = true }: { d: ReviewDigest; actions: Map<string, ActionItem>; showTask?: boolean }) {
  const decide = useDecide();
  const hiddenSet = useUi((s) => s.hidden);
  const [open, setOpen] = useState<string | null>(null);
  // Keyed by the digest's actions, not the task: a reason begun for one round never opens on the task's next one.
  const rejectKey = `reject-all:${d.task}:${d.actionIds.join(',')}`;
  const [rejecting, setRejecting] = useState(() => getDraft(rejectKey) !== null);
  const [busy, setBusy] = useState(false);
  const now = useNow(30_000);
  const acts = d.actionIds.map((id) => actions.get(id)).filter((a): a is ActionItem => !!a);
  const live = acts.filter((a) => a.state === 'pending' && !hiddenSet.has(`action:${a.id}`));
  // The message to the author that goes out after the reviews: decided with them, sent last.
  const after = digestExtras(d, actions).filter((a) => !hiddenSet.has(`action:${a.id}`));
  if (!live.length) return null;
  /** True when every decision went through (the reject-all box then empties); false keeps its reason. */
  const all = async (decision: 'approve' | 'reject', reason?: string, only: 'all' | 'first' = 'all'): Promise<boolean> => {
    // Approve all leaves out what follows the reviews once the reviews changed (see `moved`); Reject all takes everything.
    // A card with a choice is not approved for you: Approve all leaves it, Reject all takes it.
    const todo = only === 'first' || (decision === 'approve' && acts.some((a) => a.state === 'rejected' || !!a.editedPayload)) ? [...live] : decision === 'approve' ? [...live, ...after.filter((a) => !a.choice)] : [...live, ...after];
    const flagged = todo.filter(newsWarn);
    if (decision === 'approve' && flagged.length && !confirm(tr(`${flagged.map((a) => a.id).join('、')} 所属的任务有新消息，LazyWhale 认为可能需要修改或不必再发。仍要全部批准吗？`, `The task of ${flagged.map((a) => a.id).join(', ')} got new messages and LazyWhale thinks they may need to change or be dropped. Approve all anyway?`))) return false;
    if (decision === 'approve' && !confirm(tr(`以你的名义发送这 ${todo.length} 个操作（${verbLine(todo)}）？\n${todo.map((a) => a.id).join('、')}`, `Send these ${todo.length} under your name (${verbLine(todo)})?\n${todo.map((a) => a.id).join(', ')}`))) return false;
    setBusy(true);
    // The card leaves the queue at the click, like a single card does. What fails comes back.
    const left = new Set(todo.map((a) => a.id));
    for (const id of left) hideItem(`action:${id}`);
    try {
      if (decision === 'approve') await approveMany(todo.map((a) => a.id), left);
      else { for (const a of todo) { await api.decide(a.id, decision, { reason }); left.delete(a.id); } toast(tr(`已拒绝 ${todo.length} 个`, `Rejected ${todo.length}`)); }
      discardBox(rejectKey);
      setRejecting(false);
      return true;
    } catch (e) { for (const id of left) unhideItem(`action:${id}`); toast(errorText(e), true); return false; } finally { setBusy(false); }
  };
  // What approving does, in plain words and from the actions themselves (no model): which review goes on which PR.
  // The reviews changed after the session wrote what follows them: one was rejected, or you edited its text. What
  // follows may no longer be true ("all three are approved"), so it is not sent with Approve all: you look at it first.
  const moved = acts.some((a) => a.state === 'rejected' || !!a.editedPayload);
  const first = live, then = after.filter((a) => !a.choice), asks = after.filter((a) => !!a.choice);
  // What approving does, from the actions themselves (no model): each act as its fixed word, with how many.
  const chips = (list: ActionItem[]) => verbCounts(list).map(([v, n]) => <Verb key={v} verb={v} count={n} />);
  return (
    <article className="card digest you" aria-label={tr(`${d.task} 评审汇总`, `${d.task} review digest`)}>
      <header className="card-h">
        {showTask && <TaskLink id={d.task} />}
        <span className="chip">{tr('评审汇总', 'Review digest')}</span>
        <span className="digest-verbs">{chips(first)}{after.length > 0 && <><span className="dim" aria-hidden>→</span>{chips(after)}</>}</span>
        <Rec r={d.recommend} why={d.reason} />
        {acts.some((a) => a.prior) && <span className="chip off">{tr('再次评审', 'Re-review')}</span>}
        <span className="dim small">{after.length ? tr(`${live.length + after.length} 个操作等你决定`, `${live.length + after.length} actions wait for you`) : tr(`${d.prs.length} 个 PR，${live.length} 个等你决定`, `${d.prs.length} ${d.prs.length === 1 ? 'PR' : 'PRs'}, ${live.length} your call`)}</span>
        <span className="grow" />
        <span className="card-when">{fmtAgo(d.at, now)}</span>
      </header>
      <TicketLine t={acts.find((a) => a.ticket?.key === d.ticket)?.ticket ?? (d.ticket ? { key: d.ticket, url: d.ticketUrl ?? '', title: null, status: null, statusCategory: null, assignee: null } : null)} />
      <p className="small dim digest-note">{tr('将以你的名义按上面的顺序发送。每一行的「详情」中可以看到全文；未经批准，任何内容都不会发出。', 'Sent under your name, in the order above. “Details” on each row shows it in full; nothing is sent unless you approve.')}</p>
      <dl className="digest-sec">
        <dt>{tr('问题', 'Problem')}</dt><dd>{d.problem}</dd>
        <dt>{tr('改动', 'Change')}</dt><dd>{d.change.length > 1 ? <ul>{d.change.map((c, i) => <li key={i}>{c}</li>)}</ul> : d.change[0]}</dd>
        <dt>{tr('评审结论', 'Review verdict')}</dt><dd>{d.verdict}</dd>
      </dl>
      <div className="digest-prs">
        {/* Step 1: the reviews. Each action is one row: where it goes and what it does, what it touches, then a line of why. */}
        <section className="digest-group">
          <header className="digest-group-h">
            <b>{after.length > 0 ? tr('第 1 步 · 代码评审', 'Step 1 · Code review') : tr('代码评审', 'Code review')}</b>
            <span className="dim small">{after.length > 0 ? tr(`${d.prs.length} 个 · 先发送`, `${d.prs.length} · sent first`) : tr(`${d.prs.length} 个`, `${d.prs.length}`)}</span>
          </header>
          {d.prs.map((p) => {
            const a = actions.get(p.actionId);
            const pending = a?.state === 'pending' && !hiddenSet.has(`action:${p.actionId}`);
            const [vl, vt] = VERDICT[p.verdict];
            const name = `${p.repo.split('/')[1] ?? p.repo} #${p.n}`;
            // Will not be sent (withdrawn, out of date, rejected, no longer there): one grey line, nothing to read.
            const gone = !pending && !(a && ['approved', 'executed', 'pending'].includes(a.state));
            return (
              <div key={p.actionId} className={`digest-item ${gone ? 'gone' : ''}`}>
                <div className="digest-row">
                  <span className="digest-verb">{a?.what ? <Verb verb={a.what.verb} title={a.actionClass} /> : <span className={`chip verb ${vt}`}>{vl}</span>}</span>
                  <div className="digest-main">
                    <div className="digest-line">
                      {p.url ? <a className="linky digest-obj" href={safeHref(p.url)} target="_blank" rel="noopener noreferrer">{name}</a> : <span className="digest-obj">{name}</span>}
                      <span className="chip off mono" title={p.base}>{shortBranch(p.base)}</span>
                      {p.additions !== null && <span className="dim small mono">+{p.additions}/−{p.deletions}</span>}
                      {a && !gone && <PatchChips a={a} />}
                    </div>
                    {p.note && !gone && <div className="small digest-note">{p.note}</div>}
                  </div>
                  <span className="digest-btns">
                    {pending ? (
                      <>
                        <button type="button" className={`btn sm ${a && newsWarn(a) ? '' : 'you'}`} onClick={() => { if (!a || okToApprove(a)) decide.mutate({ id: p.actionId, decision: 'approve' }); }}>{a ? approveLabel(a) : tr('批准', 'Approve')}</button>
                        <button type="button" className={`btn sm ${open === p.actionId ? 'on' : ''}`} aria-expanded={open === p.actionId} title={tr('查看将要发送的原文，可以修改或拒绝这一个', 'See the text to be sent, edit it, or reject this one')} onClick={() => setOpen(open === p.actionId ? null : p.actionId)}>{open === p.actionId ? tr('收起 ▴', 'Close ▴') : tr('详情 ▾', 'Details ▾')}</button>
                      </>
                    ) : <span className="chip off">{a ? STATE_DONE[a.state] ?? a.state : '—'}</span>}
                  </span>
                </div>
                {a?.prior && pending && open !== p.actionId && <PriorLine p={a.prior} />}
                {open === p.actionId && a && <div className="digest-detail"><ActionCard a={a} showTask={false} /></div>}
              </div>
            );
          })}
        </section>
        {after.length > 0 && (
          <>
            <div className="digest-then small dim" aria-hidden>↓ {tr('第 1 步发出后', 'once step 1 is sent')}</div>
            <section className="digest-group">
              <header className="digest-group-h">
                <b>{after.every((a) => /^(chat|mail)\./.test(a.actionClass)) ? tr('第 2 步 · 通知', 'Step 2 · Notify') : tr('第 2 步 · 后续操作', 'Step 2 · What follows')}</b>
                <span className="dim small">{tr(`${after.length} 个 · 根据上面的评审撰写`, `${after.length} · written from the reviews above`)}</span>
                {moved && <span className="chip you" title={tr('上面有评审被你拒绝或修改过，这些内容可能不再准确。它们不会随「全部批准」发出，请逐个查看后再批准。', 'A review above was rejected or edited by you, so these may no longer be accurate. They are not sent with Approve all: look at each before you approve it.')}>{tr('上面有变化，可能需要修改', 'The reviews changed: these may need an edit')}</span>}
              </header>
              {after.map((a) => (
                <div key={a.id} className="digest-item">
                  <div className="digest-row">
                    <span className="digest-verb">{a.what ? <Verb verb={a.what.verb} title={a.actionClass} /> : <span className="chip off">{a.actionClass}</span>}</span>
                    <div className="digest-main">
                      <div className="digest-line">
                        {a.what?.url ? <a className="linky digest-obj" href={safeHref(a.what.url)} target="_blank" rel="noopener noreferrer">{a.what.object}</a> : <span className="digest-obj">{a.what?.object ?? a.targetLabel ?? a.target}</span>}
                        {a.what?.extra && <span className="dim small">{a.what.extra}</span>}
                      </div>
                      <div className="small digest-note">{a.brief?.summary ?? short(a.payload, 160)}</div>
                    </div>
                    <span className="digest-btns">
                      {a.choice
                        ? <button type="button" className="btn sm" title={tr('这张需要你选择一项：选项在详情中', 'This one needs your choice: the options are under Details')} onClick={() => setOpen(a.id)}>{tr('需要你选择', 'Your choice')}</button>
                        : <button type="button" className={`btn sm ${moved || newsWarn(a) || lockedBy(a).length ? '' : 'you'}`} disabled={lockedBy(a).length > 0} title={lockedBy(a).length ? LOCK_TITLE(lockedBy(a)) : undefined} onClick={() => { if (okToApprove(a)) decide.mutate({ id: a.id, decision: 'approve' }); }}>{approveLabel(a)}</button>}
                      <button type="button" className={`btn sm ${open === a.id ? 'on' : ''}`} aria-expanded={open === a.id} title={tr('查看将要发送的原文，可以修改或拒绝这一个', 'See the text to be sent, edit it, or reject this one')} onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? tr('收起 ▴', 'Close ▴') : tr('详情 ▾', 'Details ▾')}</button>
                    </span>
                  </div>
                  {open === a.id && <div className="digest-detail"><ActionCard a={a} showTask={false} /></div>}
                </div>
              ))}
            </section>
          </>
        )}
      </div>
      <p className={`brief-rec rec-${d.recommend}`}><b>{({ approve: tr('LazyWhale 建议全部批准：', 'LazyWhale recommends approving all: '), edit: tr('LazyWhale 建议修改后再批准：', 'LazyWhale recommends editing, then approving: '), reject: tr('LazyWhale 建议暂不发送：', 'LazyWhale recommends holding off: ') } as const)[d.recommend]}</b>{d.reason}</p>
      <div className="btns">
        {rejecting ? (
          <>
            <button className="btn" type="button" onClick={() => { discardBox(rejectKey); setRejecting(false); }}>{tr('取消', 'Never mind')}</button>
            <ReplyBox draft={rejectKey} className="wide" placeholder={tr('说明原因（会转告 Agent，可不填）', 'Why not (the session is told; optional)')} sendLabel={tr(`全部拒绝 ${live.length + after.length} 个`, `Reject all ${live.length + after.length}`)} allowEmpty autoFocus onSend={(r) => all('reject', r)} />
          </>
        ) : (
          <>
            {(() => { const go = moved ? first : [...first, ...then]; return (
              <button className="btn you" type="button" disabled={busy} onClick={() => void all('approve')} title={moved ? tr('上面的评审有变化，不包含「之后发出」的内容', 'The reviews changed, so what is sent after them is not included') : undefined}>
                {tr(`全部批准（${go.length}）`, `Approve all (${go.length})`)}{then.length > 0 && <span className="btn-sub">{moved ? verbLine(go) : tr(`第 1 步 ${first.length} 个 → 第 2 步 ${then.length} 个`, `step 1: ${first.length} → step 2: ${then.length}`)}</span>}
              </button>
            ); })()}
            {asks.length > 0 && <span className="small you-ink">{tr(`第 2 步还有 ${asks.length} 个需要你选择，不会随「全部批准」发出：${asks.map((a) => a.id).join('、')}`, `Step 2 has ${asks.length} more that ${asks.length === 1 ? 'needs' : 'need'} your choice, not sent with Approve all: ${asks.map((a) => a.id).join(', ')}`)}</span>}
            {then.length > 0 && !moved && <button className="btn" type="button" disabled={busy} onClick={() => void all('approve', undefined, 'first')}>{tr(`只批准第 1 步（${first.length}）`, `Only step 1 (${first.length})`)}</button>}
            <button className="btn" type="button" disabled={busy} onClick={() => setRejecting(true)}>{tr('全部拒绝', 'Reject all')}</button>
            <span className="grow" />
            {showTask && <GoTask id={d.task} />}
          </>
        )}
      </div>
    </article>
  );
}

/**
 * Queue items with the PR actions of one review folded into its digest card: the card takes the place of the first
 * of them, the rest are left out.
 */
/** A task's waiting DMs (no choice on them) ride on its review digest: decided with the reviews, sent after them. */
/** How many of each act a set of actions holds, in the order they first appear: [verb, count]. */
function verbCounts(list: ActionItem[]): [keyof typeof ACTION_VERBS, number][] {
  const m = new Map<keyof typeof ACTION_VERBS, number>();
  for (const a of list) { const v = a.what?.verb ?? 'other'; m.set(v, (m.get(v) ?? 0) + 1); }
  return [...m];
}
/** "2 Approve · 1 Request changes · 1 私信". */
const verbLine = (list: ActionItem[]) => verbCounts(list).map(([v, n]) => `${n} ${tr(ACTION_VERBS[v].zh, ACTION_VERBS[v].en)}`).join(' · ');

function digestExtras(d: ReviewDigest, actions: Map<string, ActionItem>): ActionItem[] {
  // What goes out after this card's reviews (ActionItem.after: said by the session, or the message LazyWhale itself takes
  // to follow two or more reviews). A card with a choice on it is among them: it is shown as a step, and decided by
  // its choice, never by Approve all.
  return [...actions.values()].filter((a) => a.taskId === d.task && a.state === 'pending' && !d.actionIds.includes(a.id) && (a.after ?? []).some((x) => d.actionIds.includes(x.id)))
    .sort((x, y) => x.createdAt.localeCompare(y.createdAt));
}

type Entry = { kind: 'item'; q: QueueItem } | { kind: 'digest'; d: ReviewDigest } | { kind: 'chain'; acts: ActionItem[] };
/**
 * Whether these cards' one-click approval is already on the page as a chain card's own button: a task group then
 * shows no second "Approve all" in its header (the two used to stand one above the other, with different rules).
 */
export function chainShown(items: QueueItem[], actions: Map<string, ActionItem>, chain: ActionItem[] | null): boolean {
  if (!chain) return false;
  const cards = withDigests(items, actions).filter((e): e is Extract<Entry, { kind: 'chain' }> => e.kind === 'chain');
  return cards.some((c) => chain.every((a) => c.acts.some((x) => x.id === a.id)));
}

/**
 * A task's cards in the order to read them: oldest first, except that a question some action rests on stands before
 * that action (the answer decides what the action sends).
 */
export function inOrder(items: QueueItem[], actions: Map<string, ActionItem>): QueueItem[] {
  const sorted = [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const needed = new Set(sorted.flatMap((q) => openAsks(actions.get(String(q.meta?.actionId ?? '')) ?? ({ state: 'executed' } as ActionItem)).map((x) => `ask:${x.id}`)));
  if (!needed.size) return sorted;
  const first = sorted.filter((q) => needed.has(q.id));
  const out: QueueItem[] = [];
  for (const q of sorted) {
    if (needed.has(q.id)) continue;
    const mine = openAsks(actions.get(String(q.meta?.actionId ?? '')) ?? ({ state: 'executed' } as ActionItem)).map((x) => `ask:${x.id}`);
    for (const f of first) if (mine.includes(f.id) && !out.includes(f)) out.push(f);
    out.push(q);
  }
  for (const f of first) if (!out.includes(f)) out.push(f);
  return out;
}

export function withDigests(items: QueueItem[], actions: Map<string, ActionItem>): Entry[] {
  const seen = new Set<string>();
  const shown = (d: ReviewDigest | null | undefined): d is ReviewDigest => !!d && d.actionIds.filter((id) => actions.get(id)?.state === 'pending').length >= 2;
  // DMs folded into a digest card that is on the page.
  const folded = new Set<string>();
  for (const a of actions.values()) if (shown(a.digest)) for (const x of digestExtras(a.digest, actions)) folded.add(x.id);
  const out: Entry[] = [];
  for (const q of items) {
    const a = q.kind === 'action' ? actions.get(String(q.meta?.actionId ?? '')) : undefined;
    const d = a?.digest;
    if (a && folded.has(a.id)) continue;
    if (shown(d)) {
      const k = `${d.task}:${d.at}`;
      if (!seen.has(k)) { seen.add(k); out.push({ kind: 'digest', d }); }
      continue;
    }
    out.push({ kind: 'item', q });
  }
  return chained(out, actions);
}

/**
 * Waiting cards of one task that go out one after the other (ActionItem.after) become one entry, at the place of the
 * first. Not when two of them carry a decision: one card has one question.
 */
function chained(list: Entry[], actions: Map<string, ActionItem>): Entry[] {
  const act = (e: Entry) => (e.kind === 'item' && e.q.kind === 'action' ? actions.get(String(e.q.meta?.actionId ?? '')) : undefined);
  const mine = list.map(act).filter((a): a is ActionItem => !!a && a.state === 'pending');
  const root = new Map(mine.map((a) => [a.id, a.id]));
  const find = (x: string): string => (root.get(x) === x ? x : find(root.get(x)!));
  for (const a of mine) for (const b of a.after ?? []) if (root.has(b.id) && actions.get(b.id)?.taskId === a.taskId) root.set(find(a.id), find(b.id));
  const groups = new Map<string, ActionItem[]>();
  for (const a of mine) { const r = find(a.id); groups.set(r, [...(groups.get(r) ?? []), a]); }
  const out: Entry[] = [];
  const done = new Set<string>();
  for (const e of list) {
    const a = act(e);
    const g = a && a.state === 'pending' ? groups.get(find(a.id))! : null;
    if (!g || g.length < 2 || g.filter((x) => x.choice).length > 1) { out.push(e); continue; }
    const r = find(a!.id);
    if (done.has(r)) continue;
    done.add(r);
    out.push({ kind: 'chain', acts: [...g].sort((x, y) => x.createdAt.localeCompare(y.createdAt)) });
  }
  return out;
}

/**
 * A result card's body (app/server/src/results.ts): what the session said or concluded, and under it the links it
 * produced as buttons (a report page, PRs, tickets), so the report is one click from the card. A long text shows its
 * first lines; the rest is fetched when asked for.
 */
function ResultBody({ item }: { item: QueueItem }) {
  const [full, setFull] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const links = (item.meta?.links as ResultLink[] | undefined) ?? [];
  const more = async () => { setBusy(true); try { setFull((await api.resultBody(item.id)).body); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  return (
    <>
      <div className="card-b"><Markdown text={full ?? item.body ?? ''} /></div>
      {item.meta?.long === true && full === null && <p className="small"><button type="button" className="linky plainbtn" disabled={busy} onClick={() => void more()}>{busy ? tr('加载中…', 'Loading…') : tr('展开全文', 'Show all of it')}</button></p>}
      {links.length > 0 && (
        <p className="result-links">
          {links.map((l) => <a key={l.url} className="btn sm" href={safeHref(l.url)} target="_blank" rel="noopener noreferrer" title={l.url}>{l.label} ↗</a>)}
        </p>
      )}
    </>
  );
}

const KIND_LABEL: Record<QueueItem['kind'], string> = byLang(
  { action: '操作', question: '向你提问', permission: '权限', screen: '终端提示', answer: '回复', teardown: '清理', task: '建议任务', cron: '自动任务', yours: '待处理', login: 'Claude 账号', plan: '计划', look: '抽查' },
  { action: 'Action', question: 'Question', permission: 'Permission', screen: 'Screen prompt', answer: 'Reply', teardown: 'Clean up', task: 'Suggested task', cron: 'Automation', yours: 'Waiting on you', login: 'Claude account', plan: 'Plan', look: 'Daily look' },
);

export function QueueCard({ item, action, showTask = true }: { item: QueueItem; action?: ActionItem; showTask?: boolean }) {
  const resolve = useResolve();
  const ignore = useIgnore();
  const hidden = useUi((s) => s.hidden.has(item.id));
  const now = useNow(30_000);
  if (hidden) return null;
  if (item.kind === 'action' && action) return <ActionCard a={action} showTask={showTask} />;
  if (item.kind === 'permission' && Array.isArray(item.meta?.questions)) return <AskCard item={item} showTask={showTask} />;
  if (item.kind === 'cron' && item.meta?.cron) return <CronCard item={item} showTask={showTask} />;
  if (item.kind === 'login') return <LoginCard item={item} />;
  if (item.kind === 'look' && item.meta?.look) return <LookCard item={item} />;
  if (item.kind === 'plan' && item.meta?.plan) return <PlanCard item={item} showTask={showTask} />;
  const send = (optionId?: string) => resolve.mutate({ id: item.id, optionId, done: tr('已发送', 'Sent') });
  return (
    <article className={`card ${item.urgency === 1 ? 'you' : ''}`} aria-label={item.title}>
      <header className="card-h">
        {showTask && item.task && <TaskLink id={item.task} />}
        <span className={`chip ${item.meta?.done === true ? 'ok' : ''}`}>{isParked(item) ? KIND_LABEL.question : item.meta?.done === true ? tr('已完成', 'Done') : item.kind === 'answer' ? tr('结果', 'Result') : KIND_LABEL[item.kind]}</span>
        <span className="title">{taskWords(item.title ?? '')}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(item.createdAt, now)}</span>
      </header>
      <TicketLine t={item.ticket} />
      {/* Only an ask_user question can be checked against its task; a prompt from the session's screen cannot. */}
      {item.kind === 'question' && item.id.startsWith('ask:') && <FreshLine id={item.id} fresh={item.fresh} />}
      {item.meta?.result !== undefined ? <ResultBody item={item} /> : item.body && <div className="card-b">{item.kind === 'task' ? <GoalText text={item.body} /> : <Markdown text={item.body} />}</div>}
      {item.kind === 'question' && item.suggest && (
        <div className="suggest">
          <p><b>{tr('LazyWhale 建议的回答：', 'LazyWhale suggests this answer: ')}</b>{item.suggest.option != null ? item.options?.[item.suggest.option]?.label ?? item.suggest.answer : item.suggest.answer}</p>
          <p className="small dim">{item.suggest.why} <MemoryLink id={item.suggest.id} name={item.suggest.name} /></p>
          <div className="btns"><button type="button" className="btn you" onClick={() => resolve.mutate(item.suggest!.option != null ? { id: item.id, optionId: String(item.suggest!.option), done: tr('已按建议回答', 'Answered as suggested') } : { id: item.id, text: item.suggest!.answer, done: tr('已按建议回答', 'Answered as suggested') })}>{tr('采用这个回答', 'Answer with this')}</button></div>
        </div>
      )}
      {item.command && <pre className="payload">{item.command}</pre>}
      {item.url && <p className="small"><a href={safeHref(item.url)} target="_blank" rel="noopener noreferrer" className="linky">{item.url}</a></p>}
      <div className="btns">
        {item.options?.map((o) => (
          <button key={o.id} type="button" className={`btn ${o.recommended ? 'you' : ''}`}
            onClick={() => (item.kind === 'task' ? resolve.mutate({ id: item.id, optionId: o.id, done: o.id === 'go' ? tr('已开始', 'Started') : tr('已放弃', 'Skipped') }) : send(o.id))}>{o.label}</button>
        ))}
        {/* A question its session slept on blocks that session: it is answered or put aside, never waved away as seen. */}
        {item.kind === 'answer' && !isParked(item) && <button className="btn" type="button" onClick={() => resolve.mutate({ id: item.id })}>{tr('已读', 'Seen')}</button>}
        {isParked(item) && <DeferButton id={item.id} />}
        {item.kind === 'question' && <button className="btn quiet" type="button" title={tr('你已经在会话中自行说明：收起卡片，不通知 Agent', 'You already said it in the session yourself: the card is put away and the session is not told')} onClick={() => ignore.mutate(item.id)}>{tr('我已经告诉它了', 'Already told it')}</button>}
        {item.kind === 'question' && <DeferButton id={item.id} />}
        {item.kind === 'yours' && <DeferButton id={item.id} />}
        {item.kind === 'task' && <DeferButton id={item.id} suggestion />}
        <span className="grow" />
        {showTask && <GoTask id={item.task} />}
      </div>
      {item.kind === 'task' && (
        <ReplyBox draft={`start:${item.id}`} className="wide" placeholder={tr('开始前有什么要交代的？任务会带着这句话开始', 'Anything to say before it starts; sending starts the task with it')} sendLabel={tr('带上这句话开始', 'Start with this')}
          onSend={(t) => resolve.mutateAsync({ id: item.id, optionId: 'go', text: t, done: tr('已开始', 'Started') }).then(() => true, () => false)} />
      )}
      {(item.kind === 'question' || item.kind === 'answer' || item.kind === 'screen' || (item.kind === 'yours' && !!item.task)) && (
        <ReplyBox draft={`reply:${item.id}`} className="wide" placeholder={item.kind === 'yours' ? tr('告诉它你的决定或下一步怎么做，会唤醒这个任务的会话', "Tell it your decision or what to do next; this wakes the task's session") : item.kind === 'answer' ? tr('继续说，会发送到这个任务的会话', "Carry on; this goes into the task's session") : tr('直接回答，会作为这个问题的答案发送到会话', 'Answer here; it goes into the session as the answer to this question')}
          always={item.kind === 'question'} onSend={(t, always) => resolve.mutateAsync({ id: item.id, text: t, always, done: always ? tr('已发送；你的回答会写入记忆', 'Sent; your answer goes to memory') : tr('已发送', 'Sent') }).then(() => true, () => false)} />
      )}
    </article>
  );
}

interface AskQ { question?: string; header?: string; multiSelect?: boolean; options?: { label?: string; description?: string }[] }

/**
 * Claude's own multiple-choice questions (its AskUserQuestion tool), answered on the card: one block per question,
 * its options as buttons (several when the question allows it) and a box for your own words. The answers go back to
 * the session as the tool's result; "Answer in the terminal" hands the question back to the terminal's own prompt.
 */
function AskCard({ item, showTask }: { item: QueueItem; showTask: boolean }) {
  const resolve = useResolve();
  const now = useNow(30_000);
  const qs = (item.meta?.questions ?? []) as AskQ[];
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [own, setOwn] = useState<Record<number, string>>({});
  const timedOut = !!item.meta?.timedOut;
  const answerOf = (i: number) => {
    const mine = own[i]?.trim();
    const many = !!qs[i]?.multiSelect;
    return (mine ? [...(many ? picked[i] ?? [] : []), mine] : picked[i] ?? []).join(', ');
  };
  const ready = qs.length > 0 && qs.every((_, i) => answerOf(i));
  const pick = (i: number, label: string) => setPicked((p) => {
    const cur = p[i] ?? [];
    if (!qs[i]?.multiSelect) { setOwn((o) => ({ ...o, [i]: '' })); return { ...p, [i]: cur.includes(label) ? [] : [label] }; }
    return { ...p, [i]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] };
  });
  const send = () => resolve.mutate({ id: item.id, optionId: 'answers', text: JSON.stringify(Object.fromEntries(qs.map((q, i) => [String(q.question ?? `Q${i + 1}`), answerOf(i)]))), done: tr('回答已发送', 'Answers sent') });
  return (
    <article className="card you" aria-label={item.title}>
      <header className="card-h">
        {showTask && item.task && <TaskLink id={item.task} />}
        <span className="chip">{tr('向你提问', 'Question')}</span>
        <span className="title">{taskWords(item.title ?? '')}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(item.createdAt, now)}</span>
      </header>
      <TicketLine t={item.ticket} />
      {timedOut ? <div className="card-b"><p>{tr('已超时：请到这个任务的终端中回答。', "Timed out: answer in this task's terminal.")}</p></div> : (
        <>
          {qs.map((q, i) => (
            <fieldset key={i} className="askq">
              <legend>{q.header ? <span className="chip">{q.header}</span> : null} {q.question}{q.multiSelect ? <span className="dim small"> {tr('（可多选）', '(pick any)')}</span> : null}</legend>
              <div className="askq-opts">
                {(q.options ?? []).map((o) => {
                  const label = String(o.label ?? '');
                  const on = (picked[i] ?? []).includes(label);
                  return (
                    <button key={label} type="button" className={`askq-opt ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => pick(i, label)}>
                      <b>{label}</b>{o.description ? <span className="dim small">{o.description}</span> : null}
                    </button>
                  );
                })}
              </div>
              <input className="askq-own" value={own[i] ?? ''} placeholder={tr('或者用自己的话回答', 'Or answer in your own words')} aria-label={tr('用自己的话回答', 'Your own answer')}
                onChange={(e) => { const v = e.target.value; setOwn((o) => ({ ...o, [i]: v })); if (v.trim() && !q.multiSelect) setPicked((p) => ({ ...p, [i]: [] })); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && ready) send(); }} />
            </fieldset>
          ))}
          <div className="btns">
            <button type="button" className="btn you" disabled={!ready || resolve.isPending} onClick={send}>{tr('发送回答', 'Send answers')}</button>
            <button type="button" className="btn quiet" title={tr('收起卡片，问题回到这个任务的终端，由 Claude 在终端里向你提问', "The card is put away and the question goes back to the task's terminal, where Claude's own prompt asks it")} onClick={() => resolve.mutate({ id: item.id, optionId: 'terminal', done: tr('改到终端中回答', 'Answer it in the terminal') })}>{tr('在终端中回答', 'Answer in the terminal')}</button>
            <span className="grow" />
            {showTask && <GoTask id={item.task} />}
          </div>
        </>
      )}
    </article>
  );
}

/** A note from memory, by name: opens it under Background → Memory, where it can be corrected. */
export function MemoryLink({ id, name }: { id: number; name: string }) {
  return <Link to="/background/$tab" params={{ tab: 'memory' }} className="chip link mem-link" title={tr('打开这条记忆', 'Open this note')} onClick={() => focusMemory(id)}>{name}</Link>;
}

/** On LazyWhale's own pages: a button that opens the card's task. */
function GoTask({ id }: { id: string | null | undefined }) {
  if (!id) return null;
  return <Link to="/task/$id" params={{ id }} className="btn gotask" title={tr(`打开任务 ${id}`, `Open task ${id}`)}>{tr(`打开 ${id} →`, `Open ${id} →`)}</Link>;
}

/**
 * Slack text as stored is raw mrkdwn with its line breaks often flattened by the search tool: user mentions are
 * <@U…|Name>, groups <@S…> or <!subteam^S…|@name>, links <url|label>, and list items run together as " • ".
 * This turns it into readable Markdown: names instead of IDs, the leading run of mentions on its own line, links,
 * and one bullet per line.
 */
export function slackText(raw: string): string {
  // The greeting-style run of mentions at the start goes on its own line.
  let t = raw.replace(/^\s*((?:hi|hello|hey)[,!]?\s+)?((?:<[@!][^>]+>[\s,]*)+)/i, (_m, hi: string | undefined, run: string) => `${hi ?? ''}${run.trim()}\n\n`);
  t = t
    .replace(/<@[UW][A-Z0-9]+\|([^>]+)>/g, '@$1')
    .replace(/<!subteam\^[A-Z0-9]+\|?@?([^>]*)>/g, (_m, n: string) => `@${n || tr('群组', 'group')}`)
    .replace(/<@S[A-Z0-9]+>/g, tr('@群组', '@group'))
    .replace(/<@[UW][A-Z0-9]+>/g, tr('@某人', '@someone'))
    .replace(/<!(here|channel|everyone)>/g, '@$1')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '[$2]($1)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  // Inline " • item" runs become a real list.
  t = t.replace(/\s+•\s+/g, '\n- ').replace(/^•\s+/gm, '- ');
  return t.replace(/([^\n])\n- /, '$1\n\n- ');
}

export const SRC: Record<Signal['source'], string> = { github: 'GitHub', jira: 'Jira', slack: 'Slack', confluence: 'Confluence', gmail: 'Gmail', get mygmail() { return tr('个人 Gmail', 'Personal Gmail'); }, get qqmail() { return tr('QQ 邮箱', 'QQ Mail'); } };
export const SIG_KIND: Record<Signal['kind'], string> = byLang(
  { review_request: '请你评审', mention: '@你', assigned: '指派给你', comment: '留言', dm: '私信', pr_activity: 'PR 动态', reply: '讨论串回复', mail: '邮件', cc: '抄送你', channel: '频道消息' },
  { review_request: 'Review request', mention: '@you', assigned: 'Assigned to you', comment: 'Comment', dm: 'DM', pr_activity: 'PR activity', reply: 'Thread reply', mail: 'Email', cc: 'Cc to you', channel: 'Channel message' },
);

/** A message LazyWhale judged you only need to read. */
export function SignalCard({ s }: { s: Signal }) {
  const hidden = useUi((st) => st.hidden.has(`signal:${s.id}`));
  const now = useNow(30_000);
  if (hidden) return null;
  const dismiss = (handed = false) => { hideItem(`signal:${s.id}`); void api.dismissSignal(s.id, handed).catch((e) => toast(errorText(e), true)); };
  return (
    <article className="card" aria-label={s.title}>
      <header className="card-h">
        <span className="chip">{SRC[s.source]} · {SIG_KIND[s.kind]}</span>
        <span className="title">{taskWords(s.title ?? '')}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(s.at, now)}</span>
      </header>
      {s.text && <div className="card-b"><Markdown text={s.source === 'slack' ? slackText(s.text) : s.text} /></div>}
      {s.why && <p className="dim small">{tr('LazyWhale 的判断：', "LazyWhale's read: ")}{s.why}</p>}
      <div className="btns">
        {s.url && <a className="btn" href={safeHref(s.url)} target="_blank" rel="noopener noreferrer">{tr('前往', 'Open')}</a>}
        <button className="btn" type="button" onClick={() => dismiss()}>{tr('已读', 'Seen')}</button>
        {s.task && <GoTask id={s.task} />}
        <button className="btn" type="button" onClick={() => { void api.dispatchText(`${tr('对这条消息的处理：', 'Handle this message: ')}${s.title}${s.url ? ` ${s.url}` : ''}\n${s.source === 'slack' ? slackText(s.text) : s.text}`); dismiss(true); toast(tr('已交给 LazyWhale 安排', 'Handed to LazyWhale; it will arrange it')); }}>{tr('交给 LazyWhale 处理', 'Hand to LazyWhale')}</button>
      </div>
    </article>
  );
}

