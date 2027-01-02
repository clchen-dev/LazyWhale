import { execFile, spawn } from 'node:child_process';
import { ghRun } from './core/ghLimit.ts';
import { appendFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { config } from './config.ts';
import { withLlmSlot, type LlmPriority } from './core/llmSlots.ts';
import { observeRefusal } from './core/observe.ts';
import { callerOf, llmHeld, recordCall } from './core/llmLog.ts';
import { LOGIN_VARS, noteRunUsage, primaryId, profileVars } from './core/accountUsage.ts';

export interface RunResult { code: number; stdout: string; stderr: string }

/** PATH for child processes: Node 24, Homebrew and ~/bin first, so gh, tmux, claude and the stack CLI resolve under launchd too. */
export const childPath = [
  dirname(process.execPath), '/opt/homebrew/bin', '/opt/homebrew/sbin',
  `${homedir()}/bin`, `${homedir()}/.local/bin`, '/usr/local/bin',
  `${homedir()}/.local/share/lazywhale-tools/bin`, // setup.sh's own Node, tmux and git, where there is no Homebrew
  '/usr/bin', '/bin', '/usr/sbin', '/sbin',
].join(':');

/**
 * git with core.fsmonitor off, for LazyWhale and its task sessions only (the repo config is left alone). workspace repo turns
 * it on, and in a fresh worktree git sometimes waits forever for the new fsmonitor daemon's answer (11-09: checkouts
 * and `git status` hung for hours, tasks failed to start).
 */
export const GIT_ENV = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' };

/**
 * The variables a Claude Code session sets for the shells it runs: that it is Claude Code, its session id, pid,
 * messaging socket and effort. LazyWhale started from such a shell (by hand, or `scripts/redeploy.sh` in a task session)
 * inherits them, and they describe that shell, not LazyWhale. Passed on, they made every reader's `claude -p` act as that
 * session's child (on 2026-11-22 each Slack look stalled until its 300 s deadline) and reached every task window
 * through the tmux server. No child process gets them; a user's own settings (CLAUDE_CONFIG_DIR, …) stay.
 */
const SESSION_VAR = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AUTOCOMPACT_PCT_OVERRIDE|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SSE_PORT|EXPERIMENTAL_AGENT_TEAMS|SESSION_\w+|CHILD_\w+|MESSAGING_\w+))$/;
export const isSessionVar = (name: string) => SESSION_VAR.test(name);

/** LazyWhale itself runs with NODE_ENV=production; passed on, `npm ci` in a task would leave out what its builds and tests need. */
export const notPassedOn = (name: string) => name === 'NODE_ENV' || isSessionVar(name);

export const childEnv = (extra: Record<string, string> = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !notPassedOn(k))), PATH: childPath, ...GIT_ENV, ...extra,
});

/** Deletes a folder or file without holding up the server: a worktree with its builds is gigabytes. Not there: fine. */
export const remove = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 2 });

export interface RunOpts { cwd?: string; timeoutMs?: number; input?: string; env?: Record<string, string>; signal?: AbortSignal; llm?: LlmPriority; /** A model call: who makes it, for the record of calls (core/llmLog.ts); the calling module when left out. */ who?: string; /** A model call: called when it gets its slot and starts. */ onStart?: () => void; /** Claude Code: the account it runs as; the primary when left out. */ account?: string }

/** A one-shot model call (`claude -p …`): it goes through the model slots (core/llmSlots.ts). */
const isModelCall = (cmd: string, args: string[]) => cmd === config.claude && args.includes('-p');

/**
 * Runs a program without a shell. Never throws: a failure comes back as a non-zero code. `signal` kills it early.
 * A `claude -p` call waits for a model slot unless `llm: 'user'` (someone is waiting on the answer).
 */
