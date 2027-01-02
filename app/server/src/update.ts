import { sayLeaving } from './core/leaving.ts';
import { tr } from './i18n.ts';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ReleaseNote, UpdateInfo, UpdateNotes } from '@ws/shared';
import { parseNote } from '../../../scripts/commit-msg.mjs';
import { config } from './config.ts';
import { kv } from './db.ts';
import { changed } from './bus.ts';
import { childEnv, run } from './sh.ts';

/*
 * Self-update. Every hour (and on 检查更新) LazyWhale fetches its own repo and counts the commits on origin/<branch> it
 * doesn't have; the left column then links to Settings → Updates. <branch> is the one the checkout is on (unless the
 * config pins one), so a checkout on a branch of your own never offers main's commits, which could not fast-forward
 * anyway. 现在更新 pulls them (fast-forward only), installs packages if the lock file changed, rebuilds the page and
 * restarts the server through scripts/update.sh, which goes back to the old commit if the new one doesn't answer.
 * Task sessions live in tmux and keep running through the restart.
 *
 * A checkout on a branch of its own is also told what origin/<main> has that the branch has not merged yet,
 * and can merge it in (`applyUpdate('main')`): a real merge, local only, then the same build and restart. A merge
 * with conflicts is undone and the conflicting files are named: that one is the user's to do by hand.
 */

/** Inside the Mac app (scripts/mac-app.sh writes this file) there is no checkout: the app updates itself. */
const appVersion = () => join(config.root, 'app/VERSION');
const inApp = () => existsSync(appVersion()) && !existsSync(join(config.root, '.git'));

const LAST = 'update.last';
/** The last update that went through ({ from, to, at }): kept, so the Update page can mark what came with it. */
const PREV = 'update.prev';
/** Not a Git checkout: a copy of the program (scripts/stable.sh, the Mac app's engine), which whoever made it updates. */
const isCopy = () => !existsSync(join(config.root, '.git'));
const git = (args: string[], timeoutMs = 60_000) => run('git', ['-C', config.root, ...args], { timeoutMs, env: { GIT_TERMINAL_PROMPT: '0' } });
const head = async () => (await git(['rev-parse', 'HEAD'])).stdout.trim();
/** The branch the checkout is on; '' on a detached HEAD. */
const current = async () => { const b = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim(); return b === 'HEAD' ? '' : b; };
/** The branch to follow: the config's pin, else the one the checkout is on. */
const followed = async () => config.update.branch || (await current());
const MAIN = config.update.main;
/** On a branch other than main: how many commits origin/<main> has that HEAD has not merged. Fetches main. */
async function mainBehind(branch: string): Promise<number> {
  if (!branch || branch === MAIN) return 0;
  const f = await git(['fetch', '--quiet', 'origin', MAIN], 120_000);
  if (f.code !== 0) return info.mainBehind;
  return Number((await git(['rev-list', '--count', '--no-merges', `HEAD..origin/${MAIN}`])).stdout.trim()) || 0;
}

let running = '';
/** The commit this server runs, for scripts/update.sh: that an older one still answers is no finished update. */
export const runningCommit = () => running;

let info: UpdateInfo = { version: '', branch: config.update.branch, tracked: true, behind: 0, ahead: 0, main: MAIN, mainBehind: 0, commits: [], checkedAt: null, state: 'idle', error: null, last: null };
export const getUpdate = (): UpdateInfo => info;
const set = (p: Partial<UpdateInfo>) => { info = { ...info, ...p }; changed('status'); };

/** At start: which commit is running, and how the last update ended (it restarted the server, so it is read here). */
export async function initUpdate() {
  if (inApp()) { set({ version: readFileSync(appVersion(), 'utf8').trim(), inApp: true }); return; }
  if (!config.update.enabled) return;
  if (isCopy()) {
    // What it is called: the day its page was built.
    const page = join(config.root, 'app/web/dist/index.html');
    set({ copy: true, version: existsSync(page) ? statSync(page).mtime.toLocaleString('sv-SE').slice(0, 16) : '' });
    return;
  }
  const now = running = await head();
  const last = kv.get<{ from: string; to: string } | null>(LAST);
  kv.set(LAST, null);
  if (last && now === last.to) kv.set(PREV, { ...last, at: new Date().toISOString() });
  // The commit-msg hook (scripts/hooks) keeps commit messages in the release-note format. Set once per clone, and
  // only when the clone has no hooks path of its own.
  if (!(await git(['config', '--get', 'core.hooksPath'])).stdout.trim()) await git(['config', 'core.hooksPath', 'scripts/hooks']);
  set({
    version: now.slice(0, 7), branch: await followed(),
    last: !last ? null : now === last.to ? tr('update.updatedTo', { to: last.to.slice(0, 7) }) : tr('update.itDidNotCome', { now: now.slice(0, 7), to: last.to.slice(0, 7), dataDir: join(config.dataDir, 'dev.log').replace(config.home, '~') }),
    lastOk: !!last && now === last.to,
  });
}

