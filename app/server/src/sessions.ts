import { tr } from './i18n.ts';
import { paced, pause } from './core/pace.ts';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, closeSync, statSync, unlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { QueueItem, SessionActivity, SessionMessage, SessionSummary, StepKind } from '@ws/shared';
import { serverNow, toolNow } from './core/oldNames.ts';
import { heavyLine } from './core/contracts.ts';
import { config, ME } from './config.ts';
import { db, kv, now, resolved } from './db.ts';
import { looking } from './core/viewers.ts';
import { broadcast, changed } from './bus.ts';
import { logger } from './core/log.ts';

const log = logger('sessions');

/** A side step started without waiting (a lazily loaded module): its failure is logged, never an unhandled rejection. */
const quiet = (e: unknown) => log.warn('a side step failed:', e);
import { acceptStartupPrompts, askToQuit, ensureWindow, NotReady, hasTarget, sendKey, sendText, safeName, SPINNER, tmux, trustPrompt, waitReady } from './tmux.ts';
import { run, GIT_ENV } from './sh.ts';
import { fingerprint, holdUnseen, onPostToolUse, onPreToolUse, onToolFailure } from './gate.ts';
import { dropRelay, relayOf, relayReply } from './taskChat.ts';
import { recheckReply } from './recheck.ts';
import { addResult, doneSince, isResult, linksOf, resultOf, resultQueue, seenForSession, seenRepliesOfTask, seenResult } from './results.ts';
import { permissionLevel, getSettings, sessionMessages } from './settings.ts';
import { riskOf, type Risk } from './core/risky.ts';
import { forgetSession, handsOffAt, isHandsOn, memory, memoryFull, queueMessage, queuedFor, queuedSessions, setHandsOn as markHandsOn, dropQueued, takeQueued, upNext } from './core/slots.ts';
import type { SlotStatus } from '@ws/shared';
import { assertNotObserve } from './core/observe.ts';
import { transcriptOk } from './ledger.ts';
import { FULL, LOGIN_VARS, accountsState, MAC, load, prepareProfile, primaryId } from './core/accounts.ts';
import { CUT_OFF, MOVED, NEW_PRIMARY, accountOf, endGoOn, isResident, mustLeave, pausedWhy, routeFor, setAccountOf } from './core/accountRoute.ts';
import { CONNECTOR, namedAccount, notHere, pass, unwrap, useOwn } from './core/accountConnector.ts';
import { accountsDir, readings } from './core/accountUsage.ts';
import { ask as busAsk } from './core/bus.ts';
import { keepSession, readableTranscript, restoreTranscript } from './core/conversations.ts';
import { cutShort, executorNow, hasQuota, markCut, nameOf, ranOut, settle } from './core/inUse.ts';
import { withoutBrief } from './core/handover.ts';
import { modelChanged, onOldStandard, rememberModel, sessionModel } from './core/sessionModel.ts';
import { taskApi } from './core/modelApis.ts';
import { toolsStamp } from './core/addedTools.ts';
import { CLAUDE, addMessage, below, boxed, closeIt, doingNow, execWork, gateCalls, interruptIt, lastErrors, startState, messagesOf, openSession, sendTo, setDoing, titleOf, writeScript, TYPED, runsApis, standardModel } from './core/executors.ts';
import { closeTools } from './core/modelPort.ts';
import type { SessionEvent } from '@lazywhale/plugin-sdk';

/*
 * Task sessions are ordinary Claude Code CLI sessions (the user's own login) running in tmux (socket "lazywhale"), one
 * tmux session per task. LazyWhale starts them with --settings pointing at HTTP hooks back to this server:
 *   PreToolUse (every tool) → the action gate (gate.ts): outward writes are held for you, hard rules refused.
 *   PostToolUse (every tool) → the result of an approved call is kept on its action.
 *   UserPromptSubmit / Stop → working / idle; Notification → a "waiting for you" card.
 * The transcript JSONL is tailed for the chat view. Only sessions LazyWhale started carry these hooks.
 */

const sessDir = join(config.dataDir, 'sessions');
mkdirSync(sessDir, { recursive: true });
const secretFile = join(config.dataDir, 'hook-secret');
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(24).toString('hex'), { mode: 0o600 });
export const hookSecret = readFileSync(secretFile, 'utf8').trim();
/** Whether a request carries the hook secret, compared in constant time (hooks, MCP calls and plugin MCP routes use it). */
export const hookSecretOk = (v: unknown): boolean => {
  if (typeof v !== 'string') return false;
  const a = Buffer.from(v), b = Buffer.from(hookSecret);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const hooksFile = join(config.dataDir, 'claude-hooks.json');

/*
 * Claude Code compacts at its window minus 33k (20k kept for the reply, a 13k buffer), or at
 * CLAUDE_AUTOCOMPACT_PCT_OVERRIDE percent of the window minus 20k when that is lower. A workspace's own settings may
 * set that percentage (workspace repo sets 70, which turned a 200k window into a compaction at 127k, so a task that
 * restarts at ~120k compacted every few turns). The settings file passed with --settings outranks project settings,
 * so LazyWhale sets the percentage to 100 and the window to land the compaction at `tokens`.
 */
export function compactSettings(tokens: number): { autoCompactWindow?: number; env?: Record<string, string> } {
  if (!tokens) return {};
  return { autoCompactWindow: tokens + 33_000, env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '100' } };
}
const hook = (event: string, timeout: number) => [{ hooks: [{
  type: 'http', url: `http://127.0.0.1:${config.port}/api/hooks/${event}`,
  headers: { 'X-WS-Secret': hookSecret }, timeout,
}] }];
/*
 * The gate hook fails closed. An http hook that cannot reach LazyWhale (a restart, a crash) is a non-blocking error to
 * Claude Code, and the tool call goes ahead ungated: on 2026-11-09 a `gh pr review --approve` went out that way
 * during a restart. This command hook posts to the same endpoint and, when LazyWhale does not answer with 2xx, blocks the
 * call (exit 2) with a message telling the session to wait and retry.
 */
const gateScript = join(config.dataDir, 'gate-hook.sh');
/** The secret's header for the gate hook's curl, read from this file (-H @file) so it never shows in `ps`. */
const headerFile = join(config.dataDir, 'hook-header');
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
// Every task session gets the LazyWhale MCP tools.
export const mcpFile = join(config.dataDir, 'mcp.json');
/** How a session's terminal looks (app/looks/terminal, a Claude Code mod). Kept with the hook files, not read from the app's
 *  folder: its code runs inside the session, so a session must not be able to change it (gateHarden.ts controlFile). */
const lookDir = join(config.dataDir, 'look');
const LOOK = ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.tsx', 'hooks/tables.ts'];
const lookFiles = () => LOOK.map((f) => ({ file: join(lookDir, f), mode: 0o600, text: readFileSync(join(config.root, 'app/looks/terminal', f), 'utf8') }));
/** The flag that loads it, unless the config turns it off (ui.sessionLook: false). */
export const lookArg = () => (config.sessionLook ? ` --plugin-dir ${q(lookDir)}` : '');
/**
 * The files every session's hooks and MCP tools come from, with the content and mode LazyWhale gives them. A session runs
 * as you and could change them (a gate-hook.sh that exits 0 would ungate every session), so they are written at start,
 * checked every minute and before each session starts or resumes, and put back when they differ (ensureHookFiles).
 * curl gets 3 s to connect and 25 s in all, inside the hook's 30 s: a slow LazyWhale still answers, a stuck one fails closed.
 */
const hookFiles = (): { file: string; text: string; mode: number }[] => [
  ...lookFiles(),
  { file: headerFile, mode: 0o600, text: `X-WS-Secret: ${hookSecret}\n` },
  { file: gateScript, mode: 0o700, text: `#!/bin/sh
out=$(curl -sf --connect-timeout 3 --max-time 25 -X POST -H 'content-type: application/json' -H ${sq(`@${headerFile}`)} --data-binary @- http://127.0.0.1:${config.port}/api/hooks/PreToolUse)
if [ $? -ne 0 ]; then
  echo "LazyWhale, the approval gate, is not reachable right now, so this tool call was held. Wait a minute and try the same call again. Do not work around the gate." >&2
  exit 2
fi
printf '%s' "$out"
` },
  { file: hooksFile, mode: 0o600, text: JSON.stringify({ hooks: {
    // No matcher: every tool call of every LazyWhale session (and its sub-agents) passes the gate.
    PreToolUse: [{ hooks: [{ type: 'command', command: gateScript, timeout: 30 }] }],
    PostToolUse: hook('PostToolUse', 10),
    PostToolUseFailure: hook('PostToolUseFailure', 10),
    PermissionRequest: hook('PermissionRequest', 1800),
    Notification: hook('Notification', 10),
    Stop: hook('Stop', 10),
    UserPromptSubmit: hook('UserPromptSubmit', 10),
    SessionStart: hook('SessionStart', 10),
    SessionEnd: hook('SessionEnd', 10),
  },
    // Task sessions report the 5-hour usage for the status strip.
    statusLine: { type: 'command', command: join(config.root, 'scripts', 'statusline.sh') },
    // Where you chose sessions that work without asking, Claude Code's own one-time confirmation would only stall them.
    skipDangerousModePermissionPrompt: true,
    // Else a message between two sessions of different permission levels waits for a yes in the terminal, and is dropped after
    // five minutes. What it may bring about is the same either way: it approves nothing, and every outward write passes the gate.
    ...(sessionMessages() ? { crossSessionInbound: 'accept' } : {}),
    // Compact before a long task re-reads 300k+ tokens on every turn (config.limits.autoCompactTokens).
    ...compactSettings(config.limits.autoCompactTokens),
    // A WT__ sub-workspace keeps a copy of the workspace's CLAUDE.md (often an older one), and Claude Code loads both:
    // the parent's and the folder's, about 7k tokens twice on every turn of a task in a taken-over folder.
    ...(existsSync(join(config.workspace.repo, 'CLAUDE.md')) ? { claudeMdExcludes: [join(config.workspace.repo, 'WT__*', 'CLAUDE.md')] } : {}),
  }, null, 2) },
  { file: mcpFile, mode: 0o600, text: JSON.stringify({ mcpServers: { lazywhale: {
    type: 'stdio',
    command: process.execPath,
    args: [join(config.root, 'app/node_modules/tsx/dist/cli.mjs'), join(config.root, 'app/server/src/mcp-stdio.ts')],
    env: { LAZYWHALE_DATA: config.dataDir, LAZYWHALE_URL: `http://127.0.0.1:${config.port}` },
  } } }, null, 2) },
];

/** Puts back every hook file that is not LazyWhale's own (content, mode, or a link in its place); returns the ones put back. */
export function ensureHookFiles(): string[] {
  const fixed: string[] = [];
  for (const f of hookFiles()) {
    let ok = false;
    try { ok = lstatSync(f.file).isFile() && (statSync(f.file).mode & 0o777) === f.mode && readFileSync(f.file, 'utf8') === f.text; } catch { /* missing */ }
    if (ok) continue;
    // Removed first: a link a session put in its place is replaced, not written through.
    try { unlinkSync(f.file); } catch { /* not there */ }
    mkdirSync(dirname(f.file), { recursive: true });
    writeFileSync(f.file, f.text, { mode: f.mode });
    chmodSync(f.file, f.mode);
    fixed.push(f.file);
  }
  return fixed;
}
ensureHookFiles();

/**
 * A settings file the session would read that turns Claude Code's hooks off (`disableAllHooks`): the gate would not see
 * its calls, so it is not started. Returns the file, or null.
 */
export function hooksOffIn(cwd: string): string | null {
  for (const f of [join(cwd, '.claude', 'settings.json'), join(cwd, '.claude', 'settings.local.json'), join(homedir(), '.claude', 'settings.json')]) {
    try { if ((JSON.parse(readFileSync(f, 'utf8')) as { disableAllHooks?: unknown })?.disableAllHooks === true) return f; } catch { /* missing or not JSON */ }
  }
  return null;
}

interface Row {
  id: string; task: string | null; role: string; cwd: string; target: string | null;
  state: SessionSummary['state']; title: string; transcript: string | null; last_text: string;
  created_at: string; updated_at: string;
  /** What runs it: 'claude', or an executor of a plugin (core/executors.ts). */
  executor: string;
  /** The model API a sandboxed agent was started on. */
  api: string | null; tools: string | null;
  /** Another agent went on with the task: in that session, and from that one (tasks.ts handOver). */
  next: string | null; prev: string | null;
}
/** A session that is not Claude Code: its process, messages and gate go through core/executors.ts. */
const foreign = (r: { executor: string }) => r.executor !== CLAUDE;

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const toSummary = (r: Row): SessionSummary => ({
  id: r.id, task: r.task, role: r.role, state: r.state, title: r.title, cwd: r.cwd, target: r.target,
  lastText: r.last_text, updatedAt: r.updated_at, executor: r.executor, ...(r.state === 'stopped' && isAsleep(r.id) ? { asleep: true } : {}),
  ...(isHandsOn(r.id) ? { handsOn: true } : {}), ...(queuedFor(r.id).length ? { queued: queuedFor(r.id).length, ...keptFor(r) } : {}),
});
/** Your own words that wait to go to the agent chosen since, with what stands in the way. */
function keptFor(r: Row): Pick<SessionSummary, 'kept'> {
  const said = queuedFor(r.id).filter((m) => m.notify);
  if (!said.length || !movesOn(r)) return {};
  return { kept: { to: nameOf({ executor: executorNow(), api: runsApis(executorNow()) ? taskApi()?.id : null }), said: said.map((m) => ({ text: m.text, at: m.at })), ...(sendProblem(r.id) ? { problem: sendProblem(r.id)! } : {}) } };
}

// ---------- sleep: idle sessions give their memory back ----------
// A Claude process holds ~350 MB. A task session idle for a while is closed (its conversation kept) and marked
// asleep; anything that sends it work, or opening its terminal, resumes it first.

const ASLEEP = 'sessions.asleep';
export const isAsleep = (id: string) => (kv.get<string[]>(ASLEEP) ?? []).includes(id);
const setAsleep = (id: string, on: boolean) => {
  const all = new Set(kv.get<string[]>(ASLEEP) ?? []);
  if (on) all.add(id); else all.delete(id);
  kv.set(ASLEEP, [...all]);
};

/** The last sign of life: the row's update, or a write to its transcript or one of its sub-agents' transcripts. */
function lastActivity(r: Row): number {
  // In use: its terminal is open on a page the user is looking at, so it is active right now; its idle time starts when he leaves.
  if (isHandsOn(r.id)) return Date.now();
  return rawActivity(r);
}
/** The same without the hands-on rule: when the session itself last did anything. */
function rawActivity(r: Row): number {
  let t = Math.max(Date.parse(r.updated_at), handsOffAt(r.id));
  if (foreign(r)) return Math.max(t, Date.parse(messagesOf(r.id).at(-1)?.at ?? '') || 0);
  const transcript = r.transcript ?? transcriptFor(r.cwd, r.id);
  const files = [transcript];
  const agents = transcript.replace(/\.jsonl$/, '') + '/subagents';
  try { files.push(...readdirSync(agents).map((f) => join(agents, f))); } catch { /* no sub-agents */ }
  for (const f of files) { try { t = Math.max(t, statSync(f).mtimeMs); } catch { /* not written yet */ } }
  return t;
}

/** The ids a session's Claude may run under: its own, and the conversation it continues as after a /clear (adoptNewConversation). */
function convId(id: string): string {
  return /([0-9a-f-]{36})\.jsonl$/.exec(getRow(id)?.transcript ?? '')?.[1] ?? id;
}
function procPattern(id: string): string {
  const ids = [...new Set([id, convId(id)])];
  return `claude .*--(session-id|resume) (${ids.join('|')})`;
}

interface Proc { pid: string; ppid: string; cmd: string }
const WORK = /shell-snapshots\/|^caffeinate\b/;
/** Is a Claude shell (a Bash command, a background shell) or caffeinate anywhere below this process? */
export function workBelow(ps: Proc[], root: string): boolean {
  const kids = new Map<string, Proc[]>();
  for (const p of ps) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const seen = new Set<string>();
  const walk = (pid: string): boolean => (kids.get(pid) ?? []).some((k) => {
    if (seen.has(k.pid)) return false;
    seen.add(k.pid);
    return WORK.test(k.cmd) || walk(k.pid);
  });
  return walk(root);
}
/** Does one of these processes hold a place in the heavy line that has not had its turn yet (plugins/heavy)? */
export function holdsQueuedRun(pids: string[], line: { pid: number; startedAt: string | null }[]): boolean {
  const waiting = new Set(line.filter((t) => !t.startedAt).map((t) => String(t.pid)));
  return pids.some((p) => waiting.has(p));
}

/**
 * Still doing something between turns: a Bash command or background shell, or caffeinate. The Claude process is found
 * by its command line; where that finds nothing (Claude started another way: `node …/cli.js`), the processes below the
 * session's tmux pane are read instead (`limits.paneWorkCheck`), so that a pattern that does not match is not taken
 * for "nothing runs" and the session closed over a running command.
 */
