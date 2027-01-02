import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { childEnv } from '../sh.ts';
import { commandAt, options, programOf, runnerAt, simpleCommands, SUBSTITUTION, tokens } from './shellParts.ts';

/*
 * The git commands of a shell command, each with the folder it runs in, for the checks that read what a commit or a
 * push holds (secrets.ts). Found with the gate's own parser, so `command git commit`, `/usr/bin/git commit`,
 * `if …; then git commit; fi` and an alias are the same commit.
 */

/** One simple command with what the line itself says filled in: the folder a `cd` moved to, a variable set before it. */
export interface Placed { part: string; words: string[]; /** Where its program is in `words`. */ at: number; prog: string; dir: string }

/** More values than this in a loop, and its variable stays unread. */
const LOOP_MAX = 50;
const ASSIGN = /^([A-Za-z_]\w*)=([\s\S]*)$/;
/** The words with the known variables filled in, once for each value a loop gives them. */
function filled(words: string[], vars: Map<string, string[]>): string[][] {
  const names = [...new Set(words.flatMap((w) => [...w.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1]!)))].filter((n) => vars.has(n));
  let out = [words];
  for (const n of names) {
    const re = new RegExp(`\\$(?:\\{${n}\\}|${n}(?!\\w))`, 'g');
    const next = out.flatMap((ws) => vars.get(n)!.map((v) => ws.map((w) => w.replace(re, () => v))));
    if (next.length > LOOP_MAX) break;
    out = next;
  }
  return out;
}
const isHidden = (w: string) => w.includes('$') || w.includes('`') || w.includes(SUBSTITUTION);
export const hiddenWord = isHidden;
/** A path as the command's folder makes it absolute. */
export const pathIn = (dir: string, p: string) => resolve(dir, p.replace(/^~(?=\/|$)/, homedir()));

