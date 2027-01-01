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
import { byLang, tr } from '../lib/i18n';
import { fmtAgo, fmtTime, home } from '../lib/format';
import { Markdown } from '../components/Markdown';
import { MemoryAuto } from '../components/SettingsControls';

const KIND = byLang<Record<string, string>>(
  { process: '流程与约定', people: '人', standard: '工作标准', answer: '已回答的问题', routing: '消息处理方式', feedback: '工作方式（由 Agent 撰写）', project: '项目与系统信息', reference: '参考资料', user: '关于你', other: '其他' },
  { process: 'Process', people: 'People', standard: 'Standards', answer: 'Answered questions', routing: 'How to handle messages', feedback: 'How to work (from sessions)', project: 'Project and system facts', reference: 'Reference', user: 'About you', other: 'Other' },
);
const ORDER = ['process', 'people', 'standard', 'answer', 'routing', 'feedback', 'project', 'reference', 'user', 'other'];
const PLACE = byLang<Record<string, string>>({ kickoff: '任务开场', brief: '卡片简报', ask: '问题', route: '分派' }, { kickoff: 'task start', brief: 'card brief', ask: 'question', route: 'routing' });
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
          <span className="mono dim">{e.ref}</span> {e.task && <TaskLink id={e.task} />} <span className="dim">{fmtTime(e.at)} · {({ say: tr('你说过', 'you said'), reject: tr('你拒绝时说', 'you rejected and said'), answer: tr('你回答', 'you answered'), choice: tr('你选了', 'you chose'), edit: tr('你修改为', 'you changed it to') } as Record<string, string>)[e.kind] ?? ''}</span> “{e.quote}”
        </li>
      ))}
    </ul>
  );
}

function Editor({ description, body, save, cancel, label }: { description: string; body: string; save: (d: string, b: string) => Promise<unknown>; cancel: () => void; label: string }) {
  const [d, setD] = useState(description);
  const [b, setB] = useState(body);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mem-edit">
      <label className="small dim">{tr('一句话描述（用于索引和选取）', 'One-sentence description (the index and note selection use it)')}
        <input type="text" value={d} onChange={(e) => setD(e.target.value)} /></label>
      <label className="small dim">{tr('正文', 'Text')}
        <textarea className="payload-edit" value={b} rows={Math.min(22, Math.max(6, b.split('\n').length + 1))} onChange={(e) => setB(e.target.value)} /></label>
      <div className="btns">
        <button type="button" className="btn you" disabled={busy || !b.trim()} onClick={async () => { setBusy(true); await save(d, b); setBusy(false); }}>{label}</button>
        <button type="button" className="btn" onClick={cancel}>{tr('取消', 'Cancel')}</button>
      </div>
    </div>
  );
}

/** 跟 LazyWhale 说怎么改: what is typed becomes candidates (a change to a note, or a new one) to confirm under 候选. With `note`, it is about that note. */
function Tell({ note, onMade }: { note?: number; onMade: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true); setMsg('');
    try {
      const r = await api.memorySay(t, note);
      if (r.made) { setText(''); toast(r.written ? tr(`已修改 ${r.made} 处，可以在「最近改动」中撤销`, `Done (${r.made} ${r.made === 1 ? 'change' : 'changes'}); undo under Recent changes`) : tr(`LazyWhale 提出了 ${r.made} 条修改，在「候选」中确认后才会写入`, `LazyWhale proposed ${r.made} ${r.made === 1 ? 'change' : 'changes'}; ${r.made === 1 ? 'it is' : 'they are'} written once you confirm under Candidates`)); onMade(); }
      setMsg(r.reply);
    } catch (e) { setMsg(errorText(e)); } finally { setBusy(false); }
  };
  const ph = note != null ? tr('告诉 LazyWhale 这条怎么改，例如「删掉第二条例外」', 'Tell LazyWhale how to change this note, e.g. "drop the second exception"') : tr('告诉 LazyWhale 要怎么修改记忆，例如「hotfix 分支已经不用了，把相关笔记都改一下」', 'Tell LazyWhale what to change in memory, e.g. "the hotfix branch is retired, fix the notes that mention it"');
  return (
    <div className="mem-tell">
      <div className="replybox">
        <textarea value={text} aria-label={ph} placeholder={tr(`${ph}（Enter 发送，Shift+Enter 换行）`, `${ph} (Enter to send, Shift+Enter for a new line)`)} rows={Math.min(8, Math.max(note != null ? 1 : 2, text.split('\n').length))} disabled={busy}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        <button type="button" className="btn you" disabled={busy || !text.trim()} onClick={() => void send()}>{busy ? tr('LazyWhale 正在修改…', 'LazyWhale is on it…') : tr('让 LazyWhale 修改', 'Have LazyWhale change it')}</button>
      </div>
      {msg && <p className="small mem-tell-msg">{msg}</p>}
    </div>
  );
}

