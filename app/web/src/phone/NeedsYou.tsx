import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { isDeferred, messageToRead, waitTypeOf, type ActionItem } from '@ws/shared';
import { useNow, useSnapshot } from '../queries';
import { useUi } from '../store';
import { tr } from '../lib/i18n';
import { fmtAgo } from '../lib/format';
import { taskWords } from '../lib/taskWords';
import { EntryCard, entryKey, inOrder, QueueCard, SignalCard, slackText, useSourceName, WholeCard, withDigests } from '../components/Cards';
import { callBuckets, StuckRow } from '../components/CallViews';
import { useTaskTitle } from '../components/TaskLink';
import { groupByTask } from '../routes/Inbox';
import { cameBack, Loading, PhonePage, useGo } from './Shell';

interface Shown { key: string; card: ReactNode; task?: string | null }

/** One card a screen: swipe sideways for the next, or step with the arrows in the bar. */
function useDeck(cards: Shown[], start: string | undefined, kind: 'do' | 'read') {
  const deck = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(() => Math.max(0, cards.findIndex((c) => c.key === start)));
  const shown = Math.min(at, Math.max(0, cards.length - 1));
  const ready = cards.length > 0;
  // Opened at the card you tapped.
  useLayoutEffect(() => { const el = deck.current; if (el && shown) el.scrollLeft = shown * el.clientWidth; }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (at > shown) setAt(shown); }, [at, shown]);
  const to = (i: number) => deck.current?.children[i]?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
  return {
    step: cards.length > 1 && (
      <span className="ph-step">
        <button type="button" disabled={shown === 0} aria-label={tr('phoneView.previous')} onClick={() => to(shown - 1)}>‹</button>
        <span aria-live="polite">{tr('phoneView.ofN', { at: shown + 1, n: cards.length })}</span>
        <button type="button" disabled={shown === cards.length - 1} aria-label={tr('phoneView.next')} onClick={() => to(shown + 1)}>›</button>
      </span>
    ),
    deck: (
      <div className={`ph-deck ${kind}`} ref={deck} onScroll={(e) => { const el = e.currentTarget; if (e.target === el) setAt(Math.round(el.scrollLeft / Math.max(1, el.clientWidth))); }}>
        {cards.map((c, i) => <div key={c.key} className="ph-card"><WholeCard.Provider value={i === shown}>{c.card}</WholeCard.Provider></div>)}
      </div>
    ),
  };
}

/** What a text says, in a line or two: without its marks, links by their words. */
const plain = (md: string) => md.slice(0, 600).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#+|[-*>]|\d+\.)\s+/gm, '').replace(/[*`|]+/g, ' ').replace(/\s+/g, ' ').trim();

function ReadRow({ id, title, from, at, text }: { id: string; title: string; from: ReactNode; at: string; text: string }) {
  const now = useNow(30_000);
  return (
    <Link to={'/waiting/$item' as '/task/$id'} params={{ item: id } as never} className="ph-row">
      <span className="ph-row-t"><b>{taskWords(title)}</b><small className="ph-says">{plain(text)}</small><small className="ph-from">{fmtAgo(at, now)} · {from}</small></span>
      <span className="ph-go" aria-hidden>›</span>
    </Link>
  );
}
const TaskName = ({ id }: { id: string }) => <>{useTaskTitle(id)}</>;

/** What is only to read, newest as the full page has it. */
function useToRead() {
  const { data } = useSnapshot();
  const now = useNow(30_000);
  const hidden = useUi((s) => s.hidden);
  const results = (data?.queue ?? []).filter((q) => !hidden.has(q.id) && waitTypeOf(q) === 'result' && !isDeferred(q, now));
  const notes = (data?.signals ?? []).filter((s) => messageToRead(s, now) && !hidden.has(`signal:${s.id}`));
  return { results, notes, n: results.length + notes.length };
}

/** Opened from a task, or from a notification (?task=): its cards first in view. */
let cardsOf: string | null = null;
export const showCardsOf = (task: string) => { cardsOf = task; };

