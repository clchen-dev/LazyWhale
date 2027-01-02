// The Memory tab of the LazyWhale page (under Background): candidates to confirm, or, in automatic mode, what LazyWhale changed by
// itself with an Undo on each; notes sessions wrote, notes that need a look, every note,
// and whether memory is helping. The notes are files in the workspace's Claude Code memory folder (app/server/src/memory.ts).
import { TaskLink } from '../components/TaskLink';
import { taskWords } from '../lib/taskWords';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MemoryChange, MemoryNote, MemoryView } from '@ws/shared';
import { api, errorText } from '../api';
import { focusMemory, qk, toast, useUi } from '../store';
import { tr, byLanguage } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { fmtAgo, fmtTime, home } from '../lib/format';
import { Markdown } from '../components/Markdown';
import { MemoryAuto } from '../components/SettingsControls';
import { composing } from '../lib/composing';
import { useDraft, useForm } from '../lib/drafts';

const KIND = byLanguage<Record<string, string>>(() => ({
  process: tr('memory.process'),
  people: tr('memory.people'),
  standard: tr('memory.standards'),
  answer: tr('memory.answeredQuestions'),
  routing: tr('memory.howToHandleMessages'),
  feedback: tr('memory.howToWorkFrom'),
  project: tr('memory.projectAndSystemFacts'),
  reference: tr('memory.reference'),
  user: tr('memory.aboutYou'),
  other: tr('verb.other'),
}));
const ORDER = ['process', 'people', 'standard', 'answer', 'routing', 'feedback', 'project', 'reference', 'user', 'other'];
const PLACE = byLanguage<Record<string, string>>(() => ({
  kickoff: tr('memory.taskStart'),
  brief: tr('memory.cardBrief'),
  ask: tr('memory.question'),
  route: tr('memory.routing'),
}));
type Col = 'cand' | 'unseen' | 'review' | 'all' | 'stats';

const act = async (id: number, verb: Parameters<typeof api.memoryDo>[1], body: Record<string, unknown>, done: string) => {
  try { const r = await api.memoryDo(id, verb, body); toast(verb === 'delete' && r.file ? `${done} ${home(r.file)}` : done); return true; } catch (e) { toast(errorText(e), true); return false; }
};

function Evidence({ n }: { n: MemoryNote }) {
  if (!n.evidence.length) return null;
  return (
    <ul className="mem-ev">
      {n.evidence.slice(-6).map((e) => (
        <li key={e.ref} className="small">
          <span className="mono dim">{e.ref}</span> {e.task && <TaskLink id={e.task} />} <span className="dim">{fmtTime(e.at)} · {({ say: tr('memory.youSaid'), reject: tr('memory.youRejectedAndSaid'), answer: tr('memory.youAnswered'), choice: tr('memory.youChose'), edit: tr('memory.youChangedItTo') } as Record<string, string>)[e.picked ? 'choice' : e.kind] ?? ''}</span> “{e.quote}”
        </li>
      ))}
    </ul>
  );
}

function Editor({ draft, description, body, save, cancel, label }: { /** Where its text is kept until it is saved. */ draft: string; description: string; body: string; save: (d: string, b: string) => Promise<unknown>; cancel: () => void; label: string }) {
  const [{ d, b }, change, drop] = useForm(draft, { d: description, b: body });
  const [busy, setBusy] = useState(false);
  return (
    <div className="mem-edit">
      <label className="small dim">{tr('memory.oneSentenceDescriptionThe')}
        <input type="text" value={d} onChange={(e) => change({ d: e.target.value })} /></label>
      <label className="small dim">{tr('memory.text')}
        <textarea className="payload-edit" value={b} rows={Math.min(22, Math.max(6, b.split('\n').length + 1))} onChange={(e) => change({ b: e.target.value })} /></label>
      <div className="btns">
        <button type="button" className="btn you" disabled={busy || !b.trim()} onClick={async () => { setBusy(true); if (await save(d, b)) drop(); setBusy(false); }}>{label}</button>
        <button type="button" className="btn" onClick={() => { drop(); cancel(); }}>{tr('common.cancel')}</button>
      </div>
    </div>
  );
}

