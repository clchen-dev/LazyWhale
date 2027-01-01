import { L } from './i18n.ts';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Checkout, Orphan, Resource, ResourceKind } from '@ws/shared';
import { config } from './config.ts';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { ask as busAsk } from './core/bus.ts';
import { keptWhole } from './core/conversations.ts';
import { openReports } from './core/reportHelper.ts';
import { projectsDir } from './projects.ts';
import { run } from './sh.ts';
import { tmux } from './tmux.ts';

/*
 * The resource ledger. Everything a task holds is a row here, written when it is taken and released when the task
 * ends: Claude processes, tmux windows, git worktrees and branches, other processes it started, ports, folders,
 * transcripts. Teardown releases the rows in a safe order. The sweeper compares the machine with the ledger and lists
 * what nobody owns; it never removes anything on its own.
 */

interface Row {
  id: number; task: string; kind: ResourceKind; handle: string; note: string | null; state: Resource['state'];
  created_at: string; released_at: string | null; release_after: string | null; error: string | null;
}
const toResource = (r: Row): Resource => ({
  id: r.id, taskId: r.task, kind: r.kind, handle: r.handle, note: r.note, state: r.state,
  createdAt: r.created_at, releasedAt: r.released_at, releaseAfter: r.release_after, error: r.error,
});

export function hold(task: string, kind: ResourceKind, handle: string, note: string | null = null, releaseAfter: string | null = null): number {
  const dup = db.prepare("SELECT id FROM resources WHERE task = ? AND kind = ? AND handle = ? AND state = 'held'").get(task, kind, handle) as { id: number } | undefined;
  if (dup) return dup.id;
  const r = db.prepare('INSERT INTO resources (task, kind, handle, note, state, created_at, release_after) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(task, kind, handle, note, 'held', now(), releaseAfter);
  changed('resources');
  return Number(r.lastInsertRowid);
}

/** A cleaned-up task is back at work (tasks.reopenArchived): its transcripts are no longer due for deletion. */
export function keepTranscripts(task: string) {
  if (db.prepare("DELETE FROM resources WHERE task = ? AND kind = 'transcript' AND state = 'held'").run(task).changes) changed('resources');
}

export const resourcesFor = (task: string): Resource[] =>
  (db.prepare('SELECT * FROM resources WHERE task = ? ORDER BY id').all(task) as Row[]).map(toResource);

const mark = (id: number, state: Resource['state'], error: string | null = null) => {
  db.prepare('UPDATE resources SET state = ?, released_at = ?, error = ? WHERE id = ?').run(state, now(), error, id);
  changed('resources');
};

/** A path's real location (links resolved), or null when it is not there. */
const real = (p: string) => { try { return realpathSync(p); } catch { return null; } };
const under = (p: string, root: string) => { const r = real(root) ?? resolve(root); return p !== r && p.startsWith(r + '/'); };

/** Paths LazyWhale may delete outright: really (links resolved) inside its own task root or data folder. */
const ownPath = (p: string) => {
  const abs = real(p);
  return !!abs && [config.workspace.taskRoot, config.dataDir].some((root) => under(abs, root));
};

/**
 * Whether a folder a task holds may be deleted: its real path (links resolved) is the task's own folder or inside it.
 * Null when it is not there. A session registers folders with request_resource; one elsewhere (another task's folder,
 * LazyWhale's data folder, a path through a link to your home) is never deleted, only listed.
 */
export function ownTaskDir(handle: string, task: string): boolean | null {
  const abs = real(handle);
  if (!abs) return null;
  const mine = real(resolve(config.workspace.taskRoot, task)) ?? resolve(config.workspace.taskRoot, task);
  return abs === mine || abs.startsWith(mine + '/');
}

/**
 * A word of a command shown for you to copy and paste, single-quoted: a folder name a session made
 * (`WT__x;curl … | sh`) stays a name and never becomes a second command.
 */
export const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Why a session may not register this process or port (null: it may). Checked when it is registered and again before
 * teardown stops it: a pid of 1 would stop every app launchd started, and LazyWhale's own port would stop it.
 */
export function resourceProblem(kind: string, handle: string): string | null {
  if (kind === 'process') {
    if (!/^\d+$/.test(handle)) return L('进程请填写 pid（数字）', 'A process is its pid (a number)');
    const pid = Number(handle);
    if (pid <= 1 || pid === process.pid || pid === process.ppid) return L(`pid ${pid} 不是这个任务的进程`, `pid ${pid} is not a process of this task`);
  }
  if (kind === 'port') {
    if (!/^\d+$/.test(handle)) return L('端口请填写数字', 'A port is a number');
    const port = Number(handle);
    if (port < 1024 || port > 65535) return L(`端口 ${port} 不在 1024–65535 之间`, `Port ${port} is outside 1024–65535`);
    if (port === config.port) return L(`端口 ${port} 由 LazyWhale 自己使用`, `Port ${port} is LazyWhale's own`);
  }
  return null;
}

/** The process ids listening on a TCP port. */
const listeners = async (port: string) => (await run('lsof', ['-nP', '-ti', `tcp:${port}`, '-sTCP:LISTEN'])).stdout.split('\n').filter(Boolean);
/** A process's working folder, links resolved (null: not running, or not readable). */
async function cwdOf(pid: string): Promise<string | null> {
  const line = (await run('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'])).stdout.split('\n').find((l) => l.startsWith('n'));
  return line ? real(line.slice(1)) ?? line.slice(1) : null;
}

