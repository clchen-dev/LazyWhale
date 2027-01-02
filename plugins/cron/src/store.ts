import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { CronJob, CronJobState, CronOverlap, CronRun, CronRunKind, CronRunOutcome } from '@lazywhale/cron-contract';
import type { TaskInfo } from '@lazywhale/plugin-sdk';

/*
 * The automations and their runs, in this plugin's own database (dataDir/cron.db). A job is what you approved: the
 * schedule and what each run does. A run is one firing: the task it made, or why it made none. The task itself (its
 * state, its report, its cards) is LazyWhale's; a run only names it.
 */

export interface JobRow {
  id: string; n: number; name: string; schedule: string; goal: string; template: string; tags: string; overlap: CronOverlap;
  state: CronJobState; created_by: string; created_at: string; updated_at: string;
  /** When what a run does (goal, kind, tags) last changed: a dry run older than this no longer shows the job as it is. */
  spec_at: string; approved_at: string | null; note: string | null;
  next_at: string | null; deleted_at: string | null;
}
export interface RunRow { job: string; n: number; kind: CronRunKind; outcome: CronRunOutcome; task: string | null; slot: string | null; at: string; note: string | null }
export interface JobFields { name: string; schedule: string; goal: string; template?: string; tags?: string[]; overlap?: CronOverlap }

/** Runs kept per job; older ones are deleted when a new one is added (the tasks they made keep their own history). */
const KEEP_RUNS = 100;
export const now = () => new Date().toISOString();
export const normTags = (tags: string[]) => [...new Set(tags.map((x) => x.trim().toLowerCase().replace(/\s+/g, '-')).filter((x) => x && !/^(system|moss):/.test(x)))].slice(0, 8);
const overlapOk = (o: unknown): CronOverlap => (o === 'skip' || o === 'replace' ? o : 'run');
export const tagsOf = (r: JobRow): string[] => { try { return JSON.parse(r.tags) as string[]; } catch { return []; } };

export type Store = ReturnType<typeof openStore>;