/** 跟 LazyWhale 说怎么改: what is typed becomes candidates (a change to a note, or a new one) to confirm under 候选. With `note`, it is about that note. */
function Tell({ note, onMade }: { note?: number; onMade: () => void }) {
  const [kept, setText] = useDraft(note != null ? `memory-tell:${note}` : 'memory-tell');
  const text = kept ?? '';
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true); setMsg('');
    try {
      const r = await api.memorySay(t, note);
      if (r.made) { setText(null); toast(r.written ? tr('memory.doneOneOtherUndo', { made: r.made }) : tr('memory.lazywhaleProposedOneOther', { made: r.made })); onMade(); }
      setMsg(r.reply);
    } catch (e) { setMsg(errorText(e)); } finally { setBusy(false); }
  };
  const ph = note != null ? tr('memory.tellLazywhaleHowTo') : tr('memory.tellLazywhaleWhatTo');
  return (
    <div className="mem-tell">
      <div className="replybox">
        <textarea value={text} aria-label={ph} placeholder={tr('memory.enterToSendShift', { prompt: ph })} rows={Math.min(8, Math.max(note != null ? 1 : 2, text.split('\n').length))} disabled={busy}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !composing(e.nativeEvent)) { e.preventDefault(); void send(); } }} />
        <button type="button" className="btn you" disabled={busy || !text.trim()} onClick={() => void send()}>{busy ? tr('memory.lazywhaleIsOnIt') : tr('memory.haveLazywhaleChangeIt')}</button>
      </div>
      {msg && <p className="small mem-tell-msg">{msg}</p>}
    </div>
  );
}

function Candidate({ n, watching = false }: { n: MemoryNote; watching?: boolean }) {
  // The text the editor was opened on (MemoryNote.hash): a note changed since is not replaced.
  const [editing, setEditing] = useState<string | false>(false);
  const d = n.draft;
  if (!d) return null;
  return (
    <article className={`card mem-card ${watching ? '' : 'you'}`}>
      <header className="card-h">
        <span className="chip">{KIND[d.kind] ?? d.kind}</span>
        {n.target && <span className="chip work" title={n.target}>{tr('memory.changesAnExistingNote')}</span>}
        {watching && <span className="chip off" title={tr('memory.aPreferenceInferredFrom')}>{tr('memory.seenOnceWatching')}</span>}
        <span className="title">{n.target ? n.target.replace(/\.md$/, '') : d.title}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(n.createdAt)}</span>
      </header>
      {editing ? (
        <Editor draft={`memory:${n.id}:${editing}`} description={d.description} body={n.body ?? d.body} label={tr('memory.saveAndNoteIt')} cancel={() => setEditing(false)}
          save={(description, body) => act(n.id, 'accept', { description, body, base: editing }, tr('common.noted'))} />
      ) : (
        <>
          <p className="mem-desc">{d.description}</p>
          {n.target && d.change && <p className="small"><b>{tr('memory.whatChanges')}</b>{d.change}</p>}
          {n.target && n.oldBody != null ? (
            <div className="mem-diff">
              <div><h4 className="small dim">{tr('memory.theNoteNow')}</h4><Markdown text={n.oldBody} /></div>
              <div><h4 className="small dim">{tr('memory.becomes')}</h4><Markdown text={n.body ?? d.body} /></div>
            </div>
          ) : <div className="card-b mem-body"><Markdown text={n.body ?? d.body} /></div>}
          <Evidence n={n} />
          {(d.applies.classes?.length || d.applies.templates?.length || d.applies.terms?.length) ? (
            <p className="small dim">{tr('memory.appliesTo')}{[...(d.applies.classes ?? []), ...(d.applies.templates ?? []), ...(d.applies.terms ?? [])].map((x) => <span key={x} className="chip off">{x}</span>)}</p>
          ) : null}
          <div className="btns">
            <button type="button" className="btn you" onClick={() => void act(n.id, 'accept', { base: n.target ? n.hash ?? undefined : undefined }, tr('common.noted'))}>{tr('memory.noteIt')}</button>
            <button type="button" className="btn" onClick={() => setEditing((n.target && n.hash) || '-')}>{tr('memory.editThenNote')}</button>
            <button type="button" className="btn" title={tr('memory.dropsItAndThe')} onClick={() => void act(n.id, 'refuse', {}, tr('memory.notNotedItWill'))}>{tr('memory.doNotNote')}</button>
          </div>
        </>
      )}
    </article>
  );
}