async function hasBackgroundWork(id: string, target?: string | null): Promise<boolean> {
  if (getRow(id)?.executor !== CLAUDE) return execWork(await readProcesses(), id);
  const pids = (await run('pgrep', ['-f', procPattern(id)])).stdout.split('\n').filter(Boolean);
  for (const pid of pids) {
    const kids = (await run('pgrep', ['-P', pid])).stdout.split('\n').filter(Boolean);
    if (!kids.length) continue;
    const cmds = (await run('ps', ['-o', 'command=', '-p', kids.join(',')])).stdout;
    if (cmds.split("\n").some((c) => WORK.test(c))) return true;
  }
  if (pids.length || !target || !config.limits.paneWorkCheck) return false;
  const pane = (await tmux(['display-message', '-p', '-t', target, '#{pane_pid}'])).stdout.trim();
  if (!/^\d+$/.test(pane)) return false;
  return workBelow(await readProcesses(), pane);
}

/**
 * The sessions whose Claude shows no arguments: an npm install renames its process to plain `claude`, so the id is not
 * on its command line. It is found by its parent, the shell that runs the session's launch script (launch): once Claude
 * has quit, that shell is another one, without the script's name. The script of another executor (`.run.zsh`) ends with
 * its agent, so that one runs for as long as the script does.
 */
export function runningByScript(ps: Proc[]): Set<string> {
  const scripts = new Map<string, string>();
  for (const p of ps) { const m = /\/sessions\/([0-9a-f-]{36})\.zsh\b/.exec(p.cmd); if (m) scripts.set(p.pid, m[1]!); }
  const own = ps.map((p) => /\/sessions\/([0-9a-f-]{36})\.run\.zsh\b/.exec(p.cmd)?.[1]);
  return new Set([...ps.filter((p) => /^(\S*\/)?(claude|node)(\s|$)/.test(p.cmd)).map((p) => scripts.get(p.ppid)), ...own].filter((x): x is string => !!x));
}
const readProcesses = async (): Promise<Proc[]> => (await run('ps', ['-axo', 'pid=,ppid=,command='])).stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
  .filter((m): m is RegExpExecArray => !!m).map((m) => ({ pid: m[1]!, ppid: m[2]!, cmd: m[3]! }));
export async function claudeRunning(id: string): Promise<boolean> {
  return (await run('pgrep', ['-f', procPattern(id)])).stdout.trim().length > 0 || runningByScript(await readProcesses()).has(id);
}

/**
 * Puts task sessions idle for `idleMs` to sleep, except ones with something waiting on you and the sessions of resident
 * tasks. A resident task is a watcher: its schedule (a CronCreate job) lives inside the claude process and would stop
 * with it, silently (M-2's Jira watch, 2026-11-15). Only shell children counted as work, so a cron did not.
 */
export async function sleepIdleSessions(idleMs: number, keep: Set<string>) {
  const stopped = db.prepare("SELECT * FROM sessions WHERE target IS NOT NULL AND task IS NOT NULL AND state = 'stopped'").all() as Row[];
  for (const r of stopped) {
    if (isAsleep(r.id) || !(await hasTarget(r.target!)) || (await claudeRunning(r.id))) continue;
    setAsleep(r.id, true);
    changed('sessions');
  }
  let n = 0;
  for (const r of await sleepable(idleMs, config.limits.waitSleepMin * 60_000, keep)) if (await sleepQuiet(r)) n++;
  if (n) log.info(`put ${n} idle session${n === 1 ? '' : 's'} to sleep`);
  return n + (await trimToLimit(keep));
}

/** Sessions with a prompt of their own still open on your page (a permission request, a question on the screen). */
const liveAsks = () => new Set([
  ...[...pending.values()].filter((p) => p.item.kind !== 'answer' && !p.item.meta?.timedOut).map((p) => p.item.meta?.sessionId).filter(Boolean) as string[],
  ...[...screenWaits.entries()].filter(([, w]) => w.item).map(([id]) => id),
]);

/**
 * Sessions that can go to sleep, longest quiet first: idle for `idleMs`, or waiting on you (a permission request, a
 * prompt on its screen) for `waitMs`, with nothing running in the background and no spinner on screen. Never a
 * resident task's (its schedule lives in the process), one whose terminal the user has open on the page in front of
 * him, or one open in his own terminal. A session whose window is gone is recorded as asleep on the way, so it can be resumed.
 * `only`: look at these sessions instead, the LazyWhale chat and resident tasks included (they move to a new primary account).
 */
async function sleepable(idleMs: number, waitMs: number, keep: Set<string> = new Set(), only?: Set<string>): Promise<Row[]> {
  const rows = (db.prepare("SELECT * FROM sessions WHERE target IS NOT NULL AND state IN ('idle', 'waiting')").all() as Row[]).filter((r) => (only ? only.has(r.id) : r.task));
  const asking = liveAsks();
  const resident = new Set((db.prepare('SELECT id FROM tasks WHERE resident = 1').all() as { id: string }[]).map((t) => t.id));
  const quiet = rows.map((r) => ({ r, at: lastActivity(r) }))
    .filter(({ r, at }) => !keep.has(r.id) && !isHandsOn(r.id) && Date.now() - at >= (r.state === 'waiting' || asking.has(r.id) ? waitMs : idleMs))
    .sort((x, y) => x.at - y.at);
  const out: Row[] = [];
  for (const { r } of quiet) {
    if (!r.target) continue;
    if (!(await hasTarget(r.target))) {
      // The window is gone (reboot, claude crashed): nothing to put to sleep, just record that it is asleep so it can resume.
      if (!(await claudeRunning(r.id))) { setAsleep(r.id, true); update(r.id, { state: 'stopped' }); }
      continue;
    }
    if (!only && resident.has(r.task!)) continue;
    // Someone has the session open in their own terminal (`tmux -L lazywhale attach -t M-n`, the task's attach command):
    // putting it to sleep would close the window under them. The page's terminal tab is a grouped view session of its
    // own and does not count here: it keeps a session awake only while the page is looked at (core/slots.ts, in use).
    if (await attachedHere(r.target)) continue;
    if (await hasBackgroundWork(r.id, r.target)) continue;
    const screen = (await tmux(['capture-pane', '-p', '-t', r.target, '-S', '-12'])).stdout;
    if (screen.split('\n').some((l) => SPINNER.test(l))) continue;
    out.push(r);
  }
  return out;
}

/** Puts these sessions to sleep now (the user asked, tasks.ts sleepTask): no longer in use, the window closed. Returns how many windows were closed. */
export async function sleepSessions(ids: string[]): Promise<number> {
  let n = 0;
  for (const id of ids) {
    const r = getRow(id);
    if (!r || r.state === 'working') continue;
    if (isHandsOn(id)) markHandsOn(id, false);
    if (r.target && (await hasTarget(r.target))) { if (await sleepQuiet(getRow(id) ?? r)) n++; }
    else if (!isAsleep(id) && !spokenTo(id)) { setAsleep(id, true); update(id, { state: 'stopped' }); }
  }
  changed('sessions');
  return n;
}

/** Sessions being closed now: a message to one waits until it is closed, since what is typed in now would be lost with it. */
const closing = new Set<string>();
export const isClosing = (id: string) => closing.has(id);
/** Sessions a message is on its way into (waking one and typing it in takes a while), and how many. */
const sending = new Map<string, number>();
/** Being closed, woken or written to: nothing else closes it. */
const spokenTo = (id: string) => closing.has(id) || sending.has(id) || resuming.has(id);
/**
 * Puts a session to sleep that was quiet when the round looked (false: no longer). Closing one takes 15 s or more, so by
 * the time its turn comes it can have been written to, be at work, or be open in front of the user.
 */
async function sleepQuiet(r: Row): Promise<boolean> {
  const cur = getRow(r.id);
  if (!cur?.target || cur.target !== r.target || cur.updated_at !== r.updated_at || cur.state === 'working' || spokenTo(r.id) || isHandsOn(r.id)) return false;
  await sleepRow(cur);
  return true;
}
/**
 * Closes a session's Claude (its conversation kept) and marks it asleep: work, an answer or its terminal wakes it.
 * `midTurn`: it is working, so the turn is stopped first.
 */
async function sleepRow(r: Row, midTurn = false) {
  closing.add(r.id);
  try {
    if (midTurn && !foreign(r)) { await sendKey(r.target!, 'Escape'); await pause(1000); }
    // Asleep first, so a restart halfway through still leaves a session that wakes when needed.
    setAsleep(r.id, true);
    parkCards(r);
    if (foreign(r)) { await endProcess(r, midTurn); update(r.id, { state: 'stopped' }); return; }
    await sendKey(r.target!, 'Escape');
    const asked = await askToQuit(r.target!);
    for (let i = 0; asked && i < 15 && (await claudeRunning(r.id)); i++) await pause(1000);
    await tmux(['kill-window', '-t', r.target!]);
    update(r.id, { state: 'stopped' });
  } finally { closing.delete(r.id); }
}

/** Ends the process of a session that is not Claude's, with all it started: the plugin is told first, its conversation stays. */
async function endProcess(r: Row, midTurn = false) {
  const table = await readProcesses();
  const mine = below(table, table.filter((p) => p.cmd.includes(`/sessions/${r.id}.run.zsh`)).map((p) => p.pid)).map((p) => p.pid);
  if (midTurn) await interruptIt(r).catch(quiet);
  await closeIt(r);
  if (r.target) await tmux(['kill-window', '-t', r.target]);
  setDoing(r.id, null);
  await endLeft(mine, table);
}

/** Ends these processes of `table`, when they are still there. */
async function endLeft(mine: string[], table: Proc[]) {
  if (!mine.length) return;
  // Only the ones that are still what they were: a number can be another process's by now.
  const left = async () => { const t = await readProcesses(); return t.filter((p) => mine.includes(p.pid) && table.some((x) => x.pid === p.pid && x.cmd === p.cmd)).map((p) => p.pid); };
  const still = await left();
  if (!still.length) return;
  await run('kill', ['-TERM', ...still]);
  for (let i = 0; i < 10; i++) { if (!(await left()).length) return; await pause(200); }
  const stuck = await left();
  if (stuck.length) await run('kill', ['-KILL', ...stuck]);
}

/** Ends the processes of a task's sessions that are not Claude's (the task is being cleaned up). */
export async function endForeign(task: string) {
  for (const r of (db.prepare('SELECT * FROM sessions WHERE task = ? AND target IS NOT NULL').all(task) as Row[]).filter(foreign)) {
    closing.add(r.id);
    try { await endProcess(r, r.state === 'working'); } finally { closing.delete(r.id); }
  }
}

/**
 * A live prompt (a permission request, a question on its screen) dies with its Claude. So before a session that waits
 * on you goes to sleep, what it asked becomes one reply card: your reply wakes the session and is typed in with what
 * it answers. Action cards are rows in the database and need nothing: they stay as they are.
 */
export function parkCards(r: { id: string; task: string | null; title: string }) {
  const live = [...pending.entries()].filter(([, p]) => p.item.meta?.sessionId === r.id && p.item.kind !== 'answer');
  const screen = screenWaits.get(r.id)?.item;
  const asked = [...live.map(([, p]) => p.item), ...(screen ? [screen] : [])];
  for (const [k, p] of live) { clearTimeout(p.timer); p.resolve?.({}); pending.delete(k); }
  screenWaits.delete(r.id);
  if (!asked.length) return;
  const what = asked.map((i) => [i.title, i.command].filter(Boolean).join(': ')).join('\n');
  const key = `parked:${r.id}:${Date.now()}`;
  pending.set(key, { item: {
    id: key, kind: 'answer', urgency: 1, task: r.task, title: tr('sessions.itWasWaitingFor'),
    body: tr('sessions.itWasPutTo', { what }).slice(0, 4000),
    source: r.title, createdAt: now(), meta: { sessionId: r.id, parked: what.slice(0, 600) },
  } });
  keepAnswers();
  changed('queue');
}

// ---------- slots: at most N task sessions active ----------
// A Claude process with its MCP servers holds about 350 MB. Starting tasks is limited in tasks.ts (startReady); this
// part covers what wakes a sleeping session. A session is awake while its Claude runs; it holds a slot while it works,
// or was active in the last `limits.idleSlotMin` minutes, or waits on you for less than `limits.waitSleepMin`. What
// you do yourself (open a terminal, type, Resume) always goes through. LazyWhale's own messages for a sleeping session
// wait when no slot is free (sendOrQueue), and nothing automatic wakes while memory is nearly full.

const launching = new Set<string>();
/** Task sessions whose Claude is running now (one `ps` for all), and those being launched. */
async function awakeIds(): Promise<Set<string>> {
  const table = await processTable();
  const running = runningByScript(table);
  for (const p of table) { const m = /claude .*--(?:session-id|resume) ([0-9a-f-]{36})/.exec(p.cmd); if (m) running.add(m[1]!); }
  const rows = db.prepare("SELECT s.id FROM sessions s JOIN tasks t ON t.id = s.task WHERE s.target IS NOT NULL AND t.resident = 0 AND s.role != 'retired'").all() as { id: string }[];
  return new Set([...rows.map((r) => r.id).filter((id) => running.has(id) || running.has(convId(id))), ...launching]);
}

/** Whether an awake session holds a slot right now (see above). */
function holdsSlot(r: Row): boolean {
  if (launching.has(r.id) || isHandsOn(r.id) || r.state === 'working') return true;
  const quietMs = Date.now() - lastActivity(r);
  if (r.state === 'waiting' || liveAsks().has(r.id)) return quietMs < config.limits.waitSleepMin * 60_000;
  return quietMs < config.limits.idleSlotMin * 60_000;
}

async function activeRows(): Promise<{ awake: Set<string>; active: Row[] }> {
  const awake = await awakeIds();
  const active = [...awake].map((id) => getRow(id)).filter((r): r is Row => !!r && holdsSlot(r));
  return { awake, active };
}

/** Tasks the user lined up whose session is not awake yet: they get the next slots before anything automatic. */
function upNextWaiting(awake: Set<string>): string[] {
  const up = new Set([...awake].map((id) => getRow(id)?.task).filter(Boolean));
  return upNext().filter((t) => !up.has(t));
}

/** Could LazyWhale wake this session now without breaking the limit? A session already awake always can take a message, unless tasks are paused for quota. */
export async function canWake(id: string): Promise<boolean> {
  const task = getRow(id)?.task ?? null;
  if (quitting || closing.has(id) || pausedWhy(id, task)) return false;
  // A resident task is awake all the time and holds no slot. Closed because another account became the primary, it
  // comes back at once, however busy the Mac is: nobody watches while it is away.
  if (task && isResident(task)) return true;
  const { awake, active } = await activeRows();
  if (awake.has(id) && !launching.has(id)) return true;
  if (await memoryFull()) return false;
  const waiting = upNextWaiting(awake);
  const mine = getRow(id)?.task ?? '';
  const reserved = waiting.includes(mine) ? waiting.indexOf(mine) : waiting.length;
  return active.length + reserved < config.limits.runningSessions;
}

/** Slot use, for the page's status tab. */
export async function slotStatus(): Promise<SlotStatus> {
  const { awake, active } = await activeRows();
  const mem = await memory();
  return {
    awake: awake.size, active: active.length, max: config.limits.runningSessions,
    memoryBrake: mem.usedPct >= config.limits.memoryBrakePct, memoryPct: Math.round(mem.usedPct),
    slots: active.map((r) => ({ session: r.id, task: r.task ?? '', state: r.state, handsOn: isHandsOn(r.id) })),
    upNext: upNext(),
    queued: queuedSessions().map((id) => ({ session: id, task: getRow(id)?.task ?? null, n: queuedFor(id).length })),
  };
}

/**
 * Past the limit (your own actions may go over it), quiet sessions sleep until N are awake: first the ones idle past
 * the slot time or waiting on you past the wait time, then, with `limits.stopWaiters`, the ones whose background
 * commands only wait.
 */
async function trimToLimit(keep: Set<string>) {
  const awake = await awakeIds();
  const over = awake.size - config.limits.runningSessions;
  if (over <= 0) { bgSeen.clear(); return 0; }
  let n = 0;
  for (const r of await sleepable(config.limits.idleSlotMin * 60_000, config.limits.waitSleepMin * 60_000, keep)) {
    if (n >= over) break;
    if (awake.has(r.id) && await sleepQuiet(r)) n++;
  }
  if (n < over && config.limits.stopWaiters) {
    for (const w of await backgroundWaits(awake, keep)) {
      if (n >= over) break;
      if (await sleepWaiter(w)) n++;
    }
  }
  if (n) log.info(`over the limit (${awake.size} of ${config.limits.runningSessions} awake): put ${n} quiet session${n === 1 ? '' : 's'} to sleep`);
  return n;
}

/** Per session: each background process's CPU seconds at the last sample, and when one last did real work. */
const bgSeen = new Map<string, { cpu: Map<string, number>; activeAt: number }>();
const WAIT_QUIET_MS = 10 * 60_000;
interface Waiter { id: string; at: number; why: string; commands: string[]; pids: string[] }

/** ps TIME or ETIME ([dd-][hh:]mm:ss[.ss]) in seconds. */
export function cpuSeconds(t: string) {
  const [d, rest] = t.includes('-') ? t.split('-') as [string, string] : ['0', t];
  return rest.split(':').reduce((sum, x) => sum * 60 + Number(x), 0) + Number(d) * 86400;
}