/**
 * Whether a process is a task's: it runs in the task's own folder, or it was started (at any depth) by one of `claude`,
 * the task session's Claude processes. A session can register only such a process, or a port only such a process
 * listens on, so teardown never stops your shell, an app, the tmux server or a port forward someone else started.
 */
export async function taskOwns(pid: string, task: string, claude: string[] = []): Promise<boolean> {
  const dir = real(resolve(config.workspace.taskRoot, task)) ?? resolve(config.workspace.taskRoot, task);
  const cwd = await cwdOf(pid);
  if (cwd && (cwd === dir || cwd.startsWith(dir + '/'))) return true;
  if (!claude.length) return false;
  const parent = new Map((await run('ps', ['-axo', 'pid=,ppid='])).stdout.split('\n').map((l) => l.trim().split(/\s+/)).filter((x) => x.length === 2).map((x) => [x[0]!, x[1]!] as const));
  for (let p = pid, n = 0; p && p !== '0' && p !== '1' && n < 64; p = parent.get(p) ?? '', n++) if (claude.includes(p)) return true;
  return false;
}

/** Why a session may not register this process or port for its task (null: it may). A port nobody listens on yet is checked at teardown. */
export async function notTasks(kind: string, handle: string, task: string, session: string | null): Promise<string | null> {
  if (kind !== 'process' && kind !== 'port') return null;
  const claude = session ? await claudePids(session) : [];
  for (const pid of kind === 'process' ? [handle] : await listeners(handle)) {
    if (!(await taskOwns(pid, task, claude))) return L(`pid ${pid} 不在这个任务的目录中运行，也不是由它的会话启动的`, `pid ${pid} does not run in this task's folder and was not started by its session`);
  }
  return null;
}

/** Claude Code's transcripts: a regular `.jsonl` file really under its projects folder (not a link, not a pipe). */
export function transcriptOk(p: string): boolean {
  if (!p || !p.endsWith('.jsonl')) return false;
  try {
    if (!lstatSync(p).isFile()) return false;
    const abs = realpathSync(p);
    return under(abs, config.claudeProjects);
  } catch { return false; }
}

/** Pids of the processes a session runs under: Claude's (its own and a resumed one), or another executor's launch script. */
export async function claudePids(sessionId: string): Promise<string[]> {
  return (await run('pgrep', ['-f', `claude .*--(session-id|resume) ${sessionId}|/sessions/${sessionId}\\.run\\.zsh`])).stdout.split('\n').filter(Boolean);
}

/** Seconds since a process started, from `ps -o etime=` ([[dd-]hh:]mm:ss); null when it does not read as one. */
export function etimeSeconds(s: string): number | null {
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(s);
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
}

