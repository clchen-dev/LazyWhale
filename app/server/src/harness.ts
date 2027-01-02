import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HarnessVersion } from '@ws/shared';
import { config } from './config.ts';
import { harnessScript } from './core/workspaceScript.ts';
import { db, now } from './db.ts';
import { tr } from './i18n.ts';
import { run } from './sh.ts';
import { sessionRole } from './templates.ts';
import { logger } from './core/log.ts';

const log = logger('harness');

/*
 * Harness version: what drove a task session, so a result can later be compared by version.
 *
 *   workspace  the workspace's own harness version when its worktree has `.claude/scripts/harness-version`
 *              ("2026.11.1+3 (a1b2c3d)", + " dirty"), else the commit the worktree was cut from
 *   lazywhale       the commit of LazyWhale that runs (role, kickoffs, gate), with "+" when its tree had changes not committed
 *   override   a hash of what is personal: the role text as this user's settings render it, the user's own
 *              ~/.claude/CLAUDE.md, and the Claude Code plugins they have on
 *   model      the model of task sessions; cli is the Claude Code version
 *
 * It is taken every time a session is launched (start and resume), kept on the task, and copied onto every action
 * the task raises. The notes a session was given are not part of it: they change daily and memory_use has them.
 */

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const read = (p: string) => { try { return existsSync(p) ? readFileSync(p, 'utf8') : ''; } catch { return ''; } };
const git = async (dir: string, args: string[]) => {
  const r = await run('git', ['-C', dir, ...args], { timeoutMs: 20_000 });
  return r.code === 0 ? r.stdout.trim() : '';
};

/** Things that do not change while the server runs (LazyWhale's commit) or change rarely (the CLI): read at most every 10 min. */
let slow: { at: number; lazywhale: string; cli: string } | null = null;
async function slowParts() {
  if (slow && Date.now() - slow.at < 600_000) return slow;
  const head = (await git(config.root, ['rev-parse', '--short=7', 'HEAD'])) || '?';
  const dirty = !!(await git(config.root, ['status', '--porcelain', '--untracked-files=no']));
  const v = await run(config.claude, ['--version'], { timeoutMs: 15_000 }).catch(() => null);
  const cli = v && v.code === 0 ? (v.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? '') : '';
  slow = { at: Date.now(), lazywhale: head + (dirty ? '+' : ''), cli };
  return slow;
}

/** LazyWhale's own commit ("+" when its tree has changes not committed), as the harness version records it. */
export async function whaleCommit(): Promise<string> { return (await slowParts()).lazywhale; }

export function overrideHash(): string {
  const role = sessionRole({ id: 'M-0', title: '', goal: '', workdir: null });
  let plugins: string[] = [];
  try {
    const s = JSON.parse(read(join(config.home, '.claude/settings.json')) || '{}') as { enabledPlugins?: Record<string, unknown> };
    plugins = Object.entries(s.enabledPlugins ?? {}).filter(([, on]) => !!on).map(([k]) => k).sort();
  } catch { /* an unreadable settings file counts as no plugins */ }
  return sha([role, read(join(config.home, '.claude/CLAUDE.md')), plugins.join('\n')].join('\n---\n')).slice(0, 8);
}

/**
 * The workspace part of the version. The workspace's own script (the base branch's, core/workspaceScript.ts) decides it, so LazyWhale,
 * the review stamp and the land check name the same version; else the commit the worktree was cut from.
 */
async function workspaceCommit(cwd: string): Promise<string> {
  const script = await harnessScript(cwd);
  if (script) {
    const r = await run(script, ['--repo', cwd], { timeoutMs: 15_000 }).catch(() => null);
    if (r && r.code === 0 && r.stdout.trim()) return r.stdout.trim().split('\n')[0]!;
  }
  const base = (await git(cwd, ['merge-base', 'HEAD', config.workspace.base])) || (await git(cwd, ['rev-parse', 'HEAD']));
  return base ? base.slice(0, 9) : '?';
}

export const label = (h: HarnessVersion) => `ws ${h.workspace} · lazywhale ${h.lazywhale} · ov ${h.override} · ${h.model}${h.cli ? ` · cli ${h.cli}` : ''}`;

export async function current(cwd: string, model = config.workModel): Promise<HarnessVersion> {
  const s = await slowParts();
  const parts = { workspace: await workspaceCommit(cwd), lazywhale: s.lazywhale, override: overrideHash(), model, cli: s.cli };
  return { id: 'h-' + sha(JSON.stringify(parts)).slice(0, 8), ...parts };
}

const fromRow = (r: { id: string; workspace: string; lazywhale: string; override: string; model: string; cli: string }): HarnessVersion =>
  ({ id: r.id, workspace: r.workspace, lazywhale: r.lazywhale, override: r.override, model: r.model, cli: r.cli });

export function get(id: string | null | undefined): HarnessVersion | null {
  if (!id) return null;
  const r = db.prepare('SELECT * FROM harness WHERE id = ?').get(id) as Parameters<typeof fromRow>[0] | undefined;
  return r ? fromRow(r) : null;
}

/** A session of this task is being launched in `cwd`: record what drives it. The timeline says so when it changed. */
export async function stamp(task: string, session: string, cwd: string, model = config.workModel): Promise<HarnessVersion | null> {
  try {
    const h = await current(cwd, model);
    db.prepare('INSERT OR IGNORE INTO harness (id, workspace, lazywhale, override, model, cli, first_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(h.id, h.workspace, h.lazywhale, h.override, h.model, h.cli, now());
    const before = (db.prepare('SELECT harness FROM tasks WHERE id = ?').get(task) as { harness: string | null } | undefined)?.harness ?? null;
    db.prepare('INSERT INTO harness_runs (task, session, harness, at) VALUES (?, ?, ?, ?)').run(task, session, h.id, now());
    if (before !== h.id) {
      db.prepare('UPDATE tasks SET harness = ? WHERE id = ?').run(h.id, task);
      const { taskEvent } = await import('./tasks.ts');
      taskEvent(task, 'state', before ? tr('harness.harnessVersionChanged', { id: h.id }) : tr('harness.harnessVersion', { id: h.id }), label(h));
    }
    return h;
  } catch (e) {
    log.error(`stamp failed for ${task}`, e);
    return null;
  }
}

/** Every version seen, newest first, with how many tasks and actions ran on it. */
export function list(): (HarnessVersion & { firstAt: string; tasks: number; actions: number })[] {
  return (db.prepare(`SELECT h.*, (SELECT COUNT(DISTINCT task) FROM harness_runs r WHERE r.harness = h.id) AS tasks,
    (SELECT COUNT(*) FROM actions a WHERE a.harness = h.id) AS actions FROM harness h ORDER BY first_at DESC`).all() as (Parameters<typeof fromRow>[0] & { first_at: string; tasks: number; actions: number })[])
    .map((r) => ({ ...fromRow(r), firstAt: r.first_at, tasks: r.tasks, actions: r.actions }));
}