/** The command a Claude background shell runs, short (it is wrapped in eval '…' after the snapshot setup). */
function shellCommand(cmd: string) {
  const m = /eval '(.*?)' < \/dev\/null/s.exec(cmd);
  return (m?.[1] ?? cmd).replace(/'"'"'/g, "'").replace(/\s+/g, ' ').slice(0, 160);
}

/**
 * Awake sessions that only wait, longest first: a finished turn (no caffeinate: Claude Code runs it during every
 * turn) whose background processes did no work for 10 minutes (a lock wait, a sleep loop, a hung command). "Work" is
 * one process gaining a CPU second between samples (sleep ignored); a job that has run 10 minutes on under 3 CPU
 * seconds in all counts as waiting at once, so a restart of LazyWhale does not hide it. Sampled only while over the limit.
 * A run still waiting for its turn in the heavy line counts as work (`limits.keepQueuedRuns`): the line made it wait.
 */
async function backgroundWaits(awake: Set<string>, keep: Set<string>): Promise<Waiter[]> {
  const ps = (await run('ps', ['-axo', 'pid=,ppid=,etime=,time=,command='])).stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ pid: m[1]!, ppid: m[2]!, age: cpuSeconds(m[3]!), cpu: cpuSeconds(m[4]!), cmd: m[5]! }));
  const kids = new Map<string, typeof ps>();
  for (const p of ps) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const below = (pid: string): typeof ps => (kids.get(pid) ?? []).flatMap((k) => [k, ...below(k.pid)]);
  const out: Waiter[] = [];
  const t0 = Date.now();
  // A run that waits for its turn in the heavy line uses no CPU either, and is not stuck: stopping it loses its place.
  const queued = config.limits.keepQueuedRuns ? heavyLine() : [];
  for (const id of awake) {
    const r = getRow(id);
    if (!r?.task || !r.target || keep.has(id) || isHandsOn(id) || r.state !== 'working') { bgSeen.delete(id); continue; }
    const mine = new RegExp(procPattern(id));
    const claude = ps.find((p) => mine.test(p.cmd));
    const direct = claude ? kids.get(claude.pid) ?? [] : [];
    const shells = direct.filter((k) => k.cmd.includes('shell-snapshots/'));
    const inTurn = direct.some((k) => /^caffeinate\b/.test(k.cmd));
    const procs = shells.flatMap((k) => [k, ...below(k.pid)]).filter((p) => !/^(\/bin\/)?sleep\b/.test(p.cmd));
    const prev = bgSeen.get(id);
    const busy = procs.some((p) => p.cpu - (prev?.cpu.get(p.pid) ?? 0) >= 1);
    const inLine = holdsQueuedRun(shells.flatMap((k) => [k.pid, ...below(k.pid).map((p) => p.pid)]), queued);
    const longIdle = shells.length > 0 && shells.every((k) => k.age * 1000 >= WAIT_QUIET_MS) && procs.reduce((t, p) => t + p.cpu, 0) < 3;
    const activeAt = busy || inLine || (!prev && !longIdle) ? t0 : prev?.activeAt ?? 0;
    bgSeen.set(id, { cpu: new Map(procs.map((p) => [p.pid, p.cpu])), activeAt });
    if (inTurn || t0 - lastActivity(r) < WAIT_QUIET_MS) continue;
    if (shells.length && t0 - activeAt >= WAIT_QUIET_MS) {
      out.push({ id, at: lastActivity(r), why: 'background commands only waiting', commands: shells.map((k) => shellCommand(k.cmd)), pids: shells.flatMap((k) => [k.pid, ...below(k.pid).map((p) => p.pid)]) });
    }
  }
  return out.sort((x, y) => x.at - y.at);
}

/** Puts a session that only waits to sleep: its waiting commands stopped, and a note of them kept for when it wakes. */
async function sleepWaiter(w: Waiter) {
  const r = getRow(w.id);
  // Looked at again: it may have been written to, or its commands come to life, while the ones before it were closed.
  if (!r?.target || !r.task || spokenTo(r.id) || Date.now() - lastActivity(r) < WAIT_QUIET_MS) return false;
  // Stopped first: closing the window alone can leave them running without their session.
  if (w.pids.length) await run('kill', ['-TERM', ...w.pids]);
  await sleepRow(r);
  if (w.commands.length) {
    queueMessage(r.id, { notify: false, text: `LazyWhale: you were put to sleep to keep within the session limit (${config.limits.runningSessions} awake at most), because your background command${w.commands.length === 1 ? ' was' : 's were'} only waiting:\n${w.commands.map((c) => `- ${c}`).join('\n')}\n${w.commands.length === 1 ? 'It was' : 'They were'} stopped. Check where things stand and run again what you still need.` });
  }
  if (r.task) void import('./tasks.ts').then((t) => t.taskEvent(r.task!, 'state', tr('sessions.itsBackgroundCommandsWere'), w.commands.join('\n'))).catch(quiet);
  log.info(`put ${r.task} to sleep (${w.why})`);
  return true;
}

/**
 * A message from LazyWhale for a session (an approval, your answer to its question, a notice). A session that is awake
 * gets it now. One that sleeps gets it now when a slot is free; otherwise the message is kept and typed in when its
 * turn comes (deliverQueued), so answering a dozen cards in a row does not wake a dozen sessions. `action`: the
 * approved action it tells the session to carry out, whose 30 minutes start when the message is typed in.
 */
export async function sendOrQueue(id: string, text: string, opts: { notify?: boolean; action?: string } = {}): Promise<'sent' | 'queued'> {
  id = currentId(id);
  const row = getRow(id);
  const sleeping = isAsleep(id) || (row?.state === 'stopped' && !!row?.transcript);
  if (row?.task && (closing.has(id) || pausedWhy(id, row.task) || (sleeping && (queuedFor(id).length || !(await canWake(id)))))) {
    queueMessage(id, { text, notify: opts.notify !== false, action: opts.action });
    return 'queued';
  }
  try { if (await sendMessage(id, text, opts) === 'kept') return 'queued'; } catch (e) {
    // Its terminal asks something: kept, and typed in once that is answered.
    if (!(e instanceof NotReady) || !row?.task) throw e;
    queueMessage(id, { text, notify: opts.notify !== false, action: opts.action });
    return 'queued';
  }
  if (opts.action) void import('./gate.ts').then((g) => g.delivered(opts.action!)).catch(quiet);
  return 'sent';
}

let delivering = false, askedAgain = false;
/** Kept messages that could not be handed over: not tried every round (a start that fails takes its time), and said once. */
const failedSends = new Map<string, { n: number; until: number; why: string }>();
export const sendProblem = (id: string) => failedSends.get(id)?.why;
/**
 * Types kept messages into their sessions as slots free up: the tasks you lined up first, then the oldest message.
 * One session's messages go in as one paste. Every 15 s, and right after a session goes to sleep.
 */
export async function deliverQueued(): Promise<number> {
  if (quitting) return 0;
  if (delivering) { askedAgain = true; return 0; }
  delivering = true; askedAgain = false;
  let n = 0;
  try {
    const order = upNext();
    const rank = (id: string) => { const i = order.indexOf(getRow(id)?.task ?? ''); return i < 0 ? order.length : i; };
    const ids = queuedSessions().sort((x, y) => rank(x) - rank(y) || (queuedFor(x)[0]?.at ?? '').localeCompare(queuedFor(y)[0]?.at ?? ''));
    for (const id of ids) {
      const row = getRow(id);
      // The session is gone (its task was torn down): nothing to deliver to.
      if (!row || row.role === 'retired' || (!row.target && !row.transcript && !foreign(row))) { takeQueued(id); continue; }
      // It asks something in its terminal: that comes first.
      if (screenWaits.has(id)) continue;
      if (Date.now() < (failedSends.get(id)?.until ?? 0) || await waitsForReply(id)) continue;
      if (!(await canWake(id))) continue;
      const msgs = queuedFor(id);
      if (!msgs.length) continue;
      launching.add(id);
      setTimeout(() => launching.delete(id), 20_000);
      const g = await import('./gate.ts');
      try {
        await sendMessage(id, msgs.map((m) => m.text).join('\n\n'), { notify: msgs.some((m) => m.notify), kept: true });
        failedSends.delete(id);
        // Their 30 minutes start now; until they leave the queue an approval does not run out (queuedActions).
        for (const m of msgs) if (m.action) g.delivered(m.action);
        // Another agent may have taken the task over with them: what waited moved to its session.
        for (const s of new Set([id, currentId(id)])) dropQueued(s, msgs);
        n++;
      } catch (e) {
        if (e instanceof StillReplying) continue;
        // Not delivered (the wake failed): still kept, for the next pass.
        const was = failedSends.get(id), why = (e as Error).message, tries = (was?.n ?? 0) + 1;
        failedSends.set(id, { n: tries, until: Date.now() + Math.min(15_000 * 2 ** (tries - 1), 300_000), why });
        if (row.task && was?.why !== why) void import('./tasks.ts').then((t) => t.taskEvent(row.task!, 'note', tr('sessions.keptNotDelivered'), why)).catch(quiet);
        changed('sessions');
        log.warn(`kept messages for ${row.task ?? id} not delivered, retried next pass:`, e);
      }
    }
  } finally { delivering = false; }
  return askedAgain ? n + await deliverQueued() : n;
}

/**
 * Keeps task sessions on the account chosen now (core/accounts.ts choose), or paused when there is none. A session
 * between turns is put to sleep once quiet for a minute: its next message wakes it on the right account. One in the
 * middle of a turn is left alone until its own account has nothing left for tasks; then it is stopped, and a message
 * to carry on waits for it, typed in on the next account at once or when a paused task may go on. Every 30 s.
 *
 * The LazyWhale chat and resident tasks run on the primary, so they move only after another account was made the primary:
 * once quiet. A resident task is woken again at once (its schedule ended with its process, so it is told to look).
 */
/** Nothing left on any Claude account a task may use. */
const claudeEmpty = () => { const c = accountsState().choice; if (c) return c.kind === 'pause'; const u = readings()[primaryId()]; return !!u && load(u) >= FULL; };
let balancing = false;
export async function balanceAccounts(): Promise<{ moved: string[]; slept: number }> {
  const out = { moved: [] as string[], slept: 0 };
  if (balancing) return out;
  balancing = true;
  try {
    endGoOn();
    const homeless = new Set((db.prepare("SELECT s.id, s.task, t.resident FROM sessions s LEFT JOIN tasks t ON t.id = s.task WHERE s.target IS NOT NULL AND s.executor = 'claude' AND s.role != 'retired' AND (s.task IS NULL OR t.resident = 1)").all() as { id: string }[])
      .map((r) => r.id).filter((id) => accountOf(id) !== primaryId() && !launching.has(id) && !resuming.has(id)));
    if (homeless.size) {
      const quietNow = new Map((await sleepable(60_000, config.limits.waitSleepMin * 60_000, undefined, homeless)).map((r) => [r.id, r]));
      for (const id of homeless) {
        const row = getRow(id);
        if (!row?.target || !quietNow.has(id) || !(await sleepQuiet(quietNow.get(id)!))) continue;
        if (row.task && !movesOn(row)) for (const text of [...refused(row), NEW_PRIMARY]) queueMessage(id, { text, notify: false });
        out.moved.push(id);
      }
    }
    const off = new Set<string>();
    for (const id of await awakeIds()) {
      const row = getRow(id);
      if (!row?.task || !row.target || foreign(row) || launching.has(id) || spokenTo(id)) continue;
      const to = routeFor(id, row.task);
      if (to.kind === 'use' && to.id === accountOf(id)) continue;
      if (row.state !== 'working') { off.add(id); continue; }
      if (!mustLeave(id) || getRow(id)?.state !== 'working') continue;
      await stopTurn(row, to.kind === 'pause');
      out.moved.push(id);
    }
    if (off.size) for (const r of await sleepable(60_000, config.limits.waitSleepMin * 60_000)) if (off.has(r.id) && await sleepQuiet(r)) {
      // Its last request was refused by the limit of the account it leaves: it goes again on the next one.
      for (const text of refused(r)) queueMessage(r.id, { text, notify: false });
      out.slept++;
    }
    if (claudeEmpty()) void ranOut(CLAUDE).catch((e) => log.warn('no quota left:', e)); else hasQuota(CLAUDE);
  } finally { balancing = false; }
  if (out.moved.length || out.slept) { changed('sessions'); await deliverQueued(); }
  return out;
}

/** Stops a session in the middle of a turn. What it had not read yet waits for it with the message to carry on. */
async function stopTurn(row: Row, paused: boolean) {
  const unread = unreadMessages(row);
  await sleepRow(row, true);
  for (const text of [...unread, MOVED(paused, unread.length > 0)]) queueMessage(row.id, { text, notify: false });
  if (row.task) void import('./tasks.ts').then((t) => t.taskEvent(row.task!, 'note', paused ? tr('sessions.pausedNoClaudeQuota') : tr('sessions.movedToAnotherClaude'), paused ? pausedWhy(row.id, row.task) : null)).catch(quiet);
}
/**
 * Ends every session on an account that is being removed, busy or not: without its login none could go on. One that
 * was working, or waited for a command of its own, carries on by itself on the account chosen now.
 */
export async function leaveAccount(account: string) {
  while (balancing) await pause(500);
  balancing = true;
  try {
    const rows = (db.prepare("SELECT * FROM sessions WHERE target IS NOT NULL AND role != 'retired'").all() as Row[]).filter((r) => !foreign(r) && accountOf(r.id) === account);
    await Promise.all(rows.map(async (row) => {
      await resuming.get(row.id)?.catch(quiet);
      while (spokenTo(row.id)) await pause(200);
      row = getRow(row.id) ?? row;
      if (!(await hasTarget(row.target!)) || !(await claudeRunning(row.id))) return;
      if (row.task && (row.state === 'working' || (await hasBackgroundWork(row.id, row.target)))) return stopTurn(row, routeFor(row.id, row.task).kind === 'pause');
      await sleepRow(row);
      if (row.task) for (const text of [...refused(row), ...(isResident(row.task) && !movesOn(row) ? [NEW_PRIMARY] : [])]) queueMessage(row.id, { text, notify: false });
    }));
  } finally { balancing = false; }
  changed('sessions');
  void deliverQueued();
}

/** The app was quit: every session is being ended, and none starts any more. */
let quitting = false;
export const isQuitting = () => quitting;
/**
 * Ends every session and everything it started ("Quit" in the Mac app). Conversations stay; a task in the middle of its
 * work, or kept awake, gets a message that waits for the next start (deliverQueued). The others sleep until they are
 * needed. Nothing is lost when this is cut short: what it did not get to is found at the next start (pickUpCutOff).
 */
export async function endAll(ms = 25_000): Promise<number> {
  quitting = true;
  const rows = (db.prepare("SELECT * FROM sessions WHERE target IS NOT NULL AND role != 'retired'").all() as Row[]);
  const table = await readProcesses();
  const panes = (await tmux(['list-panes', '-a', '-F', '#{pane_pid}'])).stdout.split('\n').filter(Boolean);
  const mine = below(table, panes).map((p) => p.pid);
  let n = 0;
  const all = Promise.all(rows.map(async (row) => {
    try {
      await resuming.get(row.id)?.catch(quiet);
      while (closing.has(row.id)) await pause(200);
      row = getRow(row.id) ?? row;
      if (!(await hasTarget(row.target!)) || !(await claudeRunning(row.id))) return;
      const busy = row.state === 'working';
      const words = row.task ? [...(busy && !foreign(row) ? unreadMessages(row) : []), ...(busy || isResident(row.task) ? [CUT_OFF('quit', busy)] : [])] : [];
      // Kept before it is stopped, so that a stop halfway through does not lose it.
      for (const text of words) queueMessage(row.id, { text, notify: false });
      await sleepRow(row, busy);
      n++;
    } catch (e) { log.warn(`${row.task ?? row.id} not ended cleanly:`, e); }
  }));
  await Promise.race([all, pause(ms)]);
  await tmux(['kill-server']);
  await endLeft(mine, table);
  return n;
}

/**
 * At the start: sessions that were at work, and watchers, whose process ended without LazyWhale (the Mac restarted, the
 * app was ended by force). They go on by themselves, told to look first at what is already done.
 */
export async function pickUpCutOff(): Promise<number> {
  let n = 0;
  const rows = db.prepare("SELECT s.* FROM sessions s JOIN tasks t ON t.id = s.task WHERE s.target IS NOT NULL AND s.role != 'retired' AND t.state IN ('running', 'waiting', 'sleeping') AND (s.state = 'working' OR (t.resident = 1 AND s.state != 'stopped'))").all() as Row[];
  for (const r of rows) {
    if (spokenTo(r.id) || (await hasTarget(r.target!)) || (await claudeRunning(r.id))) continue;
    // LazyWhale ended it itself and was cut short: its message waits already.
    if (isAsleep(r.id)) { update(r.id, { state: 'stopped' }); continue; }
    setAsleep(r.id, true);
    queueMessage(r.id, { text: CUT_OFF('gone', r.state === 'working'), notify: false });
    update(r.id, { state: 'stopped' });
    n++;
  }
  if (n) log.info(`${n} session${n === 1 ? '' : 's'} ended without LazyWhale: ${n === 1 ? 'it goes' : 'they go'} on`);
  return n;
}

