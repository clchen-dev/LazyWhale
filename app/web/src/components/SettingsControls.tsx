// The controls for the page settings (settings.ts on the server). The same control sits on the Settings page (in a
// row that already names it: `compact` hides its own text) and, for the switches you flip often, on the LazyWhale page.
// HINT holds each setting's explanation once: the tooltip here, the description on the Settings page.
import { useState } from 'react';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';

export const HINT = {
  autoReview: () => tr('开启后，有人请你做代码评审时，LazyWhale 会自动新建任务并加入队列（同时运行的数量不超过评审上限）。要对外发送的批准、评论和私信仍需你批准。', 'When on, a code review request makes LazyWhale create the task and queue it by itself (at most the review limit run at once). Outgoing approvals, comments and DMs still wait for your approval.'),
  reviewLimit: () => tr('同时运行的代码评审会话上限，超出的排队等待。这里只限制会话数量：编译和测试由下面的「本地编译和测试」另行排队。被新消息唤醒的评审不受此限制。', 'Limit on code review sessions running at once; the rest wait in the queue. It only counts Claude sessions: builds and tests take turns under "Heavy runs" below. A review woken by a new message is not held back by it.'),
  heavyLimit: () => tr('任务启动的编译和测试（mvn、gradle、ng test/build、npm/yarn 的 test 和 build、jest、karma、playwright、pytest）最多同时运行几个，对所有任务生效，超出的排队等待。会话直接运行会被拒绝，并转为排队。', 'How many builds and test runs started by task sessions (mvn, gradle, ng test/build, npm/yarn test and build scripts, jest, karma, playwright, pytest) go at once, across all tasks; the rest wait in line. One started directly is refused and sent to the line.'),
  autoPermit: () => tr('开启后，任务会话请求权限时（比如运行 Bash 命令），LazyWhale 先让模型审核：只读的，或只修改任务自己的 worktree / scratchpad 的，会自动允许并记入任务日志；推送、发消息、远程操作、数据库、结束进程、删除个人目录等一律仍由你决定。要对外发送的操作照常需要批准。', "When on, a task session's permission request (a Bash command, say) is reviewed by a model first: read-only ones, and ones that only change files in the task's own worktree / scratchpad, are allowed automatically and logged on the task. Push, sending messages, remote access, databases, kill and deleting from your home directory always wait for you. Outgoing actions still go through approval."),
  keepUnfinished: () => tr('会话报告完成时，如果还有事情没做（比如工单仍需要有人去生产环境改配置），任务不会关闭：保留 worktree，会话空闲几分钟后休眠，等你或新消息到来时用 claude --resume 接着原来的对话。确实完成后，点「完成」。', 'If a session reports done but says something is left (say the ticket still needs someone to change config in production), the task stays open: the worktree is kept, the session goes to sleep after a few idle minutes, and when you or a new message arrive it continues the same conversation with claude --resume. When it is really finished, click Done.'),
  memoryAuto: () => tr('开启后，LazyWhale 自行记录笔记，不再等你确认：你明确说过的立即记下；从你的做法推断出的，在第二个任务中再次出现才会记下；与旧笔记冲突时以最新的为准；过长的笔记会精简，全文另存；LazyWhale 自己写的笔记如果 90 天没有修改也没有使用，会归档。每一处改动都列在「最近改动」中，可以撤销，旧版本一直保留。审批不受影响：要对外发送的操作仍按原有规则等你批准。', 'When on, LazyWhale writes notes by itself instead of waiting for you: what you state is noted at once, what it only infers from how you act needs a second task to show it. When a note disagrees with what you said since, the latest wins. Long notes are shortened with the full text kept beside them, and notes LazyWhale wrote that nothing changed or used for 90 days are archived. Every change is listed under Recent changes with an Undo, and old versions are kept. Approvals are not affected: outgoing actions wait for you by the same rules as before.'),
  autoReply: () => tr('有人在 Slack、Jira 或 GitHub 上直接向你提问并等你回答时，LazyWhale 会新建一个回复任务：查清事实，起草回复，生成卡片等你批准。开启时任务立即开始；关闭时等你点「开始」。会话会在不询问权限的情况下阅读他人写的文字，如果不放心，请关闭。', 'When someone asks you directly in Slack, Jira or GitHub and waits for your answer, LazyWhale makes a reply task: it checks the facts and drafts the reply as a card for your approval. When on, the task starts at once; when off, it waits for you to press Start. The session reads someone else\'s text with no permission prompts, so turn this off if that worries you.'),
};