function Candidate({ n, watching = false }: { n: MemoryNote; watching?: boolean }) {
  const [editing, setEditing] = useState(false);
  const d = n.draft;
  if (!d) return null;
  return (
    <article className={`card mem-card ${watching ? '' : 'you'}`}>
      <header className="card-h">
        <span className="chip">{KIND[d.kind] ?? d.kind}</span>
        {n.target && <span className="chip work" title={n.target}>{tr('修改已有笔记', 'Changes an existing note')}</span>}
        {watching && <span className="chip off" title={tr('这是从你的做法中推断出的偏好，目前只在一个任务中见过。在另一个任务中再次出现后才会成为候选。你也可以现在就记下。', 'A preference inferred from how you acted, seen in one task so far. It becomes a candidate when a second task shows it. You can also note it now.')}>{tr('仅见过一次，继续观察', 'Seen once, watching')}</span>}
        <span className="title">{n.target ? n.target.replace(/\.md$/, '') : d.title}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(n.createdAt)}</span>
      </header>
      {editing ? (
        <Editor description={d.description} body={n.body ?? d.body} label={tr('保存并记下', 'Save and note it')} cancel={() => setEditing(false)}
          save={(description, body) => act(n.id, 'accept', { description, body }, tr('已记录', 'Noted'))} />
      ) : (
        <>
          <p className="mem-desc">{d.description}</p>
          {n.target && d.change && <p className="small"><b>{tr('需要修改的地方：', 'What changes: ')}</b>{d.change}</p>}
          {n.target && n.oldBody != null ? (
            <div className="mem-diff">
              <div><h4 className="small dim">{tr('现有笔记', 'The note now')}</h4><Markdown text={n.oldBody} /></div>
              <div><h4 className="small dim">{tr('改为', 'Becomes')}</h4><Markdown text={n.body ?? d.body} /></div>
            </div>
          ) : <div className="card-b mem-body"><Markdown text={n.body ?? d.body} /></div>}
          <Evidence n={n} />
          {(d.applies.classes?.length || d.applies.templates?.length || d.applies.terms?.length) ? (
            <p className="small dim">{tr('适用范围：', 'Applies to: ')}{[...(d.applies.classes ?? []), ...(d.applies.templates ?? []), ...(d.applies.terms ?? [])].map((x) => <span key={x} className="chip off">{x}</span>)}</p>
          ) : null}
          <div className="btns">
            <button type="button" className="btn you" onClick={() => void act(n.id, 'accept', {}, tr('已记录', 'Noted'))}>{tr('记下', 'Note it')}</button>
            <button type="button" className="btn" onClick={() => setEditing(true)}>{tr('修改后记下', 'Edit, then note')}</button>
            <button type="button" className="btn" title={tr('放弃这一条，以后也不再为同一件事提出候选', 'Drops it, and the same thing is not proposed again')} onClick={() => void act(n.id, 'refuse', {}, tr('不记录，以后也不再提起', 'Not noted; it will not be proposed again'))}>{tr('不记录', 'Do not note')}</button>
          </div>
        </>
      )}
    </article>
  );
}