/** A terminal attached to the task's own tmux session (not one of the page's view sessions). */
async function attachedHere(target: string): Promise<boolean> {
  const r = await tmux(['list-clients', '-t', target.split(':')[0]!, '-F', '#{client_tty}']);
  return r.code === 0 && r.stdout.trim().length > 0;
}

/**
 * Ends a session for good: claude exits, its window closes, and it is never resumed (role 'retired', so the task's
 * next message or terminal goes to the task's newer session). Used when a resident task gets a fresh session.
 */
export async function retireSession(id: string) {
  const r = getRow(id);
  if (!r) return;
  if (foreign(r)) await endProcess(r, r.state === 'working');
  else if (r.target && (await hasTarget(r.target))) {
    await sendKey(r.target, 'Escape');
    const asked = await askToQuit(r.target);
    for (let i = 0; asked && i < 15 && (await claudeRunning(id)); i++) await pause(1000);
    await tmux(['kill-window', '-t', r.target]);
  }
  db.prepare("UPDATE sessions SET role = 'retired' WHERE id = ?").run(id);
  forgetSession(id);
  setAsleep(id, false);
  update(id, { state: 'stopped' });
}

export async function wakeSession(id: string) {
  if (!isAsleep(id)) return;
  const s = await resumeSession(id);
  const target = s.target ?? getRow(id)?.target;
  if (target) await ready(id, target, 90_000);
}
/** Waits until a session can take a message. One that is not Claude's can as soon as it was opened: its screen says nothing. */
export const ready = async (id: string, target: string, ms: number): Promise<boolean> => (getRow(id)?.executor === CLAUDE ? waitReady(target, ms) : true);

export function listSessions(): SessionSummary[] {
  return (db.prepare("SELECT * FROM sessions WHERE state != 'stopped' OR updated_at > ? ORDER BY updated_at DESC").all(new Date(Date.now() - 864e5).toISOString()) as Row[]).map(toSummary);
}
export const sessionsForTask = (task: string): SessionSummary[] =>
  (db.prepare('SELECT * FROM sessions WHERE task = ? ORDER BY created_at').all(task) as Row[]).map(toSummary);
export const known = (id: string) => !!id && !!getRow(id);
const getRow = (id: string) => db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
export const getSession = (id: string) => { const r = getRow(id); return r ? toSummary(r) : null; };
export const sessionTarget = (id: string) => getRow(id)?.target ?? null;
export const transcriptOf = (id: string) => { const r = getRow(id); return r && !foreign(r) ? r.transcript ?? transcriptFor(r.cwd, r.id) : null; };

function update(id: string, patch: Partial<Row>) {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  db.prepare(`UPDATE sessions SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @updated_at WHERE id = @id`)
    .run({ ...patch, id, updated_at: now() });
  changed('sessions');
}
export const markStopped = (id: string) => { setAsleep(id, false); forgetSession(id); update(id, { state: 'stopped', target: null }); };

/**
 * The kickoff is claude's last argument: text that starts with "-" would be read as an option (a goal written as
 * `--system-prompt=…`), so it gets a leading space (docs/SECURITY-UPGRADE.md S19).
 */
export const asArgument = (text: string) => (text.startsWith('-') ? ` ${text}` : text);

/** Claude Code keeps each session's transcript under ~/.claude/projects/<cwd with / and . as ->/<id>.jsonl. */
export const transcriptFor = (cwd: string, id: string) => join(config.claudeProjects, cwd.replace(/[/.]/g, '-'), `${id}.jsonl`);

/** Runs claude in a new window of the task's tmux session; the window stays as a shell after it exits. */
async function launch(id: string, task: string | null, cwd: string, args: string) {
  const choice = sessionModel('claude', task);
  const claudeArgs = baseArgs(choice) + ' ' + args;
  assertNotObserve('starting a Claude session');
  // The gate must see this session: its hook files are LazyWhale's own, and no settings file turns hooks off.
  const fixed = ensureHookFiles();
  if (fixed.length) log.warn(`put back hook files that were changed: ${fixed.join(', ')}`);
  const off = hooksOffIn(cwd);
  if (off) throw new Error(tr('sessions.turnsClaudeCodesHooks', { off }));
  // Which Claude account it runs on. While tasks are paused its terminal still opens, on the primary: opening it uses
  // nothing, and a message to it is refused until it may go on (onHook UserPromptSubmit).
  const route = routeFor(id, task);
  const account = route.kind === 'use' ? route.id : primaryId();
  const profile = account === MAC ? null : prepareProfile(account);
  const sess = safeName(task ?? 'lazywhale');
  const win = 'claude-' + id.slice(0, 6);
  const script = join(sessDir, `${id}.zsh`);
  writeFileSync(script, [
    `cd ${q(cwd)} || exit 1`,
    task ? `export LAZYWHALE_TASK=${q(task)}` : 'unset LAZYWHALE_TASK',
    `export LAZYWHALE_ME=${q(ME)}`,
    `export LAZYWHALE_SESSION=${q(id)}`,
    // Where the status line reports the usage (scripts/statusline.sh), on another port than the usual one too.
    `export LAZYWHALE_URL=http://127.0.0.1:${config.port}`,
    // Read by the workspace's harness-stamp / ledger-append (its review skill): which interaction layer and model ran.
    `export HARNESS_LAYER=${q('lazywhale@' + (await import('./harness.ts').then((h) => h.whaleCommit()).catch(() => '?')))}`,
    `export HARNESS_MODEL=${q(choice.model)}`,
    ...(profile ? [`unset ${LOGIN_VARS.join(' ')}`, `export CLAUDE_CONFIG_DIR=${q(profile)}`, `export ANTHROPIC_CONFIG_DIR=${q(join(profile, 'anthropic'))}`] : []),
    ...Object.entries(GIT_ENV).map(([k, v]) => `export ${k}=${q(v)}`),
    `${q(config.claude)} ${claudeArgs} --settings ${q(hooksFile)} --mcp-config ${q(mcpFile)}${lookArg()}`,
    'echo; echo "[Claude session ended. This window stays open as a shell.]"',
    'exec /bin/zsh -l',
  ].join('\n') + '\n', { mode: 0o700 });
  // What drives this run (harness.ts), taken before claude starts so the task's first action already carries it.
  if (task) await import('./harness.ts').then((h) => h.stamp(task, id, cwd, choice.model)).catch(() => null);
  const open = () => ensureWindow(sess, win, cwd, `/bin/zsh -l ${q(script)}`);
  let target = await open();
  // Its script ends in a shell, so the window stays whatever Claude Code does. Gone means tmux itself failed.
  if (!(await hasTarget(target))) { log.warn('a window closed by itself, made again', { session: id }); target = await open(); if (!(await hasTarget(target))) throw new Error(tr('sessions.windowWentAway')); }
  if (oldRole(id)) kv.set('chat.oldRole.' + id, false);
  rememberModel(id, choice);
  setAccountOf(id, account);
  void acceptStartupPrompts(target, cwd);
  return target;
}

/**
 * The same for a session that is not Claude's: the plugin says what to run, LazyWhale runs it in the task's window, and
 * the plugin connects to it. It is not left running when that fails (the plugin refuses an agent that is not confined).
 */
function launchForeign(r: Row): Promise<string> {
  const p = launchForeignNow(r).finally(() => { if (starting.get(r.id) === p) starting.delete(r.id); });
  starting.set(r.id, p);
  return p;
}
/** Starts under way: a message written meanwhile waits for them, and does not start a second one. */
const starting = new Map<string, Promise<string>>();
/** What a session answered on at first, when that was another model API than the one it is on now: its first line in the conversation names that one. */
const BEGAN = (id: string) => `sessions.began.${id}`;
/** Its window closed before the program in it said anything: nothing of the agent's own, so it is worth a second try. */
class WindowGone extends Error {}
/**
 * Waits until the program in the window listens, and says at once when it cannot any more. tmux answers "made" also when
 * its server dies with the new window (seen with a tmux that was built wrongly), which looked like 15 s of silence.
 * A program that never makes the socket is left to its plugin, which has its own limit.
 */
async function untilListening(r: Row, target: string, stage: (name: string) => void): Promise<void> {
  let began = false;
  for (const end = Date.now() + 15_000; Date.now() < end; await pause(100)) {
    // The window first: what the program left behind is then complete when the window is gone.
    const open = await hasTarget(target), s = startState(r.id);
    if (s.began && !began) { began = true; stage('script'); }
    if (s.code !== null) throw new Error(tr('sessions.endedWithCode', { code: s.code }));
    if (!open) throw new WindowGone(tr('sessions.windowWentAway'));
    if (s.listens) return stage('listening');
  }
}
async function launchForeignNow(r: Row, again = false): Promise<string> {
  assertNotObserve('starting a session');
  const api = runsApis(r.executor) ? taskApi()?.id ?? null : null;
  // What a slow or failed start is looked up by: how long each step took, never what was said or which keys it has.
  const t0 = Date.now(), ms: Record<string, number> = {}, stage = (name: string) => { ms[name] = Date.now() - t0; };
  // The step it was in when it failed: the one after the last that was done.
  const where = () => tr(!('script' in ms) ? 'sessions.stepWindow' : !('listening' in ms) ? 'sessions.stepProgram' : 'sessions.stepConnection');
  const choice = sessionModel(r.executor, r.task);
  const script = await writeScript(r);
  stage('checked');
  const target = await ensureWindow(safeName(r.task ?? 'lazywhale'), `agent-${r.id.slice(0, 6)}`, r.cwd, `/bin/zsh -l ${q(script)}`);
  stage('window');
  try {
    await untilListening(r, target, stage);
    await openSession(r);
    if (oldRole(r.id)) kv.set('chat.oldRole.' + r.id, false);
    rememberModel(r.id, choice, choice.model ? null : await standardModel(r.executor));
    stage('connected');
    log.info('an agent started', { executor: r.executor, session: r.id, ms, again });
  } catch (e) {
    const code = startState(r.id).code, step = where();
    stage('failed');
    log.warn('an agent did not start', { executor: r.executor, session: r.id, ms, code, windowGone: e instanceof WindowGone, again });
    await endProcess({ ...r, target });
    if (e instanceof WindowGone && !again) return launchForeignNow(r, true);
    const err = lastErrors(r.id);
    throw new Error(tr('sessions.didNotStartOther', { executor: titleOf(r.executor), step, message: (e as Error).message, err, hasErr: !!err }));
  }
  if (api && r.api && r.api !== api) {
    if (!kv.get(BEGAN(r.id))) kv.set(BEGAN(r.id), nameOf(r));
    addMessage(r.id, 'note', tr('sessions.goesOnFromHere', { agent: nameOf({ executor: r.executor, api }) }));
  }
  db.prepare('UPDATE sessions SET api = ?, tools = ? WHERE id = ?').run(api, boxed(r.executor) ? null : toolsStamp(r.task), r.id);
  return target;
}

export const tmuxAlive = (target: string) => hasTarget(target);

const resuming = new Map<string, Promise<SessionSummary>>();
export const isResuming = (id: string) => resuming.has(id);
/** Asleep, or stopped with a transcript to resume from. */
export const isResumable = (id: string) => isAsleep(id) || stoppedWithTalk(getRow(id));
const stoppedWithTalk = (r: Row | undefined) => r?.state === 'stopped' && (!!r.transcript || foreign(r));
export function resumeSession(id: string): Promise<SessionSummary> {
  const busy = resuming.get(id);
  if (busy) return busy;
  const p = (async () => {
    // It is being closed: what opens now would be closed with it.
    while (closing.has(id)) await pause(200);
    if (quitting) throw new Error(tr('sessions.lazywhaleIsClosing'));
    return resumeNow(id);
  })().finally(() => resuming.delete(id));
  resuming.set(id, p);
  return p;
}

export const sessionIdForTarget = (target: string) =>
  (db.prepare('SELECT id FROM sessions WHERE target = ? ORDER BY updated_at DESC LIMIT 1').get(target) as { id: string } | undefined)?.id ?? null;

const roleArgs = (id: string) => {
  const roleFile = join(sessDir, `${id}.role`);
  return existsSync(roleFile) ? ` --append-system-prompt "$(cat ${q(roleFile)})"` : '';
};

/**
 * Whether `claude --agent <name>` can start in `cwd`: the workspace (or ~/.claude) has `agents/<name>.md`.
 * `claude --agent` with an unknown name exits at once, so a worktree cut before an agent landed must start without it.
 */
export function agentAvailable(cwd: string, name: string): boolean {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return false;
  return [join(cwd, '.claude', 'agents', `${name}.md`), join(homedir(), '.claude', 'agents', `${name}.md`)].some((p) => existsSync(p));
}

/** The `--agent` flag of a session (the name kept beside its role file), or '' when it has none or the file is gone. */
export function agentArgs(id: string, cwd: string): string {
  const file = join(sessDir, `${id}.agent`);
  if (!existsSync(file)) return '';
  const name = readFileSync(file, 'utf8').trim();
  return name && agentAvailable(cwd, name) ? ` --agent ${q(name)}` : '';
}
// Unless nothing is asked about, it starts in the normal mode whatever a project's own settings say; only LazyWhale's own
// tools are not asked about. What the middle level lets through is answered in letsThrough.
export const baseArgs = (choice = sessionModel('claude')) => `${permissionLevel() !== 'all' ? '--permission-mode default --allowedTools mcp__lazywhale' : '--dangerously-skip-permissions'} --model ${q(choice.model)}${choice.effort ? ` --effort ${q(choice.effort)}` : ''}`;
/**
 * What "don't ask about this again" would let through, from what Claude Code offers for it: for this session only, never
 * kept in the project's files, and never a mode that asks about nothing.
 */
export function laterRules(offered: unknown): { updates: object[]; says: string } | null {
  const updates: object[] = [], says: string[] = [];
  for (const o of Array.isArray(offered) ? offered as Record<string, unknown>[] : []) {
    if (o?.type === 'addRules' && o.behavior === 'allow' && Array.isArray(o.rules) && o.rules.length) {
      updates.push({ type: 'addRules', behavior: 'allow', rules: o.rules, destination: 'session' });
      for (const r of o.rules as { toolName?: string; ruleContent?: string }[]) says.push(r.ruleContent ? `${r.toolName}: ${r.ruleContent}` : String(r.toolName));
    } else if (o?.type === 'setMode' && o.mode === 'acceptEdits') {
      updates.push({ type: 'setMode', mode: 'acceptEdits', destination: 'session' });
      says.push(tr('sessions.changesToFiles'));
    } else if (o?.type === 'addDirectories' && Array.isArray(o.directories) && o.directories.length) {
      updates.push({ type: 'addDirectories', directories: o.directories, destination: 'session' });
      says.push(...(o.directories as string[]));
    }
  }
  return updates.length ? { updates, says: says.join('\n') } : null;
}
/** Questions and plans are for you in every level. */
const FOR_YOU = new Set(['AskUserQuestion', 'ExitPlanMode']);
/**
 * Whether your permission level answers what Claude Code asks about, and why not when it asks. The level of now counts,
 * also for a session that started under another. With everything let through, a delete whose target cannot be read still
 * asks, as Claude Code's own bypass does.
 */
