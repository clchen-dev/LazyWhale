import { useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import type { TaskDetail } from '@ws/shared';
import { api, errorText } from '../api';
import { useNow, useSnapshot, useTask } from '../queries';
import { askAbout, useUi } from '../store';
import { STATE_LABEL } from '../lib/format';
import { taskWords } from '../lib/taskWords';
import { tr } from '../lib/i18n';
import { shownState, StateDot } from '../components/Board';
import { SessionTalk } from '../components/Chat';
import { act, AskCtx, Now, Paused, Timeline, useAgent, waitingHere } from '../routes/Task';
import { showCardsOf } from './NeedsYou';
import { Loading, PhonePage, useGo } from './Shell';

/** What can be done with the task as a whole; the rest is on the full page. */
function Menu({ d }: { d: TaskDetail }) {
  const t = d.task;
  const live = ['running', 'waiting', 'sleeping', 'ready'].includes(t.state);
  return (
    <details className="more ph-menu">
      <summary aria-label={tr('task.more')}>⋯</summary>
      <div className="more-menu">
        {(t.state === 'ready' || t.state === 'proposed') && <button type="button" onClick={() => void act(api.startNow(t.id), tr('task.startingNow'))}>{tr('common.startNow')}</button>}
        {t.state === 'archived' && <button type="button" onClick={() => void act(api.reopenTask(t.id), tr('task.reopenedMakingItsWorktree'))}>{tr('task.reopen')}</button>}
        {live && !t.resident && <button type="button" onClick={() => void act(api.doneTask(t.id), t.pinned ? tr('task.markedDonePinnedSo') : tr('task.markedDoneCleanupFollows'))}>{tr('common.done2')}</button>}
        {(t.state === 'running' || t.state === 'waiting') && !t.resident && <button type="button" onClick={() => void act(api.sleepTask(t.id), tr('task.asleep'))}>{tr('phoneView.putToSleep')}</button>}
        <button type="button" onClick={() => void act(api.pinTask(t.id, !t.pinned), t.pinned ? tr('phoneView.unpinned') : tr('phoneView.pinned'))}>{t.pinned ? tr('phoneView.unpin') : tr('phoneView.pin')}</button>
      </div>
    </details>
  );
}

const VIEWS = [['talk', () => tr('task.conversation')], ['now', () => tr('task.overview')], ['log', () => tr('task.timeline')]] as const;
type View = (typeof VIEWS)[number][0];

/** A task: its conversation, and beside it what it is for and how far it got. */
export function PhoneTask() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { data: d, error } = useTask(id);
  const { data: snap } = useSnapshot();
  const now = useNow(30_000);
  const hidden = useUi((s) => s.hidden);
  const nav = useNavigate();
  const go = useGo();
  const [picked, setPicked] = useState<{ id: string; view: View } | null>(null);
  const agent = useAgent(d?.task.executor);
  if (!d) return <PhonePage title={taskWords(id)} back="/tasks">{error ? <p className="empty-note ph-empty">{errorText(error)}</p> : <Loading />}</PhonePage>;
  const t = d.task, state = shownState(t);
  // What waits is one line here, as in the main chat: whole cards would leave no room for the conversation.
  const asks = waitingHere(d, snap?.queue ?? [], hidden, now);
  const line = <button type="button" className="ph-waiting" onClick={() => { showCardsOf(id); go('/waiting'); }}><span>{tr('phoneView.nNeedYou', { n: asks.n })}</span><span aria-hidden>›</span></button>;
  const view: View = picked?.id === id ? picked.view : t.state === 'archived' ? 'now' : 'talk';
  return (
    <PhonePage title={taskWords(t.title) || taskWords(id)} back="/tasks" still={view === 'talk'} right={<Menu d={d} />}
      sub={<span className="ph-sub"><StateDot state={state} />{STATE_LABEL[state]} · {taskWords(id)}</span>}>
      <div className="seg ph-seg" role="group" aria-label={tr('task.thisTask')}>{VIEWS.map(([k, label]) => <button key={k} type="button" aria-pressed={view === k} onClick={() => setPicked({ id, view: k })}>{label()}</button>)}</div>
      <Paused d={d} />
      {view === 'talk' ? <SessionTalk executor={d.task.executor} key={id} taskId={id} agent={agent ?? 'Claude'} onTerminal={agent ? undefined : 'computer'} session={d.sessions.filter((x) => x.role === 'worker').at(-1)}
        closed={t.state === 'archived'} asks={{ ...asks, cards: line }} />
        : view === 'log' ? <Timeline d={d} />
        : <AskCtx.Provider value={(q) => { askAbout({ task: id, ...q }); void nav({ to: '/' }); }}><Now d={d} /></AskCtx.Provider>}
    </PhonePage>
  );
}