const DID = byLanguage<Record<MemoryChange['kind'], string>>(() => ({
  new: tr('common.new'),
  update: tr('memory.updated'),
  split: tr('memory.shortened'),
  archive: tr('memory.archived'),
  skipped: tr('memory.notNoted'),
}));
/** One thing LazyWhale did by itself: what, from which words of yours, and the way back. */
function ChangeRow({ c, open }: { c: MemoryChange; open: (id: number) => void }) {
  const [busy, setBusy] = useState(false);
  const undo = async () => {
    setBusy(true);
    try { await api.memoryUndo(c.id); toast(tr('memory.undoneTheSameThing')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <li className={`mem-change ${c.undoneAt ? 'undone' : ''}`}>
      <span className={`chip ${c.kind === 'new' ? 'ok' : c.kind === 'update' ? 'work' : 'off'}`}>{DID[c.kind]}</span>
      <div className="mem-change-main">
        <div>{c.note != null ? <button type="button" className="linky plainbtn mono" onClick={() => open(c.note!)}>{c.name}</button> : <span className="mono">{c.name}</span>} <span className="dim small">{fmtAgo(c.at)}</span></div>
        <p className="small">{taskWords(c.summary ?? '')}</p>
        {c.evidence.length > 0 && <p className="small dim">{c.evidence.at(-1)!.picked ? tr('memory.youPicked') : c.evidence.at(-1)!.kind === 'edit' ? tr('memory.youChangedTheDraft') : tr('memory.youSaid2')}“{c.evidence.at(-1)!.quote.slice(0, 200)}”</p>}
      </div>
      {c.undoneAt ? <span className="dim small">{tr('memory.undone')}</span> : c.kind !== 'skipped' && <button type="button" className="btn sm" disabled={busy} onClick={() => void undo()}>{tr('memory.undo')}</button>}
    </li>
  );
}

function Note({ n, col, open: startOpen = false, onMade }: { n: MemoryNote; col: Col; open?: boolean; onMade: () => void }) {
  const [open, setOpen] = useState(startOpen);
  const [editing, setEditing] = useState<string | false>(false);
  const ref = useRef<HTMLDetailsElement>(null);
  const full = useQuery({ queryKey: qk.memoryNote(n.id), queryFn: () => api.memoryNote(n.id), enabled: open, staleTime: 5000 });
  useEffect(() => { if (startOpen) { setOpen(true); ref.current?.scrollIntoView({ block: 'center' }); } }, [startOpen]);
  const f = full.data;
  return (
    <details ref={ref} className={`mem-note ${startOpen ? 'focus' : ''}`} open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <span className="mono mem-name">{n.name}</span>
        <span className="mem-sum">{n.description}</span>
        <span className="mem-chips">
          {n.missedNew > 0 && <span className="chip bad" title={tr('memory.timesYouCorrectedThe')}>{tr('memory.correctedAgain', { missedNew: n.missedNew })}</span>}
          {n.stale && <span className="chip off">{tr('memory.notUsedForLong')}</span>}
          {n.direct && <span className="chip work">{tr('memory.answersDirectly')}</span>}
          {n.confirmed ? <span className="chip ok" title={tr('memory.youConfirmedItOn', { confirmed: n.confirmed })}>{tr('memory.confirmed')}</span> : n.lapsed ? <span className="chip off" title={tr('memory.youConfirmedAnEarlier')}>{tr('memory.changedSinceConfirmed')}</span> : n.origin === 'lazywhale' ? <span className="chip off" title={tr('memory.lazywhaleNotedItBy')}>{tr('memory.notedByLazywhale')}</span> : <span className="chip off" title={tr('memory.writtenByASession')}>{tr('memory.unconfirmed')}</span>}
          {n.used > 0 && <span className="chip off" title={n.lastUsed ? tr('memory.lastPickedByLazywhale', { lastUsed: fmtTime(n.lastUsed) }) : ''}>{tr('memory.used', { used: n.used })}</span>}
        </span>
      </summary>
      {open && (
        <div className="mem-open">
          {!f ? <p className="dim small">{full.error ? errorText(full.error) : tr('common.loading')}</p> : editing ? (
            <Editor draft={`memory:${n.id}:${editing}`} description={f.description} body={f.body ?? ''} label={tr('memory.saveAlsoConfirmsIt')} cancel={() => setEditing(false)}
              save={async (description, body) => { const ok = await act(n.id, 'edit', { description, body, base: editing }, tr('memory.saved')); if (ok) setEditing(false); return ok; }} />
          ) : (
            <>
              <div className="mem-body"><Markdown text={f.body ?? ''} /></div>
              <Evidence n={f} />
              {f.uses.length > 0 && (
                <p className="small dim">{tr('memory.pickedByLazywhale')}{f.uses.slice(0, 8).map((u, i) => <span key={i} className={`chip ${u.flag ? 'you' : 'off'}`} title={`${fmtTime(u.at)}${u.outcome ? ` · ${u.outcome}` : ''}`}>{PLACE[u.place] ?? u.place} {u.ref ?? ''}{u.flag ? (u.place === 'brief' ? tr('memory.flagged') : tr('memory.suggested')) : ''}</span>)}</p>
              )}
              <p className="small dim mono">{f.file}</p>
              <Tell note={n.id} onMade={onMade} />
              <div className="btns">
                {(!n.confirmed || n.unseen) && <button type="button" className="btn you" onClick={() => void act(n.id, 'confirm', { base: f.hash ?? undefined }, tr('memory.confirmed'))}>{tr('memory.confirm')}</button>}
                {col === 'review' && <button type="button" className="btn" title={tr('memory.theNoteIsFine')} onClick={() => void act(n.id, 'keep', {}, tr('memory.keptAsItIs'))}>{tr('memory.itIsFine')}</button>}
                <button type="button" className="btn" onClick={() => setEditing(f.hash ?? '-')}>{tr('common.edit')}</button>
                {n.kind === 'answer' && n.confirmed && (
                  <button type="button" className="btn" title={tr('memory.whenOnLazywhaleAnswers')}
                    onClick={() => void act(n.id, 'direct', { on: !n.direct }, n.direct ? tr('memory.offSuggestionsOnlyFrom') : tr('memory.onLazywhaleAnswersFrom'))}>{n.direct ? tr('memory.stopAnsweringDirectly') : tr('memory.answerDirectlyFromNow')}</button>
                )}
                <button type="button" className="btn quiet" title={tr('memory.movesItToArchive')}
                  onClick={async () => { if (await confirmed(tr('memory.deleteTheNoteThe', { name: n.name }), { yes: tr('common.delete'), bad: true })) void act(n.id, 'delete', {}, tr('memory.movedTo')); }}>{tr('common.delete')}</button>
              </div>
            </>
          )}
        </div>
      )}
    </details>
  );
}

function Stats({ v }: { v: MemoryView }) {
  const s = v.stats;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%（${a}/${b}）` : tr('memory.noDataYet'));
  return (
    <>
      <p className="dim small">{tr('memory.theNumberThatMatters')}</p>
      <table className="tbl mem-stats">
        <tbody>
          <tr><td>{tr('memory.youCorrectedTheSame')}</td><td>{s.repeats.map((w) => <span key={w.week} className={`chip ${w.covered ? 'bad' : 'off'}`} title={tr('memory.correctionsReadThatWeek', { read: w.read })}>{w.week}：{w.covered}</span>)}</td></tr>
          <tr><td>{tr('memory.cardsRejectedLast30')}</td><td>{s.rejected30}</td></tr>
          <tr><td>{tr('memory.sessionsQuestionsWithA')}</td><td>{pct(s.suggested30, s.asks30)}</td></tr>
          <tr><td>{tr('memory.suggestedAnswersYouTook')}</td><td>{pct(s.suggestTaken, s.suggestDecided)}</td></tr>
          <tr><td>{tr('memory.candidatesThatBecameNotes')}</td><td>{pct(s.accepted, s.accepted + s.refused)}</td></tr>
          <tr><td>{tr('memory.cardsFlaggedAsContradicting')}</td><td>{pct(s.conflictsHeeded, s.conflicts)}</td></tr>
        </tbody>
      </table>
    </>
  );
}

export function MemoryPane() {
  const focus = useUi((s) => s.memoryFocus);
  const [col, setCol] = useState<Col>('cand');
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const { data: v, error } = useQuery({ queryKey: qk.memory(dq), queryFn: () => api.memory(dq || undefined), staleTime: 2000, placeholderData: (old) => old });
  const [busy, setBusy] = useState(false);
  // A link on a card names a note: show it in the full list.
  useEffect(() => { if (focus != null) { setCol('all'); setQ(''); } }, [focus]);
  // With nothing to confirm, the full list is the useful view.
  const first = useRef(true);
  useEffect(() => { if (v && first.current) { first.current = false; if (focus == null && !v.candidates.length && !v.status.auto) setCol(v.unseen.length ? 'unseen' : v.review.length ? 'review' : 'all'); } }, [v, focus]);
  if (!v) return <div className="pane"><p className="dim small">{error ? errorText(error) : tr('common.loading')}</p></div>;
  const st = v.status;
  const run = async () => { setBusy(true); try { await api.consolidate(); toast(st.auto ? tr('memory.consolidationStartedWhatIt') : tr('memory.consolidationStartedCandidatesWill')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const made = () => { focusMemory(null); setCol('cand'); window.scrollTo({ top: 0 }); };
  const shown = v.hits ? v.all.filter((n) => v.hits!.includes(n.id)) : v.all;
  // Nothing here is yours to work through in automatic mode, so those two lists carry no count.
  const mine = (n: number) => (st.auto ? 0 : n);
  const cols: [Col, string, number][] = [st.auto ? ['cand', tr('memory.recentChanges'), 0] : ['cand', tr('memory.candidates'), v.candidates.length], ['unseen', tr('memory.newFromSessions'), mine(v.unseen.length)], ['review', tr('memory.needsALook'), mine(v.review.length)], ['all', tr('common.all'), v.all.length], ['stats', tr('memory.isItHelping'), 0]];
  const last = st.last;
  return (
    <div className="pane mem">
      <div className="mem-top">
        <p className="dim small">
          {st.auto ? tr('memory.memoryIsTheNotes', { dir: home(v.dir), at: st.at }) : tr('memory.memoryIsTheNotesIn', { dir: home(v.dir), at: st.at })}
          {' '}{last ? tr('memory.lastRunCorrectionsRead', { at: fmtTime(last.at), read: last.read, candidates: last.candidates, hasAuto: !!st.auto, covered: last.covered, oneoff: last.oneoff, watch: last.watch ? last.watch : '', hasWatch: !!last.watch, error: last.error ? last.error : '', hasError: !!last.error }) : tr('memory.noRunYet')}
          {st.waiting > 0 && !st.running ? tr('memory.newOneOtherNot', { waiting: st.waiting }) : ''}
        </p>
        <div className="mem-side">{st.enabled && <MemoryAuto on={st.auto} />}
        <button type="button" className="btn sm" disabled={busy || st.running || !st.enabled} title={tr('memory.readTheCorrectionsSince')} onClick={() => void run()}>{st.running ? tr('memory.consolidating') : tr('memory.consolidateNow')}</button></div>
      </div>
      {st.enabled && <Tell onMade={made} />}
      {st.enabled && v.older.long > 0 && (
        <p className="small dim">{v.older.shorten ? tr('memory.olderNotesAreShortened', { n: v.older.long }) : tr('memory.olderNotesAreLeft', { n: v.older.long })}{' '}
          <button type="button" className="linky plainbtn" onClick={() => void api.memoryOlder(!v.older.shorten).catch((e) => toast(errorText(e), true))}>{v.older.shorten ? tr('memory.leaveThemAsThey') : tr('memory.shortenThemToo')}</button></p>
      )}
      <div className="seg mem-seg" role="tablist">
        {cols.map(([k, label, n]) => <button key={k} type="button" role="tab" aria-selected={col === k} aria-pressed={col === k} onClick={() => { setCol(k); if (k !== 'all') focusMemory(null); }}>{label}{n ? ` · ${n}` : ''}</button>)}
      </div>
      {col === 'cand' && st.auto && (
        <>
          <p className="dim small">{tr('memory.whatLazywhaleNotedChanged')}</p>
          {v.changes.length === 0 && <p className="dim small">{tr('common.nothingYet')}</p>}
          <ul className="mem-changes">{v.changes.map((c) => <ChangeRow key={c.id} c={c} open={(id) => focusMemory(id)} />)}</ul>
          {v.watching.length > 0 && <details><summary className="dim small">{tr('memory.seenOnceWatching2', { n: v.watching.length })}</summary>{v.watching.map((n) => <Candidate key={n.id} n={n} watching />)}</details>}
        </>
      )}
      {col === 'cand' && !st.auto && (
        <>
          {v.candidates.length === 0 && <p className="dim small">{tr('memory.noCandidatesNowTick')}</p>}
          {v.candidates.map((n) => <Candidate key={n.id} n={n} />)}
          {v.watching.length > 0 && <><h2 className="sub-h">{tr('memory.seenOnceWatching3')} <span className="dim">{v.watching.length}</span></h2>{v.watching.map((n) => <Candidate key={n.id} n={n} watching />)}</>}
        </>
      )}
      {col === 'unseen' && (
        <>
          <p className="dim small">{tr('memory.notesSessionsWroteOr')}</p>
          {v.unseen.length === 0 && <p className="dim small">{tr('memory.nothingNew')}</p>}
          {v.unseen.map((n) => <Note key={n.id} n={n} col={col} onMade={made} />)}
        </>
      )}
      {col === 'review' && (
        <>
          <p className="dim small">{tr('memory.notesYouHadTo', { n: 90 })}</p>
          {v.review.length === 0 && <p className="dim small">{tr('memory.nothingNeedsALook')}</p>}
          {v.review.map((n) => <Note key={n.id} n={n} col={col} onMade={made} />)}
        </>
      )}
      {col === 'all' && (
        <>
          <input type="search" className="mem-search" placeholder={tr('memory.searchNamesDescriptionsAnd')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tr('memory.searchMemory')} />
          {dq && <p className="dim small">{tr('memory.oneOther', { n: shown.length })}</p>}
          {ORDER.filter((k) => shown.some((n) => n.kind === k)).map((k) => (
            <section key={k}>
              <h2 className="sub-h">{KIND[k] ?? k} <span className="dim">{shown.filter((n) => n.kind === k).length}</span></h2>
              {shown.filter((n) => n.kind === k).map((n) => <Note key={n.id} n={n} col={col} open={focus === n.id} onMade={made} />)}
            </section>
          ))}
        </>
      )}
      {col === 'stats' && <Stats v={v} />}
    </div>
  );
}