function letsThrough(tool: string, input: Record<string, unknown>, cwd: string, root: string): { yes: boolean; risk?: Risk } {
  const level = permissionLevel();
  if (level === 'ask' || FOR_YOU.has(tool)) return { yes: false };
  const risk = riskOf(tool, input, cwd, root);
  if (!risk) return { yes: true };
  return level === 'all' ? { yes: !(risk === 'delete' && /\brm\b[^;|&\n]*\s-\w*[rR][^;|&\n]*[$`]/.test(String(input.command ?? ''))), risk } : { yes: false, risk };
}
const riskWords = (r: Risk) => ({ delete: tr('sessions.riskDelete'), secret: tr('sessions.riskSecret'), install: tr('sessions.riskInstall'), system: tr('sessions.riskSystem'), unread: tr('sessions.riskUnread') })[r];
const LET_THROUGH = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
/** After the level changed: the permission cards it answers go, and their sessions go on. */
export function levelChanged(): number {
  let n = 0;
  for (const [key, p] of [...pending]) {
    const m = p.item.meta;
    if (p.item.kind !== 'permission' || !m?.input || m.timedOut || !p.resolve) continue;
    const sid = String(m.sessionId), cwd = String(m.cwd ?? '');
    if (!letsThrough(String(m.tool), m.input as Record<string, unknown>, cwd, getRow(sid)?.cwd ?? cwd).yes) continue;
    clearTimeout(p.timer); pending.delete(key); p.resolve(LET_THROUGH); update(sid, { state: 'working' }); n++;
  }
  if (n) changed('queue');
  return n;
}
/** One plain command: approved on its card, there is nothing else in it that Claude Code would still have to ask about. */
const alone = (tool: string, input: Record<string, unknown>) => tool !== 'Bash' || !/[;&|`$<>\n]/.test(String(input.command ?? '').trim());

async function resumeNow(id: string): Promise<SessionSummary> {
  const row = getRow(id);
  if (!row) throw new Error('Unknown session');
  setAsleep(id, false);
  if (row.target && (await hasTarget(row.target))) {
    if (await claudeRunning(id)) return toSummary(row);
    await tmux(['kill-window', '-t', row.target]);
  }
  // Claude Code saves a conversation only once it has a message. A session that never got one (a task opened with +
  // and left waiting until it slept) has nothing to --resume ("No conversation found", and the window drops to a
  // shell): it starts again under the same id instead.
  // One that Claude Code or the cleanup deleted comes back from the kept copy first (core/conversations.ts).
  const saved = !foreign(row) && restoreTranscript(row.transcript ?? transcriptFor(row.cwd, id));
  // The role and the agent are system prompts, which --resume doesn't keep: pass them again.
  // After a /clear in its window the session continues as another conversation (adoptNewConversation): resume that one.
  const target = foreign(row) ? await launchForeign(row).catch((e) => { setAsleep(id, true); throw e; }) : await launch(id, row.task, row.cwd, `${saved ? `--resume ${convId(id)}` : `--session-id ${id}`}${agentArgs(id, row.cwd)}${roleArgs(id)}`);
  db.prepare("UPDATE sessions SET target = ?, state = 'idle', updated_at = ? WHERE id = ?").run(target, now(), id);
  if (row.task) void import('./ledger.ts').then((l) => l.hold(row.task!, 'tmux-window', target, `session ${id.slice(0, 8)}`)).catch(quiet);
  changed('sessions');
  return toSummary(getRow(id)!);
}

/** Starts a task's session in its workdir with the task role and the kickoff prompt. */
export async function startSession(opts: { task: string | null; cwd: string; prompt?: string; role?: string; agent?: string; title: string; name?: string; kind?: string; executor?: string; id?: string; prev?: string }): Promise<SessionSummary> {
  if (quitting) throw new Error(tr('sessions.lazywhaleIsClosing'));
  const id = opts.id ?? randomUUID();
  if (opts.role) writeFileSync(join(sessDir, `${id}.role`), opts.role);
  if (opts.executor && opts.executor !== CLAUDE) return startForeign(id, { ...opts, executor: opts.executor });
  if (opts.agent) writeFileSync(join(sessDir, `${id}.agent`), opts.agent);
  const promptFile = join(sessDir, `${id}.prompt`);
  if (opts.prompt) writeFileSync(promptFile, asArgument(opts.prompt));
  const name = opts.name ? ` --name ${q(opts.name)}` : '';
  const target = await launch(id, opts.task, opts.cwd, `--session-id ${id}${name}${agentArgs(id, opts.cwd)}${roleArgs(id)}${opts.prompt ? ` "$(cat ${q(promptFile)})"` : ''}`);
  const t = now();
  db.prepare(`INSERT INTO sessions (id, task, role, cwd, target, state, title, transcript, last_text, created_at, updated_at, prev)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`)
    .run(id, opts.task, opts.kind ?? 'worker', opts.cwd, target, opts.prompt ? 'working' : 'idle', opts.title, transcriptFor(opts.cwd, id), t, t, opts.prev ?? null);
  changed('sessions');
  return toSummary(getRow(id)!);
}

/** A session of another executor. Its row comes first: the agent may ask the gate for something as soon as it is open. */
async function startForeign(id: string, opts: { task: string | null; cwd: string; prompt?: string; title: string; kind?: string; executor: string; prev?: string }): Promise<SessionSummary> {
  const t = now();
  db.prepare(`INSERT INTO sessions (id, task, role, cwd, target, state, title, transcript, last_text, created_at, updated_at, executor, prev)
    VALUES (?, ?, ?, ?, NULL, 'idle', ?, NULL, '', ?, ?, ?, ?)`).run(id, opts.task, opts.kind ?? 'worker', opts.cwd, opts.title, t, t, opts.executor, opts.prev ?? null);
  const row = getRow(id)!;
  try {
    update(id, { target: await launchForeign(row) });
    if (opts.prompt) await deliver(getRow(id)!, opts.prompt);
  } catch (e) {
    // Nothing usable started: no session, as when a Claude session's window could not be made.
    const target = getRow(id)?.target;
    if (target) await endProcess({ ...row, target });
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    db.prepare('DELETE FROM session_messages WHERE session = ?').run(id);
    changed('sessions');
    throw e;
  }
  return toSummary(getRow(id)!);
}

/** Hands a message to the agent of a session that is not Claude's; `extra` goes with it but is not shown. */
async function deliver(row: Row, text: string, extra?: string) {
  // Before it is sent: the turn it starts can end before `send` returns.
  const was = row.state;
  turnBegan.set(row.id, now());
  update(row.id, { state: 'working' });
  addMessage(row.id, 'user', withoutBrief(text));
  try { await sendTo(row, extra ? `${text}\n\n${extra}` : text); } catch (e) {
    addMessage(row.id, 'note', tr('sessions.notDelivered', { message: (e as Error).message }));
    if (getRow(row.id)?.state === 'working') update(row.id, { state: was === 'working' ? 'working' : 'idle' });
    throw e;
  }
}

/** Words typed in the agent's own program (agentTerminal.ts). They are with the agent already: what a message from the page does before it is sent is done now. */
async function typedThere(row: Row, text: string) {
  addMessage(row.id, 'user', withoutBrief(text));
  const h = await onHook('UserPromptSubmit', { session_id: row.id, prompt: text }) as { decision?: string; reason?: string };
  if (h.decision !== 'block') return;
  addMessage(row.id, 'note', String(h.reason));
  await interruptIt(row);
}

/** What a plugin says happened in one of its sessions, in the terms of Claude Code's hooks, so cards and replies work the same. */
export async function onExecutorEvent(id: string, e: SessionEvent): Promise<void> {
  const row = getRow(id);
  if (!row || !foreign(row) || row.role === 'retired') return;
  switch (e.kind) {
    case 'working':
      setDoing(id, e.text ?? null);
      if (row.state !== 'working' && row.state !== 'stopped') update(id, { state: 'working' });
      return;
    case 'message':
      if (e.role === 'user') return typedThere(row, String(e.text));
      if (!['assistant', 'tool', 'note'].includes(e.role)) throw new Error(`unknown role ${String(e.role)}`);
      addMessage(id, e.role, e.role === 'assistant' ? String(e.text) : String(e.text).slice(0, 400));
      return;
    case 'result':
      for (const tool of e.call.kind === 'input' ? [TYPED] : gateCalls(e.call, row.cwd).map((c) => c.tool)) { if (e.ok) onPostToolUse(id, tool, String(e.output)); else onToolFailure(id, tool, String(e.output)); }
      return;
    case 'idle':
      setDoing(id, null);
      if (row.state === 'stopped') return;
      await onHook('Stop', { session_id: id, last_assistant_message: e.text ?? '' });
      // Another agent may have been chosen before this turn was over.
      if (cutShort().includes(id)) void carryOn().catch((err) => log.warn('carrying on:', err));
      return;
    case 'limit': {
      const title = tr('sessions.hasNoQuotaLeft', { executor: titleOf(row.executor) });
      addMessage(id, 'note', `${title}\n${String(e.text)}`);
      addResult({ task: row.task, session: id, kind: 'reply', title, body: String(e.text) || title });
      markCut(id, true);
      void ranOut(row.executor).catch((err) => log.warn('no quota left:', err));
      return;
    }
    case 'ended':
      setDoing(id, null);
      if (closing.has(id) || row.state === 'stopped') return;
      if (e.text) addMessage(id, 'note', String(e.text));
      closeTools(id);
      // Its conversation stays: the next message starts it again.
      setAsleep(id, true);
      update(id, { state: 'stopped' });
      return;
    default: throw new Error(`unknown event ${String((e as { kind?: unknown }).kind)}`);
  }
}
/** The sessions of these executors whose process runs: a plugin that starts (again) connects to them. */
export async function liveOf(executors: string[]): Promise<Row[]> {
  const rows = (db.prepare("SELECT * FROM sessions WHERE target IS NOT NULL AND role != 'retired'").all() as Row[]).filter((r) => foreign(r) && executors.includes(r.executor) && !launching.has(r.id) && !closing.has(r.id));
  if (!rows.length) return [];
  const running = runningByScript(await readProcesses());
  return rows.filter((r) => running.has(r.id));
}
export const sessionRow = (id: string): Row | undefined => getRow(id);

// ---------- your-turn items raised by sessions ----------

interface Pending { item: QueueItem; resolve?: (body: unknown) => void; timer?: NodeJS.Timeout }
const pending = new Map<string, Pending>();
/** The last background request LazyWhale typed into each session, so its prompt isn't taken for yours. */
const autoSent = new Map<string, string>();

const KEPT = 'queue.answers';
const keepAnswers = () => kv.set(KEPT, [...pending.values()].map((p) => p.item).filter((i) => i.kind === 'answer'));
for (const item of kv.get<QueueItem[]>(KEPT) ?? []) pending.set(item.id, { item });
/**
 * Sessions whose reply you are waiting for, and since when (your own words went in then: from a card's reply box, or
 * relayed by LazyWhale chat). The end of the first turn that began after it is that reply. In the database: it was a flag
 * in memory that a restart lost, and that any message LazyWhale typed into the session cleared, so an approval sent while
 * the session worked on your question made its answer appear nowhere.
 */
const AWAIT = (id: string) => `awaiting.${id}`;
const awaitingSince = (id: string) => kv.get<string | null>(AWAIT(id)) ?? undefined;
/** The words of yours LazyWhale last typed into each session (from a card's reply box), to tell them from terminal typing. */
const youSent = new Map<string, { text: string; at: number }>();
/** Sessions in a turn that a message from LazyWhale started (a follow-up, an inbound message, an approval), not you. */
const autoTurn = new Set<string>();
/**
 * When each session's current turn began (its latest UserPromptSubmit). A message typed into a session that is mid-turn
 * waits in Claude Code's queue and runs as a turn of its own; the Stop that ends the earlier turn is not its reply. On
 * 11-20 that earlier reply was summed up as the answer to a relayed question, and the real answer (M-25's plan) never
 * reached the chat. A reply answers a message only when its turn began after the message was sent.
 */
const turnBegan = new Map<string, string>();
const turnIsAfter = (id: string, since: string | undefined) => { const b = turnBegan.get(id); return !b || !since || b >= since; };

/** Notes a message LazyWhale is about to type into a session (sendMessage). `notify`: his own words, whose reply he sees. */
export function noteSent(id: string, text: string, notify: boolean) {
  if (notify) { kv.set(AWAIT(id), now()); youSent.set(id, { text, at: Date.now() }); } else autoSent.set(id, text);
}

/**
 * Reply cards that only point at action cards ("A-221…A-228 are waiting for you") are done once none of those
 * actions waits any more. A reply that names no action is kept: it may say something else.
 */
export function pruneAnswers(): number {
  let n = 0;
  for (const [k, p] of pending) {
    if (p.item.kind !== 'answer') continue;
    const ids = [...new Set([...(p.item.body ?? '').matchAll(/\bA-\d+\b/g)].map((m) => m[0]))];
    if (!ids.length) continue;
    const waiting = db.prepare(`SELECT COUNT(*) AS c FROM actions WHERE state = 'pending' AND id IN (${ids.map(() => '?').join(',')})`).get(...ids) as { c: number };
    if (!waiting.c) { pending.delete(k); n++; }
  }
  if (n) { keepAnswers(); changed('queue'); }
  return n;
}

/** the user set a session card aside (a reply he has read). Screen prompts are not: the terminal still needs an answer. */
export function ignoreSessionItem(key: string) {
  if (isResult(key)) return seenResult(key);
  const kind = pending.get(key)?.item.kind;
  const had = pending.delete(key);
  if (had) { if (kind === 'answer') keepAnswers(); changed('queue'); }
  return had;
}

export const sessionQueue = (): QueueItem[] => [...pending.values()].map((p) => p.item).concat(resultQueue()).concat([...screenWaits.values()].filter((w) => w.item).map((w) => w.item!));

/** Drops every card of a task (its sessions are being torn down). */
export function clearTask(task: string) {
  seenRepliesOfTask(task);
  for (const [k, p] of pending) if (p.item.task === task) { clearTimeout(p.timer); p.resolve?.({}); pending.delete(k); }
  for (const [k, w] of screenWaits) if (w.item?.task === task) screenWaits.delete(k);
  keepAnswers();
  changed('queue');
}

/** Prompts that only the screen shows (a usage-limit menu, a y/n from a tool): a card after 15 s. */
const SCREEN_PROMPT = /Enter to confirm|Esc to cancel|Do you want to|trust this (?:folder|repository)|❯\s*\d+\.\s|\(y\/n\)/i;
const screenWaits = new Map<string, { since: number; item?: QueueItem }>();

function screenOptions(lines: string[]): QueueItem['options'] {
  const menu = lines.map((l) => /^\s*(?:❯\s*)?(\d)\.\s+(.+?)\s*$/.exec(l)).filter((m): m is RegExpExecArray => !!m);
  if (menu.length) return menu.map((m, i) => ({ id: `key:${m[1]}`, label: m[2]!.replace(/\s+\(esc\)$/i, ''), recommended: i === 0 && /yes/i.test(m[2]!) }));
  const text = lines.join('\n');
  if (/\(y\/n\)/i.test(text)) return [{ id: 'key:y', label: 'Yes (y)' }, { id: 'key:n', label: 'No (n)' }];
  if (/Enter to confirm/i.test(text)) return [{ id: 'key:Enter', label: 'Confirm (Enter)', recommended: true }, { id: 'key:Escape', label: 'Cancel (Esc)' }];
  return [];
}

export async function answerScreen(itemId: string, optionId?: string, text?: string): Promise<boolean> {
  const entry = [...screenWaits.entries()].find(([, w]) => w.item?.id === itemId);
  if (!entry) return false;
  const [sid, w] = entry;
  const target = getRow(sid)?.target;
  if (!target) return false;
  if (optionId?.startsWith('key:')) await sendKey(target, optionId.slice(4));
  else if (text?.trim()) {
    if (w.item?.options?.some((o) => /^key:\d$/.test(o.id))) { await sendKey(target, 'Escape'); await pause(700); }
    await sendText(target, text.trim());
  } else return false;
  screenWaits.delete(sid);
  update(sid, { state: 'working' });
  changed('queue');
  return true;
}

function watchScreen(s: SessionSummary, screen: string, busy: boolean) {
  // A card that came through a hook already stands for the prompt. Not a reply or a parked question (kind answer):
  // while one waited to be read, a session stopped at a menu (a usage limit) got no card at all.
  const hooked = [...pending.values()].some((p) => p.item.meta?.sessionId === s.id && p.item.kind !== 'answer');
  if (busy || hooked || !SCREEN_PROMPT.test(screen)) {
    if (screenWaits.delete(s.id)) changed('queue');
    return;
  }
  const w = screenWaits.get(s.id) ?? { since: Date.now() };
  screenWaits.set(s.id, w);
  if (w.item || Date.now() - w.since < 15_000) return;
  const lines = screen.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() && !/^[─━\s]+$/.test(l)).slice(-12);
  w.item = {
    id: `screen:${s.id}:${w.since}`, kind: 'screen', urgency: 1, task: s.task,
    title: tr('sessions.isStoppedAtA', { title: s.title }), command: lines.join('\n'), options: screenOptions(lines),
    body: tr('sessions.pickOneOrType'), source: s.title, createdAt: now(), meta: { sessionId: s.id },
  };
  changed('queue');
}

export function describeTool(tool: string, input: Record<string, unknown>): string {
  if (typeof input.command === 'string') return input.command;
  if (typeof input.file_path === 'string') return `${tool} ${input.file_path}`;
  if (typeof input.url === 'string') return `${tool} ${input.url}`;
  const s = JSON.stringify(input);
  return `${tool} ${s.length > 400 ? s.slice(0, 400) + '…' : s}`;
}

/** The HTTP hook endpoint. Returns the JSON body Claude Code receives. */
/**
 * A session LazyWhale started that began a new conversation in its own window (`/clear`) reports a new session id from
 * then on, and LazyWhale would no longer know it: no state, no cards, and the gate would hold its calls under no task.
 * Its transcript still starts with the name LazyWhale gave the session (`--name`, which begins with the task id), so the
 * new id is linked to that session: kv `sessions.alias` new → row id, and the row's transcript follows the new
 * conversation (a resume reopens that one).
 */
const ALIAS = 'sessions.alias';
const notAlias = new Set<string>();
export function adoptNewConversation(newId: string, cwd: string, transcript: string): string | null {
  // Only a real transcript file is opened (a named pipe would block the server; any other file is not one).
  if (notAlias.has(newId) || !transcript || !cwd || !transcriptOk(transcript)) return null;
  let head = '';
  try {
    const fd = openSync(transcript, 'r');
    try {
      // The first lines hold the session's start hooks, which are long: the name or the fork mark may come after them.
      const buf = Buffer.alloc(65536);
      const n = readSync(fd, buf, 0, buf.length, 0);
      head = buf.subarray(0, n).toString('utf8');
    } finally { closeSync(fd); }
  } catch { /* not written yet: try again on the next hook */ return null; }
  const title = /"customTitle":"((?:[^"\\]|\\.)+)"/.exec(head)?.[1] ?? null;
  const task = /^(M-\d+)\b/.exec(title ?? '')?.[1];
  let row = task ? (db.prepare("SELECT id FROM sessions WHERE target IS NOT NULL AND cwd = ? AND id != ? AND task = ? AND role != 'retired' ORDER BY updated_at DESC LIMIT 1").get(cwd, newId, task) as { id: string } | undefined) : undefined;
  // A branch of a session (a resume that Claude Code continues under a new id, as after a change of account) has
  // another name, but every message it took over names the conversation it came from.
  if (!row) {
    const from = /"forkedFrom":\{"sessionId":"([0-9a-f-]{36})"/.exec(head)?.[1];
    const parent = from ? kv.get<Record<string, string>>(ALIAS)?.[from] ?? from : null;
    if (parent && parent !== newId) row = db.prepare("SELECT id FROM sessions WHERE id = ? AND cwd = ? AND role != 'retired'").get(parent, cwd) as { id: string } | undefined;
  }
  if (!row) { notAlias.add(newId); return null; }
  kv.set(ALIAS, { ...(kv.get<Record<string, string>>(ALIAS) ?? {}), [newId]: row.id });
  keepSession(row.id); // the conversation it leaves
  db.prepare('UPDATE sessions SET transcript = ? WHERE id = ?').run(transcript, row.id);
  // What the gate recorded for the new id before it was known had no task: it belongs to this session's task.
  const of = db.prepare('SELECT task FROM sessions WHERE id = ?').get(row.id) as { task: string | null };
  if (of.task) {
    for (const a of db.prepare('SELECT id, class, target, account FROM actions WHERE session = ? AND task IS NULL').all(newId) as { id: string; class: string; target: string | null; account: string | null }[])
      db.prepare('UPDATE actions SET task = ?, session = ?, fingerprint = ? WHERE id = ?').run(of.task, row.id, fingerprint(of.task, a.class, a.target, a.account), a.id);
    changed('actions');
  }
  log.info(`session ${row.id.slice(0, 8)} (${of.task ?? task}) continues as conversation ${newId.slice(0, 8)}`);
  changed('sessions');
  return row.id;
}

