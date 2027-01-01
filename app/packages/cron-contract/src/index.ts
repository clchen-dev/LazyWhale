/* What the cron plugin (plugins/cron) and its page (app/web/src/routes/Cron.tsx) both need: the expression and the view. */
export * from './cron.ts';

/** The states a LazyWhale task can be in. */
export type CronTaskState = | 'proposed' // came from a signal;

/**
 * An automation (app/server/src/plugins/cron/): something LazyWhale starts as a fresh task on a
 * schedule. A job starts as a draft; only you turn it on, usually after a dry run's output looks right.
 */
export type CronJobState = 'draft' | 'on' | 'paused';
/** When a run is due while an earlier run is still open: start anyway, skip this one, or drop the earlier run. */
export type CronOverlap = 'run' | 'skip' | 'replace';
/** scheduled: by the schedule; manual: Run now; dry: a dry run (no outward write). */
export type CronRunKind = 'scheduled' | 'manual' | 'dry';
/** started: a task was made; skipped: an earlier run was still open; missed: LazyWhale was not running in time; failed: no task could be made. */
export type CronRunOutcome = 'started' | 'skipped' | 'missed' | 'failed';
export interface CronRun {
  job: string;
  n: number;
  kind: CronRunKind;
  outcome: CronRunOutcome;
  /** The task the run started, M-n. */
  task: string | null;
  /** The time the schedule named (scheduled runs). */
  slot: string | null;
  /** When LazyWhale acted on it. */
  at: string;
  note: string | null;
  /** From the task when the view was built (the page uses the live board state when it has the task). */
  taskState: CronTaskState | null;
  /** The task's report: for a dry run, the output to check. */
  summary: string | null;
  /** Cards and questions of the task that wait on you. */
  waiting: number;
}
export interface CronJob {
  id: string;
  name: string;
  /** The cron expression, as saved (an alias such as @daily is kept as typed). */
  schedule: string;
  /** What each run does and what it produces: the goal of every run's task. */
  goal: string;
  /** The kind of task each run is (a template id). */
  template: string;
  tags: string[];
  overlap: CronOverlap;
  state: CronJobState;
  /** Who made it: "you", or the task whose session proposed it. */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** When what a run does (goal, kind, tags) last changed: a dry run from before it no longer shows the job as it is. */
  specAt: string;
  /** When you last turned it on. */
  approvedAt: string | null;
  /** Why it went back to draft, when a session changed what an approved job does. */
  note: string | null;
  /** The next scheduled run, while it is on. */
  nextAt: string | null;
  /** Newest first, at most 20. */
  runs: CronRun[];
}
export interface CronView { jobs: CronJob[]; templates: { id: string; label: string }[] }
