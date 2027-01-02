import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { taskOfWords, type TaskState, type TaskSummary } from '@ws/shared';
import { useNow, useSnapshot } from '../queries';
import { fmtAgo, STATE_LABEL } from '../lib/format';
import { taskWords } from '../lib/taskWords';
import { tr } from '../lib/i18n';
import { isPinned, LANES, laneOf, matcher, shownState, StateDot, useNewTask, useSearchHits } from '../components/Board';
import { cameBack, Loading, PhonePage } from './Shell';

/** Ended tasks are many: the newest few, and the search finds the rest. */
const ENDED = 10;

function Row({ id, title, state, note, n = 0 }: { id: string; title: string; state: TaskState; note: string; n?: number }) {
  return (
    <Link to="/task/$id" params={{ id }} className="ph-row">
      <StateDot state={state} />
      <span className="ph-row-t"><b>{taskWords(title) || taskWords(id)}</b><small>{taskWords(id)} · {STATE_LABEL[state]}{note && ` · ${note}`}</small></span>
      {n > 0 && <b className="ph-n" aria-label={tr('shell.waitingForYou', { waiting: n })}>{n}</b>}
      <span className="ph-go" aria-hidden>›</span>
    </Link>
  );
}

/** Kept for the way back from a task you found. */
let lastSearch = '';

export function TasksPage() {
  const { data } = useSnapshot();
  const now = useNow(30_000);
  const [q, setQ] = useState(() => (cameBack() ? lastSearch : ''));
  lastSearch = q;
  const fresh = useNewTask();
  const text = q.trim(), no = taskOfWords(text);
  const hits = useSearchHits(text);
  const tasks = data?.tasks ?? [];
  const row = (t: TaskSummary) => <Row key={t.id} id={t.id} title={t.title} state={shownState(t)} note={fmtAgo(t.updatedAt, now)} n={t.needsYou} />;
  const newest = (a: TaskSummary, b: TaskSummary) => Number(isPinned(b)) - Number(isPinned(a)) || b.updatedAt.localeCompare(a.updatedAt);
  const found = text ? tasks.filter((t) => t.id === no || matcher(text)(t)).sort((a, b) => Number(b.id === no) - Number(a.id === no) || newest(a, b)) : [];
  const more = hits.filter((h) => !found.some((t) => t.id === h.id));
  return (
    <PhonePage title={tr('common.tasks')} right={<button type="button" className="ph-new" disabled={fresh.busy} aria-label={tr('templates.newTask')} onClick={() => void fresh.make()}>+</button>}>
      <div className="ph-find"><input type="search" value={q} placeholder={tr('board.searchTasksTicketsPrs')} aria-label={tr('board.searchOrJumpTo')} enterKeyHint="search" onChange={(e) => setQ(e.target.value)} /></div>
      {!data ? <Loading /> : text ? (
        <section className="ph-group">
          {found.map(row)}
          {more.map((h) => <Row key={h.id} id={h.id} title={h.title} state={h.state} note={fmtAgo(h.updatedAt, now)} />)}
          {!found.length && !more.length && <p className="empty-note ph-empty">{tr('board.nothingFoundTryA')}</p>}
        </section>
      ) : LANES.map((lane) => {
        const list = tasks.filter((t) => laneOf(t) === lane.id).sort(newest);
        return list.length > 0 && (
          <section key={lane.id} className="ph-group">
            <h2>{lane.id === 'you' ? tr('phoneView.needsYou') : lane.label()} <span>{list.length}</span></h2>
            {(lane.id === 'closed' ? list.slice(0, ENDED) : list).map(row)}
          </section>
        );
      })}
      {data && !tasks.length && !text && <p className="empty-note ph-empty">{tr('phoneView.noTasksYet')}</p>}
    </PhonePage>
  );
}