/**
 * At start: a card that waits under no task, from a conversation LazyWhale does not know, is tried once against the
 * folders of the sessions it does know (the conversation's file lies beside the one it branched from).
 */
export function adoptStrays(): void {
  const strays = db.prepare("SELECT DISTINCT session FROM actions WHERE state = 'pending' AND task IS NULL AND session IS NOT NULL AND session NOT IN (SELECT id FROM sessions)").all() as { session: string }[];
  if (!strays.length) return;
  const known = db.prepare("SELECT DISTINCT cwd, transcript FROM sessions WHERE transcript IS NOT NULL AND role != 'retired'").all() as { cwd: string; transcript: string }[];
  for (const { session } of strays) {
    if (kv.get<Record<string, string>>(ALIAS)?.[session]) continue;
    for (const k of known) {
      const file = join(dirname(k.transcript), `${session}.jsonl`);
      if (existsSync(file) && adoptNewConversation(session, k.cwd, file)) break;
      notAlias.delete(session);
    }
  }
}

/** The first prompt of a session, which LazyWhale wrote, and not words the user typed. */
const isKickoff = (id: string, prompt: string) => {
  const start = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);
  try { return start(readFileSync(join(sessDir, `${id}.prompt`), 'utf8')) === start(prompt); } catch { return false; }
};

export async function onHook(event: string, body: Record<string, unknown>): Promise<unknown> {
  let id = String(body.session_id ?? '');
  if (typeof body.tool_name === 'string') body.tool_name = toolNow(body.tool_name);
  // A tool call that names no session is not let through unseen: the gate fails closed.
  if (!id && event === 'PreToolUse') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'LazyWhale action gate: this call carried no session id, so it was not let through. Try it again.' } };
  if (!id) return {};
  // A session on an added account names its transcript through that account's link to ~/.claude/projects: kept by its
  // real place, which outlives the account.
  const said = String(body.transcript_path ?? '');
  if (said.startsWith(accountsDir + '/')) body.transcript_path = said.slice(accountsDir.length + 1).replace(/^[^/]+\/projects(?=\/)/, config.claudeProjects);
  id = kv.get<Record<string, string>>(ALIAS)?.[id] ?? id;
  if (!getRow(id)) id = adoptNewConversation(id, String(body.cwd ?? ''), String(body.transcript_path ?? '')) ?? id;
  const row = getRow(id);
  // The gate holds for any session that carries LazyWhale's hooks, known or not (a session someone started by hand with
  // LazyWhale's settings file, say).
  if (event === 'PreToolUse') {
    const deny = (reason?: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
    const asked = String(body.tool_name ?? '');
    // A call through the primary account is judged as the connector call it stands for; the connector and report tools
    // of an added account are not used (core/accountConnector.ts).
    const call = unwrap(asked, (body.tool_input ?? {}) as Record<string, unknown>);
    if ('error' in call) return deny(call.error);
    const here = !!row && accountOf(id) === primaryId();
    // `connector` may name another account than the primary: its calls are its own, from any session.
    const as = call.account ? namedAccount(call) : null;
    if (as && 'error' in as) return deny(as.error);
    const no = !row || as?.email ? null : asked === CONNECTOR ? (here ? useOwn(call.tool) : null) : here ? null : notHere(asked);
    if (no) return deny(no);
    const r = await onPreToolUse(id, row?.task ?? null, call.tool, call.input, String(body.cwd ?? row?.cwd ?? '') || undefined, as?.email ?? null);
    if (r.decision !== 'allow') return deny(r.reason);
    if (asked === CONNECTOR) pass(id, call);
    // You have just approved exactly this: where Claude Code asks before each step, it does not ask for it a second time.
    if (r.approved && permissionLevel() !== 'all' && alone(call.tool, call.input)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'Approved in LazyWhale' } };
    return {};
  }
  const did = unwrap(String(body.tool_name ?? ''), (body.tool_input ?? {}) as Record<string, unknown>);
  if (event === 'PostToolUse') { if (!('error' in did)) onPostToolUse(id, did.tool, body.tool_response); return {}; }
  // A call that failed: an approved action's outcome, and for a GitHub rate refusal the approval comes back (gate.ts).
  if (event === 'PostToolUseFailure') { if (!('error' in did)) onToolFailure(id, did.tool, String(body.error ?? '')); return {}; }
  if (!row) return {};
  // The hook names the transcript; it is kept only when it is Claude Code's own file (it is read, shown and later deleted).
  if (body.transcript_path && body.transcript_path !== row.transcript && transcriptOk(String(body.transcript_path))) { keepSession(id); db.prepare('UPDATE sessions SET transcript = ? WHERE id = ?').run(String(body.transcript_path), id); }
  if (['Stop', 'UserPromptSubmit', 'SessionEnd'].includes(event)) {
    for (const [k, p] of pending) if (p.item.meta?.sessionId === id && p.item.meta?.timedOut) pending.delete(k);
  }

  if (event === 'Stop' || event === 'SessionEnd') setImmediate(() => keepSession(id));

  switch (event) {
    // After a compaction the same turn goes on: the session is not idle.
    case 'SessionStart': if (body.source !== 'compact') update(id, { state: 'idle' }); return {};
    case 'SessionEnd': update(id, { state: 'stopped' }); clearFor(id); return {};
    case 'UserPromptSubmit': {
      const paused = pausedWhy(id, row.task);
      if (paused) return { decision: 'block', reason: `LazyWhale: ${paused}` };
      turnBegan.set(id, now());
      turnOver.delete(id);
      const prompt = withoutBrief(String(body.prompt ?? ''));
      const auto = autoSent.get(id);
      // Whatever starts a turn, a "Claude is waiting for you" card from before it is answered or moot: the session is
      // working again. (It stayed up after an answer typed in the terminal, and sleep then parked it as a question.)
      if (pending.delete(`wait:${id}`)) changed('queue');
      if (auto && prompt.replace(/\s+/g, ' ').slice(0, 80) === auto.replace(/\s+/g, ' ').slice(0, 80)) {
        autoSent.delete(id); autoTurn.add(id);
        // Your words relayed by LazyWhale chat are your words: the session gets the list of its waiting cards with them,
        // as it does when you type in its terminal, so it can withdraw the ones your message settled.
        if (row.task && relayOf(row.task)) {
          update(id, { state: 'working' });
          const ctx = await waitingCardsContext(row.task);
          return ctx ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctx } } : {};
        }
      }
      else if (row.task) {
        autoTurn.delete(id);
        // Words typed into the terminal (not a lone slash command such as /model, not a LazyWhale message): the first one into
        // a task opened with "+" is its goal, and any of them puts a finished task back in progress.
        if (!/^LazyWhale\b/.test(prompt.trimStart()) && !/^\/\S+$/.test(prompt.trim())) void import('./tasks.ts').then((t) => { if (!isKickoff(id, prompt)) t.lifted(row.task!); t.fillBlank(row.task!, prompt); t.reopen(row.task!, 'you'); }).catch(quiet);
        void import('./tasks.ts').then((t) => t.markYouReplied(row.task!)).catch(quiet);
        // Typed by him in the terminal: activity for follow-up. A LazyWhale message that slipped past the check above (it
        // did for a session that had just been resumed) must not count, or the follow-up count never grows.
        if (!/^LazyWhale\b/.test(prompt.trimStart())) void import('./follow.ts').then((f) => f.touched(row.task!)).catch(quiet);
        dropRelay(row.task);
        // He is talking to this session: its earlier reply card is answered.
        let cleared = false;
        for (const [k, p] of pending) if (p.item.kind === 'answer' && p.item.meta?.sessionId === id) { pending.delete(k); cleared = true; }
        if (cleared) { keepAnswers(); changed('queue'); }
        // Typed in the terminal: he reads the answer there, so no card waits for it, and what the session said before
        // is read. Words he sent from a card arrive here the same way and are not that: they are the ones just noted
        // (several queued ones are pasted as one prompt, so also anything that comes within moments of one).
        const sent = youSent.get(id);
        const fromCard = !!sent && (prompt.replace(/\s+/g, ' ').slice(0, 80) === sent.text.replace(/\s+/g, ' ').slice(0, 80) || Date.now() - sent.at < 30_000);
        youSent.delete(id);
        if (!fromCard && !/^LazyWhale\b/.test(prompt.trimStart())) { kv.set(AWAIT(id), null); seenForSession(id); }
        update(id, { state: 'working' });
        // Plus what a plugin wants every prompt of this task to carry (its branch names, so a long conversation cannot
        // lose them): asked on the bus, nothing when no plugin answers.
        const ctx = [await waitingCardsContext(row.task), busAsk<string | null>('prompt.note', row.task)].filter(Boolean).join('\n');
        return ctx ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctx } } : {};
      }
      update(id, { state: 'working' });
      return {};
    }
    case 'Stop': {
      const last = String(body.last_assistant_message ?? '').trim();
      bgCache.delete(id);
      const bg = row.target ? await backgroundWork(toSummary(row)) : { shells: 0, agents: 0 };
      turnOver.add(id);
      update(id, { state: bg.shells || bg.agents ? 'working' : 'idle', last_text: last.slice(0, 2000) });
      turnEnded(id);
      // What it declared but the gate could not hold (a deploy job started in the browser) becomes a card now, or nobody could approve it.
      try { holdUnseen(id, row.task ?? null); } catch (e) { log.warn(`holdUnseen failed for ${id}`, e); }
      // The turn answers LazyWhale's re-check request: each card gets the session's line.
      if (row.task && last && recheckReply(row.task, last)) return {};
      // The turn answers a message relayed by the task's LazyWhale chat: the reply goes back to that chat. A turn that began
      // before the message was relayed is an earlier one; the relay waits for the turn that carries it.
      const relay = row.task && last ? relayOf(row.task) : undefined;
      // A conclusion recorded in this turn (report_done) is the card; the words that end the turn repeat it.
      const concluded = (since: string) => !!row.task && doneSince(row.task, since);
      // Said at the end of a turn that no card will show: one line on the task's timeline, so it is not only in the
      // terminal. Not for a kept-awake task, whose turns end every few minutes.
      const toTimeline = () => {
        if (!row.task || !last || (db.prepare('SELECT resident FROM tasks WHERE id = ?').get(row.task) as { resident: number } | undefined)?.resident) return;
        void import('./tasks.ts').then((t) => t.taskEvent(row.task!, 'reply', tr('sessions.theSessionSaid'), last.slice(0, 600))).catch(quiet);
      };
      if (relay && row.task && turnIsAfter(id, relay.since)) {
        const cards = (db.prepare("SELECT COUNT(*) AS n FROM actions WHERE task = ? AND state = 'pending' AND created_at >= ?").get(row.task, relay.since) as { n: number }).n
          + (db.prepare("SELECT COUNT(*) AS n FROM asks WHERE task = ? AND status = 'open' AND created_at >= ?").get(row.task, relay.since) as { n: number }).n;
        // The same turn answers what you sent it before the turn began, from a card as well.
        const asked = awaitingSince(id);
        if (asked && turnIsAfter(id, asked)) kv.set(AWAIT(id), null);
        autoTurn.delete(id);
        if (cards) toTimeline();
        void relayReply(row.task, last, cards, { began: turnBegan.get(id), session: id, skipCard: concluded(relay.since) });
        return {};
      }
      const asked = awaitingSince(id);
      if (asked && turnIsAfter(id, asked)) {
        kv.set(AWAIT(id), null);
        autoTurn.delete(id);
        if (!last) return {};
        // A reply whose turn put cards on his page ("8 approvals are waiting for you") would remind him twice. The cards
        // carry the decision; the reply rides on them as the session's note and is on the timeline, so nothing in it is
        // lost. A reply that made no card gets a result card (results.ts), with the links the turn produced.
        const made = row.task ? [
          ...(db.prepare("SELECT id FROM actions WHERE task = ? AND state = 'pending' AND created_at >= ?").all(row.task, asked) as { id: string }[]).map((r) => `action:${r.id}`),
          ...(db.prepare("SELECT id FROM asks WHERE task = ? AND status = 'open' AND created_at >= ?").all(row.task, asked) as { id: string }[]).map((r) => `ask:${r.id}`),
        ] : [];
        if (made.length && row.task) {
          kv.set(`turnNote.${row.task}`, { text: last.slice(0, 4000), at: now(), cards: made });
          toTimeline();
          changed('queue');
        } else if (!concluded(asked)) {
          addResult({ task: row.task, session: id, kind: 'reply', title: tr('common.agentReplied'), body: last, links: linksOf({ task: row.task, since: asked, text: last }) });
        }
        return {};
      }
      // A turn LazyWhale started (a follow-up, an inbound message, an approval): nobody waits for its last words on a card.
      if (autoTurn.delete(id)) toTimeline();
      return {};
    }
    case 'Notification': {
      const type = String(body.notification_type ?? '');
      if (type === 'idle_prompt' || type === 'permission_prompt') return {};
      const key = `wait:${id}`;
      update(id, { state: 'waiting' });
      pending.set(key, { item: { id: key, kind: 'question', urgency: 1, task: row.task, title: String(body.title ?? tr('common.claudeIsWaitingFor')), body: String(body.message ?? ''), source: row.title, createdAt: now(), meta: { sessionId: id, openTerminal: true } } });
      changed('queue');
      return {};
    }
    case 'PermissionRequest': {
      // Before each step where that was chosen; without it still for some commands (an rm -rf on a variable path, …).
      const tool = String(body.tool_name ?? 'tool');
      const input = (body.tool_input ?? {}) as Record<string, unknown>;
      const cwd = String(body.cwd ?? row.cwd ?? ''), own = letsThrough(tool, input, cwd, row.cwd || cwd);
      if (own.yes) return LET_THROUGH;
      const key = `perm:${id}:${randomUUID().slice(0, 8)}`;
      update(id, { state: 'waiting' });
      // Claude's multiple-choice questions arrive as a permission request for AskUserQuestion: the card shows the
      // questions themselves and its answers go back as the tool's `answers`, so the terminal never asks. Before
      // this the card only offered Allow / Reject and every choice had to be made in the terminal.
      const later = laterRules(body.permission_suggestions);
      const questions = tool === 'AskUserQuestion' && Array.isArray(input.questions) && input.questions.length ? input.questions as { question?: string }[] : null;
      return new Promise((resolve) => {
        pending.set(key, {
          item: questions ? {
            id: key, kind: 'permission', urgency: 1, task: row.task,
            title: questions.length === 1 ? tr('sessions.claudeAsksYouA') : tr('sessions.claudeAsksYouQuestions', { n: questions.length }),
            body: questions.map((x) => String(x.question ?? '')).filter(Boolean).join('\n'), source: row.title, createdAt: now(),
            meta: { sessionId: id, tool, questions, askInput: input },
          } : {
            id: key, kind: 'permission', urgency: 1, task: row.task, title: tr('sessions.needsYourPermission', { tool }),
            command: describeTool(tool, input), source: row.title, createdAt: now(),
            ...(own.risk || later ? { body: [own.risk && riskWords(own.risk), later && tr('sessions.notAskedAgainFor', { what: later.says })].filter(Boolean).join('\n') } : {}),
            options: [{ id: 'allow', label: tr('sessions.allow'), recommended: true }, ...(later ? [{ id: 'allow-session', label: tr('sessions.allowAndDontAsk') }] : []), { id: 'deny', label: tr('common.reject') }],
            meta: { sessionId: id, tool, ...(later ? { later: later.updates } : {}), cwd, input },
          },
          resolve,
          timer: setTimeout(() => {
            const p = pending.get(key);
            if (p) pending.set(key, { item: { ...p.item, options: undefined, body: tr('common.timedOutAnswerIn'), meta: { ...p.item.meta, timedOut: true } } });
            changed('queue');
            resolve({});
          }, 1790_000),
        });
        changed('queue');
      });
    }
    default: return {};
  }
}

