import { describeCron, nextRun, nextRuns, parseCron, type CronRunKind, type CronView } from '@lazywhale/cron-contract';
import type { Card, PluginContext, TaskInfo } from '@lazywhale/plugin-sdk';
import { now, tagsOf, toJob, toRun, type JobRow, type RunRow, type Store } from './store.ts';

/*
 * The scheduler and the runs. Every 15 seconds `tick` looks at the jobs that are on: one
 * whose next time has come claims that time (one update that only one tick can win) and starts a run. A run is an
 * ordinary LazyWhale task, made fresh each time, whose goal is the job's goal plus how a run behaves; it is put first in
 * line, so it takes the next free session slot. What it sends waits for you on cards like any task's, and it is
 * cleaned up after it reports done. LazyWhale never schedules anything inside a session.
 */

/** A time missed while LazyWhale was not running is still run when LazyWhale is back within this long (and before half the gap to the next one). */
export const CATCH_UP_MAX_MS = 6 * 3600_000;

const fmt = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const short = (iso: string) => fmt(iso).slice(5);

/** The next time a job runs, after `from`; null for an expression that cannot be read or never runs. */
export function nextTime(schedule: string, from = new Date()): string | null {
  const p = parseCron(schedule);
  return p.ok ? nextRun(p.spec, from)?.toISOString() ?? null : null;
}

/** The schedule in words with the next few times, for a session's tool reply. */
export function scheduleText(schedule: string, n = 3): string {
  const p = parseCron(schedule);
  if (!p.ok) return `${schedule} (${p.error})`;
  return `${describeCron(schedule).en} (\`${schedule}\`, this Mac's local time); next: ${nextRuns(p.spec, new Date(), n).map((d) => fmt(d.toISOString())).join(', ')}`;
}

/** What a run's session is told, below the job's own goal. */
function runGoal(ME: string, job: JobRow, n: number, kind: CronRunKind, slot: string | null): string {
  const head = `This task is run #${n} of LazyWhale automation ${job.id} "${job.name}" (${describeCron(job.schedule).en}, \`${job.schedule}\`)${slot ? `, the run for ${fmt(slot)}` : kind === 'manual' ? `, started by hand with Run now` : ''}. LazyWhale's scheduler starts every run as a fresh task: there is no earlier conversation to continue, and the next run is LazyWhale's to start.`;
  if (kind === 'dry') {
    return `${job.goal}

---
DRY RUN. ${head.replace('This task is run', 'This is dry run')} ${ME} checks this run's output before the job is turned on.
- Do the whole job the way a real run would: read everything it needs and produce the real output.
- Make no outward write and do not call propose_action: in a dry run the gate refuses both. Instead, put the exact output in report_done's summary: for each write a real run would make, where it goes (channel, thread, ticket, PR, file) and its full text.
- Schedule nothing yourself (no CronCreate, no /loop, no sleep loop).
- If the job's instructions are unclear, or a real run would need something it does not have, say so at the end of the summary and suggest how to change the job; when ${ME} asks you to change it, use cron_update on ${job.id} (it starts a new dry run when you pass dry_run).
- This worktree is thrown away once the dry run is no longer needed, with any local commits in it: do not push, and you need not clean up.
- Then call report_done with that summary and nothing left.`;
  }
  return `${job.goal}

---
${head}
- Do the job once, now, and finish it. Every outward write goes through propose_action and the gate as usual and waits for ${ME} on their page; put all of them on the page before you stop.
- Schedule nothing yourself (no CronCreate, no /loop, no sleep loop).
- Call report_done only when nothing of this run waits on ${ME} any more: every card decided (sent after approval, or rejected) and every question answered. Until then just stop: LazyWhale wakes you when they decide. A report_done while a card waits ends the task, and its cards with it.
- If there is nothing to do this time, call report_done saying so in one line.`;
}

const CLOSED = ['done', 'dropped', 'archived'];

export type Runner = ReturnType<typeof makeRunner>;