/** 自动 review: when on, a review request starts its task by itself (queued behind the review limit). */
export function AutoReview({ on, waiting, compact = false }: { on: boolean; waiting: number; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    const next = !on;
    const queueExisting = next && waiting > 0 && confirm(tr(`现在有 ${waiting} 个建议的评审任务还没开始，要一起加入队列吗？\n（选「取消」则只对以后的新请求生效）`, `${waiting} suggested review tasks have not started yet. Queue them too?\n(Cancel applies this only to requests that arrive from now on)`));
    setBusy(true);
    try {
      const r = await api.setSettings({ autoReview: next, queueExisting });
      toast(next
        ? tr(`自动评审已开启${r.queued.length ? `，${r.queued.join('、')} 已加入队列` : '，以后有人请你评审会自动排队'}`, `Auto review on; ${r.queued.length ? `${r.queued.join(', ')} queued` : 'new review requests will queue by themselves'}`)
        : tr('自动评审已关闭，新的请求会等你点「开始」', 'Auto review off; new requests wait for you to start them'));
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <label className="switch small" title={HINT.autoReview()}>
      <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void flip()} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
      <span className={compact ? 'sr-only' : undefined}>{on ? tr('自动评审：开', 'Auto review: on') : tr('自动评审：关', 'Auto review: off')}</span>
    </label>
  );
}

/** 自动审核权限: a session's permission prompt is read by a model first; a safe one is allowed without a card. */
export function AutoPermit({ on, compact = false }: { on: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      await api.setSettings({ autoPermit: !on });
      toast(!on
        ? tr('自动审核权限已开启：只读命令和只改动任务自己目录的命令会自动允许，并记入任务日志；其余的仍由你决定', "Auto-review permissions on: commands that only read, or only touch the task's own directory, are allowed automatically and logged on the task; everything else still waits for you")
        : tr('自动审核权限已关闭，每个权限请求都由你决定', 'Auto-review permissions off: every permission request waits for you'));
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <label className="switch small" title={HINT.autoPermit()}>
      <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void flip()} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
      <span className={compact ? 'sr-only' : undefined}>{on ? tr('自动审核权限：开', 'Auto-review permissions: on') : tr('自动审核权限：关', 'Auto-review permissions: off')}</span>
    </label>
  );
}

/** 没做完先留着: report_done with something left keeps the task (asleep when idle) instead of cleaning it up. */
export function KeepUnfinished({ on, compact = false }: { on: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      await api.setSettings({ keepUnfinished: !on });
      toast(!on
        ? tr('未全部完成的任务会保留：空闲时休眠，不清理，你发消息时接着原来的会话', 'Tasks that are not fully finished are kept: asleep when idle, not cleaned up, and the same session picks up when you speak')
        : tr('已关闭：会话报告完成后，过了保留期就会清理', 'Off: once a session reports done, the task is cleaned up after the grace period'));
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <label className="switch small" title={HINT.keepUnfinished()}>
      <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void flip()} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
      <span className={compact ? 'sr-only' : undefined}>{on ? tr('未完成的任务先保留：开', 'Keep unfinished tasks: on') : tr('未完成的任务先保留：关', 'Keep unfinished tasks: off')}</span>
    </label>
  );
}

/** 回复自动开始: a direct question's reply task starts at once (on) or waits for Start (off). */
export function AutoReply({ on, compact = false }: { on: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      await api.setSettings({ autoReply: !on });
      toast(!on
        ? tr('有人直接向你提问时，回复任务会立即开始，起草的回复仍需你批准', 'A direct question now starts its reply task at once; the drafted reply still waits for your approval')
        : tr('已关闭：回复任务新建后等你点「开始」', 'Off: reply tasks wait for you to press Start'));
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <label className="switch small" title={HINT.autoReply()}>
      <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void flip()} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
      <span className={compact ? 'sr-only' : undefined}>{on ? tr('回复自动开始：开', 'Start replies at once: on') : tr('回复自动开始：关', 'Start replies at once: off')}</span>
    </label>
  );
}