const DID = byLang<Record<MemoryChange['kind'], string>>(
  { new: '新增', update: '更新', split: '精简', archive: '归档', skipped: '未记录' },
  { new: 'New', update: 'Updated', split: 'Shortened', archive: 'Archived', skipped: 'Not noted' },
);
/** One thing LazyWhale did by itself: what, from which words of yours, and the way back. */
function ChangeRow({ c, open }: { c: MemoryChange; open: (id: number) => void }) {
  const [busy, setBusy] = useState(false);
  const undo = async () => {
    setBusy(true);
    try { await api.memoryUndo(c.id); toast(tr('已撤销，以后不再自动记录这件事', 'Undone; the same thing will not be noted again')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <li className={`mem-change ${c.undoneAt ? 'undone' : ''}`}>
      <span className={`chip ${c.kind === 'new' ? 'ok' : c.kind === 'update' ? 'work' : 'off'}`}>{DID[c.kind]}</span>
      <div className="mem-change-main">
        <div>{c.note != null ? <button type="button" className="linky plainbtn mono" onClick={() => open(c.note!)}>{c.name}</button> : <span className="mono">{c.name}</span>} <span className="dim small">{fmtAgo(c.at)}</span></div>
        <p className="small">{taskWords(c.summary ?? '')}</p>
        {c.evidence.length > 0 && <p className="small dim">{tr('你说过：', 'You said: ')}“{c.evidence.at(-1)!.quote.slice(0, 200)}”</p>}
      </div>
      {c.undoneAt ? <span className="dim small">{tr('已撤销', 'Undone')}</span> : c.kind !== 'skipped' && <button type="button" className="btn sm" disabled={busy} onClick={() => void undo()}>{tr('撤销', 'Undo')}</button>}
    </li>
  );
}

function Note({ n, col, open: startOpen = false, onMade }: { n: MemoryNote; col: Col; open?: boolean; onMade: () => void }) {
  const [open, setOpen] = useState(startOpen);
  const [editing, setEditing] = useState(false);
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
          {n.missedNew > 0 && <span className="chip bad" title={tr('记下之后，你又为同一件事纠正的次数', 'Times you corrected the same thing again after it was noted')}>{tr(`再次纠正 ${n.missedNew} 次`, `corrected again ×${n.missedNew}`)}</span>}
          {n.stale && <span className="chip off">{tr('很久没有使用', 'Not used for long')}</span>}
          {n.direct && <span className="chip work">{tr('代你回答', 'Answers directly')}</span>}
          {n.confirmed ? <span className="chip ok" title={tr(`你于 ${n.confirmed} 确认`, `You confirmed it on ${n.confirmed}`)}>{n.unseen ? tr('确认后又有改动', 'Changed since confirmed') : tr('已确认', 'Confirmed')}</span> : n.origin === 'lazywhale' ? <span className="chip off" title={tr('LazyWhale 根据你说过的话自行记录', 'LazyWhale noted it by itself from what you said')}>{tr('LazyWhale 记录', 'Noted by LazyWhale')}</span> : <span className="chip off" title={tr('由 Agent 自行写入，你尚未确认', 'Written by a session; you have not confirmed it')}>{tr('未确认', 'Unconfirmed')}</span>}
          {n.used > 0 && <span className="chip off" title={n.lastUsed ? tr(`LazyWhale 最近一次使用：${fmtTime(n.lastUsed)}`, `Last picked by LazyWhale: ${fmtTime(n.lastUsed)}`) : ''}>{tr(`使用 ${n.used} 次`, `used ×${n.used}`)}</span>}
        </span>
      </summary>
      {open && (
        <div className="mem-open">
          {!f ? <p className="dim small">{full.error ? errorText(full.error) : tr('加载中…', 'Loading…')}</p> : editing ? (
            <Editor description={f.description} body={f.body ?? ''} label={tr('保存（同时视为确认）', 'Save (also confirms it)')} cancel={() => setEditing(false)}
              save={async (description, body) => { if (await act(n.id, 'edit', { description, body }, tr('已修改', 'Saved'))) setEditing(false); }} />
          ) : (
            <>
              <div className="mem-body"><Markdown text={f.body ?? ''} /></div>
              <Evidence n={f} />
              {f.uses.length > 0 && (
                <p className="small dim">{tr('LazyWhale 的使用记录：', 'Picked by LazyWhale: ')}{f.uses.slice(0, 8).map((u, i) => <span key={i} className={`chip ${u.flag ? 'you' : 'off'}`} title={`${fmtTime(u.at)}${u.outcome ? ` · ${u.outcome}` : ''}`}>{PLACE[u.place] ?? u.place} {u.ref ?? ''}{u.flag ? (u.place === 'brief' ? tr(' · 指出不一致', ' · flagged') : tr(' · 给出建议', ' · suggested')) : ''}</span>)}</p>
              )}
              <p className="small dim mono">{f.file}</p>
              <Tell note={n.id} onMade={onMade} />
              <div className="btns">
                {(!n.confirmed || n.unseen) && <button type="button" className="btn you" onClick={() => void act(n.id, 'confirm', {}, tr('已确认', 'Confirmed'))}>{tr('确认', 'Confirm')}</button>}
                {col === 'review' && <button type="button" className="btn" title={tr('内容没问题，从这里移走', 'The note is fine; take it off this list')} onClick={() => void act(n.id, 'keep', {}, tr('好的，保持原样', 'Kept as it is'))}>{tr('没问题', 'It is fine')}</button>}
                <button type="button" className="btn" onClick={() => setEditing(true)}>{tr('修改', 'Edit')}</button>
                {n.kind === 'answer' && n.confirmed && (
                  <button type="button" className="btn" title={tr('开启后，Agent 再问到这条笔记能回答的问题时，LazyWhale 会直接替你回答，并在任务时间线上留下记录', "When on, LazyWhale answers a session's question this note settles by itself, and leaves a line on the task's timeline")}
                    onClick={() => void act(n.id, 'direct', { on: !n.direct }, n.direct ? tr('已关闭：以后只给出建议', 'Off: suggestions only from now on') : tr('已开启：以后 LazyWhale 会直接按这条回答', 'On: LazyWhale answers from this note directly'))}>{n.direct ? tr('不再代我回答', 'Stop answering directly') : tr('以后代我回答', 'Answer directly from now on')}</button>
                )}
                <button type="button" className="btn quiet" title={tr('移到记忆目录下的 _archive 文件夹，保留 30 天', 'Moves it to _archive in the memory folder, kept for 30 days')}
                  onClick={() => { if (confirm(tr(`删除笔记 ${n.name}？文件会移到 _archive，保留 30 天。`, `Delete the note ${n.name}? The file moves to _archive and is kept for 30 days.`))) void act(n.id, 'delete', {}, tr('已移到', 'Moved to')); }}>{tr('删除', 'Delete')}</button>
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
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%（${a}/${b}）` : tr('暂无数据', 'no data yet'));
  return (
    <>
      <p className="dim small">{tr('最重要的指标：同一件事记下之后，你又纠正了几次。数字下降，说明记忆起作用了。', 'The number that matters: how often you corrected the same thing again after it was noted. If it falls, memory works.')}</p>
      <table className="tbl mem-stats">
        <tbody>
          <tr><td>{tr('同一件事再次纠正的次数（每周，从周一起）', 'You corrected the same thing again (per week, from Monday)')}</td><td>{s.repeats.map((w) => <span key={w.week} className={`chip ${w.covered ? 'bad' : 'off'}`} title={tr(`本周读取 ${w.read} 条纠正`, `${w.read} corrections read that week`)}>{w.week}：{w.covered}</span>)}</td></tr>
          <tr><td>{tr('近 30 天拒绝的卡片', 'Cards rejected, last 30 days')}</td><td>{s.rejected30}</td></tr>
          <tr><td>{tr('近 30 天 Agent 的提问中，LazyWhale 给出建议答案的比例', "Sessions' questions with a suggested answer, last 30 days")}</td><td>{pct(s.suggested30, s.asks30)}</td></tr>
          <tr><td>{tr('建议答案被你直接采用的比例', 'Suggested answers you took as they were')}</td><td>{pct(s.suggestTaken, s.suggestDecided)}</td></tr>
          <tr><td>{tr('候选最终成为笔记的比例', 'Candidates that became notes')}</td><td>{pct(s.accepted, s.accepted + s.refused)}</td></tr>
          <tr><td>{tr('卡片提示「与你之前的说法不一致」后，你确实拒绝或修改的比例', 'Cards flagged as contradicting a note that you then rejected or edited')}</td><td>{pct(s.conflictsHeeded, s.conflicts)}</td></tr>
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
  if (!v) return <div className="pane"><p className="dim small">{error ? errorText(error) : tr('加载中…', 'Loading…')}</p></div>;
  const st = v.status;
  const run = async () => { setBusy(true); try { await api.consolidate(); toast(st.auto ? tr('已开始整理，记录的内容会列在这里', 'Consolidation started; what it notes will be listed here') : tr('已开始整理，有候选会出现在这里', 'Consolidation started; candidates will show up here')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const made = () => { focusMemory(null); setCol('cand'); window.scrollTo({ top: 0 }); };
  const shown = v.hits ? v.all.filter((n) => v.hits!.includes(n.id)) : v.all;
  // Nothing here is yours to work through in automatic mode, so those two lists carry no count.
  const mine = (n: number) => (st.auto ? 0 : n);
  const cols: [Col, string, number][] = [st.auto ? ['cand', tr('最近改动', 'Recent changes'), 0] : ['cand', tr('候选', 'Candidates'), v.candidates.length], ['unseen', tr('Agent 新写的', 'New from sessions'), mine(v.unseen.length)], ['review', tr('需要留意', 'Needs a look'), mine(v.review.length)], ['all', tr('全部', 'All'), v.all.length], ['stats', tr('效果', 'Is it helping'), 0]];
  const last = st.last;
  return (
    <div className="pane mem">
      <div className="mem-top">
        <p className="dim small">
          {st.auto ? tr(`记忆是保存在 ${home(v.dir)} 的笔记，由任务会话和你直接使用的 Claude Code 共用。当前为自动模式：LazyWhale 每个工作日 ${st.at} 阅读你的纠正（拒绝原因、回答、修改）并自行记录，有冲突时以最新的为准。每处改动都可以在下面撤销。`,
            `Memory is the notes in ${home(v.dir)}, shared by task sessions and your own Claude Code. It is on automatic: every weekday at ${st.at} LazyWhale reads your corrections (reject reasons, answers, edits) and notes them by itself; the latest word wins. Each change can be undone below.`) : tr(`记忆是保存在 ${home(v.dir)} 的笔记，由任务会话和你直接使用的 Claude Code 共用。LazyWhale 每个工作日 ${st.at} 阅读你的纠正（拒绝原因、回答、修改）并提出候选；你点「记下」后才会写入。`,
            `Memory is the notes in ${home(v.dir)}, shared by task sessions and your own Claude Code. Every weekday at ${st.at} LazyWhale reads your corrections (reject reasons, answers, edits) and proposes candidates; a note is written only when you press “Note it”.`)}
          {' '}{last ? tr(`上次整理 ${fmtTime(last.at)}：读取 ${last.read} 条纠正，${last.candidates} 条${st.auto ? '已记下' : '成为候选'}，${last.covered} 条已有记录，${last.oneoff} 条仅适用一次${last.watch ? `，${last.watch} 条继续观察` : ''}${last.error ? `。出错：${last.error}` : ''}。`,
            `Last run ${fmtTime(last.at)}: ${last.read} corrections read, ${last.candidates} ${st.auto ? 'noted' : 'candidates'}, ${last.covered} already noted, ${last.oneoff} one-off${last.watch ? `, ${last.watch} watching` : ''}${last.error ? `. Error: ${last.error}` : ''}.`) : tr('还没有整理过。', 'No run yet.')}
          {st.waiting > 0 && !st.running ? tr(` 还有 ${st.waiting} 条新的纠正未读。`, ` ${st.waiting} new ${st.waiting === 1 ? 'correction has' : 'corrections have'} not been read yet.`) : ''}
        </p>
        <div className="mem-side">{st.enabled && <MemoryAuto on={st.auto} />}
        <button type="button" className="btn sm" disabled={busy || st.running || !st.enabled} title={tr('立即阅读上次整理之后的纠正。没有新内容时不调用模型。', 'Read the corrections since the last run now. No model call when there is nothing new.')} onClick={() => void run()}>{st.running ? tr('正在整理…', 'Consolidating…') : tr('立即整理', 'Consolidate now')}</button></div>
      </div>
      {st.enabled && <Tell onMade={made} />}
      <div className="seg mem-seg" role="tablist">
        {cols.map(([k, label, n]) => <button key={k} type="button" role="tab" aria-selected={col === k} aria-pressed={col === k} onClick={() => { setCol(k); if (k !== 'all') focusMemory(null); }}>{label}{n ? ` · ${n}` : ''}</button>)}
      </div>
      {col === 'cand' && st.auto && (
        <>
          <p className="dim small">{tr('LazyWhale 自行记录、修改和归档的内容，最新的在最前。撤销会恢复原来的内容。', 'What LazyWhale noted, changed and archived by itself, newest first. Undo puts the old text back.')}</p>
          {v.changes.length === 0 && <p className="dim small">{tr('暂无记录。', 'Nothing yet.')}</p>}
          <ul className="mem-changes">{v.changes.map((c) => <ChangeRow key={c.id} c={c} open={(id) => focusMemory(id)} />)}</ul>
          {v.watching.length > 0 && <details><summary className="dim small">{tr(`仅见过一次的做法，继续观察（${v.watching.length}）`, `Seen once, watching (${v.watching.length})`)}</summary>{v.watching.map((n) => <Candidate key={n.id} n={n} watching />)}</details>}
        </>
      )}
      {col === 'cand' && !st.auto && (
        <>
          {v.candidates.length === 0 && <p className="dim small">{tr('目前没有候选。拒绝卡片或回答问题时勾选「以后都这样」，或等待每日整理，候选会出现在这里。', 'No candidates now. Tick “Always like this” when you reject a card or answer a question, or wait for the daily run; candidates show up here.')}</p>}
          {v.candidates.map((n) => <Candidate key={n.id} n={n} />)}
          {v.watching.length > 0 && <><h2 className="sub-h">{tr('仅见过一次的做法，继续观察', 'Seen once, watching')} <span className="dim">{v.watching.length}</span></h2>{v.watching.map((n) => <Candidate key={n.id} n={n} watching />)}</>}
        </>
      )}
      {col === 'unseen' && (
        <>
          <p className="dim small">{tr('LazyWhale 开始记录之后，由 Agent 自行新写或改动的笔记。确认、修改或删除后从这里移走。', 'Notes sessions wrote or changed since LazyWhale started keeping track. Confirm, edit or delete one and it leaves this list.')}</p>
          {v.unseen.length === 0 && <p className="dim small">{tr('没有新的笔记。', 'Nothing new.')}</p>}
          {v.unseen.map((n) => <Note key={n.id} n={n} col={col} onMade={made} />)}
        </>
      )}
      {col === 'review' && (
        <>
          <p className="dim small">{tr(`这里列出两类笔记：记下之后你又为同一件事纠正过的（说明它没有起作用，可能写得不清楚或没有被用到），以及确认后 ${90} 天没有使用的。与你的新说法矛盾的笔记，会作为「修改」候选出现在「候选」中。`, 'Notes you had to repeat after they were written (so they did not work: unclear, or never picked), and confirmed notes not picked for 90 days. A note your new words contradict shows up under Candidates as a change.')}</p>
          {v.review.length === 0 && <p className="dim small">{tr('没有需要留意的笔记。', 'Nothing needs a look.')}</p>}
          {v.review.map((n) => <Note key={n.id} n={n} col={col} onMade={made} />)}
        </>
      )}
      {col === 'all' && (
        <>
          <input type="search" className="mem-search" placeholder={tr('搜索名称、描述和正文', 'Search names, descriptions and text')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tr('搜索记忆', 'Search memory')} />
          {dq && <p className="dim small">{tr(`${shown.length} 条匹配`, `${shown.length} ${shown.length === 1 ? 'match' : 'matches'}`)}</p>}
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
