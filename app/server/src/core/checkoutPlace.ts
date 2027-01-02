import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { simpleCommands } from './shellParts.ts';

/*
 * A task's session checks code out only inside the task's own folder. Cleanup works from that folder: it asks git for
 * the checkouts under it, checks each for unsaved work and removes them. A checkout made elsewhere (a temp folder, the
 * session's scratchpad) belongs to no task: nothing warns about work left in it and nothing removes it. On 2026-12-01
 * four such checkouts of live tasks sat in scratchpad folders.
 *
 * So `git worktree add <path>` from a task's session is refused when <path> is outside the task folder, and when the
 * path cannot be read (a variable, a substitution). Where inside the folder is the workspace's business: its
 * `./worktree` script has one place per kind of checkout (workspace repo CLAUDE.md "Worktree Sessions"), and its own
 * hook refuses the raw git command. The script's own git calls are not seen here: only the command a session types.
 */

/** Words of one simple command, quotes removed. Null when a word holds a variable or a substitution. */
function words(cmd: string): string[] | null {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (const m of cmd.matchAll(re)) {
    const w = m[1] ?? m[2] ?? m[3]!;
    if (m[2] === undefined && /[$`]/.test(w)) return null;
    out.push(w);
  }
  return out;
}

/** Options of `git` itself and of `git worktree add` that take a value as the next word. */
const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const ADD_VALUE = new Set(['-b', '-B', '--reason']);

const real = (p: string): string => {
  // The folder is not there yet: resolve the nearest parent that is, so /tmp and /private/tmp compare equal.
  let cur = p; const tail: string[] = [];
  for (;;) {
    try { return resolve(realpathSync(cur), ...tail); } catch { /* not there */ }
    const up = dirname(cur);
    if (up === cur) return p;
    tail.unshift(cur.slice(up.length).replace(/^\//, ''));
    cur = up;
  }
};

/** The path a `git worktree add` in this simple command would create: a path, 'unreadable', or null (not that command). */
export function worktreeAddPath(cmd: string, cwd: string): string | 'unreadable' | null {
  if (!/\bworktree\s+add\b/.test(cmd) || !/(^|[\s/;&|(])git\b/.test(cmd)) return null;
  const w = words(cmd);
  if (!w) return 'unreadable';
  const g = w.findIndex((x) => x === 'git' || x.endsWith('/git'));
  if (g < 0) return null;
  let base = cwd, i = g + 1;
  for (; i < w.length && w[i]!.startsWith('-'); i++) {
    if (w[i] === '-C') base = resolve(base, w[i + 1] ?? '');
    if (GIT_VALUE.has(w[i]!)) i++;
  }
  if (w[i] !== 'worktree' || w[i + 1] !== 'add') return null;
  for (i += 2; i < w.length; i++) {
    const x = w[i]!;
    if (x === '--') { i++; break; }
    if (!x.startsWith('-')) break;
    if (ADD_VALUE.has(x)) i++;
  }
  const path = w[i];
  if (!path) return null;
  return isAbsolute(path) ? path : resolve(base, path.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
}

/**
 * A push run in the folder of one release line whose branch belongs to another: `ports/<line>/<repo>` holds the
 * checkout cut from <line>, and its branch is `<line>.<TICKET>`. Read from the command (its `cd` or `git -C`) and the
 * branch it names; null when the push is not from a ports/ folder or the two agree.
 */
export function lineMismatch(command: string, branch: string | null): { folderLine: string; branch: string } | null {
  const b = (branch ?? '').replace(/^[^:]*:/, '').replace(/^refs\/heads\//, '');
  const m = /(?:\bcd\s+|\s-C\s+)["']?[^\s"']*\/ports\/([^/\s"']+)\/[\w.-]+\/?["']?(?=\s|$|&|;)/.exec(command);
  if (!m || !b || !/\bgit\b[^|;&]*\bpush\b/.test(command)) return null;
  return b.startsWith(m[1] + '.') ? null : { folderLine: m[1]!, branch: b };
}

/** Whether the task folder's copy of the workspace script knows the layout commands. */
function hasLayoutCommands(taskDir: string): boolean {
  try { return /^cmd_review\(\)/m.test(readFileSync(join(taskDir, 'worktree'), 'utf8')); } catch { return false; }
}

/** Why a shell command of a task's session must not run (it checks code out outside the task folder), or null. */
export function checkoutPlaceReason(shell: string, cwd: string | undefined, taskDir: string | null): string | null {
  if (!taskDir || !/\bworktree\s+add\b/.test(shell)) return null;
  const home = real(taskDir);
  // A task folder cut before the workspace's script had a place for every kind of checkout (workspace repo #263) has
  // no `review`, `peek` or `--port`: its session is told the same places, made by hand.
  const inside = `Check code out only inside this task's folder (${taskDir}): a checkout elsewhere is not cleaned up with the task and work left in it is lost.`;
  const how = hasLayoutCommands(taskDir)
    ? `${inside} The workspace's script picks the place: ./worktree attach -b <base> -n <TICKET> <repo> (first release line), ./worktree attach --port -b <base> -n <TICKET> <repo> (one more line), ./worktree review <repo> <pr> (someone's pull request), ./worktree peek <repo> <ref> (any other read-only look).`
    : `${inside} Use these places: ports/<base>/<repo>/ for one more release line, review/<repo>-pr<N>/<repo>/ for someone's pull request, scratch/wt/<name>/ for any other read-only look (the first release line goes at <repo>/ with ./worktree attach).`;
  let parts: string[];
  try { parts = simpleCommands(shell.replace(/\\\r?\n/g, ' ')); } catch { parts = [shell]; }
  // A `cd <dir>` before it moves where a relative path lands.
  let at0 = cwd ?? taskDir;
  for (const part of parts.length ? parts : [shell]) {
    const cd = /^cd\s+(?:--\s+)?("([^"$`]*)"|'([^']*)'|([^\s$`"']+))\s*$/.exec(part.trim());
    if (cd) { at0 = resolve(at0, (cd[2] ?? cd[3] ?? cd[4]!).replace(/^~(?=\/|$)/, process.env.HOME ?? '~')); continue; }
    const p = worktreeAddPath(part, at0);
    if (p === null) continue;
    if (p === 'unreadable') return `LazyWhale rule: this \`git worktree add\` names its folder through a variable or a substitution, so LazyWhale cannot tell where it lands. ${how}`;
    const at = real(p);
    if (at !== home && !at.startsWith(home + '/')) return `LazyWhale rule: this would check code out at ${p}, outside the task's folder. ${how}`;
  }
  return null;
}