export function run(cmd: string, args: string[], opts: RunOpts = {}): Promise<RunResult> {
  // Watch-only mode: only programs that read (core/observe.ts); anything else answers 126 without running.
  const refused = observeRefusal(cmd, args);
  if (refused) return Promise.resolve({ code: 126, stdout: '', stderr: `watch-only: ${refused}` });
  // LazyWhale's own GitHub calls keep under GitHub's limits: searches are spaced, and all of them stop for a while once
  // GitHub refuses one for its rate (core/ghLimit.ts).
  if (cmd === 'gh') return ghRun(args, () => spawnRun(cmd, args, opts));
  if (!isModelCall(cmd, args)) return spawnRun(cmd, args, opts);
  const who = opts.who ?? callerOf(new Error().stack);
  // The login ran out or the usage limit is reached (core/llmLog.ts): a background call would only fail the same way. That is said of the primary account.
  const stop = (opts.llm ?? 'background') === 'background' && (opts.account ?? primaryId()) === primaryId() ? llmHeld() : null;
  if (stop) return Promise.resolve({ code: 75, stdout: '', stderr: stop.text });
  return withLlmSlot(opts.llm ?? 'background', async () => {
    opts.onStart?.();
    const t0 = Date.now();
    const r = await spawnRun(cmd, args, opts);
    noteRunUsage(r.stdout, r.claudeDir);
    // A call stopped on purpose (the watch hub's deadline) is not the model's failure and is not recorded as one.
    const problem = opts.signal?.aborted ? null : recordCall({ who, args, ms: Date.now() - t0, code: r.code, stdout: r.stdout, stderr: r.stderr, dir: r.claudeDir });
    return problem ? { ...r, code: r.code || 1, stderr: problem.text } : r;
  }, opts.signal).catch((e: Error) => ({ code: 1, stdout: '', stderr: e.message }));
}

function spawnRun(cmd: string, args: string[], opts: RunOpts): Promise<RunResult & { claudeDir?: string }> {
  // Claude Code runs as the primary account (core/accounts.ts), read when it starts: the call may have waited in line.
  const primary = cmd === config.claude ? profileVars(opts.account ?? primaryId()) : null;
  const env: NodeJS.ProcessEnv = childEnv({ ...primary, ...opts.env });
  if (primary) for (const k of LOGIN_VARS) delete env[k];
  return new Promise((resolve) => {
    const child = execFile(cmd, args, {
      cwd: opts.cwd, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 32 * 1024 * 1024,
      env, signal: opts.signal,
    }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err && !stderr ? err.message : ''), claudeDir: env.CLAUDE_CONFIG_DIR });
    });
    // A child that exits before reading its input (a bad flag, a failed login, a timeout) closes the pipe, and the
    // write fails with EPIPE. With no listener that error would end this whole process; the exit code already says it.
    child.stdin?.on('error', () => undefined);
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

/**
 * Like run(), but the child gets its own process group, so whatever it leaves running in the background
 * (the stack CLI's nohup'd databases and brokers) survives a restart of this server or a crashed terminal.
 */
export function runDetached(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number; logFile?: string } = {}): Promise<RunResult> {
  if (config.observe) return Promise.resolve({ code: 126, stdout: '', stderr: 'watch-only: nothing is started in the background' });
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: childEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; if (opts.logFile) appendFileSync(opts.logFile, d); });
    child.stderr.on('data', (d) => { stderr += d; if (opts.logFile) appendFileSync(opts.logFile, d); });
    // On timeout stop only the CLI itself, never its group: that would take the databases it started down too.
    const t = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } }, opts.timeoutMs ?? 900_000);
    // 'exit', not 'close': daemons the CLI leaves behind (e.g. ClickHouse's helper shell) inherit our pipes and
    // would keep them open forever. Once the CLI itself exits, stop listening.
    child.on('exit', (code) => { clearTimeout(t); setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); resolve({ code: code ?? 1, stdout, stderr }); }, 500); });
    child.on('error', (e) => { clearTimeout(t); resolve({ code: 1, stdout, stderr: String(e) }); });
    child.unref();
  });
}