/**
 * Of these process rows, the pids that are still the process that was registered. A pid that is gone is dropped, and
 * so is one that now belongs to a process started after its row was written: macOS hands pids out again, and killing
 * it (and its children, through pkill -P) would hit an unrelated program. A task registers a process it already
 * started, so its own process always started before the row.
 */
export async function samePids(rows: { handle: string; createdAt: string }[], nowMs = Date.now()): Promise<string[]> {
  const createdAt = new Map(rows.filter((r) => /^\d+$/.test(r.handle)).map((r) => [r.handle, Date.parse(r.createdAt)]));
  if (!createdAt.size) return [];
  const keep: string[] = [];
  for (const line of (await run('ps', ['-o', 'pid=,etime=', '-p', [...createdAt.keys()].join(',')])).stdout.split('\n')) {
    const [pid = '', etime = ''] = line.trim().split(/\s+/);
    const age = etimeSeconds(etime), written = createdAt.get(pid);
    // Started at or before the row was written (a few seconds of slack: etime counts whole seconds).
    if (age !== null && written !== undefined && nowMs - age * 1000 <= written + 5_000) keep.push(pid);
  }
  return keep;
}

async function killPids(pids: string[]) {
  const live = pids.filter((p) => p && Number(p) !== process.pid);
  if (!live.length) return;
  // Children first (a dev server a session started), then the process itself.
  for (const pid of live) await run('pkill', ['-TERM', '-P', pid]);
  await run('kill', ['-TERM', ...live]);
  await new Promise((r) => setTimeout(r, 2500));
  const still = (await run('ps', ['-o', 'pid=', '-p', live.join(',')])).stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  if (still.length) await run('kill', ['-KILL', ...still]);
}

/** Processes whose working directory is inside `dir` (a server a session left running there, 2026-11-03: api-server ran for 5 weeks from a deleted worktree). */
export async function processesIn(dir: string): Promise<{ pid: string; command: string }[]> {
  const r = await run('lsof', ['-a', '-d', 'cwd', '-F', 'pcn'], { timeoutMs: 20_000 });
  const out: { pid: string; command: string }[] = [];
  let pid = '', cmd = '';
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1);
    else if (line.startsWith('c')) cmd = line.slice(1);
    else if (line.startsWith('n')) {
      const path = line.slice(1);
      if ((path === dir || path.startsWith(dir + '/')) && Number(pid) !== process.pid) out.push({ pid, command: cmd });
    }
  }
  return out;
}

/** Releases one ledger row. Never throws: a failure is written on the row. */
export async function release(r: Resource): Promise<void> {
  if (r.state !== 'held') return;
  try {
    switch (r.kind) {
      case 'claude': await killPids(await claudePids(r.handle)); break;
      case 'tmux-window': await tmux(['kill-window', '-t', r.handle]); break;
      case 'process':
      case 'port': {
        const why = resourceProblem(r.kind, r.handle);
        if (why) { mark(r.id, 'kept', why); return; }
        if (r.kind === 'process') { await killPids(await samePids([r])); break; }
        // Only a listener that runs in the task's folder: a port forward or a server someone else started stays.
        const pids = await listeners(r.handle);
        const mine: string[] = [];
        for (const pid of pids) if (await taskOwns(pid, r.taskId)) mine.push(pid);
        await killPids(mine);
        if (mine.length < pids.length) { mark(r.id, 'kept', L(`端口 ${r.handle} 上有不属于这个任务的进程，未停止`, `Port ${r.handle} is held by a process that is not this task's, so it was not stopped`)); return; }
        break;
      }
      case 'worktree': {
        const repo = r.note ?? config.workspace.repo;
        if (existsSync(r.handle)) {
          const g = await run('git', ['-C', repo, 'worktree', 'remove', '--force', r.handle], { timeoutMs: 120_000 });
          if (g.code !== 0 && existsSync(r.handle) && ownTaskDir(r.handle, r.taskId)) rmSync(realpathSync(r.handle), { recursive: true, force: true });
        }
        await run('git', ['-C', repo, 'worktree', 'prune']);
        break;
      }
      case 'branch': {
        const [repo, branch] = r.handle.split('|');
        await run('git', ['-C', repo!, 'branch', '-D', branch!]);
        break;
      }
      case 'dir': {
        // Only the task's own folder (its real path) is deleted; anything else a session registered stays, and the row says so.
        const own = ownTaskDir(r.handle, r.taskId);
        if (own === false) { mark(r.id, 'kept', L('不在这个任务自己的目录中，未删除', "Not inside this task's own folder, so not deleted")); return; }
        if (own) rmSync(realpathSync(r.handle), { recursive: true, force: true });
        break;
      }
      case 'transcript': {
        if (r.releaseAfter && Date.parse(r.releaseAfter) > Date.now()) return; // kept until then
        if (existsSync(r.handle) && !transcriptOk(r.handle)) { mark(r.id, 'kept', L('不是 Claude Code 的会话记录文件，未删除', 'Not a Claude Code transcript file, so not deleted')); return; }
        // Never before all of it is in the kept copy (core/conversations.ts): it stays held, and the next round tries again.
        if (!keptWhole(r.handle, r.taskId)) return;
        if (existsSync(r.handle)) rmSync(r.handle, { force: true });
        const side = r.handle.replace(/\.jsonl$/, '');
        const sideReal = side !== r.handle ? real(side) : null;
        if (sideReal && under(sideReal, config.claudeProjects)) rmSync(sideReal, { recursive: true, force: true });
        break;
      }
    }
    mark(r.id, 'released');
  } catch (e) {
    mark(r.id, 'failed', String((e as Error).message).slice(0, 300));
  }
}