export async function checkUpdate(): Promise<UpdateInfo> {
  if (isCopy() || !config.update.enabled || info.state === 'updating') return info;
  const branch = await followed();
  const at = new Date().toISOString();
  // A detached HEAD follows nothing: the version is all there is to show.
  if (!branch) { set({ branch: '', tracked: false, behind: 0, ahead: 0, mainBehind: 0, commits: [], checkedAt: at, error: null }); return info; }
  // A branch of your own: what master has that it has not merged, whether or not origin has the branch.
  set({ mainBehind: await mainBehind(branch) });
  const f = await git(['fetch', '--quiet', 'origin', branch], 120_000);
  // A branch only on this Mac: nothing to update from, and that is not an error.
  if (f.code !== 0 && /couldn't find remote ref|could not find remote ref/i.test(f.stderr)) { set({ branch, tracked: false, behind: 0, ahead: 0, commits: [], checkedAt: at, error: null }); return info; }
  if (f.code !== 0) { set({ branch, checkedAt: at, error: tr('update.checkingForUpdatesFailed', { stderr: f.stderr.trim().split('\n').pop()?.slice(0, 160), hasStderr: (f.stderr.trim().split('\n').pop()?.slice(0, 160)) != null }) }); return info; }
  const log = await git(['log', '--format=%h%x09%s', `HEAD..origin/${branch}`]);
  const commits = log.stdout.split('\n').filter(Boolean).map((l) => { const [sha, ...rest] = l.split('\t'); return { sha, subject: rest.join('\t') }; });
  const ahead = Number((await git(['rev-list', '--count', `origin/${branch}..HEAD`])).stdout.trim()) || 0;
  set({ branch, tracked: true, behind: commits.length, ahead, commits: commits.slice(0, 20), checkedAt: at, error: null });
  return info;
}

/** Commits of a range as release notes, newest first. */
async function notesOf(range: string[], max: number): Promise<(ReleaseNote & { full: string })[]> {
  const r = await git(['log', `-n${max}`, '--no-merges', '--format=%H%x1f%an%x1f%aI%x1f%B%x1e', ...range]);
  if (r.code !== 0) return [];
  return r.stdout.split('\x1e').map((rec) => rec.trim()).filter(Boolean).map((rec) => {
    const [sha = '', author = '', at = '', ...msg] = rec.split('\x1f');
    const n = parseNote(msg.join('\x1f'));
    return { full: sha, sha: sha.slice(0, 7), subject: n.subject, author, at, new: n.new, changed: n.changed, fixed: n.fixed, after: n.after, internal: n.internal, plain: n.plain };
  });
}

/** For the Update page: the notes of what is waiting on origin, and of what is installed. No fetch: checkUpdate does that. */
export async function updateNotes(): Promise<UpdateNotes> {
  if (isCopy()) return { pending: [], pendingMain: [], installed: [], lastUpdate: null };
  const prev = kv.get<{ from: string; to: string; at: string } | null>(PREV) ?? null;
  // What waits on the followed branch; nothing on a detached HEAD (and a branch origin lacks gives no commits).
  const branch = await followed();
  const [pending, pendingMain, installed, fresh] = await Promise.all([
    branch ? notesOf([`HEAD..origin/${branch}`], 60) : Promise.resolve([]),
    branch && branch !== MAIN ? notesOf([`HEAD..origin/${MAIN}`], 60) : Promise.resolve([]),
    notesOf(['HEAD'], 30),
    prev ? git(['rev-list', `${prev.from}..${prev.to}`]).then((r) => new Set(r.stdout.split('\n').filter(Boolean))) : Promise.resolve(new Set<string>()),
  ]);
  const bare = ({ full: _f, ...n }: ReleaseNote & { full: string }): ReleaseNote => n;
  return { pending: pending.map(bare), pendingMain: pendingMain.map(bare), installed: installed.map((n) => ({ ...bare(n), fresh: fresh.has(n.full) })), lastUpdate: prev ? { from: prev.from.slice(0, 7), to: prev.to.slice(0, 7), at: prev.at } : null };
}

/**
 * Pull, install if needed, build, then restart. Stops with a reason, and nothing changed, when it can't do it cleanly.
 * `from` 'branch': fast-forward to origin/<the followed branch>. 'main': on a branch of your own, merge origin/<main>
 * into it (never pushed); a conflict undoes the merge.
 */
export async function applyUpdate(from: 'branch' | 'main' = 'branch'): Promise<{ ok: boolean; error?: string }> {
  if (inApp()) return { ok: false, error: tr('update.useTheAppsMenu') };
  if (info.state === 'updating') return { ok: false, error: tr('update.alreadyUpdating') };
  set({ state: 'updating', error: null, last: null, lastOk: false });
  const fail = (error: string) => { set({ state: 'idle', error }); return { ok: false, error }; };
  const branch = await current();
  const want = await followed();
  const merge = from === 'main';
  if (merge && !branch) return fail(tr('update.theCheckoutIsOn'));
  if (merge && branch === MAIN) return fail(tr('update.alreadyOnUseThe', { main: MAIN }));
  if (!merge && (!branch || branch !== want)) return fail(tr('update.onOtherNotNot', { branch, hasBranch: !!branch, want }));
  const dirty = (await git(['status', '--porcelain', '--untracked-files=no'])).stdout.trim();
  if (dirty) return fail(tr('update.theRepoHasUncommitted', { dirty: dirty.split('\n').slice(0, 3).map((l) => l.slice(3)).join(tr('common.and')) }));
  const old = await head();
  const f = await git(['fetch', '--quiet', 'origin', merge ? MAIN : branch], 120_000);
  if (f.code !== 0) return fail(tr('update.fetchingTheCodeFailed', { stderr: f.stderr.trim().slice(0, 160) }));
  const m = await git(merge ? ['merge', '--no-edit', `origin/${MAIN}`] : ['merge', '--ff-only', `origin/${branch}`], 120_000);
  if (m.code !== 0 && merge) {
    const files = (await git(['diff', '--name-only', '--diff-filter=U'])).stdout.split('\n').filter(Boolean);
    await git(['merge', '--abort']);
    if ((await head()) !== old) await git(['reset', '--hard', old]);
    const where = config.root.replace(config.home, '~');
    return fail(files.length
      ? tr('update.mergingIntoHitConflicts', { main: MAIN, branch, files: files.slice(0, 6).join(tr('common.and')), n: (files.length > 6) ? files.length - 6 : '', n2: files.length > 6, where, n3: (files.length > 6) ? files.length : '' })
      : tr('update.mergingIntoFailedNothing', { main: MAIN, branch, stderr: (m.stderr || m.stdout).trim().split('\n').pop()?.slice(0, 160) }));
  }
  if (m.code !== 0) return fail(tr('update.localAndRemoteHave', { stderr: (m.stderr || m.stdout).trim().split('\n').pop()?.slice(0, 160) }));
  const now = await head();
  if (now === old) { set(merge ? { state: 'idle', mainBehind: 0 } : { state: 'idle', behind: 0, commits: [] }); return { ok: false, error: tr('update.alreadyUpToDate') }; }
  // With the packages too: the old code on the new ones may not start.
  // Without the packages' own install scripts, as in a first install: they bring their programs ready made.
  const packages = async () => {
    const o = { cwd: join(config.root, 'app'), timeoutMs: 15 * 60_000 }, i = await run('npm', ['install', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'], o);
    return i.code === 0 ? run('npm', ['run', '-s', 'postinstall'], o) : i;
  };
  let installed = false;
  const back = async (why: string) => {
    await git(['reset', '--hard', old]);
    if (installed) { const i = await packages(); if (i.code !== 0) why += ` ${tr('update.theOldPackagesDid', { stderr: (i.stderr || i.stdout).trim().split('\n').pop()?.slice(0, 160) ?? '' })}`; }
    return fail(tr('update.rolledBackTo', { why, old: old.slice(0, 7) }));
  };
  // New packages only when the lock file moved.
  if ((await git(['diff', '--quiet', old, now, '--', 'app/package-lock.json'])).code !== 0) {
    // --include=dev: the server runs with NODE_ENV=production, under which npm leaves out (and removes) the dev
    // packages; tsx (how the server starts), typescript and vite (the build) are dev packages.
    installed = true;
    const i = await packages();
    if (i.code !== 0) return back(tr('update.installingDependenciesFailed', { stderr: i.stderr.trim().split('\n').pop()?.slice(0, 160) }));
  }
  // Built beside the live page and swapped in (scripts/build-page.sh): a build that fails leaves the page as it was.
  const b = await run('/bin/zsh', [join(config.root, 'scripts', 'build-page.sh')], { cwd: config.root, timeoutMs: 10 * 60_000 });
  if (b.code !== 0) return back(tr('update.buildingThePageFailed', { stderr: (b.stderr || b.stdout).trim().split('\n').pop()?.slice(0, 160) }));
  kv.set(LAST, { from: old, to: now });
  // The restart outlives this process: its own session, output to the log.
  setTimeout(() => {
    sayLeaving('update');
    spawn('/bin/zsh', [join(config.root, 'scripts', 'update.sh'), old, String(process.pid), String(config.port), join(config.dataDir, 'dev.log')],
      { cwd: config.root, detached: true, stdio: 'ignore', env: childEnv() }).unref();
  }, 300);
  return { ok: true };
}