/** Memory: notes written by LazyWhale itself (on), or each one confirmed by you (off). */
export function MemoryAuto({ on, compact = false }: { on: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      await api.setSettings({ memoryAuto: !on });
      toast(!on
        ? tr('记忆已改为自动：由 LazyWhale 自行记录，每条都可以在「后台 → 记忆 → 最近改动」中撤销', 'Memory is automatic: LazyWhale notes things by itself, and each change can be undone under Background → Memory → Recent changes')
        : tr('记忆已改为手动：每条都需要你确认后才会写入', 'Memory is manual: every note waits for you to confirm it'));
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <label className="switch small" title={HINT.memoryAuto()}>
      <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void flip()} />
      <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
      <span className={compact ? 'sr-only' : undefined}>{on ? tr('自动记录：开', 'Automatic: on') : tr('自动记录：关', 'Automatic: off')}</span>
    </label>
  );
}

/** How many code reviews run at once. Lowering it stops nothing that already runs; new ones wait. */
export function ReviewLimit({ value, running, compact = false }: { value: number; running: number; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const set = async (n: number) => {
    setBusy(true);
    try {
      await api.setSettings({ reviewLimit: n });
      toast(n < running
        ? tr(`已改为最多同时运行 ${n} 个；正在运行的 ${running} 个不会中断，结束后才按新的上限启动`, `Now at most ${n} at once; the ${running} already running are not interrupted, and new ones start under the new limit once they finish`)
        : tr(`评审最多同时运行 ${n} 个`, `At most ${n} reviews at once`));
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <span className="stepper small" title={HINT.reviewLimit()}>
      {!compact && <span>{tr('评审最多同时运行', 'Max reviews at once')}</span>}
      <button type="button" className="btn sm" aria-label={tr('减少一个', 'Decrease')} disabled={busy || value <= 1} onClick={() => void set(value - 1)}>−</button>
      <b className="mono" aria-live="polite">{value}</b>
      <button type="button" className="btn sm" aria-label={tr('增加一个', 'Increase')} disabled={busy || value >= 6} onClick={() => void set(value + 1)}>+</button>
      <span>{tr(`个${running ? `（运行中 ${running} 个）` : ''}`, running ? `(${running} running)` : '')}</span>
    </span>
  );
}

/** How many builds and test runs go at once (app/server/src/plugins/heavy). Lowering it stops nothing that already runs. */
export function HeavyLimit({ value, running, waiting }: { value: number; running: number; waiting: number }) {
  const [busy, setBusy] = useState(false);
  const set = async (n: number) => {
    setBusy(true);
    try { await api.setSettings({ heavyLimit: n }); toast(tr(`编译和测试最多同时运行 ${n} 个`, `At most ${n} builds or test runs at once`)); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const now = [running ? tr(`运行中 ${running} 个`, `${running} running`) : '', waiting ? tr(`排队 ${waiting} 个`, `${waiting} waiting`) : ''].filter(Boolean).join(tr('，', ', '));
  return (
    <span className="stepper small" title={HINT.heavyLimit()}>
      <button type="button" className="btn sm" aria-label={tr('减少一个', 'Decrease')} disabled={busy || value <= 1} onClick={() => void set(value - 1)}>−</button>
      <b className="mono" aria-live="polite">{value}</b>
      <button type="button" className="btn sm" aria-label={tr('增加一个', 'Increase')} disabled={busy || value >= 4} onClick={() => void set(value + 1)}>+</button>
      <span>{tr(`个${now ? `（${now}）` : ''}`, now ? `(${now})` : '')}</span>
    </span>
  );
}

/** 每天的状态: the daily status on the LazyWhale page's Work stats tab, written every morning at the set hour for the day before (app/server/src/plugins/daily-status). */
export function DailyStatus({ on, hour }: { on: boolean; hour: number }) {
  const [busy, setBusy] = useState(false);
  const save = async (patch: { dailyStatus?: boolean; dailyStatusAt?: number }) => {
    setBusy(true);
    try { await api.setSettings(patch); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <span className="daily-status-ctl">
      <label className="switch small">
        <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={() => void save({ dailyStatus: !on })} />
        <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
        <span className="sr-only">{on ? tr('每日状态：开', 'Daily status: on') : tr('每日状态：关', 'Daily status: off')}</span>
      </label>
      <select value={hour} disabled={busy || !on} aria-label={tr('撰写时间', 'Time of day')} onChange={(e) => void save({ dailyStatusAt: Number(e.target.value) })}>
        {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>)}
      </select>
    </span>
  );
}