/** Release order: processes before the folders they run in, nested worktrees before the one holding them. */
const ORDER: ResourceKind[] = ['claude', 'tmux-window', 'process', 'port', 'worktree', 'branch', 'dir', 'transcript'];

export async function releaseAll(task: string) {
  const rows = resourcesFor(task).filter((r) => r.state === 'held');
  rows.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.handle.length - a.handle.length);
  // Plain processes go in one batch (one wait instead of 2.5 s each).
  let batched = false;
  for (const r of rows) {
    if (r.kind === 'process') {
      if (!batched) {
        batched = true;
        // Each row is checked as release() checks it: a pid of 1, or LazyWhale's own, is kept and never signalled.
        const procs = rows.filter((x) => x.kind === 'process');
        const bad = procs.filter((x) => resourceProblem(x.kind, x.handle));
        for (const x of bad) mark(x.id, 'kept', resourceProblem(x.kind, x.handle));
        const ok = procs.filter((x) => !bad.includes(x));
        await killPids(await samePids(ok));
        for (const x of ok) mark(x.id, 'released');
      }
      continue;
    }
    await release(r);
  }
}

/** Transcripts whose keep-until date passed (checked hourly). */
export async function releaseDue() {
  const rows = (db.prepare("SELECT * FROM resources WHERE state = 'held' AND release_after IS NOT NULL AND release_after < ?").all(now()) as Row[]).map(toResource);
  for (const r of rows) await release(r);
}

// ---------- teardown check: work that would be lost ----------

/** Every git checkout inside `dir` (the worktree itself, attached repos, WT__ sub-workspaces), up to 4 levels deep. */
function checkoutsIn(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > 4 || !existsSync(dir)) return out;
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return out; }
  if (entries.includes('.git')) out.push(dir);
  for (const e of entries) {
    if (e === '.git' || e === 'node_modules' || e === 'target' || e.startsWith('.')) continue;
    const p = join(dir, e);
    try { if (statSync(p).isDirectory()) checkoutsIn(p, depth + 1, out); } catch { /* vanished */ }
  }
  return out;
}

export interface Blocker { path: string; reason: string }

/**
 * What teardown would lose: tracked changes not committed, and commits of the task's own that are on no remote.
 * Untracked files are scratch. Commits the task started from are not its work: with `workspace.base` set to a local
 * branch (a harness under development), every task's branch begins some commits ahead of every remote, and each of
 * them was stopped at cleanup for "1 commit not pushed" that it never made (11-21). Those live on the base branch.
 */