function clearFor(sessionId: string) {
  for (const [k, p] of pending) if (p.item.meta?.sessionId === sessionId && p.item.kind !== 'answer') { clearTimeout(p.timer); p.resolve?.({}); pending.delete(k); }
  changed('queue');
}

/** Resolves a session-raised item. Returns false when the id isn't one of ours. */
export async function resolveSessionItem(itemId: string, optionId?: string, text?: string): Promise<boolean> {
  // A result card: Seen, or your words carry on from it in its session (which makes it read).
  if (isResult(itemId)) {
    const r = resultOf(itemId);
    if (!r) return false;
    seenResult(itemId);
    if (text?.trim() && r.session) await sendOrQueue(r.session, text.trim());
    else if (text?.trim() && r.task) await import('./tasks.ts').then((t) => t.sendToTask(r.task!, text.trim()));
    return true;
  }
  const p = pending.get(itemId);
  if (!p) return false;
  pending.delete(itemId);
  clearTimeout(p.timer);
  if (p.item.kind === 'answer') keepAnswers();
  const sid = String(p.item.meta?.sessionId ?? '');
  if (p.item.meta?.timedOut) { changed('queue'); return true; }
  if (p.item.kind === 'permission' && p.item.meta?.questions) {
    // Answers: { question text: chosen label (several joined with ", ") or the user's own words }. "terminal" (or
    // nothing usable) gives no decision, so Claude shows its own question prompt in the terminal instead.
    let answers: Record<string, string> | null = null;
    try { if (optionId === 'answers' && text) answers = JSON.parse(text) as Record<string, string>; } catch { answers = null; }
    if (answers && (typeof answers !== 'object' || Array.isArray(answers) || !Object.keys(answers).length)) answers = null;
    const input = p.item.meta.askInput as Record<string, unknown>;
    p.resolve?.(optionId === 'deny' ? { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: text?.trim() || 'Dismissed from LazyWhale.' } } }
      : answers ? { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { ...input, answers } } } } : {});
    if (sid && (answers || optionId === 'deny')) update(sid, { state: 'working' });
  } else if (p.item.kind === 'permission') {
    const later = optionId === 'allow-session' ? p.item.meta?.later as object[] | undefined : undefined;
    const allow = optionId === 'allow' || !!later;
    p.resolve?.({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: allow ? { behavior: 'allow', ...(later ? { updatedPermissions: later } : {}) } : { behavior: 'deny', message: text?.trim() || 'Denied from LazyWhale.' } } });
    if (sid) update(sid, { state: 'working' });
  } else if ((p.item.kind === 'question' || p.item.kind === 'answer') && (text?.trim() || optionId) && sid) {
    // On a parked prompt the reply says what it answers: the prompt itself was gone when the session went to sleep.
    const parked = p.item.meta?.parked;
    const said = text?.trim() || optionId || '';
    await sendOrQueue(sid, parked ? `You were put to sleep while waiting for ${ME} on:\n${String(parked)}\n${ME}'s answer: ${said}\nCarry on from where you were (check first whether anything changed meanwhile).` : said);
  }
  changed('queue');
  return true;
}

/**
 * When the user talks to a task's session directly, the cards it left on his page may be answered or moot. The session
 * knows best, so it gets the list and withdraws what no longer applies.
 */
async function waitingCardsContext(task: string): Promise<string | null> {
  const [{ pendingFor }, { openAsksFor }] = await Promise.all([import('./gate.ts'), import('./mcpApi.ts')]);
  const actions = pendingFor(task);
  const asks = openAsksFor(task);
  if (!actions.length && !asks.length) return null;
  return `LazyWhale: ${ME} wrote this to you directly. These cards from this task are still waiting on their LazyWhale page:
${[...actions.map((a) => `- action ${a.id} (${a.cls}): ${a.summary}`), ...asks.map((q) => `- question ${q.id}: ${q.question}`)].join('\n')}
If their message answers one, replaces it, or makes it moot, take that card back now: withdraw_action for an action, withdraw_question for a question (if that tool isn't listed yet, say in your reply which cards they can ignore). If what you want to send changes, make the call again with the new content instead. Leave the cards that still need them.`;
}

/** Whether Claude Code runs in this session, with a few seconds for a window that was only just opened. */
async function startedSoon(id: string): Promise<boolean> {
  for (let i = 0; i < 10; i++) { if (await claudeRunning(id)) return true; await pause(500); }
  return false;
}

/** The session that goes on with this one's task: itself, unless another agent took over. What is sent to the old one goes there. */
export function currentId(id: string): string {
  for (let r = getRow(id); r?.role === 'retired' && r.next; r = getRow(id)) id = r.next;
  return id;
}
/** The choice changed since this session's last turn began: the task's next message goes to the chosen one. */
const oldRole = (id: string) => kv.get<boolean>('chat.oldRole.' + id);
const movesOn = (r: Row) => !!r.task && r.role === 'worker'
  && ((db.prepare('SELECT executor FROM tasks WHERE id = ?').get(r.task) as { executor: string } | undefined)?.executor !== r.executor || onOldApi(r) || modelChanged(r));
/** Claude sessions whose turn is over, though commands they started may still run (their state is then still "working"). */
const turnOver = new Set<string>();
/**
 * It is answering right now. What only runs in the background does not count: a server left running would hold the task
 * on the old agent for ever. After a restart of LazyWhale the turn's end may have been missed, so the screen is asked.
 */
async function midReply(r: Row): Promise<boolean> {
  if (r.state !== 'working') return false;
  if (foreign(r)) return true;
  if (turnOver.has(r.id) || !r.target) return false;
  if (turnBegan.has(r.id)) return true;
  const s = (await tmux(['capture-pane', '-p', '-t', r.target, '-S', '-12'])).stdout;
  return s.split('\n').some((l) => SPINNER.test(l)) || /esc to interrupt/i.test(s);
}
/** That reply ends where it began; what is written meanwhile waits for its end, and then goes once, to the chosen one. */
const waitsForReply = async (id: string) => { const r = getRow(id); return !!r && movesOn(r) && midReply(r); };
class StillReplying extends Error {}
/** A turn ended: what waited for that goes on now, not at the next round. A moment later, so the hook that says so can return first. */
const turnEnded = (id: string) => { if (queuedFor(id).length) setTimeout(() => void deliverQueued().catch(quiet), 300).unref(); };
const onOldApi = (r: Row) => runsApis(r.executor) && !!r.api && r.api !== taskApi()?.id;
/** Claude Code and an agent in LazyWhale's sandbox are told of a tool added or taken away; another (Codex) reads them at its start only. */
const onOldTools = (r: Row) => foreign(r) && !!r.tools && r.tools !== toolsStamp(r.task);

/** Typed into a task whose agent ran out in the middle of its work, once another one goes on. */
const CUT_SHORT = `LazyWhale: the agent that worked on this task had no quota left and stopped in the middle; ${ME} chose another one. Carry on from where it stands.`;
/** After the choice of agent changed: the tasks the old one left in the middle go on by themselves, the others at their next message. */
export async function carryOn(): Promise<void> {
  failedSends.clear();
  const tasks = await import('./tasks.ts');
  for (const s of listSessions()) {
    const row = getRow(s.id);
    if (!row?.task || row.role !== 'worker' || row.state === 'working' || !(tasks.changesAgent(row) || onOldApi(row))) continue;
    const cut = foreign(row) ? cutShort().includes(row.id) : refused(row).length > 0;
    markCut(row.id, false);
    if (cut) queueMessage(row.id, { text: CUT_SHORT, notify: true });
  }
  await deliverQueued();
}

/**
 * Types a message into a session. `notify`: show its reply as an answer card (off for LazyWhale's own messages).
 * 'kept': the session still answers on the agent used before, so the message waits for the end of that reply
 * (`kept`: it is such a message already; then it throws).
 */
export async function sendMessage(id: string, text: string, opts: { notify?: boolean; action?: string; kept?: boolean } = {}): Promise<'kept' | void> {
  id = currentId(id);
  const notPaused = () => { const paused = pausedWhy(id, getRow(id)?.task ?? null); if (paused) throw new Error(paused); };
  notPaused();
  while (closing.has(id)) await pause(200);
  // From here until it is typed in, no round puts the session to sleep.
  sending.set(id, (sending.get(id) ?? 0) + 1);
  try { return await sendNow(id, text, opts, notPaused); } finally { const n = sending.get(id)! - 1; if (n) sending.set(id, n); else sending.delete(id); }
}
async function sendNow(id: string, text: string, opts: { notify?: boolean; action?: string; kept?: boolean }, notPaused: () => void): Promise<'kept' | void> {
  // Another agent was chosen since: the task goes on there, and this message is the first thing it gets.
  const to = getRow(id);
  if (to?.task && to.role === 'worker') {
    const busy = await midReply(to);
    if (!busy) await settle();
    const tasks = await import('./tasks.ts'), under = tasks.handingOver(to.task);
    if (under) { await under.catch(quiet); return sendMessage(id, text, opts); }
    if (busy && movesOn(to)) {
      if (opts.kept) throw new StillReplying();
      queueMessage(id, { text, notify: opts.notify !== false, action: opts.action });
      changed('sessions');
      return 'kept';
    }
    if (!busy && tasks.changesAgent(to)) return tasks.handOver(id, text, opts.notify !== false);
    // The same agent on another model API, or one that does not know the tools there are now: it starts again with its conversation.
    if (to.target && !busy && (onOldApi(to) || onOldTools(to) || oldRole(to.id) || (to.executor !== 'codex' && (modelChanged(to) || (foreign(to) && onOldStandard(to, await standardModel(to.executor))))))) await sleepRow(to);
  }
  if (isResumable(id)) await resumeSession(id).then(async (s) => { if (s.target) await ready(id, s.target, 90_000); });
  const row = getRow(id);
  if (row && foreign(row)) return sendForeign(row, text, opts.notify !== false);
  if (!row?.target) throw new Error(tr('sessions.thisSessionIsNot'));
  // Text typed into a window where Claude Code has quit would run as a shell command, and into its trust question would
  // pick an answer: it is started again once, and the message is refused (kept by the queue) when that did not help.
  if (!(await startedSoon(id)) && !(await resumeSession(id).then(async (s) => { if (s.target) await waitReady(s.target, 90_000); return startedSoon(id); }))) {
    throw new Error(tr('sessions.claudeCodeIsNot'));
  }
  const asksTrust = async () => trustPrompt((await tmux(['capture-pane', '-p', '-t', row.target!])).stdout);
  if ((await asksTrust()) && !(await waitReady(row.target)) && (await asksTrust())) throw new Error(tr('sessions.claudeCodeAsksWhether'));
  notPaused(); // again: waking it can take over a minute
  turnOver.delete(id);
  await sendText(row.target, text, () => { noteSent(id, text, opts.notify !== false); pending.delete(`wait:${id}`); });
  update(id, { state: 'working' });
}

/** A message to a session that is not Claude's: through its plugin, with what the UserPromptSubmit hook adds for Claude. */
export async function sendForeign(at: Row | string, text: string, notify: boolean) {
  const row0 = typeof at === 'string' ? getRow(at)! : at;
  await starting.get(row0.id);
  if (!(await claudeRunning(row0.id))) await resumeSession(row0.id);
  const row = getRow(row0.id)!;
  noteSent(row.id, withoutBrief(text), notify);
  markCut(row.id, false);
  pending.delete(`wait:${row.id}`);
  const h = await onHook('UserPromptSubmit', { session_id: row.id, prompt: text }) as { decision?: string; reason?: string; hookSpecificOutput?: { additionalContext?: string } };
  if (h.decision === 'block') throw new Error(h.reason);
  await deliver(row, text, h.hookSpecificOutput?.additionalContext);
}

export async function interrupt(id: string) {
  const row = getRow(id);
  if (row && foreign(row)) return interruptIt(row);
  if (!row?.target) throw new Error(tr('sessions.thisSessionIsNotRunning'));
  await sendKey(row.target, 'Escape');
  void stoppedNow(id, row.target).catch(() => {});
}

/**
 * Claude Code has no hook for a turn you stopped, and pollActivity waits 20 s before it calls a quiet session idle. So
 * after Stop its screen is looked at at once: idle when it shows no work twice in a row (a message that waited may start
 * the next turn). Still at work, or asking something, or not sure after 6 s: left to pollActivity.
 */
async function stoppedNow(id: string, target: string) {
  for (let i = 0, quiet = 0; i < 12; i++) {
    await pause(500);
    const s = getSession(id);
    if (s?.state !== 'working' || s.target !== target) return;
    const r = await tmux(['capture-pane', '-p', '-t', target]);
    if (r.code !== 0) return;
    const busy = r.stdout.split('\n').some((l) => SPINNER.test(l)) || /esc to interrupt|Do you want to|Yes, and don't ask|❯\s*1\.\s/i.test(r.stdout);
    quiet = busy ? 0 : quiet + 1;
    if (quiet < 2) continue;
    const bg = await backgroundWork(s);
    if (bg.shells || bg.agents || getSession(id)?.state !== 'working') return;
    lastBusy.delete(id);
    turnOver.add(id);
    update(id, { state: 'idle' });
    turnEnded(id);
    return;
  }
}

// ---------- transcript → chat messages ----------

export interface Block { type: string; text?: string; name?: string; input?: Record<string, unknown>; content?: unknown; is_error?: boolean }
export interface Entry {
  type?: string; isSidechain?: boolean; isMeta?: boolean; isCompactSummary?: boolean; timestamp?: string; message?: { role?: string; content?: string | Block[] };
  /** What you typed while the agent was at work is stored this way, not as a user entry. */
  attachment?: { type?: string; prompt?: string | Block[]; origin?: { kind?: string } };
}

const KINDS: Record<string, StepKind> = {
  Bash: 'run', Read: 'read', NotebookRead: 'read', Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Grep: 'search', Glob: 'search', LS: 'search', ToolSearch: 'search', WebFetch: 'web', WebSearch: 'web', Agent: 'agent', Task: 'agent',
};
/** One step for the chat: what sort it is, what the agent says it is for, and the call itself. */
export function stepOf(tool: string, input: Record<string, unknown>): { text: string; kind: StepKind; what?: string } {
  const text = describeTool(tool, input);
  const own = /^mcp__(.+?)__(.+)$/.exec(tool);
  const what = typeof input.description === 'string' && input.description.trim() ? input.description.trim()
    : own ? `${serverNow(own[1]!) === 'lazywhale' ? 'LazyWhale' : own[1]!.replace(/^claude_ai_/, '')}: ${own[2]!}`.replace(/_/g, ' ') : undefined;
  return { text: text.length > 300 ? `${text.slice(0, 300)}…` : text, kind: KINDS[tool] ?? 'other', ...(what ? { what: what.slice(0, 160) } : {}) };
}

/** A message as the person wrote it: without what Claude Code wraps around or adds to it. '' when nothing of theirs is left. */
export const asTyped = (text: string) => {
  const t = withoutBrief(text).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<\/?pasted_content[^>]*>/g, '').trim();
  return /^<(command-|local-command|task-notification)/.test(t) ? '' : t;
};

interface PastedPicture { type: string; source?: { type?: string; media_type?: string; data?: string } }
const PICTURE = /^image\/(png|jpeg|gif|webp)$/;
/** The pictures you pasted with a message; not those a tool gave back. */
function picturesIn(e: Entry): PastedPicture[] {
  const c: unknown = e.type === 'user' ? e.message?.content : e.type === 'attachment' && e.attachment?.type === 'queued_command' ? e.attachment.prompt : null;
  return Array.isArray(c) ? (c as PastedPicture[]).filter((b) => b.type === 'image' && b.source?.type === 'base64' && PICTURE.test(b.source.media_type ?? '') && !!b.source.data) : [];
}
/** One of them, by where its line starts in the transcript. */
export function pastedPicture(id: string, at: number, i: number): { type: string; data: Buffer } | null {
  const row = getRow(id), file = row && !foreign(row) ? readableTranscript(row.transcript) : null;
  if (!file || !Number.isSafeInteger(at) || at < 0) return null;
  const size = statSync(file).size;
  for (let span = MB; at < size; span *= 4) {
    const line = linesFrom(file, at, Math.min(size, at + span), false).lines[0];
    if (line === undefined) { if (at + span >= size || span >= 64 * MB) return null; continue; }
    try {
      const e = JSON.parse(line) as Entry;
      const p = e.isSidechain || e.isMeta ? undefined : picturesIn(e)[i];
      return p ? { type: p.source!.media_type!, data: Buffer.from(p.source!.data!, 'base64') } : null;
    } catch { return null; } // not the start of a line
  }
  return null;
}

