import { ModelPick, picksModel } from './ModelPick';
// The main chat (主会话): everything said to LazyWhale. SessionTalk is the other conversation: with the task's own session, directly.
import { TaskLink } from './TaskLink';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ActionState, DispatchEntry, SessionMessage, SessionSummary } from '@ws/shared';
import { api, errorText } from '../api';
import { askAbout } from '../store';
import { Link } from '@tanstack/react-router';
import { useMessages, useSessionActivity, useSnapshot, useTask } from '../queries';
import { fmtTime, STATE_LABEL } from '../lib/format';
import { taskWords } from '../lib/taskWords';
import { shownState, StateDot } from './Board';
import { tr } from '../lib/i18n';
import { withBase } from '../lib/base';
import { doingInWords, grouped, heldInWords, noticeInWords, stepName, stepsInWords, type CardStates } from '../lib/steps';
import { useChatBox } from '../lib/chatBox';
import { setDraft, useDraft } from '../lib/drafts';
import { Markdown } from './Markdown';
import { ReplyBox } from './ReplyBox';
import { SentImages, splitImages } from './Attach';

/** Your message: its text, then the images you pasted, shown as images rather than their [Image: …] lines. */
function YourText({ text, md = false, pictures = [] }: { text: string; md?: boolean; /** Pasted in the agent's terminal: in the text they are [Image #2]. */ pictures?: string[] }) {
  const s = splitImages(pictures.length ? text.replace(/\[Image #\d+\] ?/g, '') : text);
  return <>{s.text && (md ? <Markdown text={s.text} /> : s.text)}<SentImages urls={[...pictures.map(withBase), ...s.images]} files={s.files} /></>;
}

/** Keeps the log at its end as messages arrive, unless you scrolled up to read. `last`: a part at the end that is read from its top when it is taller than the log. */
function useStickToBottom(dep: unknown, last?: React.RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Where the log was put from here: the event of that scroll may come after more has been added, and is not you scrolling.
  const put = useRef(-1);
  const toEnd = useRef(() => {});
  toEnd.current = () => {
    const el = ref.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
    const over = last?.current ? el.getBoundingClientRect().top + 12 - last.current.getBoundingClientRect().top : 0;
    if (over > 0) el.scrollTop -= over;
    put.current = el.scrollTop;
  };
  useEffect(() => toEnd.current(), [dep]);
  // What is already there can grow (a card fills in, a picture loads), and the log itself can get lower.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const o = new ResizeObserver(() => toEnd.current());
    o.observe(el);
    if (el.firstElementChild) o.observe(el.firstElementChild);
    return () => o.disconnect();
  }, []);
  const onScroll = () => { const el = ref.current; if (el && Math.abs(el.scrollTop - put.current) > 1) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; };
  return { ref, onScroll };
}

/** A piece of a task's page you are asking LazyWhale about ("跟 LazyWhale 说" next to it). */
export interface Quote { task: string; label: string; text: string }

/** The message LazyWhale gets: the quoted part as a block quote, then what you typed. */
export const withQuote = (q: Quote | null, text: string) =>
  q?.text ? `> ${q.label}\n${q.text.split('\n').map((l) => `> ${l}`).join('\n')}\n\n${text}` : text;

/** Your message and what LazyWhale said after it, oldest turn first. A reply that came later on its own is its own turn. */
function turns(entries: DispatchEntry[]): DispatchEntry[][] {
  const out: DispatchEntry[][] = [];
  for (const e of entries) {
    if (e.role === 'you' || !out.length) out.push([e]);
    else out[out.length - 1].push(e);
  }
  return out;
}

/** A task in the chat: its title and how it stands now. A click opens it. */
function TaskCard({ id }: { id: string }) {
  const t = useSnapshot().data?.tasks.find((x) => x.id === id);
  if (!t) return <TaskLink id={id} arrow />;
  const state = shownState(t);
  return (
    <Link to="/task/$id" params={{ id }} className="chat-task" title={tr('common.openTheTask')}>
      <b><StateDot state={state} />{taskWords(t.title)}</b>
      <small>{taskWords(id)} · {STATE_LABEL[state]}</small>
    </Link>
  );
}

/** What was said to LazyWhale and what it answered. `task`: the log of that one task, on its own page. */
export function ChatLog({ entries, newestFirst = false, task }: { entries: DispatchEntry[]; newestFirst?: boolean; task?: string }) {
  // A task is a card where it was spoken of last; earlier on, a plain link.
  const last = new Map<string, number>();
  for (const e of entries) if (e.task) last.set(e.task, e.id);
  const list = turns(entries);
  return <>{(newestFirst ? [...list].reverse() : list).map((turn) => (
    <div key={turn[0].id} className="lazywhale-turn">
      {turn.map((e) => (
        <div key={e.id} className={`msg ${e.role === 'you' ? 'me' : 'them'} ${e.pending ? 'pending' : ''}`}>
          <div className="bubble">
            {e.role === 'you' ? <YourText text={e.text} md />
              : e.pending && /^[.…\s]*$/.test(e.text) ? <span className="typing" role="status"><span className="typing-dots" aria-hidden><i /><i /><i /></span>{tr('chat.lazywhaleIsWorkingOn')}</span>
              : <>{<Markdown text={e.text} />}{e.pending && <span className="typing-dots tail" aria-hidden><i /><i /><i /></span>}</>}
            {e.detail && (
              <details className="small session-said">
                <summary>{tr('chat.seeTheSessionsOwn')}</summary>
                <Markdown text={e.detail} />
              </details>
            )}
            {e.task && e.task !== task && last.get(e.task) !== e.id && <TaskLink id={e.task} arrow />}
          </div>
          {e.task && e.task !== task && last.get(e.task) === e.id && <TaskCard id={e.task} />}
          <span className="when">{fmtTime(e.at)}{e.role === 'you' && e.scope && e.scope !== task && !e.task ? <> · <TaskLink id={e.scope} className="linky" /></> : null}</span>
        </div>
      ))}
    </div>
  ))}</>;
}

/**
 * The main chat (主会话): everything said to LazyWhale. `quote` is a part of a task's page you brought along; it goes with the
 * next message, and LazyWhale takes that task as the one you mean. `waiting` is what waits on you, under the last message.
 * Where the box sits is the user's setting (lib/chatBox): at the bottom with the history oldest first above it, or on
 * top with the newest turn first below it. The box takes the cursor when the page opens.
 */
export function WhaleChat({ entries, quote, onClearQuote, waiting, notice }: { entries: DispatchEntry[]; quote: Quote | null; onClearQuote: () => void; waiting?: React.ReactNode; notice?: React.ReactNode }) {
  const where = useChatBox();
  const { ref, onScroll } = useStickToBottom(entries.length + (entries.at(-1)?.text ?? ''));
  const ask = (
    <div className="lazywhale-ask">
      {notice}
      {quote && (
        <div className="lazywhale-quote">
          <div className="lazywhale-quote-h"><span className="dim small">{tr('common.about')}</span> <TaskLink id={quote.task} className="linky small" />{quote.label && <b className="small">{quote.label}</b>}<span className="grow" />
            <button type="button" className="plainbtn dim" aria-label={tr('chat.removeTheQuote')} onClick={onClearQuote}>×</button></div>
          {quote.text && <div className="lazywhale-quote-t small">{quote.text.length > 600 ? `${quote.text.slice(0, 600)}…` : quote.text}</div>}
        </div>
      )}
      <ReplyBox draft="chat:lazywhale" chat autoFocus minRows={1} placeholder={quote ? tr('chat.whatShouldLazywhaleDo') : tr('chat.tellLazywhalePastingA')} short={tr('phoneView.tellLazywhale')}
        onSend={async (t) => {
          if (!quote) return void await api.dispatch(t);
          onClearQuote();
          try { await api.taskChat(quote.task, withQuote(quote, t)); } catch (e) { askAbout(quote); throw e; }
        }} />
    </div>
  );
  const history = (
    <div className="lazywhale-history">
      {entries.length === 0 && <p className="dim empty-note">{tr('chat.hiIAmLazywhale')}</p>}
      {where === 'top' && waiting}
      <ChatLog entries={entries} newestFirst={where === 'top'} />
      {where !== 'top' && waiting}
    </div>
  );
  const label = tr('common.mainChat');
  if (where === 'top') return <div className="pane"><section className="lazywhale-tab" aria-label={label}>{ask}{history}</section></div>;
  return (
    <section className="lazywhale-chat" aria-label={label}>
      <div className="lazywhale-log" ref={ref} onScroll={onScroll}>{history}</div>
      {ask}
    </section>
  );
}

/** What you sent and the session has not shown yet, by task: a working agent takes it up only at its next step. */
const unsent = new Map<string, { text: string; at: number; sent?: boolean }[]>();
/** One message at a time into a session, in the order you sent them: each is typed in and then checked, which takes seconds. */
const line = new Map<string, Promise<unknown>>();
const inTurn = (taskId: string, send: () => Promise<unknown>) => { const p = (line.get(taskId) ?? Promise.resolve()).catch(() => undefined).then(send); line.set(taskId, p); return p; };
/** It may arrive together with other words (several messages kept while the task slept go in as one). */
const holds = (all: string, part: string) => all.replace(/\s+/g, ' ').includes(part.replace(/\s+/g, ' ').trim());

/** The steps between two answers, as one line of words that opens: each step, and the call itself under it. `live`: the last one is going on now. */
function Steps({ list, live, states }: { list: SessionMessage[]; live: boolean; states?: CardStates }) {
  const last = live ? list.findLast((m) => m.role === 'tool') : undefined, now = last ? stepName(last) : '';
  return (
    <details className="msg did">
      <summary><span>{stepsInWords(list)}{now && <span className="did-now"> · {now}</span>}</span><span className="did-open" aria-hidden /></summary>
      <ol>{list.map((m) => { if (m.role !== 'tool') return <li key={m.seq}><span>{heldInWords(m, states)}</span></li>; const name = stepName(m); return <li key={m.seq}>{name && <span>{name}</span>}<code>{m.text}</code></li>; })}</ol>
    </details>
  );
}

/** What was held, refused or stopped, and LazyWhale's own words to the session: one short line; the full text opens. */
function Notice({ text }: { text: string }) {
  const short = noticeInWords(text);
  if (short === text.trim() || text.startsWith('[Request interrupted')) return <div className="msg said-note">{short}</div>;
  return <details className="msg did said-note"><summary><span>{short}</span><span className="did-open" aria-hidden /></summary><p>{text}</p></details>;
}

/** What was said and done, in order: the bubbles, the steps between them on one line, the notices. `working`: it is still going on. `states`: how the cards of its held steps stand. */
export function SaidRows({ list, working = false, states }: { list: SessionMessage[]; working?: boolean; states?: CardStates }) {
  const rows = grouped(list, states);
  return <>{rows.map((m, i) => {
    if (Array.isArray(m)) return <Steps key={m[0]!.seq} list={m} live={working && i === rows.length - 1} states={states} />;
    if (m.role === 'note' || m.role === 'system') return <Notice key={m.seq} text={m.text} />;
    // LazyWhale's own notices to the session (a card approved, a follow-up) start with its name.
    const you = m.role === 'user';
    if (you && m.text.startsWith('LazyWhale')) return <Notice key={m.seq} text={m.text} />;
    // The time stands under what you said and under the end of each answer; between them, on pointing at a line.
    const next = rows.slice(i + 1).find((x) => !Array.isArray(x) && (x.role === 'user' || x.role === 'assistant')) as SessionMessage | undefined;
    const timed = you || (next ? next.role === 'user' : !working);
    return (
      <div key={m.seq} className={`msg ${you ? 'me' : 'them'}`} title={timed ? undefined : fmtTime(m.at)}>
        <div className="bubble">{you ? <YourText text={m.text} pictures={m.pictures} md /> : <Markdown text={m.text} />}</div>
        {timed && <span className="when">{fmtTime(m.at)}</span>}
      </div>
    );
  })}</>;
}

const PAGE = 60;
/** What waits for you in the task: how many, which (`key`), and their cards. */
export interface Asks { n: number; key: string; cards: React.ReactNode }
/**
 * The conversation with a task's own session: what you and LazyWhale told it, what it answered, and each step it took.
 * What you type goes to it directly, not through LazyWhale's chat. For an agent without a terminal (Codex) it is the
 * only view; for Claude the other one is its terminal (`onTerminal`), where its own questions are answered.
 */
export function SessionTalk({ executor, taskId, session, agent, closed, top, asks, onTerminal }: { executor: string; taskId: string; session: SessionSummary | undefined; agent: string; closed: boolean; top?: React.ReactNode; asks: Asks; /** `computer`: its terminal is not on this page. */ onTerminal?: (() => void) | 'computer' }) {
  const [n, setN] = useState(PAGE);
  const { data, error, isFetching } = useMessages(session?.id, n);
  const activity = useSessionActivity(session?.id);
  const list = data ?? [];
  const { data: task } = useTask(taskId);
  const states = useMemo(() => new Map<string, ActionState>(task?.actions.map((a) => [a.id, a.state])), [task?.actions]);
  const [, redraw] = useState(0);
  const waiting = (unsent.get(taskId) ?? []).filter((u) => !list.some((m) => m.role === 'user' && Date.parse(m.at) >= u.at - 5000 && holds(m.text, u.text)));
  unsent.set(taskId, waiting);
  // Kept by LazyWhale until this reply is over (another agent gets them): also the ones sent from another window.
  const kept = session?.kept;
  const shown = waiting.filter((u) => !kept?.said.some((k) => holds(k.text, u.text)));
  const send = async (text: string) => {
    // A command (/clear) never shows as a message.
    if (/^\/\w/.test(text)) return void await inTurn(taskId, () => api.sendToTask(taskId, text));
    const mine: { text: string; at: number; sent?: boolean } = { text, at: Date.now() };
    unsent.set(taskId, [...(unsent.get(taskId) ?? []), mine]); redraw((x) => x + 1);
    try { await inTurn(taskId, () => api.sendToTask(taskId, text)); mine.sent = true; redraw((x) => x + 1); }
    catch (e) { unsent.set(taskId, (unsent.get(taskId) ?? []).filter((u) => u !== mine)); redraw((x) => x + 1); back.current = { text: text.trim(), at: mine.at }; throw e; }
  };
  // Words put back in the box that turn out to have gone in after all (LazyWhale restarted in between): out of the box again.
  const box = `session:${taskId}`;
  const [typed] = useDraft(box);
  const back = useRef<{ text: string; at: number } | null>(null);
  const arrived = !!typed && back.current?.text === typed.trim() && list.some((m) => m.role === 'user' && Date.parse(m.at) >= back.current!.at - 5000 && holds(m.text, typed));
  useEffect(() => { if (arrived) { back.current = null; setDraft(box, null); } }, [arrived, box]);
  const working = session?.state === 'working';
  const asksRef = useRef<HTMLDivElement>(null);
  // The line that says what it is doing takes room too: without it here it was cut off at the bottom.
  const { ref, onScroll } = useStickToBottom(`${list.at(-1)?.seq ?? 0}:${waiting.length}:${working}:${activity ?? ''}:${asks.key}`, asksRef);
  // Scrolled away from them: a button over the box says they are there, and goes there.
  const [inView, setInView] = useState(true);
  const any = asks.n > 0;
  useEffect(() => {
    if (!any || !asksRef.current) return;
    const o = new IntersectionObserver((es) => setInView(es.at(-1)!.isIntersecting), { root: ref.current });
    o.observe(asksRef.current);
    return () => { o.disconnect(); setInView(true); };
  }, [any, ref]);
  const said = list.filter((m) => m.role === 'user' || m.role === 'assistant').length;
  return (
    <section className="lazywhale-chat" aria-label={tr('chat.conversationWith', { agent })}>
      {top}
      <div className="lazywhale-log" ref={ref} onScroll={onScroll}>
        <div className="lazywhale-history">
          {error && <p className="empty-note">{errorText(error)}</p>}
          {said >= n && <button type="button" className="btn quiet sm talk-more" disabled={isFetching} onClick={() => setN(n * 4)}>{tr('common.showEarlier')}</button>}
          {!data && !error && session && <p className="dim empty-note">{tr('common.loading2')}</p>}
          {!list.length && !waiting.length && !error && (data || !session) && <p className="dim empty-note">{tr('chat.sayBelowWhatTo')}</p>}
          <SaidRows list={list} working={working} states={states} />
          {kept?.said.map((k) => (
            <div key={`k${k.at}`} className="msg me pending">
              <div className="bubble"><YourText text={k.text} md /></div>
              <span className="when">{kept.problem ? tr('chat.keptProblem', { agent: kept.to }) : tr('chat.keptFor', { agent: kept.to })}</span>
            </div>
          ))}
          {kept?.problem && <div className="msg said-note">{kept.problem}</div>}
          {shown.map((u) => (
            <div key={`u${u.at}`} className="msg me pending">
              <div className="bubble"><YourText text={u.text} md /></div>
              <span className="when">{u.sent ? tr('chat.sentReadAfterThe') : tr('common.sending')}</span>
            </div>
          ))}
          {working && <div className="msg activity"><span className="typing" role="status"><span className="typing-dots" aria-hidden><i /><i /><i /></span>{doingInWords(activity)}</span></div>}
          {any && <div className="talk-asks" ref={asksRef} role="group" aria-label={tr('chat.waitingForYou')}>{asks.cards}</div>}
          {onTerminal && !any && session?.state === 'waiting' && <div className="msg note">{tr('chat.hasStoppedAndAsks', { agent })} {onTerminal === 'computer' ? tr('phoneView.answerItOnYour') : <button type="button" className="btn sm" onClick={onTerminal}>{tr('chat.openTheTerminal')}</button>}</div>}
        </div>
      </div>
      <div className="lazywhale-ask">
        {any && !inView && <button type="button" className="asks-jump" onClick={() => asksRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>{tr('chat.thingOneOtherWaiting', { n: asks.n })} <span aria-hidden>↓</span></button>}
        <ReplyBox draft={`session:${taskId}`} chat autoFocus tools={!closed && picksModel(executor) && <ModelPick key={executor} agent={executor} task={taskId} />} onStop={working && session ? () => api.interrupt(session.id) : undefined} minRows={1} placeholder={closed ? tr('chat.thisTaskIsCleaned') : tr('chat.messageThisTask')} short={closed ? tr('phoneView.writeToReopenIt') : undefined} onSend={send} />
      </div>
    </section>
  );
}