export async function teardownBlockers(workdir: string | null): Promise<Blocker[]> {
  if (!workdir || !existsSync(workdir)) return [];
  const out: Blocker[] = [];
  const nested = new Map((await nestedWorktrees(workdir)).map((w) => [w.path, w.repo]));
  const checkouts = [...new Set([...checkoutsIn(workdir).map((c) => real(c) ?? c), ...nested.keys()])];
  for (const c of checkouts) {
    const st = await run('git', ['-C', c, 'status', '--porcelain', '--untracked-files=no']);
    const dirty = st.stdout.split('\n').filter(Boolean).length;
    if (dirty) out.push({ path: c, reason: L(`${dirty} 个文件有改动未提交`, `${dirty} changed file(s) not committed`) });
    // A project that is only on this Mac has nowhere to push to: what is committed on a branch stays in the project.
    if (nested.has(c) && !(await run('git', ['-C', c, 'remote'])).stdout.trim() && (await run('git', ['-C', c, 'symbolic-ref', '--quiet', 'HEAD'])).code === 0) continue;
    // The base only counts in a checkout that has it (a repo attached inside the task's folder has other branches).
    const base = (await run('git', ['-C', c, 'rev-parse', '--verify', '--quiet', `${config.workspace.base}^{commit}`])).code === 0 ? [config.workspace.base] : [];
    const ahead = await run('git', ['-C', c, 'rev-list', '--count', 'HEAD', '--not', '--remotes', ...base]);
    const n = Number(ahead.stdout.trim() || 0);
    if (ahead.code === 0 && n > 0) out.push({ path: c, reason: L(`${n} 个提交未推送`, `${n} commit(s) not pushed`) });
  }
  // What a plugin knows that git does not: something still runs from this folder, or the task holds a lock.
  out.push(...(busAsk<Blocker[]>('teardown.blockers', workdir) ?? []));
  return out;
}

/** The repo clones of the main checkout (its top-level folders that are git repos): what a session attaches worktrees of. */
function codeRepos(): string[] {
  const root = config.workspace.own ? projectsDir() : config.workspace.repo;
  try { return readdirSync(root).map((e) => join(root, e)).filter((p) => { try { return statSync(join(p, '.git')).isDirectory(); } catch { return false; } }); } catch { return []; }
}

/** Where Claude Code keeps the scratch files of sessions that ran in `dir` (a session may check code out there). */
function scratchRoots(dir: string): string[] {
  const name = `claude-${process.getuid?.() ?? ''}`, key = dir.replace(/[^a-zA-Z0-9]/g, '-');
  return [...new Set(['/private/tmp', '/tmp', process.env.TMPDIR ?? ''].filter(Boolean).map((t) => real(join(t, name, key))).filter((p): p is string => !!p))];
}

