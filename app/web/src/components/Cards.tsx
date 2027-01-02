// What waits for you: actions the gate holds, questions, teardowns, suggested tasks, screen prompts, answers.
import { TaskLink } from './TaskLink';
import { taskWords } from '../lib/taskWords';
import { DeferButton } from './CallViews';
import { createContext, useContext, useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { shortBranch, type CardTicket, type ResultLink, ACTION_VERBS, isParked, type ActionItem, type DigestPr, type Freshness, type QueueItem, type ReviewDigest, type Signal, type PriorReview } from '@ws/shared';
import { api, errorText } from '../api';
import { focusMemory, hideItem, toast, unhideItem } from '../store';
import { useChoose, useDecide, useIgnore, useNow, useResolve, useSnapshot } from '../queries';
import { useUi } from '../store';
import { fmtAgo, short } from '../lib/format';
import { tr, byLanguage } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { getDraft, useDraft, useForm } from '../lib/drafts';
import { discardBox } from '../lib/voice';
import { asPosted, Markdown } from './Markdown';
import { fieldsOf, readable } from '../lib/preview';
import { ReplyBox } from './ReplyBox';
import { GoalText } from './GoalText';
import { CronCard } from './CronCard';
import { PlanCard } from './PlanCard';
import { LookCard } from './LookCard';
import { LoginCard } from './LoginExpiry';
import { VoiceTextarea } from './Voice';
import { safeHref } from '../lib/safeHref';
import { Verb, What } from './What';
import { composing } from '../lib/composing';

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
      <a className="subj-link" href={safeHref(t.url)} target="_blank" rel="noopener noreferrer" title={tr('cards.openTheTicket')}>
        <span className="mono subj-key">{t.key}</span>{t.title && <span className="subj-title">{taskWords(t.title ?? '')}</span>}
      </a>
      <span className="grow" />
      {t.assignee && <span className="subj-who" title={tr('cards.assignee')}>{t.assignee}</span>}
      {t.status && <span className={`chip ${cat}`} title={tr('cards.theTicketsStatusNow')}>{t.status}</span>}
    </div>
  );
}

/** LazyWhale's recommendation as one badge; the reason is in the body. */
function Rec({ r, why }: { r: 'approve' | 'edit' | 'reject'; why?: string }) {
  return <span className={`chip rec rec-${r}`} title={why}>{({ approve: tr('cards.approve'), edit: tr('cards.editFirst'), reject: tr('cards.reject') })[r]}</span>;
}

/** The session's own confidence, as one quiet badge: red under 80%, where a card is rejected about five times as often. */
function Trust({ a }: { a: ActionItem }) {
  const pct = a.confidence === null ? null : Math.round(a.confidence * 100);
  const tip = pct === null ? tr('cards.theSessionGaveNo') : tr('cards.theSessionsOwnConfidence', { pct });
  return <span className={`trust ${pct !== null && pct < 80 ? 'low' : ''}`} title={tip}>{pct === null ? tr('cards.noRating') : tr('cards.text', { pct })}</span>;
}

/**
 * What the auto rules say about a card that waits (autoRules.ts): the rule that would have let it through and is off
 * (a click opens the switches), the condition that failed, or that no rule can cover this kind of write.
 */
export function AutoChip({ a }: { a: ActionItem }) {
  const h = a.auto;
  if (!h) return null;
  if (h.rule && h.would && !h.on) return (
    <Link to="/settings/$section" params={{ section: 'auto' }} className="chip auto-hint would" title={tr('cards.theAutoRuleCovers', { title: h.title, why: h.why })}>
      {tr('cards.withOnNoCard', { title: h.title })}
    </Link>
  );
  // The rule was turned on after this card was made: the card still waits, and the same call made again goes out.
  if (h.rule && h.would && h.on) return <span className="chip auto-hint" title={tr('cards.thisCardWasMade', { title: h.title })}>{tr('cards.isOnNow', { title: h.title })}</span>;
  return <span className="chip auto-hint" title={h.rule ? tr('cards.theAutoRuleIs', { title: h.title, hasOn: !!h.on }) : tr('cards.thisKindOfOutward')}>{h.why}</span>;
}

/** When LazyWhale last checked this card is still needed, with a button to check again now. */
export function FreshLine({ id, fresh, actionId, rechecking }: { id: string; fresh?: Freshness; actionId?: string; rechecking?: boolean }) {
  const now = useNow(30_000);
  const [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); try { const r = await api.checkCards([id]); const f = r.results[id]; toast(f ? (f.status === 'stale' ? tr('cards.outOfDatePut', { note: f.note }) : tr('cards.checked', { note: f.note })) : tr('cards.thisCardIsGone')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const icon = !fresh ? '…' : fresh.status === 'ok' ? '✓' : fresh.status === 'stale' ? '✕' : '?';
  return (
    <div className={`fresh small fresh-${fresh?.status ?? 'none'}`}>
      <span aria-hidden>{icon}</span>
      <span>{fresh ? tr('cards.checked2', { at: fmtAgo(fresh.at, now), note: fresh.note }) : tr('cards.notCheckedYet')}</span>
      <button type="button" className="linky plainbtn small" disabled={busy} onClick={() => void check()}>{busy ? tr('common.checking2') : tr('common.refresh')}</button>
      {actionId && (rechecking ? <span className="you-ink small">{tr('cards.theSessionIsRechecking')}</span> : <RecheckButton ids={[actionId]} />)}
    </div>
  );
}

/** This card goes out after cards that still wait for you: it cannot be approved yet (the server refuses it too), only rejected. */
export const lockedBy = (a: ActionItem): string[] => (a.state === 'pending' ? a.blockedBy ?? [] : []);
/** The questions to you a waiting card rests on that are still open: answer them first (ActionItem.needsAnswer). */
export const openAsks = (a: ActionItem) => (a.state === 'pending' ? (a.needsAnswer ?? []).filter((x) => x.open) : []);
const LOCK_TITLE = (ids: string[]) => tr('cards.goesOutAfterDecide', { ids: ids.join(tr('common.and')), n: ids.length });
/** Why a card cannot be approved now, in words, or null: the one check behind every button that approves. The server refuses the same (gate.ts, settleDecision). */
export const approveStop = (a: ActionItem, anyway = false): string | null => (lockedBy(a).length ? LOCK_TITLE(lockedBy(a)) : !anyway && openAsks(a).length ? tr('cards.answerItsQuestionFirst') : null);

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
  if (r.failed.length) toast(tr('cards.approvedCouldNotBe', { n: r.approved.length, failed: r.failed.length, error: r.failed[0]!.error }), true);
  else toast(tr('cards.approvedTheSessionWill', { n: r.approved.length }));
  for (const f of r.failed) left.delete(f.id);
  return r;
}

export function ApproveAllButton({ acts, small = true }: { acts: ActionItem[]; small?: boolean }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!await confirmed(tr('cards.approveInOrder', { acts: acts.map((a) => a.id).join(' → ') }), { yes: tr('cards.approve2') })) return;
    setBusy(true);
    // The cards leave the queue at the click; what fails comes back.
    const left = new Set(acts.map((a) => a.id));
    for (const id of left) hideItem(`action:${id}`);
    try { await approveMany(acts.map((a) => a.id), left); } catch (e) { for (const id of left) unhideItem(`action:${id}`); toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <button type="button" className={`btn you ${small ? 'sm' : ''}`} disabled={busy} onClick={() => void go()}>{tr('cards.approveAll', { n: acts.length })}</button>;
}

/**
 * Sends cards back to their task's session for a recheck against the source (thread, ticket, PR). The cards are taken
 * back at the click: a draft you doubt enough to send back should not sit there as something you could still approve.
 * The session puts up again what is still needed, as new cards; what it drops is noted on the task. A card that gets
 * neither (no answer, or an answer that says nothing about it) comes back by itself.
 */
export function RecheckButton({ ids, label = tr('cards.askTheSessionTo'), small = true }: { ids: string[]; label?: string; small?: boolean }) {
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
        ? tr('cards.theCardIsTaken', { tasks: r.tasks.join(tr('common.and')) })
        : tr('cards.noCardsToRecheck'));
    } catch (e) { for (const id of ids) unhideItem(`action:${id}`); toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <button type="button" className={small ? 'linky plainbtn small' : 'btn sm'} disabled={busy} title={tr('cards.theCardIsTakenBack')} onClick={() => void go()}>{busy ? tr('cards.sent') : label}</button>;
}

