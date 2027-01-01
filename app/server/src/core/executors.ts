import { serverNow } from './oldNames.ts';
import { mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { ExecutorInfo, ExecutorUsage, SessionActivity, SessionMessage } from '@ws/shared';
import type { Executor, ExecutorCheck, GateAnswer, GateCall, LaunchSpec, SessionRef, SessionSpec } from '@lazywhale/plugin-sdk';
import { broadcast } from '../bus.ts';
import { config, ME } from '../config.ts';
import { db, now } from '../db.ts';
import { onPreToolUse } from '../gate.ts';
import { L, lang } from '../i18n.ts';
import { GIT_ENV } from '../sh.ts';
import { LOGIN_VARS } from './accounts.ts';

/*
 * Task sessions that are not Claude Code. A plugin knows how to talk to the agent; what the
 * agent may do, its process, its folder and its messages stay here and in sessions.ts. This file holds what differs
 * from a Claude session: which executors there are, the script that runs one, the gate's answer to what it asks, and
 * its messages (Claude Code keeps its own transcript; for the others they are rows in session_messages).
 */

export const CLAUDE = 'claude';

// ----- which there are -----

/** What core/extensions.ts gives: the executors of the plugins that are on, and a way to call one. */
export interface Provided { id: string; title: string; plugin: string }
type Agent = Required<Executor>;
type Call = <M extends keyof Agent>(e: Provided, method: M, args: Parameters<Agent[M]>) => ReturnType<Agent[M]>;
let source: { list: () => Provided[]; call: Call } = { list: () => [], call: () => { throw new Error('no plugins'); } };
export const setExecutors = (s: typeof source) => { source = s; };

const provided = (id: string) => source.list().find((e) => e.id === id);
export const titleOf = (id: string) => (id === CLAUDE ? 'Claude' : provided(id)?.title ?? id);
/** Calls the plugin of a session's executor. Throws, in words for the user, when it is off or failed. */
async function call<M extends keyof Agent>(executor: string, method: M, args: Parameters<Agent[M]>): Promise<Awaited<ReturnType<Agent[M]>>> {
  const e = provided(executor);
  if (!e) throw new Error(L(`${titleOf(executor)} 未开启，请在 设置 → 模型 中开启。`, `${titleOf(executor)} is not on; turn it on in Settings → Models.`));
  return await source.call(e, method, args);
}

const problemOf = (c: ExecutorCheck, title: string) => (c.ok ? null : (c.problem && (lang() === 'zh' ? c.problem.zh : c.problem.en)) || L(`${title} 暂不可用`, `${title} cannot be used now`));
/** What a new task can run on. Claude is always first. */
export async function listExecutors(): Promise<ExecutorInfo[]> {
  const others = await Promise.all(source.list().map(async (e): Promise<ExecutorInfo> => {
    try { const c = await source.call(e, 'check', [madeHome(e.id)]); return { id: e.id, title: e.title, version: c.version ?? null, problem: problemOf(c, e.title) }; } catch (err) { return { id: e.id, title: e.title, version: null, problem: (err as Error).message }; }
  }));
  return [{ id: CLAUDE, title: 'Claude', version: null, problem: null }, ...others];
}
/** How much of an agent's account is used; null for one that cannot tell. Throws, in words for the user, when it cannot be read now. */
export async function executorUsage(id: string): Promise<ExecutorUsage | null> { return await call(id, 'usage', [madeHome(id)]) ?? null; }
/** A name a task can be made with: Claude, or an executor of a plugin that is on. */
export function known(id: unknown): string {
  if (id === undefined || id === null || id === CLAUDE) return CLAUDE;
  if (typeof id !== 'string' || !provided(id)) throw Object.assign(new Error(L(`没有找到这个 Agent：${String(id)}`, `No such executor: ${String(id)}`)), { code: 400 });
  return id;
}

// ----- where a session's things are -----

/** Control sockets. Short names: a Unix socket's path can hold about 100 characters. */
const runDir = join(config.dataDir, 'run');
const homes = join(config.dataDir, 'executors');
const sessDir = join(config.dataDir, 'sessions');
const socketOf = (id: string) => join(runDir, `${id.replace(/-/g, '').slice(0, 12)}.sock`);
const homeOf = (executor: string) => join(homes, executor);
const madeHome = (executor: string) => { for (const d of [homes, homeOf(executor)]) mkdirSync(d, { recursive: true, mode: 0o700 }); return homeOf(executor); };

export interface ExecRow { id: string; task: string | null; cwd: string; executor: string }
export const refOf = (r: ExecRow): SessionRef => ({ id: r.id, task: r.task, cwd: r.cwd, socket: socketOf(r.id), home: homeOf(r.executor) });
export function specOf(r: ExecRow): SessionSpec {
  const role = join(sessDir, `${r.id}.role`);
  return {
    ...refOf(r), instructions: existsSync(role) ? readFileSync(role, 'utf8') : '',
    mcp: {
      name: 'lazywhale', command: process.execPath, args: [join(config.root, 'app/node_modules/tsx/dist/cli.mjs'), join(config.root, 'app/server/src/mcp-stdio.ts')],
      env: { LAZYWHALE_DATA: config.dataDir, LAZYWHALE_URL: `http://127.0.0.1:${config.port}`, LAZYWHALE_ME: ME, LAZYWHALE_SESSION: r.id, ...(r.task ? { LAZYWHALE_TASK: r.task } : {}) },
    },
  };
}

// ----- its process -----

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** The script of a session that is not Claude's: `.run.zsh`, and it ends with the agent (sessions.ts runningByScript). */
export const scriptOf = (id: string) => join(sessDir, `${id}.run.zsh`);
/** Asks the plugin how to run the agent and writes that down as the script for the task's tmux window. */
export async function writeScript(r: ExecRow): Promise<string> {
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const c = await call(r.executor, 'check', [madeHome(r.executor)]);
  const problem = problemOf(c, titleOf(r.executor));
  if (problem) throw new Error(problem);
  const l = await call(r.executor, 'launchSpec', [specOf(r)]) as LaunchSpec;
  if (typeof l?.command !== 'string' || !isAbsolute(l.command) || !Array.isArray(l.args)) throw new Error(`${r.executor}: launchSpec gave no command`);
  const env = Object.entries(l.env ?? {});
  for (const [k] of env) if (!/^[A-Za-z_]\w*$/.test(k)) throw new Error(`${r.executor}: ${k} is not a variable name`);
  // A socket left by a process that was killed would keep the new one from listening.
  rmSync(socketOf(r.id), { force: true });
  const file = scriptOf(r.id);
  writeFileSync(file, [
    `cd ${q(r.cwd)} || exit 1`,
    `unset ${LOGIN_VARS.join(' ')} LAZYWHALE_TASK LAZYWHALE_SESSION`,
    ...Object.entries(GIT_ENV).map(([k, v]) => `export ${k}=${q(v)}`),
    ...env.map(([k, v]) => `export ${k}=${q(String(v))}`),
    // Not exec: the shell stays, with this script's name on it, for as long as the agent runs.
    `${[l.command, ...l.args].map((a) => q(String(a))).join(' ')} 2>> ${q(join(sessDir, `${r.id}.err`))}`,
    'exit $?',
  ].join('\n') + '\n', { mode: 0o700 });
  return file;
}

export const openSession = (r: ExecRow) => call(r.executor, 'open', [specOf(r)]);
export const sendTo = (r: ExecRow, text: string) => call(r.executor, 'send', [refOf(r), text]);
export const interruptIt = (r: ExecRow) => call(r.executor, 'interrupt', [refOf(r)]);
/** Tells the plugin the process is about to end. The end goes on whatever it answers. */
export const closeIt = (r: ExecRow) => call(r.executor, 'close', [refOf(r)]).catch((e) => console.warn(`${r.executor}: close failed`, (e as Error).message)).finally(() => rmSync(socketOf(r.id), { force: true }));

/** The last lines the agent wrote to its error output, for the reason a start failed. */
export function lastErrors(id: string): string {
  try { return readFileSync(join(sessDir, `${id}.err`), 'utf8').trim().split('\n').slice(-5).join('\n').slice(-800); } catch { return ''; }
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
  const agents = ps.filter((p) => script.includes(p.ppid));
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
 * same ones. Throws for anything that is not one of the four kinds, whole: the caller refuses that.
 */
export function gateCalls(c: GateCall, cwd: string): ToolCall[] {
  switch (c?.kind) {
    case 'command': {
      const command = str(c.command, 'command');
      if (!command.trim()) throw new Error('the command is empty');
      return [{ tool: 'Bash', input: { command }, cwd: c.cwd === undefined ? cwd : resolve(cwd, str(c.cwd, 'cwd')) }];
    }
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
    console.warn(`[gate] ${r.executor} asked for something the gate could not judge:`, (e as Error).message);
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
export const doingNow = (id: string): SessionActivity => ({ sessionId: id, text: doing.get(id) ?? L('正在处理…', 'Working…') });