export function makeRunner(ctx: PluginContext, store: Store) {
  const { getJob, runsOf, patchJob, addRun, setRun } = store;
  const L = ctx.l;
  const infoOf = (runs: RunRow[]) => { const ids = [...new Set(runs.flatMap((r) => (r.task ? [r.task] : [])))]; return ids.length ? ctx.tasks.get(ids) : Promise.resolve({} as Record<string, TaskInfo>); };
  /** What a run's task is made with: asking again after a crash gives the same task. */
  const keyOf = (r: { job: string; n: number }) => `${r.job}:${r.n}`;

  /** The open runs of a job that a new one may overlap: scheduled and manual runs whose task is not closed. */
  async function openRuns(job: string): Promise<RunRow[]> {
    const runs = runsOf(job, 50).filter((r) => r.kind !== 'dry' && r.outcome === 'started' && r.task);
    const t = await infoOf(runs);
    return runs.filter((r) => !CLOSED.includes(t[r.task!]?.state ?? 'archived'));
  }

  /**
   * Starts one run of a job: a run row first (for a scheduled run, the row that makes its time taken), then the task.
   * Returns the run, or why none started.
   */
  async function startRun(job: JobRow, kind: CronRunKind, slot: string | null = null): Promise<RunRow | string> {
    if (kind !== 'dry') {
      const open = await openRuns(job.id);
      if (open.length && job.overlap === 'skip') {
        const note = L(`上一次尚未结束（${open.map((r) => r.task).join('、')}），跳过这一次`, `The last run is still open (${open.map((r) => r.task).join(', ')}), so this one was skipped`);
        return addRun({ job: job.id, kind, outcome: 'skipped', task: null, slot, note }) ? note : L('这个时间已经运行过', 'That time already has a run');
      }
      if (open.length && job.overlap === 'replace')
        for (const o of open) await ctx.tasks.drop(o.task!, L(`已由 ${job.id} 的下一次运行取代`, `Replaced by the next run of ${job.id}`));
    }
    const run = addRun({ job: job.id, kind, outcome: 'started', task: null, slot, note: null });
    if (!run) return L('这个时间已经运行过', 'That time already has a run');
    try {
      const title = `${job.name.slice(0, 22)} · ${kind === 'dry' ? L('试运行', 'dry run') : short(slot ?? now()).slice(0, 5)}`;
      const task = await ctx.tasks.create({
        title, goal: runGoal(ctx.env.me, job, run.n, kind, slot), type: job.template, tags: [...tagsOf(job), 'cron'], key: keyOf(run), first: true,
        ...(kind === 'dry' ? { noOutward: L(`LazyWhale：这是自动任务 ${job.id} 的试运行，不能对外发送任何内容，也不要调用 propose_action。请将正式运行时会发送的内容（发到哪里、全文）写进 report_done 的 summary，${ctx.env.me} 会在「自动任务」中查看。`,
          `LazyWhale: this is a dry run of automation ${job.id}, so nothing may be sent and propose_action is not used. Put what a real run would send (where to, and the full text) in report_done's summary; ${ctx.env.me} checks it on the Automations tab.`) } : {}),
      });
      setRun(job.id, run.n, { task });
      await ctx.tasks.note(task, kind === 'dry'
        ? L(`自动任务 ${job.id}「${job.name}」的试运行：不发送任何内容，结果写在总结中供你查看`, `Dry run of automation ${job.id} "${job.name}": nothing is sent; the output goes in its summary for you to check`)
        : L(`自动任务 ${job.id}「${job.name}」第 ${run.n} 次运行${slot ? `（计划时间 ${fmt(slot)}）` : '（你点了「立即运行」）'}`, `Run #${run.n} of automation ${job.id} "${job.name}"${slot ? ` (the one for ${fmt(slot)})` : ' (you pressed Run now)'}`)).catch((e) => ctx.log.warn((e as Error).message));
      return { ...run, task };
    } catch (e) {
      const note = (e as Error).message.slice(0, 300);
      setRun(job.id, run.n, { outcome: 'failed', note });
      return note;
    }
  }

  /** After a crash: a run whose task was asked for but not written down gets its task, or is marked failed. */
  async function recover() {
    for (const r of store.unfinished()) {
      const task = await ctx.tasks.find(keyOf(r));
      setRun(r.job, r.n, task ? { task } : { outcome: 'failed', note: L('插件中途停止，任务未能创建', 'The plugin stopped before the task was made') });
    }
  }

  /**
   * Every 15 s: each job that is on and whose time has come. The time is claimed by moving next_at on, in one update
   * that only one tick can win; a time missed by more than the catch-up window (LazyWhale was not running, the Mac
   * slept) is recorded as missed and not run. Only the latest missed time is ever run: a long outage gives one late
   * run, not one per missed time.
   */
  async function tick(at = new Date()): Promise<string[]> {
    const started: string[] = [];
    for (const job of store.jobsOn()) {
      if (!job.next_at) { patchJob(job.id, { next_at: nextTime(job.schedule, at) }); continue; }
      if (job.next_at > at.toISOString()) continue;
      const slot = job.next_at;
      if (!store.claim(job.id, slot, nextTime(job.schedule, at))) continue;
      const late = at.getTime() - new Date(slot).getTime();
      const following = nextTime(job.schedule, new Date(slot));
      const gap = following ? new Date(following).getTime() - new Date(slot).getTime() : Infinity;
      if (late > Math.min(CATCH_UP_MAX_MS, gap / 2)) {
        addRun({ job: job.id, kind: 'scheduled', outcome: 'missed', task: null, slot, note: L(`LazyWhale 在 ${fmt(slot)} 没有运行，已晚了 ${Math.round(late / 60_000)} 分钟，这次不补运行`, `LazyWhale was not running at ${fmt(slot)}; ${Math.round(late / 60_000)} minutes late, so this one was not run`) });
        continue;
      }
      const r = await startRun(getJob(job.id) ?? job, 'scheduled', slot);
      if (typeof r !== 'string' && r.task) started.push(r.task);
    }
    return started;
  }

  /** Turns a job on (from draft or paused): its next time is counted from now, so nothing missed while it was off runs. */
  function turnOn(id: string): JobRow | undefined {
    const j = getJob(id);
    return j && patchJob(id, { state: 'on', approved_at: now(), note: null, next_at: nextTime(j.schedule) });
  }

  /**
   * A dry run's task after it reported done. The latest dry run of a draft is kept, so you can talk to it about its
   * output while you decide. Any other dry run is cleaned up: after the grace period like any task, and when cleanup
   * stopped on its local work (a commit it made to produce the output), that work is thrown away, since a dry run
   * never keeps anything. Every minute and after a change to tasks.
   */
  async function tidyDryRuns(): Promise<string[]> {
    const out: string[] = [];
    const runs = store.dryRuns();
    const t = await infoOf(runs);
    for (const r of runs) {
      const task = t[r.task!];
      if (!task) continue;
      const job = getJob(r.job);
      const keep = job?.state === 'draft' && runsOf(job.id, 20).find((x) => x.kind === 'dry')?.n === r.n;
      if (task.state === 'done' && keep && task.cleanupAt) {
        await ctx.tasks.keep(task.id);
        await ctx.tasks.note(task.id, L(`试运行结果等你查看：先保留这个任务，你可以继续告诉它怎么改；${job.id} 开启或再次试运行后再清理`, `Its output waits for you: the task is kept so you can tell it what to change; it is cleaned up once ${job.id} is turned on or dry run again`));
      } else if (task.state === 'done' && !keep && !task.cleanupAt) await ctx.tasks.release(task.id);
      else if (task.state === 'blocked' && !keep) {
        await ctx.tasks.note(task.id, L('试运行不保留任何内容：清理前放弃它在 worktree 中的改动和提交', 'A dry run keeps nothing: its changes and commits in the worktree are thrown away and it is cleaned up'));
        await ctx.tasks.discard(task.id);
      } else continue;
      out.push(task.id);
    }
    return out;
  }

  /** The waiting list's cards: a draft job whose latest dry run has finished, and still shows the job as it is. */
  async function cards(): Promise<Card[]> {
    const drafts = store.liveJobs().filter((j) => j.state === 'draft').flatMap((job) => {
      const dry = runsOf(job.id, 20).find((r) => r.kind === 'dry');
      return dry && dry.outcome === 'started' && dry.task && dry.at >= job.spec_at ? [{ job, dry }] : [];
    });
    const t = await infoOf(drafts.map((d) => d.dry));
    return drafts.flatMap(({ job, dry }): Card[] => {
      const task = t[dry.task!];
      if (task?.state !== 'done' && task?.state !== 'archived') return [];
      return [{
        id: `${job.id}:${dry.n}`, kind: 'cron', task: dry.task, createdAt: dry.at,
        title: L(`自动任务 ${job.id}「${job.name}」试运行完成：请查看结果，没问题就开启`, `Automation ${job.id} "${job.name}": the dry run is done. Check its output, then turn it on`),
        body: task.summary ?? undefined,
        meta: { cron: { job: job.id, run: dry.n, name: job.name, schedule: job.schedule, describe: { ...describeCron(job.schedule) }, task: dry.task } },
      }];
    });
  }

  async function view(): Promise<CronView> {
    const jobs = store.liveJobs().map((j) => ({ j, runs: runsOf(j.id) }));
    const [t, templates] = await Promise.all([infoOf(jobs.flatMap((x) => x.runs)), ctx.tasks.types()]);
    return { jobs: jobs.map(({ j, runs }) => toJob(j, runs.map((r) => toRun(r, t)))), templates };
  }

  return { startRun, recover, tick, turnOn, tidyDryRuns, cards, view, infoOf };
}

/** A change to an approved job: what each run does changed, so it waits for you again (only you turn it on). */
export function needsApproval(before: JobRow, after: { goal?: string; template?: string; tags?: string[] }): boolean {
  return (after.goal !== undefined && after.goal.trim() !== before.goal) || (after.template !== undefined && after.template !== before.template)
    || (after.tags !== undefined && JSON.stringify(after.tags) !== before.tags);
}