/** `touched`: called after every change. */
export function openStore(dir: string, touched: () => void) {
  const db = new DatabaseSync(join(dir, 'cron.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS cron_jobs (
      id TEXT PRIMARY KEY, n INTEGER NOT NULL UNIQUE, name TEXT NOT NULL, schedule TEXT NOT NULL, goal TEXT NOT NULL,
      template TEXT NOT NULL DEFAULT 'generic', tags TEXT NOT NULL DEFAULT '[]', overlap TEXT NOT NULL DEFAULT 'run',
      state TEXT NOT NULL DEFAULT 'draft', created_by TEXT NOT NULL DEFAULT 'you', created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, spec_at TEXT NOT NULL, approved_at TEXT, note TEXT, next_at TEXT, deleted_at TEXT
    );
    CREATE TABLE IF NOT EXISTS cron_runs (
      job TEXT NOT NULL, n INTEGER NOT NULL, kind TEXT NOT NULL, outcome TEXT NOT NULL, task TEXT, slot TEXT,
      at TEXT NOT NULL, note TEXT, PRIMARY KEY (job, n)
    );
    CREATE INDEX IF NOT EXISTS cron_runs_task ON cron_runs (task);
    -- One scheduled run per time the schedule names, whatever happens around it (two ticks, a restart).
    CREATE UNIQUE INDEX IF NOT EXISTS cron_runs_slot ON cron_runs (job, slot) WHERE kind = 'scheduled';
  `);
  const all = <T>(sql: string, ...a: (string | number | null)[]) => db.prepare(sql).all(...a) as unknown as T[];
  const one = <T>(sql: string, ...a: (string | number | null)[]) => db.prepare(sql).get(...a) as unknown as T | undefined;
  type Vals = Record<string, string | number | null>;

  const getJob = (id: string) => one<JobRow>('SELECT * FROM cron_jobs WHERE id = ? AND deleted_at IS NULL', id);
  const runsOf = (job: string, limit = 20) => all<RunRow>('SELECT * FROM cron_runs WHERE job = ? ORDER BY n DESC LIMIT ?', job, limit);
  return {
    getJob, runsOf,
    close: () => db.close(),
    liveJobs: () => all<JobRow>('SELECT * FROM cron_jobs WHERE deleted_at IS NULL ORDER BY n'),
    jobsOn: () => all<JobRow>("SELECT * FROM cron_jobs WHERE deleted_at IS NULL AND state = 'on' ORDER BY n"),
    insertJob(f: JobFields, by: string): JobRow {
      const n = (one<{ n: number | null }>('SELECT MAX(n) AS n FROM cron_jobs')?.n ?? 0) + 1;
      const id = `C-${n}`, at = now();
      db.prepare(`INSERT INTO cron_jobs (id, n, name, schedule, goal, template, tags, overlap, state, created_by, created_at, updated_at, spec_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`)
        .run(id, n, f.name.trim().slice(0, 80), f.schedule.trim(), f.goal.trim(), f.template ?? 'generic', JSON.stringify(normTags(f.tags ?? [])), overlapOk(f.overlap), by, at, at, at);
      touched();
      return getJob(id)!;
    },
    /** Writes the given fields (only those); returns the row after. */
    patchJob(id: string, patch: Partial<Omit<JobRow, 'id' | 'n'>>): JobRow | undefined {
      const p: Vals = { ...patch, updated_at: now() };
      if ('goal' in patch || 'template' in patch || 'tags' in patch) p.spec_at = p.updated_at!;
      if ('overlap' in patch) p.overlap = overlapOk(patch.overlap);
      db.prepare(`UPDATE cron_jobs SET ${Object.keys(p).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id AND deleted_at IS NULL`).run({ ...p, id });
      touched();
      return getJob(id);
    },
    /** Moves a due job on to its next time; false when another tick took this time first. */
    claim: (id: string, slot: string, next: string | null) =>
      Number(db.prepare("UPDATE cron_jobs SET next_at = ?, updated_at = ? WHERE id = ? AND next_at = ? AND state = 'on' AND deleted_at IS NULL").run(next, now(), id, slot).changes) === 1,
    /** A new run row; for a scheduled one, false when that time already has one. */
    addRun(r: Omit<RunRow, 'n' | 'at'>): RunRow | false {
      const n = (one<{ n: number | null }>('SELECT MAX(n) AS n FROM cron_runs WHERE job = ?', r.job)?.n ?? 0) + 1;
      const row: RunRow = { ...r, n, at: now() };
      if (!Number(db.prepare('INSERT OR IGNORE INTO cron_runs (job, n, kind, outcome, task, slot, at, note) VALUES (@job, @n, @kind, @outcome, @task, @slot, @at, @note)').run({ ...row }).changes)) return false;
      db.prepare('DELETE FROM cron_runs WHERE job = ? AND n <= ?').run(r.job, n - KEEP_RUNS);
      touched();
      return row;
    },
    setRun(job: string, n: number, patch: Partial<Pick<RunRow, 'task' | 'outcome' | 'note'>>) {
      const p = patch as Vals;
      db.prepare(`UPDATE cron_runs SET ${Object.keys(p).map((k) => `${k} = @${k}`).join(', ')} WHERE job = @job AND n = @n`).run({ ...p, job, n });
      touched();
    },
    /** Runs whose task was asked for and never written down: the process ended in between. */
    unfinished: () => all<RunRow>("SELECT * FROM cron_runs WHERE outcome = 'started' AND task IS NULL"),
    dryRuns: () => all<RunRow>("SELECT * FROM cron_runs WHERE kind = 'dry' AND outcome = 'started' AND task IS NOT NULL ORDER BY at DESC LIMIT 200"),
  };
}

export const toRun = (r: RunRow, tasks: Record<string, TaskInfo>): CronRun => {
  const t = r.task ? tasks[r.task] : undefined;
  return { job: r.job, n: r.n, kind: r.kind, outcome: r.outcome, task: r.task, slot: r.slot, at: r.at, note: r.note, taskState: (t?.state as CronRun['taskState']) ?? null, summary: t?.summary ?? null, waiting: t?.waiting ?? 0 };
};
export const toJob = (r: JobRow, runs: CronRun[]): CronJob => ({
  id: r.id, name: r.name, schedule: r.schedule, goal: r.goal, template: r.template, tags: tagsOf(r), overlap: r.overlap, state: r.state,
  createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at, specAt: r.spec_at, approvedAt: r.approved_at, note: r.note,
  nextAt: r.state === 'on' ? r.next_at : null, runs,
});
