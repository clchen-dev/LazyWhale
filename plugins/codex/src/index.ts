import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { definePlugin, type ExecutorCheck, type ExecutorUsage, type GateAnswer, type GateCall, type SessionEvent, type SessionRef, type SessionSpec } from '@lazywhale/plugin-sdk';
import { connect, obj, Rpc, type Obj } from './rpc.ts';
import { loose, looseThread, settings, TESTED } from './settings.ts';
import { commandStep, filesStep, plain, toolStep } from './steps.ts';
import { limitsOf, tokensOf } from './usage.ts';

/*
 * Codex as the executor of a task. Each session is one `codex app-server` that LazyWhale runs
 * in the task's tmux window; this plugin talks to it over its socket. Codex works in its sandbox without network and
 * asks before every step. The question goes to LazyWhale's gate as it is, and only a yes from there is a yes to Codex.
 */

const run = (cmd: string, args: string[]) => new Promise<string>((ok, no) => { execFile(cmd, args, { timeout: 10_000 }, (e, out) => (e ? no(e) : ok(out))); });
/** LazyWhale's own copy first, in a version it was tested with (scripts/setup.sh puts it there), then the one you installed. */
function findCodex(own: string): string | null {
  const dirs = [join(own, 'cli'), ...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin')];
  for (const d of dirs) if (isAbsolute(d)) { const f = join(d, 'codex'); try { accessSync(f, constants.X_OK); return f; } catch { /* not here */ } }
  return null;
}
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** What is remembered of a session: its conversation, whether it has begun, how many answers were passed on, and whether a turn was going on. */
interface Memo { thread: string; begun: boolean; said: number; busy: boolean }
interface Talk {
  rpc: Rpc; close: () => void; memo: Memo; save: () => void;
  turn: string | null; last: string;
  /** Steps the gate allowed, until they end; and the file changes a question may be about. */
  allowed: Map<string, GateCall>; changes: Map<string, unknown>;
  /** One message at a time. */
  sending: Promise<unknown>;
}

const UNREAD = 'LazyWhale action gate: this step could not be read, so it was not let through.';
const HOW = `You run inside LazyWhale. Every step you take is checked by its action gate. When a step is refused, a message says why: follow it, and do not try the same thing another way.
Your commands run in a sandbox that can write in the task's folder and has no network. For a command that needs the network or writes elsewhere (anything of git that fetches or records changes, gh, installing packages), ask to run it outside the sandbox (sandbox_permissions "require_escalated"), one command at a time.
LazyWhale's tools (propose_action, report_progress, ask_user, report_done and more) belong to the server lazywhale and are called mcp__lazywhale__<name>. When they are not listed for you, they are still there: in code they are on \`tools\`, and ALL_TOOLS describes them.
The project's instruction files were not loaded for you: before anything else read AGENTS.md (or CLAUDE.md) in the task's folder, when there is one, and follow it.`;

export default definePlugin({
  async activate(ctx) {
    const talks = new Map<string, Talk>(), opening = new Map<string, Promise<void>>();
    const memoDir = join(ctx.dataDir, 'sessions');
    mkdirSync(memoDir, { recursive: true });
    const memoFile = (id: string) => join(memoDir, `${id}.json`);
    const readMemo = (id: string): Memo | null => { try { return JSON.parse(readFileSync(memoFile(id), 'utf8')) as Memo; } catch { return null; } };
    const saveMemo = (id: string, m: Memo) => { writeFileSync(`${memoFile(id)}.new`, JSON.stringify(m)); renameSync(`${memoFile(id)}.new`, memoFile(id)); };
    // In the order they happened, whatever each one takes.
    let events: Promise<unknown> = Promise.resolve();
    const emit = (id: string, e: SessionEvent) => { events = events.then(() => ctx.executors.event(id, e)).catch((err) => ctx.log.warn(`${e.kind}: ${(err as Error).message}`)); };

    // ----- can it be used -----

    /** Starts a Codex of its own for a few questions about the account, and ends it. */
    async function ask<T>(bin: string, home: string, f: (rpc: Rpc) => Promise<T>): Promise<T> {
      const p = spawn(bin, ['app-server'], { env: { ...process.env, CODEX_HOME: home }, cwd: home, stdio: ['pipe', 'pipe', 'ignore'] });
      try {
        const rpc = new Rpc((t) => { p.stdin.write(`${t}\n`); }, { told: () => undefined, asked: async () => { throw new Error('not here'); }, closed: () => undefined });
        let buf = '';
        p.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) rpc.got(buf.slice(0, i)); });
        p.stdin.on('error', () => undefined);
        p.on('error', () => rpc.end()); p.on('exit', () => rpc.end());
        await rpc.hello();
        return await f(rpc);
      } finally { p.kill('SIGKILL'); }
    }
    let checked: { home: string; at: number; result: ExecutorCheck } | null = null;
    async function look(home: string): Promise<ExecutorCheck> {
      const bin = findCodex(ctx.dataDir);
      if (!bin) return { ok: false, problem: { zh: '这台 Mac 上没有安装 Codex。请在懒鲸的文件夹中运行 scripts/setup.sh --agent codex。', en: 'Codex is not installed on this Mac. Run scripts/setup.sh --agent codex in the LazyWhale folder.' } };
      const version = /(\d+\.\d+\.\S+)/.exec(await run(bin, ['--version']))?.[1] ?? '';
      if (!TESTED.includes(version)) return { ok: false, version, problem: { zh: `懒鲸尚未测试过 Codex ${version}，已测试的版本是 ${TESTED.join('、')}。在懒鲸的文件夹中运行 scripts/setup.sh --agent codex，会为懒鲸单独安装已测试的版本，不影响你自己的 Codex。`, en: `Codex ${version} has not been tested with LazyWhale; ${TESTED.join(', ')} has. Run scripts/setup.sh --agent codex in the LazyWhale folder: it installs a tested copy for LazyWhale and leaves yours as it is.` } };
      const a = await ask(bin, home, (rpc) => rpc.request('account/read', { refreshToken: false }, 10_000));
      if (a.requiresOpenaiAuth && !a.account) {
        const how = `CODEX_HOME=${shq(home)} codex login`;
        return { ok: false, version, problem: { zh: `Codex 未登录。请在终端运行一次：${how}`, en: `Codex is not signed in. Run this once in a terminal: ${how}` } };
      }
      return { ok: true, version };
    }
    async function check(home: string): Promise<ExecutorCheck> {
      if (checked && checked.home === home && Date.now() - checked.at < (checked.result.ok ? 30_000 : 2000)) return checked.result;
      const result = await look(home);
      checked = { home, at: Date.now(), result };
      return result;
    }

    /** From OpenAI, by way of Codex. Kept a minute: two parts of the page ask for it. */
    let used: { home: string; at: number; result: Promise<ExecutorUsage> } | null = null;
    async function lookUsage(home: string): Promise<ExecutorUsage> {
      const c = await check(home), bin = findCodex(ctx.dataDir);
      if (!c.ok || !bin) throw new Error(c.problem ? ctx.l(c.problem.zh, c.problem.en) : 'codex is not installed');
      const [limits, tokens] = await ask(bin, home, (rpc) => Promise.allSettled([rpc.request('account/rateLimits/read', undefined, 15_000), rpc.request('account/usage/read', {}, 15_000)]));
      for (const r of [limits, tokens]) if (r.status === 'rejected') ctx.log.warn(`usage: ${(r.reason as Error).message}`);
      if (limits.status === 'rejected' && tokens.status === 'rejected') throw new Error(ctx.l('Codex 暂未提供用量。使用 API key 登录时无法读取，使用 ChatGPT 账号登录才有。', 'Codex gave no usage. It has none to give when signed in with an API key, only with a ChatGPT account.'));
      return { plan: null, limits: null, ...(limits.status === 'fulfilled' ? limitsOf(limits.value) : {}), tokens: tokens.status === 'fulfilled' ? tokensOf(tokens.value) : null };
    }
    function usage(home: string): Promise<ExecutorUsage> {
      if (used && used.home === home && Date.now() - used.at < 60_000) return used.result;
      const mine = { home, at: Date.now(), result: lookUsage(home) };
      used = mine;
      mine.result.catch(() => { if (used === mine) used = null; });
      return mine.result;
    }

    // ----- a session -----

    /** The gate's answer to a step. For a no, its reason goes to the agent as a message, which it reads next. */
    async function gate(id: string, t: Talk, p: Obj, call: GateCall | null): Promise<boolean> {
      const a: GateAnswer = call ? await ctx.executors.askGate(id, call).catch((e) => ({ allow: false, reason: `LazyWhale action gate: no answer (${(e as Error).message}), so this step was not let through.` })) : { allow: false, reason: UNREAD };
      if (a?.allow === true) return true;
      if (typeof p.turnId === 'string') await t.rpc.request('turn/steer', { threadId: t.memo.thread, expectedTurnId: p.turnId, input: [{ type: 'text', text: a?.reason || UNREAD, text_elements: [] }] }, 5000).catch(() => undefined);
      return false;
    }
    const toolKey = (server: unknown, tool: unknown, input: unknown) => `tool ${JSON.stringify([server, tool, input ?? {}])}`;
    async function asked(id: string, t: Talk, method: string, p: Obj): Promise<unknown> {
      if (p.threadId !== t.memo.thread) throw new Error('LazyWhale: not this session');
      switch (method) {
        case 'item/commandExecution/requestApproval': {
          const call = commandStep(p);
          if (call?.kind === 'input' && call.text) emit(id, { kind: 'message', role: 'tool', text: `> ${call.text}` });
          if (!await gate(id, t, p, call) || !call) return { decision: 'decline' };
          if (call.kind === 'input') emit(id, { kind: 'result', call, ok: true, output: '' });
          else t.allowed.set(String(p.itemId), call);
          return { decision: 'accept' };
        }
        case 'item/fileChange/requestApproval': {
          // A root to open for the whole session is more than this one change.
          const call = p.grantRoot ? null : filesStep(t.changes.get(String(p.itemId)));
          if (!await gate(id, t, p, call) || !call) return { decision: 'decline' };
          t.allowed.set(String(p.itemId), call);
          return { decision: 'accept' };
        }
        case 'mcpServer/elicitation/request': {
          const call = toolStep(p);
          if (!await gate(id, t, p, call) || call?.kind !== 'tool') return { action: 'decline', content: null, _meta: null };
          t.allowed.set(toolKey(call.server, call.tool, call.input), call);
          return { action: 'accept', content: null, _meta: null };
        }
        case 'item/permissions/requestApproval': return { permissions: {}, scope: 'turn' };
        case 'item/tool/requestUserInput': return { answers: Object.fromEntries((Array.isArray(p.questions) ? p.questions : []).map((q) => [String(obj(q).id), { answers: ['Nobody reads questions here. Ask with the tool ask_user of the server lazywhale.'] }])) };
        default: throw new Error('LazyWhale: not allowed');
      }
    }

    function say(id: string, t: Talk, text: unknown) {
      if (typeof text !== 'string' || !text.trim()) return;
      t.last = text; t.memo.said++; t.save();
      emit(id, { kind: 'message', role: 'assistant', text });
    }
    function turnEnded(id: string, t: Talk, turn: Obj) {
      t.turn = null; t.memo.busy = false; t.save(); t.allowed.clear(); t.changes.clear();
      const e = obj(turn.error);
      if (turn.status === 'failed') {
        const text = [e.message, e.additionalDetails].filter(Boolean).join('\n') || 'Codex stopped with an error.';
        if (e.codexErrorInfo === 'usageLimitExceeded') emit(id, { kind: 'limit', text }); else emit(id, { kind: 'message', role: 'note', text });
      }
      emit(id, { kind: 'idle', text: t.last });
    }
    function told(id: string, t: Talk, method: string, p: Obj) {
      if (p.threadId !== t.memo.thread) return;
      const item = obj(p.item);
      switch (method) {
        case 'turn/started':
          t.turn = String(obj(p.turn).id); t.last = ''; t.memo.busy = true; t.memo.begun = true; t.save();
          emit(id, { kind: 'working' });
          return;
        case 'turn/completed': turnEnded(id, t, obj(p.turn)); return;
        case 'error': if (p.willRetry) emit(id, { kind: 'working', text: String(obj(p.error).message ?? '') }); return;
        case 'item/started': {
          const text = item.type === 'commandExecution' ? plain(String(item.command))
            : item.type === 'fileChange' ? (Array.isArray(item.changes) ? item.changes : []).map((c) => String(obj(c).path)).join('\n')
              : item.type === 'mcpToolCall' ? `${String(item.server)}.${String(item.tool)}` : null;
          if (item.type === 'fileChange') t.changes.set(String(item.id), item.changes);
          if (text) { emit(id, { kind: 'working', text }); emit(id, { kind: 'message', role: 'tool', text }); }
          return;
        }
        case 'item/completed': {
          if (item.type === 'agentMessage') return say(id, t, item.text);
          const key = item.type === 'mcpToolCall' ? toolKey(item.server, item.tool, item.arguments) : String(item.id);
          const call = t.allowed.get(key);
          if (!call) return;
          t.allowed.delete(key);
          const output = item.type === 'commandExecution' ? String(item.aggregatedOutput ?? '') : JSON.stringify(item.result ?? item.error ?? '');
          emit(id, { kind: 'result', call, ok: item.status === 'completed' && (item.exitCode ?? 0) === 0, output: output.slice(-20_000) });
          return;
        }
      }
    }

    async function begin(s: SessionSpec): Promise<void> {
      // `t` is set once the conversation is known; what comes before that waits for it.
      const at: { t: Talk | null; gone: boolean } = { t: null, gone: false };
      const early: [string, Obj][] = [];
      let ready!: () => void;
      const known = new Promise<void>((r) => { ready = r; });
      const c = await connect(s.socket, {
        told: (m, p) => { if (at.t) told(s.id, at.t, m, p); else early.push([m, p]); },
        asked: async (m, p) => { await known; if (!at.t) throw new Error('LazyWhale: no session'); return await asked(s.id, at.t, m, p); },
        closed: () => {
          at.gone = true; ready();
          const { t } = at;
          if (!t || talks.get(s.id) !== t) return;
          talks.delete(s.id); t.memo.busy = false; t.save();
          emit(s.id, { kind: 'ended', text: ctx.l('Codex 的进程已停止。发送消息即可重新启动。', 'The Codex process stopped. A message starts it again.') });
        },
      });
      try {
        const { rpc } = c;
        const version = await rpc.hello();
        if (!TESTED.includes(version)) throw new Error(ctx.l(`懒鲸尚未测试过 Codex ${version}。`, `Codex ${version} has not been tested with LazyWhale.`));
        const unsafe = (what: string) => new Error(ctx.l(`Codex 没有按懒鲸的限制运行，所以没有启动：${what}`, `Codex does not run within LazyWhale's limits, so it was not started: ${what}`));
        const [read, features] = await Promise.all([rpc.request('config/read', { cwd: s.cwd, includeLayers: true }), rpc.request('experimentalFeature/list', { limit: 1000 })]);
        const bad = features.nextCursor ? 'the list of features' : loose(s, read, features.data);
        if (bad) throw unsafe(bad);

        const old = readMemo(s.id);
        const how = { approvalPolicy: 'untrusted', sandbox: 'workspace-write', cwd: s.cwd, developerInstructions: `${s.instructions}\n\n${HOW}`.trim() };
        // Codex does not keep a conversation without a first message: there is nothing to go on with.
        const r = old?.begun ? await rpc.request('thread/resume', { threadId: old.thread, ...how }, 60_000) : await rpc.request('thread/start', how, 60_000);
        const badThread = looseThread(r);
        if (badThread) throw unsafe(badThread);
        const thread = obj(r.thread);
        if (typeof thread.id !== 'string' || (old?.begun && thread.id !== old.thread)) throw new Error('Codex gave no conversation');
        const memo: Memo = old?.begun ? old : { thread: thread.id, begun: false, said: 0, busy: false };
        if (at.gone) throw new Error('the connection to Codex closed');
        const t: Talk = { rpc, close: c.close, memo, save: () => saveMemo(s.id, memo), turn: null, last: '', allowed: new Map(), changes: new Map(), sending: Promise.resolve() };
        t.save();
        // What happened while nobody was connected: answers not passed on yet, and whether the turn still runs.
        const turns = (Array.isArray(thread.turns) ? thread.turns : []).map(obj);
        const items = (x: Obj) => (Array.isArray(x.items) ? x.items : []).map(obj);
        const said = turns.flatMap(items).filter((i) => i.type === 'agentMessage' && String(i.text).trim());
        for (const i of said.slice(memo.said)) say(s.id, t, i.text);
        const lastTurn = turns.at(-1);
        if (lastTurn?.status === 'inProgress') {
          t.turn = String(lastTurn.id);
          for (const i of items(lastTurn)) if (i.type === 'fileChange') t.changes.set(String(i.id), i.changes);
          emit(s.id, { kind: 'working' });
        } else if (memo.busy) turnEnded(s.id, t, lastTurn ?? {});
        at.t = t;
        talks.set(s.id, t);
        const have = new Set(said.map((i) => i.id));
        for (const [m, p] of early) if (!(m === 'item/completed' && have.has(obj(p.item).id))) told(s.id, t, m, p);
        ready();
      } catch (e) { ready(); c.close(); throw e; }
    }
    function open(s: SessionSpec): Promise<void> {
      if (talks.has(s.id)) return Promise.resolve();
      let p = opening.get(s.id);
      if (!p) { p = begin(s).finally(() => opening.delete(s.id)); opening.set(s.id, p); }
      return p;
    }
    const talk = (r: SessionRef): Talk => { const t = talks.get(r.id); if (!t) throw new Error(ctx.l('尚未连接这个 Codex。', 'Not connected to this Codex.')); return t; };

    async function deliver(t: Talk, text: string) {
      const input = [{ type: 'text', text, text_elements: [] }], threadId = t.memo.thread;
      // The turn may end just now: then the message begins the next one.
      if (t.turn) { try { await t.rpc.request('turn/steer', { threadId, expectedTurnId: t.turn, input }); return; } catch { /* below */ } }
      await t.rpc.request('turn/start', { threadId, input });
    }

    ctx.executors.provide('codex', {
      check, usage,
      async launchSpec(s) {
        const command = findCodex(ctx.dataDir);
        if (!command) throw new Error('codex is not installed');
        return { command, args: ['app-server', '--listen', `unix://${s.socket}`, ...(await settings(s)).flatMap((x) => ['-c', x])], env: { CODEX_HOME: s.home } };
      },
      open,
      async send(r, text) { const t = talk(r); const p = t.sending.then(() => deliver(t, text)); t.sending = p.catch(() => undefined); await p; },
      async interrupt(r) { const t = talk(r); if (t.turn) await t.rpc.request('turn/interrupt', { threadId: t.memo.thread, turnId: t.turn }); },
      async close(r) { const t = talks.get(r.id); if (!t) return; talks.delete(r.id); t.memo.busy = false; t.save(); t.close(); },
    });
    ctx.subscriptions.push({ dispose: () => { for (const [id, t] of talks) { talks.delete(id); t.close(); } } });

    // After a restart of this plugin or of LazyWhale the agents still run: go on where they are.
    void ctx.executors.live().then((all) => Promise.all(all.map((s) => open(s).catch((e) => {
      ctx.log.error(e);
      emit(s.id, { kind: 'ended', text: (e as Error).message });
    })))).catch((e) => ctx.log.error(e));
  },
});