let listed: { at: number; rows: { path: string; repo: string }[] } | null = null;
/** Every worktree git knows of the repo clones, with its real path. Kept for 5 seconds: a cleanup asks several times. */
async function allWorktrees(): Promise<{ path: string; repo: string }[]> {
  if (listed && Date.now() - listed.at < 5000) return listed.rows;
  const rows: { path: string; repo: string }[] = [];
  await Promise.all(codeRepos().map(async (repo) => {
    const wl = await run('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { timeoutMs: 30_000 });
    for (const m of wl.stdout.matchAll(/^worktree (.+)$/gm)) {
      const path = real(m[1]!);
      if (path && path !== real(repo)) rows.push({ path, repo });
    }
  }));
  listed = { at: Date.now(), rows };
  return rows;
}

/**
 * Git worktrees of other repos that belong to the task folder `dir` (attached repos, port and review checkouts,
 * WT__ sub-workspaces): removed before `dir`, and checked for unsaved work. Two sources, joined:
 * - what git itself lists for each repo clone of the main checkout, wherever the folder sits inside `dir` (a hidden
 *   folder like .task/wt, any depth), and in the scratch folder of the sessions that ran in `dir`. Until 12-01 only
 *   the folder scan below existed, and it skips hidden folders: 13 checkouts of live tasks were invisible to cleanup,
 *   so uncommitted work in them raised nothing and their records and branches stayed behind in the repo clones.
 * - a scan of `dir` (4 levels, no hidden folders): worktrees of a repo that is not a clone of the main checkout.
 */
export async function nestedWorktrees(dir: string): Promise<{ path: string; repo: string }[]> {
  const root = real(dir);
  if (!root) return [];
  const homes = [root, ...scratchRoots(dir)];
  const out = (await allWorktrees()).filter((w) => homes.some((h) => w.path.startsWith(h + '/')));
  for (const c of checkoutsIn(dir)) {
    const path = real(c);
    if (!path || path === root || out.some((w) => w.path === path)) continue;
    const g = join(c, '.git');
    try {
      if (!statSync(g).isFile()) continue;
      const m = /^gitdir:\s*(.+?)\/\.git\/worktrees\//m.exec(readFileSync(g, 'utf8'));
      if (m) out.push({ path, repo: m[1]! });
    } catch { /* not a worktree */ }
  }
  // Deepest first: a worktree attached inside another goes before the one holding it.
  return out.sort((a, b) => b.path.length - a.path.length);
}

/** Where a checkout sits in the workspace's layout, from its path inside the task folder (null: outside the folder). */
export function placeOf(rel: string | null): Checkout['place'] {
  if (!rel) return 'other';
  const p = rel.split('/');
  if (p.length === 1) return 'main';
  if (p[0] === 'ports' && p.length === 3) return 'port';
  if (p[0] === 'review' && p.length === 3) return 'review';
  if (p[0] === 'scratch' && p[1] === 'wt' && p.length === 3) return 'scratch';
  return 'other';
}

/** The code checkouts of a task folder, for the task page: where each sits, its branch, and what is not saved in it. */
export async function checkoutsOf(workdir: string | null): Promise<Checkout[]> {
  const root = workdir ? real(workdir) : null;
  if (!root) return [];
  const out: Checkout[] = [];
  // Worktrees of the repo clones, and whole clones a session made inside the folder (found by the scan).
  const found = await nestedWorktrees(root);
  for (const c of checkoutsIn(root)) {
    const path = real(c);
    if (path && path !== root && !found.some((w) => w.path === path)) found.push({ path, repo: path });
  }
  for (const w of found) {
    const git = async (...args: string[]) => (await run('git', ['-C', w.path, ...args], { timeoutMs: 20_000 })).stdout.trim();
    const branch = await git('symbolic-ref', '--quiet', '--short', 'HEAD');
    out.push({
      path: w.path, repo: w.repo.split('/').pop()!, clone: w.repo === w.path, place: placeOf(w.path.startsWith(root + '/') ? w.path.slice(root.length + 1) : null),
      branch: branch || null, head: (await git('rev-parse', '--short', 'HEAD')) || null,
      dirty: (await git('status', '--porcelain', '--untracked-files=no')).split('\n').filter(Boolean).length,
      unpushed: Number(await git('rev-list', '--count', 'HEAD', '--not', '--remotes')) || 0,
    });
  }
  const order = ['main', 'port', 'review', 'scratch', 'other'];
  return out.sort((a, b) => order.indexOf(a.place) - order.indexOf(b.place) || a.path.localeCompare(b.path));
}

// ---------- sweeper: what no live task owns ----------

const ageDays = (p: string) => { try { return Math.floor((Date.now() - statSync(p).mtimeMs) / 864e5); } catch { return null; } };
async function sizeMb(p: string): Promise<number | null> {
  const r = await run('du', ['-sm', p], { timeoutMs: 60_000 });
  const n = Number(r.stdout.split(/\s/)[0]);
  return Number.isFinite(n) ? n : null;
}

/** Folders that are known services, not leftovers (the deployed patrol, the workspace main checkout). */
const KEEP: string[] = [];

export async function sweep(liveWorkdirs: Set<string>, liveSessions: Set<string>, liveTargets: Set<string>): Promise<Orphan[]> {
  const out: Orphan[] = [];
  const repo = config.workspace.repo;
  // Folders a Claude process is working in right now (this very session's worktree, say): shown, never offered for removal.
  const inUse = new Set<string>();
  const cl = await run('pgrep', ['-x', 'claude']);
  for (const pid of cl.stdout.split('\n').filter(Boolean)) {
    const cwd = (await run('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'])).stdout.split('\n').find((l) => l.startsWith('n'))?.slice(1);
    if (cwd) inUse.add(cwd);
  }
  const used = (p: string) => [...inUse].some((c) => c === p || c.startsWith(p + '/'));
  // Worktrees of the workspace repo.
  const wl = await run('git', ['-C', repo, 'worktree', 'list', '--porcelain']);
  for (const block of wl.stdout.split('\n\n')) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (!path || resolve(path) === resolve(repo) || liveWorkdirs.has(path) || KEEP.includes(resolve(path))) continue;
    const mine = path.startsWith(config.workspace.taskRoot + '/');
    const orca = path.includes('/orca/workspaces/');
    const busy = used(path);
    out.push({
      id: `wt:${path}`, kind: 'worktree', path, removable: mine && !busy,
      detail: (mine ? L('LazyWhale 任务留下的 worktree，任务已不存在', 'Worktree left by a LazyWhale task that is gone') : orca ? L('Orca 工作区（不是 LazyWhale 创建的）', 'Orca workspace (not made by LazyWhale)') : path.includes('/claude-501/') ? L('会话的临时 worktree', 'Temporary worktree of a session') : L('workspace repo 的 worktree', 'Worktree of workspace repo')) + (busy ? L('；有 Claude 会话正在使用，请先不要删除', '; a Claude session is using it, leave it for now') : ''),
      command: busy || mine ? null : orca ? `orca worktree rm --worktree ${sq(path)} --run-hooks` : `git -C ${sq(repo)} worktree remove ${sq(path)}`,
      sizeMb: await sizeMb(path), ageDays: ageDays(path),
    });
  }
  // Checkouts of the repo clones that no task folder holds: a record whose folder is gone, and one left in the scratch
  // folder of a session whose task is gone. (One inside a task folder goes with that folder.)
  const liveKeys = new Set([...liveWorkdirs].map((w) => w.replace(/[^a-zA-Z0-9]/g, '-')));
  for (const code of codeRepos()) {
    const cl2 = await run('git', ['-C', code, 'worktree', 'list', '--porcelain'], { timeoutMs: 30_000 });
    for (const m of cl2.stdout.matchAll(/^worktree (.+)$/gm)) {
      const path = m[1]!;
      if (resolve(path) === resolve(code)) continue;
      if (!existsSync(path)) {
        out.push({ id: `wtgone:${code}:${path}`, kind: 'worktree', path, removable: false, detail: L(`${code.split('/').pop()} 的 worktree 记录，目录已不存在`, `Worktree record of ${code.split('/').pop()} whose folder is gone`), command: `git -C ${sq(code)} worktree prune`, sizeMb: null, ageDays: null });
        continue;
      }
      const key = /\/claude-\d+\/([^/]+)\//.exec(path)?.[1];
      if (!key || liveKeys.has(key)) continue;
      const busy = used(path);
      out.push({ id: `wtscratch:${path}`, kind: 'worktree', path, removable: false, detail: L(`${code.split('/').pop()} 的 worktree，位于一个已结束会话的临时目录中`, `Worktree of ${code.split('/').pop()} in the scratch folder of a session that is gone`) + (busy ? L('；有 Claude 会话正在使用，请先不要删除', '; a Claude session is using it, leave it for now') : ''), command: busy ? null : `git -C ${sq(code)} worktree remove ${sq(path)}`, sizeMb: await sizeMb(path), ageDays: ageDays(path) });
    }
  }
  // Classic sub-workspaces in the main checkout.
  try {
    for (const e of readdirSync(repo)) {
      if (!e.startsWith('WT__')) continue;
      const path = join(repo, e);
      const busy = used(path);
      out.push({ id: `wtdir:${path}`, kind: 'wt-dir', path, removable: false, detail: busy ? L('旧的 WT__ 子工作区；有 Claude 会话正在使用', 'Old WT__ child workspace; a Claude session is using it') : L('旧的 WT__ 子工作区', 'Old WT__ child workspace'), command: busy ? null : `cd ${sq(repo)} && ./worktree clean ${sq(e.slice(4))}`, sizeMb: await sizeMb(path), ageDays: ageDays(path) });
    }
  } catch { /* no checkout */ }
  // Task folders with no live task.
  try {
    for (const e of readdirSync(config.workspace.taskRoot)) {
      const path = join(config.workspace.taskRoot, e);
      if (liveWorkdirs.has(path) || out.some((o) => o.path === path)) continue;
      out.push({ id: `task:${path}`, kind: 'task-dir', path, removable: true, detail: L('LazyWhale 任务目录，任务已不存在', 'LazyWhale task directory, the task is gone'), command: null, sizeMb: await sizeMb(path), ageDays: ageDays(path) });
    }
  } catch { /* none yet */ }
  // LazyWhale tmux windows with no live session.
  const tw = await tmux(['list-windows', '-a', '-F', '#{session_name}:#{window_name}']);
  for (const t of tw.stdout.split('\n').filter(Boolean)) {
    if (liveTargets.has(t) || openReports.has(t.split(':')[0]!)) continue;
    out.push({ id: `tmux:${t}`, kind: 'tmux', path: t, removable: true, detail: L('LazyWhale 的 tmux 窗口，没有任务在使用', 'LazyWhale tmux window, no task is using it'), command: null, sizeMb: null, ageDays: null });
  }
  // Claude session processes older than two days that LazyWhale doesn't own.
  const ps = await run('ps', ['-axo', 'pid=,etime=,command=']);
  for (const line of ps.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\S*claude)(\s.*)?$/.exec(line);
    if (!m || /\b(daemon|bg-pty-host|bg-spare)\b/.test(m[4] ?? '')) continue;
    const days = /^(\d+)-/.exec(m[2]!)?.[1];
    const sid = /--(?:session-id|resume) ([0-9a-f-]{36})/.exec(m[4] ?? '')?.[1];
    if (sid && liveSessions.has(sid)) continue;
    if (!days || Number(days) < 2) continue;
    const cwd = (await run('lsof', ['-a', '-p', m[1]!, '-d', 'cwd', '-Fn'])).stdout.split('\n').find((l) => l.startsWith('n'))?.slice(1) ?? '?';
    out.push({ id: `claude:${m[1]}`, kind: 'claude', path: cwd, removable: false, detail: L(`Claude 会话进程 pid ${m[1]}，已运行 ${days} 天`, `Claude session process pid ${m[1]}, open for ${days} day(s)`), command: `kill ${m[1]}`, sizeMb: null, ageDays: Number(days) });
  }
  kv.set('orphans', out);
  changed('orphans');
  return out;
}