const LINK_LABEL = (): [RegExp, string][] => [[/slack\.com\/team\//, tr('cards.openSlackDmContact')], [/slack\.com/, tr('cards.openSlackThread')], [/atlassian\.net/, tr('cards.openJira')], [/github\.com/, tr('cards.openPr')]];

/** Classes whose payload is text people read (comments, messages, PR bodies): shown rendered. */
/** Classes whose payload is text a person reads (app/server/src/core/actions.ts `text`): the card renders it. */
const TEXT_CLASS = /^(chat\.(dm|post|canvas)|mail\.(send|draft)|ticket\.(comment|create)|doc\.write|code\.(comment|review|approve|open|edit|issue))$/;

const verdictWord = (v: PriorReview['verdict']) => ({ approve: 'approve', request_changes: 'request changes', comment: tr('cards.aComment') })[v];
const prName = (pr: string) => pr.split('/').pop() ?? pr;

/** A re-review: what the user last sent on this PR and what the author pushed since (read from GitHub, no model). */
export function PriorLine({ p }: { p: PriorReview }) {
  const now = useNow(60_000);
  return (
    <div className="prior small">
      <p>
        <b>{tr('cards.reReview')}</b>{tr('common.text')}
        {tr('cards.youSentOnThis', { verdict: verdictWord(p.verdict), at: fmtAgo(p.at, now), actionId: p.actionId })}
        {p.sameHead ? tr('cards.nothingWasPushedSince') : p.count ? tr('cards.newOneOtherSince', { count: p.count }) : tr('cards.theBranchChangedSince')}
        <span className={p.sameVerdict ? '' : 'you-ink'}>{p.sameVerdict ? tr('cards.theVerdictIsThe') : tr('cards.theVerdictDiffersFrom')}</span>
        {p.compareUrl && <> <a className="linky" href={safeHref(p.compareUrl)} target="_blank" rel="noopener noreferrer">{tr('cards.seeOnlyWhatChanged')} ↗</a></>}
      </p>
      {p.commits.length > 0 && <ul>{p.commits.map((c) => <li key={c.sha}><span className="mono dim">{c.sha}</span> {c.title}</li>)}</ul>}
    </div>
  );
}

/** Chips for what LazyWhale found by comparing diffs: this PR changes exactly the same lines as another of the task. */
function PatchChips({ a }: { a: ActionItem }) {
  return (
    <>
      {a.samePatchAs && <span className="chip ok" title={tr('cards.lazywhaleComparedTheTwo')}>{tr('cards.sameChangesAs', { pr: prName(a.samePatchAs.pr) })}</span>}
      {a.follows && <span className="chip ok" title={tr('cards.itsChangesAreIdentical')}>{tr('cards.followed', { follows: a.follows })}</span>}
      {a.news && a.state === 'pending' && a.news.state !== 'keep' && <span className="chip you" title={a.news.why ?? undefined}>{a.news.state === 'looking' ? tr('cards.newMessages') : a.news.state === 'withdraw' ? tr('cards.lazywhaleNotNeeded') : tr('cards.lazywhaleShouldChange')}</span>}
      {a.prior && <span className={`chip ${a.prior.sameVerdict ? 'off' : 'you'}`}>{a.prior.sameHead ? tr('cards.reReviewNoNew') : tr('cards.reReviewNew', { count: a.prior.count })}</span>}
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
  const head = n.state === 'looking' ? tr('cards.newOneOtherLazywhale', { k })
    : n.state === 'keep' ? tr('cards.lazywhaleReadNewOne', { k, hasK: !!k })
    : n.state === 'withdraw' ? tr('cards.lazywhaleThinksThisCard')
    : n.auto ? tr('cards.lazywhaleAskedTheSession')
    : tr('cards.lazywhaleThinksWhatThis');
  return (
    <div className={`news small news-${n.state}`}>
      <p><b>{n.state === 'keep' ? '✓ ' : ''}{head}</b>{n.why ? tr('cards.text2', { why: n.why }) : ''} <span className="dim">{fmtAgo(n.at, now)}</span></p>
      {k > 0 && (
        <details open={n.state !== 'keep'}>
          <summary>{tr('cards.newMessages2', { k })}</summary>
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
const approveLabel = (a: ActionItem) => (newsWarn(a) ? tr('cards.approveAnyway') : tr('cards.approve2'));
const okToApprove = async (a: ActionItem) => !newsWarn(a) || await confirmed(a.news!.state === 'looking'
  ? tr('cards.theTaskOfJust', { id: a.id })
  : tr('cards.lazywhaleThinksYesOther', { id: a.id, withdraw: a.news!.state === 'withdraw', why: a.news!.why, hasWhy: a.news!.why != null }), { yes: tr('cards.approveAnyway') });

function Restore({ id }: { id: string }) {
  return <button type="button" className="btn sm" onClick={() => void api.restoreAction(id).then(() => toast(tr('cards.isBackAndWaits', { id }))).catch((e) => toast(errorText(e), true))}>{tr('cards.putBack')}</button>;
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
  const rec = b.recommend === 'approve' ? '' : `${b.recommend === 'edit' ? tr('cards.editFirst2') : tr('cards.reject')}${tr('common.text')}${b.reason}`;
  const out = [rec, b.hint ?? ''].map((s) => s.trim()).filter(Boolean).join(tr('cards.text3'));
  return out || null;
}

/** An act on a web site (a local tool): what it does to what, in the order people read it. All of it is the page's or the session's own text, so it is shown as it stands. */
const SITE_FIELDS: [string, () => string][] = [
  ['element', () => tr('cards.siteElement')], ['near', () => tr('cards.siteNear')], ['to', () => tr('cards.siteTo')], ['key', () => tr('cards.siteKey')], ['fields', () => tr('cards.siteFields')],
  ['text', () => tr('cards.siteText')], ['values', () => tr('cards.siteValues')], ['submit', () => tr('cards.siteSubmit')], ['dialog', () => tr('cards.siteDialog')], ['files', () => tr('cards.siteFiles')],
  ['filled', () => tr('cards.siteFilled')], ['page', () => tr('cards.sitePage')], ['url', () => tr('common.address')], ['inside', () => tr('cards.siteInside')],
];
function SiteTable({ payload }: { payload: string }) {
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(payload) as Record<string, unknown>; } catch { /* shown raw under the button */ }
  const known = new Set([...SITE_FIELDS.map(([k]) => k), 'do', 'site']), rows = [...SITE_FIELDS.map(([k, name]) => [k, name()] as const), ...Object.keys(j).filter((k) => !known.has(k)).map((k) => [k, k] as const)].filter(([k]) => j[k] !== undefined);
  const show = (v: unknown) => (v === true ? tr('common.yes') : Array.isArray(v) ? v.map(String).join('\n') : String(v));
  return <table className="tbl fieldtbl sitetbl"><tbody>{rows.map(([k, name]) => <tr key={k}><th scope="row">{name}</th><td>{show(j[k])}</td></tr>)}</tbody></table>;
}
function FieldTable({ fields }: { fields: { name: string; value: string }[] }) {
  return (
    <table className="tbl fieldtbl">
      <thead><tr><th>{tr('cards.field')}</th><th>{tr('cards.valueWritten')}</th></tr></thead>
      <tbody>{fields.map((f) => <tr key={f.name}><td className="mono small">{f.name}</td><td>{f.value.length > 600 || f.value.includes('\n') ? <Markdown text={f.value} exact /> : f.value}</td></tr>)}</tbody>
    </table>
  );
}

/** What the session found, each with where it comes from. Folded: what goes out is read first, the grounds on demand. */
function Findings({ claims, confidence }: { claims: { claim: string; source: string }[]; confidence: string | null }) {
  if (!claims.length) return null;
  return (
    <details className="findings">
      <summary className="sec-h">{tr('cards.theSessionsGrounds')}<span className="dim">{tr('cards.text4', { n: claims.length })}</span>{confidence && <span className="dim" title={tr('cards.theSessionsOwnEstimate')}>{tr('cards.itPutsItsOwn', { confidence })}</span>}</summary>
      <ul>{claims.map((c, i) => {
        const url = /https?:\/\/\S+/.exec(c.source)?.[0];
        const rest = url ? c.source.replace(url, '').trim() : c.source;
        return <li key={i}>{c.claim}{c.source && <span className="dim src"> — {url ? <a className="linky" href={safeHref(url)} target="_blank" rel="noopener noreferrer">{rest || tr('cards.source')} ↗</a> : rest}</span>}</li>;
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
  const stop = approveStop(a, force);
  const editing = pending && edit !== null;
  const text = edit ?? a.payload;
  // An emptied box is no approval of the text that was there.
  const blank = editing && !text.trim();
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
    <article className={`card action ${pending ? 'you' : ''}`} aria-label={tr('cards.action', { id: a.id })}>
      <header className="card-h">
        {showTask && a.taskId && <TaskLink id={a.taskId} />}
        {a.what
          ? <What w={a.what} title={`${a.kind && !a.kind.custom ? `${a.kind.title} (${a.kind.id})\n` : ''}${a.actionClass}${a.adapter ? ` · ${a.adapter}` : ''}\n${a.summary}`} big />
          : <><span className="chip">{a.actionClass}{a.adapter ? ` · ${a.adapter}` : ''}</span><span className="title">{taskWords(a.summary ?? '')}</span></>}
        {a.account && <span className="chip you" title={tr('cards.fromAccountHint')}>{tr('cards.fromAccount', { account: a.account })}</span>}
        {a.kind?.custom && <span className="chip off" title={tr('cards.thisWriteIsIn')}>{tr('cards.notInCatalog')}</span>}
        {a.declared && <span className="chip bad" title={tr('cards.whatTheSessionProposed')}>{tr('cards.differsFromItsProposal')}</span>}
        {a.lineMismatch && <span className="chip bad" title={tr('cards.thisPushRunsIn', { folderLine: a.lineMismatch.folderLine, branch: a.lineMismatch.branch })}>{tr('cards.folderAndBranchAre')}</span>}
        <PatchChips a={a} />
        {pending && <AutoChip a={a} />}
        {pending && a.followUp && <span className="chip off" title={tr('cards.theSessionPutThis')}>{tr('cards.followUp')}</span>}
        {!pending && <span className={`chip ${a.state === 'rejected' || a.state === 'refused' ? 'bad' : a.state === 'executed' ? 'ok' : 'off'}`}>{({ approved: tr('common.approved'), rejected: tr('common.rejected'), executed: tr('cards.executed'), expired: tr('common.expired'), refused: tr('common.refusedByHardRule'), superseded: tr('cards.supersededNewerVersion'), withdrawn: a.restorable ? tr('cards.takenDownByLazywhale') : tr('cards.withdrawnBySession'), ignored: tr('common.youIgnoredIt'), redirected: tr('cards.youChoseAnotherWay'), stale: tr('common.outOfDate'), pending: '' } as const)[a.state]}</span>}
        <span className="grow" />
        <span className="card-when">{fmtAgo(a.createdAt, now)} · <span className="mono">{a.id}</span></span>
      </header>
      {!inChain && <TicketLine t={a.ticket} />}
      {/* News that changes this card is the first thing to read; news that changed nothing is under Details. */}
      {a.news && ((pending && newsWarn(a)) || (!pending && a.restorable)) && <NewsBlock a={a} />}
      {pending && !inChain && a.after && a.after.length > 0 && (locked.length > 0 || a.premiseChanged) && <OrderLine a={a} />}
      {asks.length > 0 && (
        <p className="order-line small locked">
          <b>{tr('cards.answerFirst')}</b>
          {asks.map((q) => `"${short(q.question, 90)}"`).join(tr('common.and'))}
          <span className="you-ink"> {tr('cards.whatThisCardSends')}</span>
          {!force && <> <button type="button" className="linky plainbtn" onClick={() => setForce(true)}>{tr('cards.approveAnyway2')}</button></>}
        </p>
      )}
      {a.prior && <PriorLine p={a.prior} />}
      <dl className="lines">
        {background && <><dt>{tr('cards.whyNow')}</dt><dd>{background}</dd></>}
        <dt>{tr('cards.whatHappens')}</dt><dd>{doesOf(a)}</dd>
      </dl>
      {(shown || editing) && (
        <div className="sent">
          <p className="sec-h">
            {isText || rd.text ? tr('cards.whatGoesOut') : tr('cards.whatRuns')}
            {a.targetUrl && <a className="linky small" href={safeHref(a.targetUrl)} target="_blank" rel="noopener noreferrer" title={a.targetLabel ?? a.target ?? undefined}>{LINK_LABEL().find(([re]) => re.test(a.targetUrl!))?.[1] ?? tr('cards.openOriginal')} ↗</a>}
            {(isText || rd.machine) && !editing && <button type="button" className="linky small plainbtn" onClick={() => setShowRaw((v) => !v)}>{showRaw ? (rd.machine && !rd.text ? tr('cards.hideRawText') : tr('common.showPreview')) : tr('common.showRawText')}</button>}
          </p>
          {editing ? (
            <VoiceTextarea draft={editKey} className="payload-edit" value={text} onChange={setEdit} rows={Math.min(18, Math.max(4, text.split('\n').length + 1))} aria-label={tr('cards.textToSend')} />
          ) : folded ? (
            a.actionClass === 'tool.call' && /"do":/.test(shown) && /"site":/.test(shown) ? <SiteTable payload={shown} /> : fields ? <FieldTable fields={fields} /> : <p className="dim small">{tr('cards.thisIsDataFor')}</p>
          ) : (isText || rd.text) && !showRaw ? (
            <div className={`payload rendered ${long && !full ? 'clamp' : ''}`}><Markdown text={rd.text ?? asPosted(slack ?? shown)} exact /></div>
          ) : (
            <pre className={`payload ${long && !full ? 'clamp' : ''}`}>{shown}</pre>
          )}
          {long && !editing && !folded && <button type="button" className="linky small plainbtn" onClick={() => setFull((v) => !v)}>{full ? tr('cards.showLess') : tr('cards.showAllOfIt')}</button>}
        </div>
      )}
      <Findings claims={a.claims} confidence={pctRange([a])} />
      {a.choice && pending && !rejecting && (
        <div className="choice">
          <p className="choice-q"><span className="choice-tag">{tr('cards.yourCall')}</span>{a.choice.question}</p>
          {a.choice.options.map((o, i) => (
            <div key={i} className="choice-opt">
              <button className={`btn ${o.recommended && !(o.sends && (stop || newsWarn(a))) ? 'you' : ''}`} type="button" disabled={o.sends && (!!stop || blank)} title={o.sends ? stop ?? undefined : undefined}
                onClick={async () => { if (!o.sends) choose.mutate({ id: a.id, option: i, label: o.label }, decided); else if (await okToApprove(a)) choose.mutate({ id: a.id, option: i, label: o.label, anyway: force, ...(editing ? { editedPayload: text } : {}) }, decided); }}>{o.label}</button>
              <span className="dim small">{o.recommended ? tr('cards.sessionRecommends') : ''}{o.sends ? tr('cards.sendsTheTextAbove') : tr('cards.doesNotSendThis')}{o.description ? ` · ${o.description}` : ''}</span>
            </div>
          ))}
        </div>
      )}
      {a.result && <pre className="payload result">{a.result}</pre>}
      {a.chosen && !pending && <p className="dim small">{tr('cards.youChose')}{a.chosen}</p>}
      {a.rejectReason && <p className="dim small">{a.state === 'rejected' ? tr('cards.rejectReason') : ''}{a.rejectReason}</p>}
      {!pending && (a.restorable || (showTask && a.taskId)) && <div className="btns">{a.restorable && <Restore id={a.id} />}<span className="grow" />{showTask && <GoTask id={a.taskId} />}</div>}
      {pending && (
        <div className="btns">
          {editing ? (
            <>
              {!a.choice && <button className="btn you" type="button" disabled={!!stop || blank} title={stop ?? undefined} onClick={async () => { if (await okToApprove(a)) decide.mutate({ id: a.id, decision: 'approve', editedPayload: text, anyway: force }, decided); }}>{tr('cards.approveAsEdited')}</button>}
              <button className="btn" type="button" onClick={() => discardBox(editKey)}>{tr('cards.cancelEdit')}</button>
            </>
          ) : rejecting ? (
            <>
              <button className="btn" type="button" onClick={() => { discardBox(rejectKey); setRejecting(false); }}>{tr('cards.neverMind')}</button>
              <ReplyBox draft={rejectKey} className="wide" placeholder={tr('cards.whyNotTheSession')} short={tr('phoneView.whyNot')} sendLabel={tr('common.reject')} allowEmpty autoFocus
                always onSend={(r, always) => decide.mutateAsync({ id: a.id, decision: 'reject', reason: r, always }, decided).then(() => true, () => false)} />
            </>
          ) : (
            <>
              {!a.choice && <button className={`btn act-yes ${newsWarn(a) || stop || a.premiseChanged ? '' : 'you'}`} type="button" disabled={!!stop} title={stop ?? undefined} onClick={async () => { if (await okToApprove(a)) decide.mutate({ id: a.id, decision: 'approve', anyway: force }, decided); }}>{approveLabel(a)}</button>}
              {a.site && <button className="btn act-site" type="button" disabled={!!stop} title={stop ?? tr('cards.allowSiteHint', { site: a.site })} onClick={async () => { if (await okToApprove(a)) decide.mutate({ id: a.id, decision: 'approve', site: true, anyway: force }, decided); }}>{tr('cards.allowSite', { site: a.site })}</button>}
              {a.tool !== 'lazywhale' && !a.site && <button className="btn" type="button" onClick={() => { setFull(true); setEdit(a.payload); }}>{tr('cards.editThenApprove')}</button>}
              <button className="btn act-no" type="button" onClick={() => setRejecting(true)}>{tr('common.reject')}</button>
              <button className="btn quiet" type="button" title={tr('cards.youAlreadyHandledIt')} onClick={() => ignore.mutate(`action:${a.id}`)}>{tr('cards.didItMyself')}</button>
              <DeferButton id={`action:${a.id}`} />
              <span className="grow" />
              {showTask && <GoTask id={a.taskId} />}
            </>
          )}
        </div>
      )}
      {pending && conflicts.map((c, i) => <p key={i} className="brief-conflict"><b>{tr('cards.lazywhaleNotWhatYou')}</b>{c.text} <MemoryLink id={c.id} name={c.name} />
        {!editing && !rejecting && <button type="button" className="btn sm bad conflict-reject" disabled={decide.isPending} title={tr('cards.rejectThisCardNow')}
          onClick={() => decide.mutate({ id: a.id, decision: 'reject', reason: tr('cards.notWhatISaid', { text: c.text, name: c.name }) }, decided)}>{tr('cards.rejectForThisReason')}</button>}</p>)}
      {lazywhale && <p className={`lazywhale-line rec-${a.brief!.recommend}`} title={tr('cards.lazywhaleReadThisCard')}><b>{tr('cards.lazywhalesCheck')}</b>{byTitle(lazywhale, a)}</p>}
      <details className="raw">
        <summary className="small">{tr('common.details')}</summary>
        {pending && <FreshLine id={`action:${a.id}`} fresh={a.fresh} actionId={a.id} rechecking={a.rechecking} />}
        <p className="small dim"><Trust a={a} /> {a.reason}</p>
        {pending && a.after && a.after.length > 0 && !(locked.length > 0 || a.premiseChanged) && <OrderLine a={a} />}
        {pending && a.earlier && (
          <div className="follow-line small">
            <span className="dim">{tr('cards.lastSentHere', { at: fmtAgo(a.earlier.at, now), id: a.earlier.id })}{a.earlier.url ? <a className="linky" href={safeHref(a.earlier.url)} target="_blank" rel="noopener noreferrer">{short(a.earlier.text, 160)}</a> : short(a.earlier.text, 160)}</span>
          </div>
        )}
        {a.news && pending && !newsWarn(a) && <NewsBlock a={a} />}
        {a.why && a.why !== background && <p className="why">{taskWords(a.why ?? '')}</p>}
        {a.command && <pre className="cmd" title={tr('cards.theCommandTheSession')}>{a.command}</pre>}
        {a.declared && (
          <>
            <p className="small dim">{tr('cards.theSessionsProposalSaid')}</p>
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
      <b>{tr('cards.order')}</b>
      {tr('cards.thisGoesOutAfter')}{a.after!.map((x, i) => <span key={x.id}>{i > 0 && tr('common.and')}<span className="mono">{x.id}</span><span className="dim">{tr('cards.text5', { state: ORDER_STATE(x.state, x.failed) })}</span></span>)}{tr('cards.text6')}
      {locked.length > 0 ? <span className="you-ink"> {tr('cards.decideFirstThenThis', { locked: locked.join(tr('common.and')) })}</span>
        : a.premiseChanged ? <span className="you-ink"> {tr('cards.oneOfThemWas')}</span>
        : <span className="dim"> {tr('cards.onceApprovedItIs')}</span>}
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
  // A step that waits for an answer, or for a card that is not one of these, holds the whole set; each can be opened by itself.
  const stop = live.filter((a) => openAsks(a).length || lockedBy(a).some((id) => !ids.includes(id))).map((a) => approveStop(a))[0] ?? null;
  /** Every step, in order; with a decision on one of them, that step goes out by the option picked. */
  const send = async (option?: number) => {
    if (warn.length && !await confirmed(tr('cards.gotNewMessagesAnd', { warn: warn.map((a) => a.id).join(tr('common.and')) }), { yes: tr('cards.approveAnyway') })) return;
    if (!await confirmed(tr('cards.sendTheseStepsUnder', { n: live.length, ids: ids.join(' → ') }), { yes: tr('replyBox.send') })) return;
    setBusy(true);
    const left = new Set(ids);
    for (const id of left) hideItem(`action:${id}`);
    try {
      const at = asker ? live.indexOf(asker) : live.length;
      const before = live.slice(0, at).map((a) => a.id), after = live.slice(at + 1).map((a) => a.id);
      if (before.length && (await approveMany(before, left)).failed.length) throw new Error(tr('cards.anEarlierStepCould'));
      if (asker) { await api.choose(asker.id, option!); left.delete(asker.id); }
      if (after.length) await approveMany(after, left);
    } catch (e) { toast(errorText(e), true); } finally { for (const id of left) unhideItem(`action:${id}`); setBusy(false); }
  };
  const other = async (option: number, label: string) => {
    setBusy(true);
    hideItem(`action:${asker!.id}`);
    try { await api.choose(asker!.id, option); toast(tr('cards.choseTheSessionRedoes', { label })); }
    catch (e) { unhideItem(`action:${asker!.id}`); toast(errorText(e), true); } finally { setBusy(false); }
  };
  const rejectAll = async (reason: string): Promise<boolean> => {
    setBusy(true);
    const left = new Set(ids);
    for (const id of left) hideItem(`action:${id}`);
    try {
      for (const id of ids) { await api.decide(id, 'reject', { reason }); left.delete(id); }
      toast(tr('cards.rejectedSteps', { n: ids.length }));
      discardBox(rejectKey); setRejecting(false);
      return true;
    } catch (e) { toast(errorText(e), true); return false; } finally { for (const id of left) unhideItem(`action:${id}`); setBusy(false); }
  };
  const notes = live.map((a) => ({ a, text: whaleText(a) })).filter((x) => x.text);
  const conflicts = live.flatMap((a) => (a.brief?.conflicts ?? []).map((c) => ({ a, c })));
  return (
    <article className="card action chain you" aria-label={tr('cards.steps', { ids: ids.join(tr('common.and')) })}>
      <header className="card-h">
        {showTask && first.taskId && <TaskLink id={first.taskId} />}
        <span className="title">{title}</span>
        <span className="chip">{tr('cards.steps2', { n: live.length })}</span>
        <span className="grow" />
        <span className="card-when">{fmtAgo(first.createdAt, now)} · <span className="mono">{ids.join(' → ')}</span></span>
      </header>
      <TicketLine t={live.find((a) => a.ticket)?.ticket} />
      {warn.map((a) => <NewsBlock key={a.id} a={a} />)}
      {moved.length > 0 && <p className="order-line small moved"><span className="you-ink">{tr('cards.aStepBeforeWas', { moved: moved.map((a) => a.id).join(tr('common.and')) })}</span></p>}
      <dl className="lines">
        {background && <><dt>{tr('cards.background')}</dt><dd>{background}</dd></>}
        <dt>{tr('cards.does')}</dt>
        <dd>
          <ol className="steps">{live.map((a) => (
            <li key={a.id}>
              <button type="button" className="plainbtn step" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)} title={tr('cards.openThisStepIts')}>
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
          <p className="choice-q"><span className="choice-tag">{tr('cards.yourCall')}</span>{asker.choice!.question}</p>
          {asker.choice!.options.map((o, i) => (
            <div key={i} className="choice-opt">
              <button className={`btn ${o.recommended && !(o.sends && stop) ? 'you' : ''}`} type="button" disabled={busy || (o.sends && !!stop)} title={o.sends ? stop ?? undefined : undefined} onClick={() => void (o.sends ? send(i) : other(i, o.label))}>{o.label}</button>
              <span className="dim small">{o.recommended ? tr('cards.sessionRecommends') : ''}{o.sends ? tr('cards.sendsTheseStepsIn', { n: live.length }) : tr('cards.doesNotSendThat')}{o.description ? ` · ${o.description}` : ''}</span>
            </div>
          ))}
        </div>
      )}
      <div className="btns">
        {rejecting ? (
          <>
            <button className="btn" type="button" onClick={() => { discardBox(rejectKey); setRejecting(false); }}>{tr('cards.neverMind')}</button>
            <ReplyBox draft={rejectKey} className="wide" placeholder={tr('cards.whyNotAllSteps', { n: live.length })} sendLabel={tr('cards.rejectAll')} allowEmpty autoFocus onSend={(r) => rejectAll(r)} />
          </>
        ) : (
          <>
            {!asker && <button className={`btn act-yes ${warn.length || moved.length || stop ? '' : 'you'}`} type="button" disabled={busy || !!stop} title={stop ?? undefined} onClick={() => void send()}>{tr('cards.approveAllSteps', { n: live.length })}</button>}
            <button className="btn" type="button" disabled={busy} onClick={() => setOpen(open ? null : first.id)} title={tr('cards.openAStepTo')}>{tr('cards.stepByStep')}</button>
            <button className="btn act-no" type="button" disabled={busy} onClick={() => setRejecting(true)}>{tr('cards.rejectAll')}</button>
            <span className="grow" />
            {showTask && <GoTask id={first.taskId} />}
          </>
        )}
      </div>
      {conflicts.map(({ a, c }, i) => <p key={i} className="brief-conflict"><b>{tr('cards.lazywhaleNotWhatYouSaid', { id: a.id })}</b>{c.text} <MemoryLink id={c.id} name={c.name} /></p>)}
      {notes.map(({ a, text }) => <p key={a.id} className={`lazywhale-line rec-${a.brief!.recommend}`}><b>{tr('common.lazywhale')}{tr('cards.text7', { id: a.id })}</b>{text}</p>)}
    </article>
  );
}

/** The cards of a queue: review digests, steps that are one piece of work as one card, and the rest one by one. */
/** What one entry is on the page, and a name for it that stays the same while it waits. */
export const entryKey = (x: Entry) => (x.kind === 'digest' ? `d:${x.d.task}` : x.kind === 'chain' ? `c:${x.acts[0]!.id}` : x.q.id);
export function EntryCard({ x, actions, showTask = true }: { x: Entry; actions: Map<string, ActionItem>; showTask?: boolean }) {
  return x.kind === 'digest' ? <ReviewDigestCard d={x.d} actions={actions} showTask={showTask} />
    : x.kind === 'chain' ? <ChainCard acts={x.acts} showTask={showTask} />
    : <QueueCard item={x.q} action={actions.get(String(x.q.meta?.actionId ?? ''))} showTask={showTask} />;
}
export function Entries({ items, actions, showTask = true }: { items: QueueItem[]; actions: Map<string, ActionItem>; showTask?: boolean }) {
  return <>{withDigests(items, actions).map((x) => <EntryCard key={entryKey(x)} x={x} actions={actions} showTask={showTask} />)}</>;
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
      ? tr('cards.tickedAfterThisGoes')
      : tr('cards.notTickedOnceIts')}>
      <input type="checkbox" checked={keep} disabled={busy} onChange={(e) => set(e.target.checked)} />
      {tr('cards.followUp2')}
    </label>
  );
}

/** How a card that another goes after stands, in a word. */
const ORDER_STATE = (s: ActionItem['state'], failed?: boolean) => (failed ? tr('cards.failedToSend') : s === 'pending' ? tr('cards.waitingForYou') : s === 'approved' ? tr('cards.approvedNotSentYet') : s === 'executed' ? tr('cards.sent2') : STATE_DONE[s] ?? s);

const VERDICT: Record<DigestPr['verdict'], [string, string]> = byLanguage(() => ({
  approve: ['Approve', 'ok'],
  request_changes: ['Request changes', 'bad'],
  comment: [tr('cards.commentOnly'), 'off'],
}));
const STATE_DONE: Partial<Record<ActionItem['state'], string>> = byLanguage<Partial<Record<ActionItem['state'], string>>>(() => ({
  approved: tr('common.approved'),
  executed: tr('common.sent'),
  rejected: tr('common.rejected'),
  withdrawn: tr('common.withdrawn'),
  ignored: tr('common.ignored'),
  stale: tr('common.outOfDate'),
  superseded: tr('common.newerVersion'),
  redirected: tr('common.changedApproach'),
  refused: tr('common.refusedByHardRule'),
  expired: tr('common.expired'),
}));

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
  // What approving does, in plain words and from the actions themselves (no model): which review goes on which PR.
  // The reviews changed after the session wrote what follows them: one was rejected, or you edited its text. What
  // follows may no longer be true ("all three are approved"), so it is not sent with Approve all: you look at it first.
  const moved = acts.some((a) => a.state === 'rejected' || !!a.editedPayload);
  // Approve all leaves a card that asks something, or that waits for an answer or for a card that is not sent with it.
  const first = live, ready = live.filter((a) => !a.choice && !approveStop(a));
  const then = after.filter((a) => !a.choice && !openAsks(a).length && lockedBy(a).every((id) => ready.some((r) => r.id === id) || after.some((r) => r.id === id && !r.choice && !openAsks(r).length)));
  const waits = [...live.filter((a) => !ready.includes(a)), ...after.filter((a) => !then.includes(a))];
  /** True when every decision went through (the reject-all box then empties); false keeps its reason. */
  const all = async (decision: 'approve' | 'reject', reason?: string, only: 'all' | 'first' = 'all'): Promise<boolean> => {
    // Approve all leaves out what follows the reviews once the reviews changed (see `moved`); Reject all takes everything.
    // A card with a choice is not approved for you: Approve all leaves it, Reject all takes it.
    const todo = decision === 'reject' ? [...live, ...after] : only === 'first' || moved ? ready : [...ready, ...then];
    const flagged = todo.filter(newsWarn);
    if (decision === 'approve' && flagged.length && !await confirmed(tr('cards.theTaskOfGot', { flagged: flagged.map((a) => a.id).join(tr('common.and')) }), { yes: tr('cards.approveAnyway') })) return false;
    if (decision === 'approve' && !await confirmed(tr('cards.sendTheseUnderYour', { n: todo.length, todo: verbLine(todo), todo2: todo.map((a) => a.id).join(tr('common.and')) }), { yes: tr('replyBox.send') })) return false;
    setBusy(true);
    // The card leaves the queue at the click, like a single card does. What fails comes back.
    const left = new Set(todo.map((a) => a.id));
    for (const id of left) hideItem(`action:${id}`);
    try {
      if (decision === 'approve') await approveMany(todo.map((a) => a.id), left);
      else { for (const a of todo) { await api.decide(a.id, decision, { reason }); left.delete(a.id); } toast(tr('cards.rejected', { n: todo.length })); }
      discardBox(rejectKey);
      setRejecting(false);
      return true;
    } catch (e) { for (const id of left) unhideItem(`action:${id}`); toast(errorText(e), true); return false; } finally { setBusy(false); }
  };
  // What approving does, from the actions themselves (no model): each act as its fixed word, with how many.
  const chips = (list: ActionItem[]) => verbCounts(list).map(([v, n]) => <Verb key={v} verb={v} count={n} />);
  return (
    <article className="card digest you" aria-label={tr('cards.reviewDigest', { task: d.task })}>
      <header className="card-h">
        {showTask && <TaskLink id={d.task} />}
        <span className="chip">{tr('cards.reviewDigest2')}</span>
        <span className="digest-verbs">{chips(first)}{after.length > 0 && <><span className="dim" aria-hidden>→</span>{chips(after)}</>}</span>
        <Rec r={d.recommend} why={d.reason} />
        {acts.some((a) => a.prior) && <span className="chip off">{tr('cards.reReview')}</span>}
        <span className="dim small">{after.length ? tr('cards.actionsWaitForYou', { n: live.length + after.length }) : tr('cards.oneOtherYourCall', { n: d.prs.length, yours: live.length })}</span>
        <span className="grow" />
        <span className="card-when">{fmtAgo(d.at, now)}</span>
      </header>
      <TicketLine t={acts.find((a) => a.ticket?.key === d.ticket)?.ticket ?? (d.ticket ? { key: d.ticket, url: d.ticketUrl ?? '', title: null, status: null, statusCategory: null, assignee: null } : null)} />
      <p className="small dim digest-note">{tr('cards.sentUnderYourName')}</p>
      <dl className="digest-sec">
        <dt>{tr('cards.problem')}</dt><dd>{d.problem}</dd>
        <dt>{tr('cards.change')}</dt><dd>{d.change.length > 1 ? <ul>{d.change.map((c, i) => <li key={i}>{c}</li>)}</ul> : d.change[0]}</dd>
        <dt>{tr('cards.reviewVerdict')}</dt><dd>{d.verdict}</dd>
      </dl>
      <div className="digest-prs">
        {/* Step 1: the reviews. Each action is one row: where it goes and what it does, what it touches, then a line of why. */}
        <section className="digest-group">
          <header className="digest-group-h">
            <b>{after.length > 0 ? tr('cards.step1CodeReview') : tr('cards.codeReview')}</b>
            <span className="dim small">{after.length > 0 ? tr('cards.sentFirst', { n: d.prs.length }) : tr('cards.text8', { n: d.prs.length })}</span>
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
                        {a.choice
                          ? <button type="button" className="btn sm" title={tr('cards.thisOneNeedsYour')} onClick={() => setOpen(a.id)}>{tr('cards.yourChoice')}</button>
                          : <button type="button" className={`btn sm ${newsWarn(a) || approveStop(a) ? '' : 'you'}`} disabled={!!approveStop(a)} title={approveStop(a) ?? undefined} onClick={async () => { if (await okToApprove(a)) decide.mutate({ id: a.id, decision: 'approve' }); }}>{approveLabel(a)}</button>}
                        <button type="button" className={`btn sm ${open === p.actionId ? 'on' : ''}`} aria-expanded={open === p.actionId} title={tr('cards.seeTheTextTo')} onClick={() => setOpen(open === p.actionId ? null : p.actionId)}>{open === p.actionId ? tr('cards.close') : tr('cards.details')}</button>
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
            <div className="digest-then small dim" aria-hidden>↓ {tr('cards.onceStep1Is')}</div>
            <section className="digest-group">
              <header className="digest-group-h">
                <b>{after.every((a) => /^(chat|mail)\./.test(a.actionClass)) ? tr('cards.step2Notify') : tr('cards.step2WhatFollows')}</b>
                <span className="dim small">{tr('cards.writtenFromTheReviews', { n: after.length })}</span>
                {moved && <span className="chip you" title={tr('cards.aReviewAboveWas')}>{tr('cards.theReviewsChangedThese')}</span>}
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
                        ? <button type="button" className="btn sm" title={tr('cards.thisOneNeedsYour')} onClick={() => setOpen(a.id)}>{tr('cards.yourChoice')}</button>
                        : <button type="button" className={`btn sm ${moved || newsWarn(a) || approveStop(a) ? '' : 'you'}`} disabled={!!approveStop(a)} title={approveStop(a) ?? undefined} onClick={async () => { if (await okToApprove(a)) decide.mutate({ id: a.id, decision: 'approve' }); }}>{approveLabel(a)}</button>}
                      <button type="button" className={`btn sm ${open === a.id ? 'on' : ''}`} aria-expanded={open === a.id} title={tr('cards.seeTheTextTo')} onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? tr('cards.close') : tr('cards.details')}</button>
                    </span>
                  </div>
                  {open === a.id && <div className="digest-detail"><ActionCard a={a} showTask={false} /></div>}
                </div>
              ))}
            </section>
          </>
        )}
      </div>
      <p className={`brief-rec rec-${d.recommend}`}><b>{({ approve: tr('cards.lazywhaleRecommendsApprovingAll'), edit: tr('cards.lazywhaleRecommendsEditingThen'), reject: tr('cards.lazywhaleRecommendsHoldingOff') } as const)[d.recommend]}</b>{d.reason}</p>
      <div className="btns">
        {rejecting ? (
          <>
            <button className="btn" type="button" onClick={() => { discardBox(rejectKey); setRejecting(false); }}>{tr('cards.neverMind')}</button>
            <ReplyBox draft={rejectKey} className="wide" placeholder={tr('cards.whyNotTheSession')} short={tr('phoneView.whyNot')} sendLabel={tr('cards.rejectAll2', { n: live.length + after.length })} allowEmpty autoFocus onSend={(r) => all('reject', r)} />
          </>
        ) : (
          <>
            {(() => { const go = moved ? ready : [...ready, ...then]; return (
              <button className="btn you act-yes" type="button" disabled={busy || !go.length} onClick={() => void all('approve')} title={moved ? tr('cards.theReviewsChangedSo') : undefined}>
                {tr('cards.approveAll', { n: go.length })}{then.length > 0 && <span className="btn-sub">{moved ? verbLine(go) : tr('cards.step1Step2', { first: ready.length, second: then.length })}</span>}
              </button>
            ); })()}
            {waits.length > 0 && <span className="small you-ink">{tr('cards.notSentWithApprove', { n: waits.length, ids: waits.map((a) => a.id).join(tr('common.and')) })}</span>}
            {then.length > 0 && !moved && ready.length > 0 && <button className="btn" type="button" disabled={busy} onClick={() => void all('approve', undefined, 'first')}>{tr('cards.onlyStep1', { n: ready.length })}</button>}
            <button className="btn act-no" type="button" disabled={busy} onClick={() => setRejecting(true)}>{tr('cards.rejectAll')}</button>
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
const verbLine = (list: ActionItem[]) => verbCounts(list).map(([v, n]) => `${n} ${tr(`verb.${v}`)}`).join(' · ');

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
/** The card has the screen to itself (the phone's reader): a long text is there at once, without a button. */
export const WholeCard = createContext(false);

function ResultBody({ item }: { item: QueueItem }) {
  const whole = useContext(WholeCard);
  const [full, setFull] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const links = (item.meta?.links as ResultLink[] | undefined) ?? [];
  const more = async () => { setBusy(true); try { setFull((await api.resultBody(item.id)).body); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  useEffect(() => { if (whole && item.meta?.long === true && full === null) void more(); }, [whole]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="card-b"><Markdown text={full ?? item.body ?? ''} /></div>
      {item.meta?.long === true && full === null && <p className="small"><button type="button" className="linky plainbtn" disabled={busy} onClick={() => void more()}>{busy ? tr('common.loading') : tr('cards.showAllOfIt')}</button></p>}
      {links.length > 0 && (
        <p className="result-links">
          {links.map((l) => <a key={l.url} className="btn sm" href={safeHref(l.url)} target="_blank" rel="noopener noreferrer" title={l.url}>{l.label} ↗</a>)}
        </p>
      )}
    </>
  );
}

const KIND_LABEL: Record<QueueItem['kind'], string> = byLanguage(() => ({
  action: tr('common.action'),
  question: tr('cards.question'),
  permission: tr('cards.permission'),
  screen: tr('cards.screenPrompt'),
  answer: tr('common.reply'),
  teardown: tr('cards.cleanUp'),
  task: tr('cards.suggestedTask'),
  land: tr('common.land'),
  cron: tr('common.automation'),
  yours: tr('common.waitingOnYou'),
  login: tr('common.claudeAccount'),
  plan: tr('common.plan'),
  look: tr('common.dailyLook'),
}));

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
  const send = (optionId?: string) => resolve.mutate({ id: item.id, optionId, done: tr('common.sent2') });
  return (
    <article className={`card ${item.urgency === 1 ? 'you' : ''}`} aria-label={item.title}>
      <header className="card-h">
        {showTask && item.task && <TaskLink id={item.task} />}
        <span className={`chip ${item.meta?.done === true ? 'ok' : ''}`}>{isParked(item) ? KIND_LABEL.question : item.meta?.done === true ? tr('common.done') : item.kind === 'answer' ? tr('cards.result') : item.meta?.notStarted ? tr('cards.didNotStart') : KIND_LABEL[item.kind]}</span>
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
          <p><b>{tr('cards.lazywhaleSuggestsThisAnswer')}</b>{item.suggest.option != null ? item.options?.[item.suggest.option]?.label ?? item.suggest.answer : item.suggest.answer}</p>
          <p className="small dim">{item.suggest.why} <MemoryLink id={item.suggest.id} name={item.suggest.name} /></p>
          <div className="btns"><button type="button" className="btn you" onClick={() => resolve.mutate(item.suggest!.option != null ? { id: item.id, optionId: String(item.suggest!.option), done: tr('cards.answeredAsSuggested') } : { id: item.id, text: item.suggest!.answer, done: tr('cards.answeredAsSuggested') })}>{tr('cards.answerWithThis')}</button></div>
        </div>
      )}
      {item.command && <pre className="payload">{item.command}</pre>}
      {item.url && <p className="small"><a href={safeHref(item.url)} target="_blank" rel="noopener noreferrer" className="linky">{item.url}</a></p>}
      <div className="btns">
        {item.options?.map((o) => (
          <button key={o.id} type="button" className={`btn opt ${o.recommended ? 'you' : ''}`}
            onClick={() => (item.kind === 'task' ? resolve.mutate({ id: item.id, optionId: o.id, done: o.id === 'go' ? tr('common.started') : tr('cards.skipped') }) : send(o.id))}>{o.label}</button>
        ))}
        {/* A question its session slept on blocks that session: it is answered or put aside, never waved away as seen. */}
        {item.kind === 'answer' && !isParked(item) && <button className="btn" type="button" onClick={() => resolve.mutate({ id: item.id })}>{tr('common.seen')}</button>}
        {isParked(item) && <DeferButton id={item.id} />}
        {item.kind === 'question' && <button className="btn quiet" type="button" title={tr('cards.youAlreadySaidIt')} onClick={() => ignore.mutate(item.id)}>{tr('cards.alreadyToldIt')}</button>}
        {item.kind === 'question' && <DeferButton id={item.id} />}
        {item.kind === 'yours' && <DeferButton id={item.id} />}
        {item.kind === 'task' && <DeferButton id={item.id} suggestion />}
        <span className="grow" />
        {showTask && <GoTask id={item.task} />}
      </div>
      {item.kind === 'task' && (
        <ReplyBox draft={`start:${item.id}`} className="wide" placeholder={tr('cards.anythingToSayBefore')} sendLabel={tr('cards.startWithThis')}
          onSend={(t) => resolve.mutateAsync({ id: item.id, optionId: 'go', text: t, done: tr('common.started') }).then(() => true, () => false)} />
      )}
      {(item.kind === 'question' || item.kind === 'answer' || item.kind === 'screen' || (item.kind === 'yours' && !!item.task)) && (
        <ReplyBox draft={`reply:${item.id}`} className="wide" placeholder={item.kind === 'yours' ? tr('cards.tellItYourDecision') : item.kind === 'answer' ? tr('cards.carryOnThisGoes') : tr('cards.answerHereItGoes')}
          short={item.kind === 'answer' ? tr('phoneView.replyToTheTask') : tr('phoneView.yourAnswer')}
          always={item.kind === 'question'} onSend={(t, always) => resolve.mutateAsync({ id: item.id, text: t, always, done: always ? tr('cards.sentYourAnswerGoes') : tr('common.sent2') }).then(() => true, () => false)} />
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
  const [{ picked, own }, change, drop] = useForm<{ picked: Record<number, string[]>; own: Record<number, string> }>(`ask:${item.id}`, { picked: {}, own: {} });
  const timedOut = !!item.meta?.timedOut;
  const answerOf = (i: number) => {
    const mine = own[i]?.trim();
    const many = !!qs[i]?.multiSelect;
    return (mine ? [...(many ? picked[i] ?? [] : []), mine] : picked[i] ?? []).join(', ');
  };
  const ready = qs.length > 0 && qs.every((_, i) => answerOf(i));
  const pick = (i: number, label: string) => {
    const cur = picked[i] ?? [];
    if (!qs[i]?.multiSelect) change({ own: { ...own, [i]: '' }, picked: { ...picked, [i]: cur.includes(label) ? [] : [label] } });
    else change({ picked: { ...picked, [i]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] } });
  };
  const send = () => resolve.mutate({ id: item.id, optionId: 'answers', text: JSON.stringify(Object.fromEntries(qs.map((q, i) => [String(q.question ?? `Q${i + 1}`), answerOf(i)]))), done: tr('cards.answersSent') }, { onSuccess: drop });
  return (
    <article className="card you" aria-label={item.title}>
      <header className="card-h">
        {showTask && item.task && <TaskLink id={item.task} />}
        <span className="chip">{tr('cards.question')}</span>
        <span className="title">{taskWords(item.title ?? '')}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(item.createdAt, now)}</span>
      </header>
      <TicketLine t={item.ticket} />
      {timedOut ? <div className="card-b"><p>{tr('common.timedOutAnswerIn')}</p></div> : (
        <>
          {qs.map((q, i) => (
            <fieldset key={i} className="askq">
              <legend>{q.header ? <span className="chip">{q.header}</span> : null} {q.question}{q.multiSelect ? <span className="dim small"> {tr('cards.pickAny')}</span> : null}</legend>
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
              <input className="askq-own" value={own[i] ?? ''} placeholder={tr('cards.orAnswerInYour')} aria-label={tr('cards.yourOwnAnswer')}
                onChange={(e) => { const v = e.target.value; change({ own: { ...own, [i]: v }, ...(v.trim() && !q.multiSelect ? { picked: { ...picked, [i]: [] } } : {}) }); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !composing(e.nativeEvent) && ready) send(); }} />
            </fieldset>
          ))}
          <div className="btns">
            <button type="button" className="btn you" disabled={!ready || resolve.isPending} onClick={send}>{tr('cards.sendAnswers')}</button>
            <button type="button" className="btn quiet" title={tr('cards.theCardIsPut')} onClick={() => resolve.mutate({ id: item.id, optionId: 'terminal', done: tr('cards.answerItInThe') }, { onSuccess: drop })}>{tr('cards.answerInTheTerminal')}</button>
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
  return <Link to="/background/$tab" params={{ tab: 'memory' }} className="chip link mem-link" title={tr('cards.openThisNote')} onClick={() => focusMemory(id)}>{name}</Link>;
}

/** On LazyWhale's own pages: a button that opens the card's task. */
function GoTask({ id }: { id: string | null | undefined }) {
  if (!id) return null;
  return <Link to="/task/$id" params={{ id }} className="btn gotask" title={tr('cards.openTask', { id })}>{tr('cards.open', { id })}</Link>;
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
    .replace(/<!subteam\^[A-Z0-9]+\|?@?([^>]*)>/g, (_m, n: string) => `@${n || tr('cards.group')}`)
    .replace(/<@S[A-Z0-9]+>/g, tr('cards.group2'))
    .replace(/<@[UW][A-Z0-9]+>/g, tr('cards.someone'))
    .replace(/<!(here|channel|everyone)>/g, '@$1')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '[$2]($1)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  // Inline " • item" runs become a real list.
  t = t.replace(/\s+•\s+/g, '\n- ').replace(/^•\s+/gm, '- ');
  return t.replace(/([^\n])\n- /, '$1\n\n- ');
}

/** What a message's source is called: the connector's own name, as its plugin gives it. */
export function useSourceName(): (source: string) => string {
  const watch = useSnapshot().data?.watch;
  return (source) => watch?.find((h) => h.source === source)?.label ?? source;
}
export const SIG_KIND: Record<Signal['kind'], string> = byLanguage(() => ({
  review_request: tr('cards.reviewRequest'),
  mention: tr('cards.you'),
  assigned: tr('cards.assignedToYou'),
  comment: tr('cards.comment'),
  dm: tr('cards.dm'),
  pr_activity: tr('cards.prActivity'),
  reply: tr('cards.threadReply'),
  mail: tr('cards.email'),
  cc: tr('cards.ccToYou'),
  channel: tr('cards.channelMessage'),
}));

/** A message LazyWhale judged you only need to read. */
export function SignalCard({ s }: { s: Signal }) {
  const nameOf = useSourceName();
  const hidden = useUi((st) => st.hidden.has(`signal:${s.id}`));
  const now = useNow(30_000);
  const [handing, setHanding] = useState(false);
  if (hidden) return null;
  const dismiss = () => { hideItem(`signal:${s.id}`); void api.dismissSignal(s.id).catch((e) => { unhideItem(`signal:${s.id}`); toast(errorText(e), true); }); };
  return (
    <article className="card" aria-label={s.title}>
      <header className="card-h">
        <span className="chip">{nameOf(s.source)} · {SIG_KIND[s.kind]}</span>
        <span className="title">{taskWords(s.title ?? '')}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(s.at, now)}</span>
      </header>
      {s.text && <div className="card-b"><Markdown text={s.source === 'slack' ? slackText(s.text) : s.text} /></div>}
      {s.why && <p className="dim small">{tr('cards.lazywhalesRead')}{s.why}</p>}
      <div className="btns">
        {s.url && <a className="btn" href={safeHref(s.url)} target="_blank" rel="noopener noreferrer">{tr('common.open')}</a>}
        <button className="btn" type="button" onClick={() => dismiss()}>{tr('common.seen')}</button>
        {s.task && <GoTask id={s.task} />}
        <button className="btn" type="button" disabled={handing} onClick={() => {
          setHanding(true);
          // Off the page only once LazyWhale has it.
          api.handSignal(s.id).then(() => { hideItem(`signal:${s.id}`); toast(tr('cards.handedToLazywhaleIt')); }, (e) => { setHanding(false); toast(errorText(e), true); });
        }}>{tr('cards.handToLazywhale')}</button>
      </div>
    </article>
  );
}