/** `lines` start at byte `at0` of the transcript. A message's number comes from where its line is, so it is the same however much of the file was read. */
export function toMessages(sessionId: string, lines: string[], at0: number): SessionMessage[] {
  const out: SessionMessage[] = [];
  let next = at0;
  for (const line of lines) {
    const start = next;
    next += Buffer.byteLength(line) + 1;
    if (!line.trim()) continue;
    let e: Entry;
    try { e = JSON.parse(line); } catch { continue; }
    let n = 0;
    const push = (role: SessionMessage['role'], text: string, step?: Pick<SessionMessage, 'kind' | 'what' | 'pictures'>) => { out.push({ sessionId, seq: start * 64 + Math.min(n++, 63), role, text, at: e.timestamp ?? now(), ...step }); };
    // Pictures pasted in the terminal are in the line itself ([Image #2] in the text); they go with its first words.
    let pictures = picturesIn(e).map((_, i) => `api/sessions/${encodeURIComponent(sessionId)}/pictures/${start}/${i}`);
    const typed = (text: string) => {
      const t = asTyped(text), note = /^\[Request interrupted by user/.test(t);
      if (!t && !pictures.length) return;
      push(note ? 'note' : 'user', t, !note && pictures.length ? { pictures } : undefined);
      if (!note) pictures = [];
    };
    if (e.isSidechain || e.isMeta || e.isCompactSummary) continue;
    if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && e.attachment.origin?.kind === 'human') {
      const p = e.attachment.prompt;
      typed(typeof p === 'string' ? p : (p ?? []).map((b) => b.text ?? '').join('\n'));
      continue;
    }
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    const content = e.message?.content;
    if (typeof content === 'string') { if (e.type === 'user') typed(content); else if (content.trim()) push('assistant', content); continue; }
    if (pictures.length && !content?.some((b) => b.type === 'text' && b.text?.trim())) typed('');
    for (const b of content ?? []) {
      if (b.type === 'text' && b.text?.trim()) {
        if (e.type === 'user') typed(b.text); else push('assistant', b.text);
      } else if (b.type === 'tool_use') {
        const { text, ...step } = stepOf(b.name ?? 'tool', b.input ?? {});
        push('tool', text, step);
      } else if (b.type === 'tool_result' && b.is_error) {
        // A gate refusal reads as a tool error: show it so the chat says why the call didn't happen.
        const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? (b.content as Block[]).map((x) => x.text ?? '').join(' ') : '';
        if (/LazyWhale action gate|LazyWhale 硬性规则|LazyWhale 硬规则|LazyWhale hard rule/.test(t)) push('note', t.length > 1500 ? `${t.slice(0, 1500)}…` : t);
      }
    }
  }
  return out;
}

/**
 * A transcript's text; only its last 64 MB when it is larger. A resident session's transcript grows without end
 * (the on-call watch's reached 654 MB on 11-16), and Node cannot hold more than 512 MB in one string.
 */
function readTranscript(file: string, max = 64 * 1024 * 1024): string {
  const size = statSync(file).size;
  if (size <= max) return readFileSync(file, 'utf8');
  const fd = openSync(file, 'r');
  const buf = Buffer.alloc(max);
  readSync(fd, buf, 0, max, size - max);
  closeSync(fd);
  const text = buf.toString('utf8');
  return text.slice(text.indexOf('\n') + 1);
}

/** The whole lines of a file between two bytes, and where they start and end. `cut`: `from` can be inside a line, whose rest is left out. */
export function linesFrom(file: string, from: number, to: number, cut: boolean): { lines: string[]; at: number; end: number } {
  const fd = openSync(file, 'r');
  const buf = Buffer.alloc(to - from);
  try { readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
  const first = cut && from > 0 ? buf.indexOf(10) + 1 : 0, last = buf.lastIndexOf(10) + 1;
  if (last <= first) return { lines: [], at: from + first, end: from + first };
  return { lines: buf.toString('utf8', first, last - 1).split('\n'), at: from + first, end: from + last };
}

const MB = 1024 * 1024;
/** Where the last line that is written out ends. */
function lastLineEnd(file: string, size: number): number {
  for (let span = 64 * 1024; ; span *= 8) {
    const from = Math.max(0, size - span), { lines, end } = linesFrom(file, from, size, true);
    if (lines.length || from === 0) return end;
  }
}
/**
 * The last `count` things said in a session, with the steps between them, oldest first. Read from the end of the
 * transcript, no more than needed: a long task's is hundreds of MB, nearly all of it tool output.
 */
export function readMessages(id: string, count = 60): SessionMessage[] {
  const row = getRow(id), own = readOwn(id, count);
  if (!row?.prev || !getRow(row.prev)) return own;
  // Another agent had it before: for the user it is one conversation, with a small line where it changed hands.
  const missing = count - own.filter((m) => m.role === 'user' || m.role === 'assistant').length;
  const before = missing > 0 ? readMessages(row.prev, missing) : [];
  const line: SessionMessage = { sessionId: id, seq: 0, role: 'note', text: tr('sessions.goesOnFromHere', { agent: kv.get<string>(BEGAN(id)) ?? nameOf(row) }), at: row.created_at };
  // Numbers below this session's own, so the page keeps them in order.
  return [...(missing > 0 ? [...before, line] : []).map((m, i, a) => ({ ...m, sessionId: id, seq: i - a.length })), ...own];
}
function readOwn(id: string, count: number): SessionMessage[] {
  const row = getRow(id);
  if (row && foreign(row)) return messagesOf(id);
  const file = readableTranscript(row?.transcript);
  if (!file) return [];
  const size = statSync(file).size;
  for (let span = 2 * MB; ; span *= 4) {
    const from = Math.max(0, size - Math.min(span, 64 * MB));
    const { lines, at } = linesFrom(file, from, size, true);
    const all = toMessages(id, lines, at);
    let left = count, i = all.length;
    while (i > 0 && left > 0) if (['user', 'assistant'].includes(all[--i]!.role)) left--;
    if (left === 0 || from === 0 || span >= 64 * MB) return all.slice(i);
  }
}

/*
 * The conversation of a session someone has open is sent on as it is written. Only of those: every open task writes
 * a transcript, and reading them all for nobody costs more than the rest of LazyWhale. The page says every 20 s that
 * it still shows the session (followMessages); a minute without that and it is let go.
 */
const followed = new Map<string, { until: number; file: string | null; at: number; /** The page has asked for what was there. */ asked: boolean; watch: FSWatcher | null }>();
let sweep: NodeJS.Timeout | null = null;

export function followMessages(id: string) {
  const row = getRow(id);
  if (!row || foreign(row)) return; // the others send theirs as they come (core/executors.ts)
  const f = followed.get(id);
  if (f) f.until = Date.now() + 60_000; else followed.set(id, { until: Date.now() + 60_000, file: null, at: 0, asked: false, watch: null });
  readNew(id);
  followed.get(id)!.asked = true;
  sweep ??= setInterval(() => { for (const x of followed.keys()) readNew(x); }, 2000);
}
export const followedSessions = () => [...followed.keys()];

function readNew(id: string) {
  const f = followed.get(id)!;
  if (Date.now() > f.until) {
    f.watch?.close();
    followed.delete(id);
    if (!followed.size && sweep) { clearInterval(sweep); sweep = null; }
    return;
  }
  try {
    const file = getRow(id)?.transcript ?? null;
    if (!file || !existsSync(file)) return;
    const size = statSync(file).size;
    // From here on: the page asks for what is there already after it said it follows. Another or a shorter file: it asks again.
    if (f.file !== file || size < f.at) {
      f.watch?.close();
      const again = f.asked;
      Object.assign(f, { file, at: lastLineEnd(file, size), watch: null });
      if (again) broadcast({ type: 'session-messages', id });
      let timer: NodeJS.Timeout | undefined;
      try { f.watch = watch(file, () => { clearTimeout(timer); timer = setTimeout(() => { if (followed.get(id) === f) readNew(id); }, 50); }); f.watch.on('error', () => { f.watch?.close(); f.watch = null; }); } catch { /* the sweep covers it */ }
      return;
    }
    if (size === f.at) return;
    const got = linesFrom(file, f.at, size, false);
    f.at = got.end;
    for (const m of toMessages(id, got.lines, got.at)) broadcast({ type: 'session-message', data: m });
  } catch (e) { log.warn(`transcript of ${id} not read`, e); }
}

// ---------- live activity (the spinner line in the session's tmux pane) ----------

let activity: SessionActivity[] = [];
export const currentActivity = () => activity;
const lastBusy = new Map<string, number>();

const bounceSeen = new Map<string, number>();
/** The end of a session's transcript, one parsed line at a time. */
function* lastEntries(file: string | null, lines: number): Generator<Record<string, unknown>> {
  if (!file || !existsSync(file)) return;
  for (const l of readTranscript(file, 2 * 1024 * 1024).split('\n').slice(-lines)) { try { yield JSON.parse(l) as Record<string, unknown>; } catch { /* a line cut in half */ } }
}
const unpasted = (text: string) => text.replace(/^\s*<pasted_content[^>]*>\s*/, '').replace(/\s*<\/pasted_content[^>]*>\s*$/, '');
/**
 * The messages a working session was sent and has not read yet: Claude Code keeps them in a queue that ends with its
 * process, and writes to the transcript what goes in and out. Notices of its own background commands are left out.
 */
function unreadMessages(row: Row): string[] {
  let queue: string[] = [];
  const notice = (t: string) => t.startsWith('<task-notification');
  for (const d of lastEntries(row.transcript, 5000)) {
    if (d.type !== 'queue-operation') continue;
    const text = typeof d.content === 'string' ? d.content : '';
    if (d.operation === 'enqueue') queue.push(text);
    else if (d.operation === 'popAll') queue = [];
    else {
      // What a dequeue takes is not named: messages go before notices.
      const i = d.operation === 'remove' ? queue.indexOf(text) : Math.max(0, queue.findIndex((t) => !notice(t)));
      if (i >= 0) queue.splice(i, 1);
    }
  }
  return queue.filter((t) => t.trim() && !notice(t)).map(unpasted);
}
/** The request a usage limit refused, when nothing came after it. */
function limitBounce(row: Row): { key: string; text: string } | null {
  let lastPrompt: { text: string; at: string } | null = null;
  let bounced: string | null = null;
  for (const d of lastEntries(row.transcript, 400) as Generator<{ type?: string; timestamp?: string; isMeta?: boolean; message?: { content?: unknown } }>) {
    const c = d.message?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? (c as { text?: string }[]).map((b) => b.text ?? '').join(' ') : '';
    if (d.type === 'user' && typeof c === 'string' && !d.isMeta && !c.trimStart().startsWith('<command') && !c.trimStart().startsWith('<local-command')) { lastPrompt = { text: c, at: d.timestamp ?? '' }; bounced = null; }
    else if (/hit your (weekly|session|usage|5-hour)?\s*limit|usage limit reached/i.test(text) && lastPrompt) bounced = lastPrompt.at;
  }
  return bounced !== null && lastPrompt ? { key: `limitretry:${row.id}:${bounced}`, text: unpasted(lastPrompt.text) } : null;
}
/** The same for a session that was just closed, to send once: none when it was sent again before. */
function refused(row: Row): string[] {
  const b = limitBounce(row);
  if (!b || resolved.has(b.key)) return [];
  resolved.add(b.key, 'resent');
  return [b.text];
}
/** After a usage limit: once there is quota again, send the bounced request again, once per bounce. */
export async function recoverLimitBounces() {
  const use = readings();
  const { changesAgent } = await import('./tasks.ts');
  for (const s of listSessions()) {
    if (!s.target || s.state === 'stopped') continue;
    const row = getRow(s.id);
    // The account it runs on has quota again (one it cannot stay on is balanceAccounts' matter), or another agent goes on.
    const u = use[accountOf(s.id)];
    if (!(row && row.state !== 'working' && changesAgent(row)) && (!u || load(u) >= FULL || pausedWhy(s.id, s.task))) continue;
    if (!row?.transcript || !existsSync(row.transcript)) continue;
    // Nothing written since the last look: no new bounce. Otherwise the end of the file is enough (the last 400 lines).
    const size = statSync(row.transcript).size;
    if (bounceSeen.get(s.id) === size) continue;
    bounceSeen.set(s.id, size);
    const b = limitBounce(row);
    if (!b || resolved.has(b.key)) continue;
    resolved.add(b.key, 'resent');
    await sendKey(s.target, 'Escape');
    await pause(800);
    await sendMessage(s.id, b.text, { notify: false }).catch(() => resolved.add(b.key, 'failed'));
  }
}

let pollTick = 0;
const bgCache = new Map<string, { at: number; shells: number; agents: number }>();
/** Every process once (pid, parent, command), shared by all sessions for a few seconds: one `ps` instead of three calls per session. */
let procs: { at: number; list: Promise<{ pid: string; ppid: string; cmd: string }[]> } | null = null;
function processTable() {
  if (procs && Date.now() - procs.at < paced(4000)) return procs.list;
  const list = readProcesses();
  procs = { at: Date.now(), list };
  return list;
}
async function backgroundWork(s: SessionSummary): Promise<{ shells: number; agents: number }> {
  const hit = bgCache.get(s.id);
  if (hit && Date.now() - hit.at < paced(4000)) return hit;
  const table = await processTable();
  const mine = new RegExp(`claude .*--(session-id|resume) ${s.id}`);
  const pids = new Set(table.filter((p) => mine.test(p.cmd)).map((p) => p.pid));
  const shells = table.filter((p) => pids.has(p.ppid) && p.cmd.includes('shell-snapshots/')).length;
  let agents = 0;
  const row = getRow(s.id);
  if (row) {
    const dir = (row.transcript ?? transcriptFor(row.cwd, row.id)).replace(/\.jsonl$/, '') + '/subagents';
    try { for (const f of readdirSync(dir)) { try { if (Date.now() - statSync(join(dir, f)).mtimeMs < 60_000) agents++; } catch { /* gone */ } } } catch { /* no sub-agents */ }
  }
  const out = { at: Date.now(), shells, agents };
  bgCache.set(s.id, out);
  return out;
}
const bgText = (b: { shells: number; agents: number }) =>
  [b.shells ? tr('sessions.backgroundShellOneOther', { shells: b.shells }) : '', b.agents ? tr('sessions.agentOneOther', { agents: b.agents }) : ''].filter(Boolean).join(' · ');

export async function pollActivity() {
  const next: SessionActivity[] = [];
  pollTick++;
  // The spinner line is for someone watching: with no LazyWhale page visible, look every third tick (state changes still
  // arrive through the hooks at once; this only catches what the hooks do not say).
  if (!looking() && pollTick % 3 !== 0) return;
  for (const s of listSessions()) {
    // Not Claude's: its plugin says when it works and when it is done; only a window that is gone is found here.
    if (s.executor !== CLAUDE) {
      if (s.state !== 'working' && s.state !== 'waiting') continue;
      if (s.target && Date.now() - Date.parse(s.updatedAt) > 30_000 && !(await claudeRunning(s.id))) await onExecutorEvent(s.id, { kind: 'ended', text: tr('sessions.itsProcessIsGone') });
      else if (s.state === 'working') next.push(doingNow(s.id));
      continue;
    }
    // An idle session doing work in the background (a shell, sub-agents): checked every 30 s.
    if (s.target && s.state === 'idle' && pollTick % 10 === 0) {
      const r = await tmux(['capture-pane', '-p', '-t', s.target, '-S', '-12']);
      const spinning = r.code === 0 && r.stdout.split('\n').some((l) => SPINNER.test(l));
      const bg = spinning ? null : await backgroundWork(s);
      if (spinning || (bg && (bg.shells || bg.agents))) { update(s.id, { state: 'working' }); lastBusy.set(s.id, Date.now()); }
    }
    if (!s.target || (s.state !== 'working' && s.state !== 'waiting')) { if (screenWaits.delete(s.id)) changed('queue'); continue; }
    const r = await tmux(['capture-pane', '-p', '-t', s.target, '-S', '-12']);
    if (r.code !== 0) {
      // The tmux window is gone (claude exited and took it along): don't stay "working" forever. A stopped session
      // with a transcript is resumed on the next message or terminal open.
      if (Date.now() - Date.parse(s.updatedAt) > 30_000 && !(await hasTarget(s.target)) && !(await claudeRunning(s.id))) {
        setAsleep(s.id, true);
        update(s.id, { state: 'stopped' });
        lastBusy.delete(s.id);
        if (screenWaits.delete(s.id)) changed('queue');
      }
      continue;
    }
    const line = r.stdout.split('\n').map((l) => SPINNER.exec(l)?.[1]).filter(Boolean).pop();
    const bg = !line && s.state === 'working' ? await backgroundWork(s) : null;
    if (line) next.push({ sessionId: s.id, text: line.trim().slice(0, 160) });
    else if (bg && (bg.shells || bg.agents)) next.push({ sessionId: s.id, text: tr('sessions.waitingFor', { bg: bgText(bg) }) });
    watchScreen(s, r.stdout, !!line || /esc to interrupt/i.test(r.stdout));
    if (s.state === 'working') {
      if (line || /esc to interrupt/i.test(r.stdout) || (bg && (bg.shells || bg.agents))) lastBusy.set(s.id, Date.now());
      else {
        const since = Math.max(lastBusy.get(s.id) ?? 0, Date.parse(s.updatedAt));
        const asking = /Do you want to|Yes, and don't ask|❯\s*1\.\s/i.test(r.stdout);
        if (!asking && Date.now() - since > 20_000) { update(s.id, { state: 'idle' }); lastBusy.delete(s.id); }
      }
    }
  }
  if (JSON.stringify(next) === JSON.stringify(activity)) return;
  activity = next;
  broadcast({ type: 'session-activity', data: activity });
}