export const getOrphans = (): Orphan[] => kv.get<Orphan[]>('orphans') ?? [];

/** Removes one of LazyWhale's own leftovers from the list (worktree, task folder, tmux window). Others only show a command. */
export async function removeOrphan(id: string): Promise<{ ok: boolean; error?: string }> {
  const o = getOrphans().find((x) => x.id === id);
  if (!o) return { ok: false, error: L('已不在清单中', 'No longer on the list') };
  if (!o.removable) return { ok: false, error: L('这一项不是 LazyWhale 创建的，请用给出的命令自行处理', 'LazyWhale did not make this one; handle it yourself with the command given') };
  if (o.kind === 'tmux') await tmux(['kill-window', '-t', o.path]);
  else if (o.kind === 'worktree' || o.kind === 'task-dir') {
    const blockers = await teardownBlockers(o.path);
    if (blockers.length) return { ok: false, error: L(`有未保存的工作：${blockers.map((b) => `${b.path} ${b.reason}`).join('；')}`, `There is unsaved work: ${blockers.map((b) => `${b.path} ${b.reason}`).join('; ')}`) };
    for (const p of await processesIn(o.path)) await killPids([p.pid]);
    for (const n of await nestedWorktrees(o.path)) { await run('git', ['-C', n.repo, 'worktree', 'remove', '--force', n.path]); await run('git', ['-C', n.repo, 'worktree', 'prune']); }
    await run('git', ['-C', config.workspace.repo, 'worktree', 'remove', '--force', o.path], { timeoutMs: 120_000 });
    if (existsSync(o.path) && ownPath(o.path)) rmSync(o.path, { recursive: true, force: true });
    await run('git', ['-C', config.workspace.repo, 'worktree', 'prune']);
  }
  kv.set('orphans', getOrphans().filter((x) => x.id !== id));
  changed('orphans');
  return { ok: true };
}