export function placed(cmd: string, cwd: string): Placed[] {
  const vars = new Map<string, string[]>([['HOME', [homedir()]]]);
  const out: Placed[] = [];
  let dir = cwd;
  for (const part of simpleCommands(cmd)) {
    const raw = tokens(part);
    const loop = raw[0] === 'for' && raw[2] === 'in' ? raw.slice(3) : null;
    if (loop) { if (loop.length && loop.length <= LOOP_MAX && !loop.some((w) => isHidden(w) || /[*?[{]/.test(w))) vars.set(raw[1]!, loop); else vars.delete(raw[1]!); continue; }
    for (const words of filled(raw, vars)) {
      const first = commandAt(words);
      // `A=b` alone, or `export A=b`: the lines after it may use it.
      if (first < 0 || /^(?:export|local|declare|readonly)$/.test(words[first]!)) {
        for (const w of words) { const m = ASSIGN.exec(w); if (m) { if (isHidden(m[2]!)) vars.delete(m[1]!); else vars.set(m[1]!, [m[2]!]); } }
        continue;
      }
      const at = runnerAt(words, first), prog = programOf(words[at]!);
      if (prog === 'cd' || prog === 'pushd') { const to = words.slice(at + 1).find((w) => !w.startsWith('-')); if (to) dir = pathIn(dir, to); continue; }
      out.push({ part, words, at, prog, dir });
    }
  }
  return out;
}

export interface GitCall {
  sub: string;
  args: string[];
  dir: string;
  /** The options that say which repository it is (`--git-dir`, `--work-tree`): a read of it needs them too. */
  repo: string[];
}

const VALUE = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path', '--super-prefix', '--attr-source', '--list-cmds']);
/** Names git has itself: no alias can stand for them. */
const OWN = new Set(['add', 'am', 'apply', 'bisect', 'blame', 'branch', 'cat-file', 'checkout', 'cherry-pick', 'clean', 'clone', 'commit', 'config', 'describe', 'diff', 'fetch', 'for-each-ref',
  'grep', 'hash-object', 'init', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'merge', 'merge-base', 'mv', 'pull', 'push', 'rebase', 'reflog', 'remote', 'reset', 'restore', 'rev-list', 'rev-parse',
  'revert', 'rm', 'send-pack', 'show', 'show-ref', 'stage', 'stash', 'status', 'submodule', 'switch', 'symbolic-ref', 'tag', 'update-ref', 'version', 'worktree']);

const aliasOf = (dir: string, name: string) => new Promise<string | null>((done) => {
  execFile('git', ['config', '--get', `alias.${name}`], { cwd: dir, encoding: 'utf8', timeout: 2000, env: childEnv() }, (err, out) => done(err ? null : out.trim() || null));
});
const shellWord = (w: string) => `'${w.replace(/'/g, `'\\''`)}'`;

export async function gitCalls(cmd: string, cwd: string, depth = 0): Promise<GitCall[]> {
  if (!/git/.test(cmd) && !/\\|['"]/.test(cmd)) return [];
  const out: GitCall[] = [];
  for (const { words, at, prog, dir: from } of placed(cmd, cwd)) {
    if (prog !== 'git') continue;
    let dir = from;
    const repo: string[] = [], inline = new Map<string, string>();
    for (const w of words.slice(0, at)) { const m = /^GIT_(DIR|WORK_TREE)=(.+)$/.exec(w); if (m) repo.push(`--${m[1]!.toLowerCase().replace('_', '-')}=${pathIn(from, m[2]!)}`); }
    let i = at + 1;
    for (; i < words.length && words[i]!.startsWith('-'); i++) {
      const w = words[i]!;
      if (w === '-C') { dir = pathIn(dir, words[++i] ?? ''); continue; }
      const eq = w.startsWith('--') ? w.indexOf('=') : -1;
      const name = eq < 0 ? w : w.slice(0, eq);
      if (!VALUE.has(name)) continue;
      const value = eq < 0 ? words[++i] ?? '' : w.slice(eq + 1);
      if (name === '--git-dir' || name === '--work-tree') repo.push(`${name}=${pathIn(dir, value)}`);
      const alias = name === '-c' ? /^alias\.([^=]+)=([\s\S]*)$/i.exec(value) : null;
      if (alias) inline.set(alias[1]!, alias[2]!);
    }
    let sub = words[i] ?? '', args = words.slice(i + 1);
    for (let hops = 0; hops < 4 && sub && !OWN.has(sub) && !isHidden(sub); hops++) {
      const means = inline.get(sub) ?? (isHidden(dir) ? null : await aliasOf(dir, sub));
      if (!means) break;
      if (means.startsWith('!')) {
        if (depth < 3) out.push(...await gitCalls(`${means.slice(1)} ${args.map(shellWord).join(' ')}`, dir, depth + 1));
        sub = '';
        break;
      }
      const t = tokens(means);
      sub = t[0] ?? '';
      args = [...t.slice(1), ...args];
    }
    if (sub) out.push({ sub, args, dir, repo });
  }
  return out;
}

/** What the working tree adds to a commit beside what is staged already. */
export interface Stage { /** Every change of the files git knows. */ tracked: boolean; /** New files too, in the whole repository. */ all: boolean; /** Only under these paths, new files included. */ paths: string[]; /** Ignored files as well. */ force: boolean }
export const STAGED: Stage = { tracked: false, all: false, paths: [], force: false };

const under = (dir: string, words: string[]): { paths: string[]; all: boolean } => {
  // What only the shell knows, a brace list and git's own `:(…)` forms are not read: everything then.
  if (words.some((w) => isHidden(w) || /^:|[{}]/.test(w))) return { paths: [], all: true };
  return { paths: words.map((w) => pathIn(dir, w)), all: false };
};
const ADD_VALUES = new Set(['chmod', 'pathspec-from-file']);
/** What a `git add` stages. */
export function addStage(c: GitCall): Stage {
  const o = options(c.args, { A: 'all', u: 'update', f: 'force' }, ADD_VALUES).filter(([n, v]) => n || !/^\d*[<>]/.test(v));
  const has = (n: string) => o.some(([x]) => x === n);
  const { paths, all } = under(c.dir, o.filter(([n]) => n === '').map(([, v]) => v));
  const whole = all || has('pathspec-from-file') || (!paths.length && has('all'));
  return { tracked: !paths.length && has('update'), all: whole, paths: whole ? [] : paths, force: has('force') };
}
const COMMIT_SHORT = { a: 'all', m: 'message', F: 'file', C: 'reuse-message', c: 'reedit-message', t: 'template', S: 'gpg-sign', u: 'untracked-files', o: 'only', i: 'include' };
const COMMIT_VALUES = new Set(['message', 'file', 'reuse-message', 'reedit-message', 'template', 'author', 'date', 'fixup', 'squash', 'cleanup', 'trailer', 'pathspec-from-file']);
/** What a `git commit` takes from the working tree by its own options and paths, and the file its message is in. */
export function commitStage(c: GitCall): { stage: Stage; message: string | null } {
  // -S and -u take their value only when it is glued to them.
  const args = c.args.map((a) => (/^-[Su]./.test(a) ? '--quiet' : a));
  const o = options(args, COMMIT_SHORT, COMMIT_VALUES).filter(([n, v]) => n || !/^\d*[<>]/.test(v));
  const { paths, all } = under(c.dir, o.filter(([n]) => n === '').map(([, v]) => v));
  const file = o.filter(([n]) => n === 'file').at(-1)?.[1];
  return { stage: { tracked: o.some(([n]) => n === 'all' || n === 'pathspec-from-file') || all, all: false, paths: all ? [] : paths, force: false }, message: file && file !== '-' && !isHidden(file) ? pathIn(c.dir, file) : null };
}
export const joined = (a: Stage, b: Stage): Stage => ({ tracked: a.tracked || b.tracked, all: a.all || b.all, paths: [...a.paths, ...b.paths], force: a.force || b.force });
