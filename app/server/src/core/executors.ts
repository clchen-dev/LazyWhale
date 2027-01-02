import { rememberModel, sessionModel, supported } from './sessionModel.ts';
import { serverNow } from './oldNames.ts';
import { mkdirSync, realpathSync, rmSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { ExecutorInfo, ExecutorUsage, SessionActivity, SessionMessage } from '@ws/shared';
import type { AgentAnswer, AgentApp, AgentQuestion, Executor, ExecutorCheck, ExecutorSignIn, GateAnswer, GateCall, LaunchSpec, SessionRef, SessionSpec, TerminalProgram } from '@lazywhale/plugin-sdk';
import { broadcast } from '../bus.ts';
import { config, ME } from '../config.ts';
import { db, now } from '../db.ts';
import { goesOut, onPreToolUse } from '../gate.ts';
import { tr, LANG } from '../i18n.ts';
import { GIT_ENV } from '../sh.ts';
import { LOGIN_VARS, outsideAccounts, primaryId } from './accounts.ts';
import { makeAgentBox, makeBox, SANDBOX, tmpOf } from './box.ts';
import { boxSpec, closeTools, newPass, noApi, RUN_OUTSIDE, startModelPort, tellAgain } from './modelPort.ts';
import { taskApi } from './modelApis.ts';
import { logger } from './log.ts';

const log = logger('executors');

/*
 * Task sessions that are not Claude Code. A plugin knows how to talk to the agent; what the
 * agent may do, its process, its folder and its messages stay here and in sessions.ts. This file holds what differs
 * from a Claude session: which executors there are, the script that runs one, the gate's answer to what it asks, and
 * its messages (Claude Code keeps its own transcript; for the others they are rows in session_messages).
 */

export const CLAUDE = 'claude';

// ----- which there are -----

/** What core/extensions.ts gives: the executors of the plugins that are on, and a way to call one. */
export interface Provided { id: string; title: string; plugin: string; /** Its own program can be shown in the page's terminal. */ terminal?: boolean; /** LazyWhale runs it in its own sandbox (core/box.ts) and gives it a model API, unless it has `hosts`. */ box?: boolean; /** It has a sign-in of its own and reaches these. */ hosts?: string[] }
type Agent = Required<Executor>;
type Args<M extends keyof Agent> = M extends 'ask' ? [string, AgentQuestion] : Parameters<Agent[M]>;
type Call = <M extends keyof Agent>(e: Provided, method: M, args: Args<M>, signal?: AbortSignal, ms?: number) => ReturnType<Agent[M]>;
let source: { list: () => Provided[]; call: Call } = { list: () => [], call: () => { throw new Error('no plugins'); } };
export const setExecutors = (s: typeof source) => { source = s; };

/** What Claude Code lacks; null: nothing, or it did not say. It is asked with every look at the agents, so a good answer is kept a minute. */
let looked: { at: number; needs: Promise<'install' | 'signIn' | null> } | null = null;
export async function claudeNeeds(): Promise<'install' | 'signIn' | null> {
  if (!existsSync(config.claude)) { looked = null; return 'install'; }
  if (looked && Date.now() - looked.at < (await looked.needs ? 2000 : 60_000)) return looked.needs;
  looked = { at: Date.now(), needs: outsideAccounts.status(primaryId()).then((who) => (who && !who.signedIn ? 'signIn' as const : null), () => null) };
  return looked.needs;
}
export const claudeLacks = (needs: 'install' | 'signIn') => tr(needs === 'install' ? 'models.noClaudeHere' : 'executors.claudeNotSignedIn');

const provided = (id: string) => source.list().find((e) => e.id === id);
export const titleOf = (id: string) => (id === CLAUDE ? 'Claude' : provided(id)?.title ?? id);
/** Calls the plugin of a session's executor. Throws, in words for the user, when it is off or failed. */
async function call<M extends keyof Agent>(executor: string, method: M, args: Args<M>, signal?: AbortSignal, ms?: number): Promise<Awaited<ReturnType<Agent[M]>>> {
  const e = provided(executor);
  if (!e) throw new Error(tr('executors.isNotOnTurn', { executor: titleOf(executor) }));
  return await source.call(e, method, args, signal, ms);
}

/** Throws nothing: what keeps a sandboxed agent from running whatever the agent itself says. */
const boxProblem = (e: Provided) => (e.box && !e.hosts && !taskApi() ? noApi() : null);
const problemOf = (c: ExecutorCheck, title: string) => (c.ok ? null : c.problem || tr('executors.cannotBeUsedNow', { title }));
/** What a new task can run on. Claude is always first. */
export async function listExecutors(): Promise<ExecutorInfo[]> {
  const others = await Promise.all(source.list().map(async (e): Promise<ExecutorInfo> => {
    try { const c = await source.call(e, 'check', [madeHome(e.id)]); return { id: e.id, title: e.title, version: c.version ?? null, problem: problemOf(c, e.title) ?? boxProblem(e), setup: !c.ok && !!c.need, who: c.who ?? null, ...(c.free ? { free: true } : {}) }; } catch (err) { return { id: e.id, title: e.title, version: null, problem: (err as Error).message }; }
  }));
  const needs = await claudeNeeds();
  return [{ id: CLAUDE, title: 'Claude', version: null, problem: needs && claudeLacks(needs), setup: !!needs }, ...others];
}
/** How much of an agent's account is used; null for one that cannot tell. Throws, in words for the user, when it cannot be read now. */
export async function executorUsage(id: string): Promise<ExecutorUsage | null> { return await call(id, 'usage', [madeHome(id)]) ?? null; }
/** The model an agent runs on when none was chosen, where it has one of its own; null when that cannot be told now. */
export const standardModel = async (id: string): Promise<string | null> => (supported(id) && id !== CLAUDE ? (await agentCheck(id).catch(() => null))?.modelOptions?.find((o) => o.standard)?.model ?? null : null);
/** What an agent's plugin says of it, and its sign-in, for the setup guide (guide.ts). Both throw as above. signIn: null for one that has none. */
export const agentCheck = (id: string): Promise<ExecutorCheck> => call(id, 'check', [madeHome(id)]);
export const agentSignIn = async (id: string, act: 'start' | 'state' | 'cancel'): Promise<ExecutorSignIn | null> => await call(id, 'signIn', [madeHome(id), act]) ?? null;
export const agentSignOut = async (id: string): Promise<void> => { await call(id, 'signOut', [madeHome(id)]); };
/** One question to the agent's model alone (askAi.ts); null for an agent that cannot be asked one. Throws when its plugin is off or does not run. */
export const agentAsk = async (id: string, q: AgentQuestion, signal?: AbortSignal): Promise<AgentAnswer | null> => await call(id, 'ask', [madeHome(id), q], signal, q.timeoutMs + 15_000) ?? null;
/** The apps the agent's account is connected to (borrowed.ts); null for an agent without such a list. Throws as above. */
export const agentApps = async (id: string): Promise<AgentApp[] | null> => await call(id, 'apps', [madeHome(id)], undefined, 60_000) ?? null;
/**
 * The agent's own program, on the session that runs (agentTerminal.ts); null for an agent that has none. `wake` is called
 * first, and only for one that has.
 */
export async function terminalOf(r: ExecRow, wake: () => Promise<void>): Promise<TerminalProgram | null> {
  if (!provided(r.executor)?.terminal) return null;
  await wake();
  const t = await call(r.executor, 'terminal', [refOf(r)]) ?? null;
  if (!t) return null;
  if (typeof t.command !== 'string' || !isAbsolute(t.command) || !Array.isArray(t.args) || (t.cwd !== undefined && !isAbsolute(t.cwd))) throw new Error(`${r.executor}: terminal gave no command`);
  for (const k of Object.keys(t.env ?? {})) if (!/^[A-Za-z_]\w*$/.test(k)) throw new Error(`${r.executor}: ${k} is not a variable name`);
  return { command: t.command, args: t.args.map(String), env: t.env, cwd: t.cwd };
}
/** The agents of the plugins that are on, without asking them anything. */
export const otherAgents = (): { id: string; title: string }[] => source.list().map(({ id, title }) => ({ id, title }));
/** A name a task can be made with: Claude, or an executor of a plugin that is on. */
export function known(id: unknown): string {
  if (id === undefined || id === null || id === CLAUDE) return CLAUDE;
  if (typeof id !== 'string' || !provided(id)) throw Object.assign(new Error(tr('executors.noSuchExecutor', { id: String(id) })), { code: 400 });
  return id;
}

// ----- where a session's things are -----

/** Control sockets. Short names: a Unix socket's path can hold about 100 characters. */
const runDir = join(config.dataDir, 'run');
const homes = join(config.dataDir, 'executors');
const sessDir = join(config.dataDir, 'sessions');
const shortOf = (id: string) => id.replace(/-/g, '').slice(0, 12);
const socketOf = (id: string) => join(runDir, `${shortOf(id)}.sock`);
const homeOf = (executor: string) => join(homes, executor);
export const boxed = (executor: string) => !!provided(executor)?.box;
/** The hosts a sandboxed agent with a sign-in of its own reaches; null for any other. */
export const hostsOf = (executor: string): string[] | null => provided(executor)?.hosts ?? null;
/** A sandboxed agent that runs the user's model APIs. */
export const runsApis = (executor: string) => boxed(executor) && !hostsOf(executor);
/** The sandbox of the agent itself, where it is not the one its commands run in. */
const agentBoxFile = (id: string) => join(sessDir, `${id}.agent.sb`);
const boxEnv = () => ({ USER: userInfo().username, LOGNAME: userInfo().username, SHELL: '/bin/zsh', TERM: 'dumb', LANG: 'en_US.UTF-8', ...GIT_ENV });
/** Where the commands of an agent without a shell run (modelPort.ts `run`): no network, and a home that holds nothing. */
export function commandBox(r: ExecRow): { file: string; env: Record<string, string> } {
  const tmp = tmpOf(shortOf(r.id));
  return { file: boxFile(r.id), env: { ...boxEnv(), HOME: join(tmp, 'home'), TMPDIR: tmp } };
}
const boxFile = (id: string) => join(sessDir, `${id}.box.sb`);
const madeHome = (executor: string) => { for (const d of [homes, homeOf(executor)]) mkdirSync(d, { recursive: true, mode: 0o700 }); return homeOf(executor); };

export interface ExecRow { id: string; task: string | null; cwd: string; executor: string }
export const refOf = (r: ExecRow): SessionRef => ({ ...(supported(r.executor) ? { choice: sessionModel(r.executor, r.task) } : {}), id: r.id, task: r.task, cwd: r.cwd, socket: socketOf(r.id), home: runsApis(r.executor) ? join(homeOf(r.executor), shortOf(r.id)) : homeOf(r.executor) });
/** LazyWhale's tools for a session, as a program to run. */
export const mcpOf = (r: ExecRow): SessionSpec['mcp'] => ({
  name: 'lazywhale', command: process.execPath, args: [join(config.root, 'app/node_modules/tsx/dist/cli.mjs'), join(config.root, 'app/server/src/mcp-stdio.ts')],
  env: { LAZYWHALE_DATA: config.dataDir, LAZYWHALE_URL: `http://127.0.0.1:${config.port}`, LAZYWHALE_ME: ME, LAZYWHALE_SESSION: r.id, ...(r.task ? { LAZYWHALE_TASK: r.task } : {}) },
});
export function specOf(r: ExecRow): SessionSpec {
  const role = join(sessDir, `${r.id}.role`);
  let box: SessionSpec['box'];
  // Without an API it cannot start, but one that runs is still connected to.
  if (boxed(r.executor)) try { box = boxSpec(r.id, !!hostsOf(r.executor)); } catch { /* said when it starts */ }
  return { ...refOf(r), instructions: existsSync(role) ? readFileSync(role, 'utf8') : '', mcp: mcpOf(r), ...(box ? { box } : {}) };
}

// ----- its process -----

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const BRIDGE = join(config.root, 'app/server/src/core/stdioBridge.mjs');
/** The script of a session that is not Claude's: `.run.zsh`, and it ends with the agent (sessions.ts runningByScript). */
export const scriptOf = (id: string) => join(sessDir, `${id}.run.zsh`);
/** What that script starts for a sandboxed agent: its environment and its command. */
export const innerOf = (id: string) => join(sessDir, `${id}.inner.sh`);
/** Asks the plugin how to run the agent and writes that down as the script for the task's tmux window. */
export async function writeScript(r: ExecRow): Promise<string> {
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const c = await call(r.executor, 'check', [madeHome(r.executor)]);
  const problem = problemOf(c, titleOf(r.executor)) ?? boxProblem(provided(r.executor)!);
  if (problem) throw new Error(problem);
  const inBox = boxed(r.executor), ref = refOf(r), tmp = tmpOf(shortOf(r.id));
  const port = inBox ? await startModelPort() : 0;
  // The agent's settings go in its home before the sandbox closes that part of it.
  if (inBox) { newPass(r.id); mkdirSync(join(ref.home, '.config'), { recursive: true, mode: 0o700 }); }
  const l = await call(r.executor, 'launchSpec', [specOf(r)]) as LaunchSpec;
  if (typeof l?.command !== 'string' || !isAbsolute(l.command) || !Array.isArray(l.args)) throw new Error(`${r.executor}: launchSpec gave no command`);
  let command = [l.command, ...l.args].map(String);
  if (inBox) {
    const bin = realpathSync(l.command);
    let profile = boxFile(r.id);
    if (hostsOf(r.executor)) {
      const c = l.confine, paths = [...(c?.programs ?? []), ...(c?.writes ?? []), ...(c?.locked ?? [])];
      if (!paths.every((p) => typeof p === 'string' && isAbsolute(p))) throw new Error(`${r.executor}: confine needs absolute paths`);
      // No program is its own here: nothing that runs in this one has any network.
      await makeBox({ bin: '/dev/null', cwd: r.cwd, home: join(tmp, 'home'), tmp }, profile, port);
      profile = agentBoxFile(r.id);
      await makeAgentBox({ bin, cwd: r.cwd, home: ref.home, tmp, port, programs: c?.programs ?? [], writes: c?.writes ?? [], locked: c?.locked ?? [], listens: c?.listens === true }, profile);
    } else await makeBox({ bin, cwd: r.cwd, home: ref.home, tmp }, profile, port);
    // The bridge is outside the sandbox: it only carries lines between the agent and the plugin.
    command = [process.execPath, BRIDGE, ref.socket, SANDBOX, '-f', profile, bin, ...l.args.map(String)];
  }
  const env = Object.entries(l.env ?? {});
  for (const [k] of env) if (!/^[A-Za-z_]\w*$/.test(k)) throw new Error(`${r.executor}: ${k} is not a variable name`);
  // A socket left by a process that was killed would keep the new one from listening.
  rmSync(socketOf(r.id), { force: true });
  const file = scriptOf(r.id), state = stateFile(r.id);
  rmSync(state, { force: true });
  // The sandbox starts with an empty environment: what the login shell put there (tokens, perhaps) stays out. Its own
  // values come from a file only this account reads: on a command line, `ps` would show its pass to every account.
  if (inBox) writeFileSync(innerOf(r.id), [...Object.entries({ ...boxEnv(), ...l.env, HOME: ref.home, TMPDIR: tmp }).map(([k, v]) => `export ${k}=${q(String(v))}`), 'unset SHLVL OLDPWD', `exec ${command.map(q).join(' ')}`].join('\n') + '\n', { mode: 0o600 });
  writeFileSync(file, [
    `echo began > ${q(state)}`,
    `cd ${q(r.cwd)} || exit 1`,
    `unset ${LOGIN_VARS.join(' ')} LAZYWHALE_TASK LAZYWHALE_SESSION`,
    ...Object.entries(GIT_ENV).map(([k, v]) => `export ${k}=${q(v)}`),
    ...(inBox ? [] : env.map(([k, v]) => `export ${k}=${q(String(v))}`)),
    // Not exec: the shell stays, with this script's name on it, for as long as the agent runs.
    `${inBox ? `/usr/bin/env -i PATH="$PATH" /bin/bash --noprofile --norc ${q(innerOf(r.id))}` : command.map(q).join(' ')} 2>> ${q(join(sessDir, `${r.id}.err`))}`,
    `code=$?; echo "$code" > ${q(state)}`,
    'exit $code',
  ].join('\n') + '\n', { mode: 0o700 });
  return file;
}

const stateFile = (id: string) => join(sessDir, `${id}.state`);
/** How far the program of a session got: its script runs, it listens, or it ended with this code. */
export function startState(id: string): { began: boolean; listens: boolean; code: number | null } {
  let s = '';
  try { s = readFileSync(stateFile(id), 'utf8').trim(); } catch { /* not begun */ }
  return { began: !!s, listens: existsSync(socketOf(id)), code: /^\d+$/.test(s) ? Number(s) : null };
}

export const openSession = (r: ExecRow) => call(r.executor, 'open', [specOf(r)]);
export const sendTo = async (r: ExecRow, text: string) => {
  tellAgain(r.id);
  const ref = refOf(r);
  await call(r.executor, 'send', [ref, text]);
  if (r.executor === 'codex' && ref.choice) rememberModel(r.id, ref.choice);
};
export const interruptIt = (r: ExecRow) => call(r.executor, 'interrupt', [refOf(r)]);
/** Homes of sandboxed sessions that are gone. One whose task was cleaned up stays: it holds the conversation. */
export function pruneHomes(at = Date.now()): number {
  const known = new Set((db.prepare('SELECT id FROM sessions').all() as { id: string }[]).map((r) => shortOf(r.id)));
  let n = 0;
  for (const e of source.list().filter((x) => x.box && !x.hosts)) {
    let all: string[] = [];
    try { all = readdirSync(homeOf(e.id)); } catch { continue; }
    for (const f of all) {
      const dir = join(homeOf(e.id), f);
      if (/^[0-9a-f]{12}$/.test(f) && !known.has(f) && at - statSync(dir).mtimeMs > 86400_000) { rmSync(dir, { recursive: true, force: true }); n++; }
    }
  }
  return n;
}
/** Tells the plugin the process is about to end. The end goes on whatever it answers. */
export const closeIt = (r: ExecRow) => call(r.executor, 'close', [refOf(r)]).catch((e) => log.warn(`${r.executor}: close failed`, e)).finally(() => {
  rmSync(socketOf(r.id), { force: true });
  closeTools(r.id);
  rmSync(tmpOf(shortOf(r.id)), { recursive: true, force: true });
});

/** The last lines the agent wrote to its error output, for the reason a start failed. */
export function lastErrors(id: string): string {
  try { return readFileSync(join(sessDir, `${id}.err`), 'utf8').trim().split('\n').filter((l) => !/^\s+at /.test(l)).slice(-5).join('\n').slice(-800); } catch { return ''; }
}

interface Proc { pid: string; ppid: string; cmd: string }
/** Every process at any depth below these. */
export function below(ps: Proc[], roots: string[]): Proc[] {
  const out = new Map<string, Proc>();
  let front = new Set(roots);
  while (front.size) {
    const next = ps.filter((p) => front.has(p.ppid) && !out.has(p.pid));
    for (const p of next) out.set(p.pid, p);
    front = new Set(next.map((p) => p.pid));
  }
  return [...out.values()];
}
/** A command of the agent's still runs: anything below its process but itself (a wrapper starts it again) and LazyWhale's tools. */
export function execWork(ps: Proc[], id: string): boolean {
  const script = ps.filter((p) => p.cmd.includes(`/sessions/${id}.run.zsh`)).map((p) => p.pid);
  const first = ps.filter((p) => script.includes(p.ppid)), bridge = first.filter((p) => p.cmd.includes('/stdioBridge.mjs')).map((p) => p.pid);
  // An agent without a shell: what runs below it is its own, for as long as it lives.
  if (first.some((p) => p.cmd.includes(`/sessions/${id}.agent.sb`))) return false;
  const agents = [...first.filter((p) => !bridge.includes(p.pid)), ...ps.filter((p) => bridge.includes(p.ppid))];
  const names = new Set(agents.map((p) => basename(p.cmd.split(' ')[0]!)));
  const tools = ps.filter((p) => p.cmd.includes('/mcp-stdio.ts'));
  const skip = new Set([...tools, ...below(ps, tools.map((p) => p.pid))].map((p) => p.pid));
  return below(ps, agents.map((p) => p.pid)).some((p) => !skip.has(p.pid) && !names.has(basename(p.cmd.split(' ')[0]!)));
}

// ----- the gate -----

export interface ToolCall { tool: string; input: Record<string, unknown>; cwd: string }
const str = (v: unknown, what: string, max = 4_000_000): string => { if (typeof v !== 'string' || v.length > max || v.includes('\0')) throw new Error(`${what} is not text`); return v; };
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * What an agent asks for, as the calls the gate knows from Claude Code, so its rules, secret check and cards are the
 * same ones. Throws for anything that is not one of these kinds, whole: the caller refuses that.
 */
export function gateCalls(c: GateCall, cwd: string): ToolCall[] {
  switch (c?.kind) {
    case 'command': {
      const command = str(c.command, 'command');
      if (!command.trim()) throw new Error('the command is empty');
      return [{ tool: 'Bash', input: { command }, cwd: c.cwd === undefined ? cwd : resolve(cwd, str(c.cwd, 'cwd')) }];
    }
    case 'read': return [{ tool: 'Read', input: { file_path: resolve(cwd, str(c.path, 'path')) }, cwd }];
    case 'input': return [{ tool: 'Bash', input: { command: str(c.text, 'text') }, cwd }];
    case 'files': {
      if (!Array.isArray(c.changes) || !c.changes.length) throw new Error('no changes');
      return c.changes.flatMap((x): ToolCall[] => {
        const path = resolve(cwd, str(x.path, 'path')), text = str(x.text, 'text');
        if (!x.path.trim()) throw new Error('a change names no file');
        const gone: ToolCall = { tool: 'Bash', input: { command: `rm -- ${shq(path)}` }, cwd };
        if (x.op === 'delete') return [gone];
        if (x.op !== 'add' && x.op !== 'update') throw new Error(`unknown change ${String(x.op)}`);
        if (x.moveTo !== undefined) { const to = resolve(cwd, str(x.moveTo, 'moveTo')); return [gone, { tool: 'Write', input: { file_path: to, content: text }, cwd }]; }
        return [x.op === 'add' ? { tool: 'Write', input: { file_path: path, content: text }, cwd } : { tool: 'Edit', input: { file_path: path, old_string: '', new_string: text }, cwd }];
      });
    }
    case 'tool': {
      const server = str(c.server, 'server', 200), tool = str(c.tool, 'tool', 200);
      if (!/^[\w-]+$/.test(server) || server.includes('__') || !/^[\w.-]+$/.test(tool)) throw new Error('a tool name the gate cannot read');
      if (!c.input || typeof c.input !== 'object' || Array.isArray(c.input)) throw new Error('the tool input is not an object');
      return [{ tool: `mcp__${serverNow(server)}__${tool}`, input: c.input, cwd }];
    }
    default: throw new Error(`an unknown kind of step: ${String((c as { kind?: unknown })?.kind)}`);
  }
}

/** Typed input that starts nothing: nothing at all, or Ctrl-C and Ctrl-D by themselves. */
const HARMLESS_INPUT = /^[\x03\x04]*$/;
/** The tool name typed input is held under: no connector has it and it reads as a write, so the gate makes a card for it. */
export const TYPED = 'mcp__terminal__send_input';

/** The gate's answer to one step. It never throws, and anything that goes wrong is a no. */
export async function askGate(r: ExecRow & { role: string }, c: GateCall): Promise<GateAnswer> {
  try {
    if (r.role === 'retired') return { allow: false, reason: 'LazyWhale: this session has ended.' };
    const calls = gateCalls(c, r.cwd);
    // It has no network there: on a card it would be approved and then fail. Outside, it gets its card.
    if (boxed(r.executor) && c.kind === 'command' && !c.outside && goesOut(c.command, calls[0]!.cwd)) return { allow: false, reason: `LazyWhale: this command goes out, and your sandbox has no network. Call the tool ${RUN_OUTSIDE} of the server lazywhale with exactly this command.` };
    if (c.kind === 'input' && HARMLESS_INPUT.test(c.text)) return { allow: true };
    for (const x of calls) {
      const a = await onPreToolUse(r.id, r.task, x.tool, x.input, x.cwd);
      if (a.decision !== 'allow') return { allow: false, reason: a.reason ?? 'LazyWhale: the action gate did not let this through.' };
      // Text typed into a program that already runs outside the sandbox: the gate reads it as a command, but the
      // program may take it for something else (code, half of a longer line). What it did not know goes on a card.
      if (c.kind === 'input' && !a.actionId) {
        const t = await onPreToolUse(r.id, r.task, TYPED, { text: c.text }, x.cwd);
        // Only a card that was approved lets it through, whatever the gate makes of the name.
        if (t.decision !== 'allow' || !t.actionId) return { allow: false, reason: `${t.reason ?? 'LazyWhale held this.'}\nTyping into a program that runs outside the sandbox waits for ${ME} each time. Run a command of its own instead where you can.` };
      }
    }
    return { allow: true };
  } catch (e) {
    log.warn(`[gate] ${r.executor} asked for something the gate could not judge:`, e);
    return { allow: false, reason: `LazyWhale action gate: this step could not be checked (${(e as Error).message}), so it was not let through.` };
  }
}

// ----- messages and what it is doing -----

/** Adds a message to a session's conversation; open pages get it at once. */
export function addMessage(session: string, role: SessionMessage['role'], text: string) {
  if (!text.trim()) return;
  const seq = (db.prepare('SELECT COALESCE(MAX(seq), -1) + 1 AS n FROM session_messages WHERE session = ?').get(session) as { n: number }).n;
  const m: SessionMessage = { sessionId: session, seq, role, text: text.slice(0, 200_000), at: now() };
  db.prepare('INSERT INTO session_messages (session, seq, role, text, at) VALUES (?, ?, ?, ?, ?)').run(session, seq, role, m.text, m.at);
  broadcast({ type: 'session-message', data: m });
}
export const messagesOf = (session: string): SessionMessage[] =>
  db.prepare('SELECT session AS sessionId, seq, role, text, at FROM session_messages WHERE session = ? ORDER BY seq').all(session) as SessionMessage[];
/** Its conversation is still kept, so a task that was cleaned up can go on with it. */
export const hasMessages = (session: string) => !!db.prepare('SELECT 1 FROM session_messages WHERE session = ? LIMIT 1').get(session);

const doing = new Map<string, string>();
export const setDoing = (id: string, text: string | null) => { if (text) doing.set(id, text.replace(/\s+/g, ' ').trim().slice(0, 160)); else doing.delete(id); };
export const doingNow = (id: string): SessionActivity => ({ sessionId: id, text: doing.get(id) ?? tr('common.working') });