/** Which of the two was open, for the way back from a message. */
let lastPicked: 'do' | 'read' | null = null;

/** What waits on you, one card a screen. What is only to read is a list beside it; a tap opens one (ReadPage). */
export function NeedsYouPage() {
  const { data } = useSnapshot();
  const now = useNow(30_000);
  const hidden = useUi((s) => s.hidden);
  const nameOf = useSourceName();
  const [picked, setPicked] = useState(() => (cameBack() ? lastPicked : null));
  const queue = (data?.queue ?? []).filter((q) => !hidden.has(q.id));
  const calls = callBuckets(queue.filter((q) => { const t = waitTypeOf(q); return t === 'decide' || t === 'answer'; }), data?.actions ?? [], now);
  const actions = new Map<string, ActionItem>((data?.actions ?? []).map((a) => [a.id, a]));
  const cards: Shown[] = [
    ...groupByTask(calls.active).flatMap(([id, items]) => withDigests(inOrder(items, actions), actions).map((x) => ({ key: entryKey(x), task: id, card: <EntryCard x={x} actions={actions} showTask /> }))),
    ...calls.stuck.map((a) => ({ key: `s:${a.id}`, card: <StuckRow a={a} /> })),
  ];
  const read = useToRead();
  const [task] = useState(() => { const id = cardsOf ?? new URLSearchParams(window.location.search).get('task'); cardsOf = null; return id; });
  const { deck, step } = useDeck(cards, cards.find((c) => task && c.task === task)?.key, 'do');
  const view = picked ?? (!cards.length && read.n ? 'read' : 'do');
  useEffect(() => { lastPicked = view; }, [view]);
  if (!data) return <PhonePage title={tr('phoneView.needsYou')}><Loading /></PhonePage>;
  const tab = (k: 'do' | 'read', label: string, n: number) => <button type="button" aria-pressed={view === k} onClick={() => setPicked(k)}>{label}{n > 0 && <b>{n}</b>}</button>;
  return (
    <PhonePage title={tr('phoneView.needsYou')} still={view === 'do' && cards.length > 0} right={view === 'do' && step}>
      {read.n > 0 && <div className="seg ph-seg" role="group" aria-label={tr('phoneView.needsYou')}>{tab('do', tr('phoneView.toDecide'), cards.length)}{tab('read', tr('phoneView.toRead'), read.n)}</div>}
      {view === 'read' && read.n > 0 ? (
        <section className="ph-group">
          {read.results.map((q) => <ReadRow key={q.id} id={q.id} title={q.title ?? ''} from={q.task ? <TaskName id={q.task} /> : 'LazyWhale'} at={q.createdAt} text={q.body ?? ''} />)}
          {read.notes.map((s) => <ReadRow key={s.id} id={`signal:${s.id}`} title={s.title ?? ''} from={nameOf(s.source)} at={s.at} text={s.source === 'slack' ? slackText(s.text) : s.text} />)}
        </section>
      ) : !cards.length ? <p className="empty-note ph-empty">{tr('phoneView.nothingNeedsYou')}</p> : deck}
    </PhonePage>
  );
}

/** One of those to read, the whole screen for it; the next ones are a swipe away. After the last it is the list again. */
export function ReadPage() {
  const { item } = useParams({ strict: false }) as { item: string };
  const { data } = useSnapshot();
  const go = useGo();
  const read = useToRead();
  const cards: Shown[] = [...read.results.map((q) => ({ key: q.id, card: <QueueCard item={q} /> })), ...read.notes.map((s) => ({ key: `signal:${s.id}`, card: <SignalCard s={s} /> }))];
  const { deck, step } = useDeck(cards, item, 'read');
  const none = !!data && !cards.length;
  useEffect(() => { if (none) go('/waiting'); }, [none]); // eslint-disable-line react-hooks/exhaustive-deps
  return <PhonePage title={tr('phoneView.toRead')} back="/waiting" still={cards.length > 0} right={step}>{cards.length ? deck : <Loading />}</PhonePage>;
}
