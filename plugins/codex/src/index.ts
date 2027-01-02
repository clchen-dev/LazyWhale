import { execFile } from 'node:child_process';
import { accessSync, constants, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { definePlugin, type AgentAnswer, type AgentApp, type AgentQuestion, type ExecutorCheck, type ExecutorSignIn, type ExecutorUsage, type GateAnswer, type GateCall, type SessionEvent, type SessionRef, type SessionSpec, type TerminalProgram } from '@lazywhale/plugin-sdk';
import { appsSettings, askSettings, question } from './question.ts';
import { connect, obj, Rpc, type Obj } from './rpc.ts';
import { loose, looseThread, screenSettings, settings, TESTED } from './settings.ts';
import { commandStep, filesStep, plain, toolStep } from './steps.ts';
import { screens, type Screens } from './terminal.ts';
import { limitsOf, tokensOf } from './usage.ts';

/*
 * Codex as the executor of a task. Each session is one `codex app-server` that LazyWhale runs
 * in the task's tmux window; this plugin talks to it over its socket. Codex works in its sandbox without network and
 * asks before every step. The question goes to LazyWhale's gate as it is, and only a yes from there is a yes to Codex.
 */

const run = (cmd: string, args: string[]) => new Promise<string>((ok, no) => { execFile(cmd, args, { timeout: 10_000 }, (e, out) => (e ? no(e) : ok(out))); });
/** `own`: where LazyWhale puts the one it installs (app/server/src/core/agentInstall.ts), before the user's own. */
function findCodex(own: string): string | null {
  const dirs = [own, ...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin')];
  for (const d of dirs) if (isAbsolute(d)) { const f = join(d, 'codex'); try { accessSync(f, constants.X_OK); return realpathSync(f); } catch { /* not here */ } }
  return null;
}
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** What is remembered of a session: its conversation, whether it has begun, how many answers were passed on, and whether a turn was going on. */
interface Memo { base?: { model: string; effort: string }; overridden?: boolean; thread: string; begun: boolean; said: number; busy: boolean }
function offered(data: unknown, includeHidden = false) {
  return (Array.isArray(data) ? data : []).map(obj).flatMap(m => {
    if ((!includeHidden && m.hidden) || typeof m.model !== 'string' || !m.model) return [];
    const efforts = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
      .map(x => obj(x).reasoningEffort).filter((x): x is string => typeof x === 'string');
    return [{ model: m.model, efforts, normal: typeof m.defaultReasoningEffort === 'string' ? m.defaultReasoningEffort : undefined }];
  });
}
interface Talk {
  rpc: Rpc; close: () => void; memo: Memo; save: () => void;
  turn: string | null; last: string;
  /** Steps the gate allowed, until they end; and the file changes a question may be about. */
  allowed: Map<string, GateCall>; changes: Map<string, unknown>;
  /** One message at a time. */
  sending: Promise<unknown>;
  /** Where Codex's own screen connects to, once the page asked for it (terminal.ts). */
  screens?: Promise<Screens>;
}

const UNREAD = 'LazyWhale action gate: this step could not be read, so it was not let through.';
const HOW = `You run inside LazyWhale. Every step you take is checked by its action gate. When a step is refused, a message says why: follow it, and do not try the same thing another way.
Your commands run in a sandbox that can write in the task's folder and has no network. For a command that needs the network or writes elsewhere (anything of git that fetches or records changes, gh, installing packages), ask to run it outside the sandbox (sandbox_permissions "require_escalated"), one command at a time.
LazyWhale's tools (propose_action, report_progress, ask_user, report_done and more) belong to the server lazywhale and are called mcp__lazywhale__<name>. When they are not listed for you, they are still there: in code they are on \`tools\`, and ALL_TOOLS describes them.
The project's instruction files were not loaded for you: before anything else read AGENTS.md (or CLAUDE.md) in the task's folder, when there is one, and follow it.`;

export default definePlugin({
  async activate(ctx) {
    const talks = new Map<string, Talk>(), opening = new Map<string, Promise<void>>();
    const readMemo = (id: string) => ctx.storage.get<Memo>(`sessions/${id}`), saveMemo = (id: string, m: Memo) => { ctx.storage.set(`sessions/${id}`, m); };
    // In the order they happened, whatever each one takes.
    let events: Promise<unknown> = Promise.resolve();
    const emit = (id: string, e: SessionEvent) => { events = events.then(() => ctx.executors.event(id, e)).catch((err) => ctx.log.warn(`${e.kind}: ${(err as Error).message}`)); };

    // ----- can it be used -----

    /** Starts a Codex of its own for a few questions about the account, and ends it. */
    async function ask<T>(bin: string, home: string, f: (rpc: Rpc) => Promise<T>, told: (method: string, p: Obj) => void = () => undefined, set: string[] = []): Promise<T> {
      const p = ctx.programs.start('questions', bin, ['app-server', ...set.flatMap((x) => ['-c', x])], { env: { CODEX_HOME: home }, cwd: home, stdout: 'read' });
      let ended = false;
      try {
        const rpc = new Rpc((t) => { p.stdin.write(`${t}\n`); }, { say: (key, values) => ctx.tr(key, values), told, asked: async () => { throw new Error('not here'); }, closed: () => { ended = true; told('closed', {}); } });
        let buf = '';
        p.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) rpc.got(buf.slice(0, i)); });
        void p.ended.then(() => rpc.end());
        await rpc.hello();
        return await f(rpc);
      } catch (e) {
        if (!ended) throw e;
        // What it says when it does not start, as with a setting it does not take.
        throw new Error([(e as Error).message, (await p.ended).said.slice(-600).trim()].filter(Boolean).join(': '));
      } finally { void p.stop(0); }
    }
    /** A turn was refused for its sign-in: the next look asks ChatGPT itself, where the login on this Mac still looks good. */
    let refused = false;
    let checked: { home: string; bin: string | null; lang: string; at: number; result: ExecutorCheck } | null = null;
    async function look(home: string): Promise<ExecutorCheck> {
      const bin = findCodex(join(ctx.dataDir, 'bin'));
      if (!bin) return { ok: false, problem: ctx.tr('codexIsNotInstalled'), need: 'install' };
      const version = /(\d+\.\d+\.\S+)/.exec(await run(bin, ['--version']))?.[1] ?? '';
      if (!TESTED.includes(version)) return { ok: false, version, problem: ctx.tr('codexHasNotBeen', { version, TESTED: TESTED.join(ctx.tr('and')) }), need: 'version' };
      const { a, modelOptions } = await ask(bin, home, async (rpc) => {
        const a = await rpc.request('account/read', { refreshToken: refused }, 10_000).catch((e) => { if (refused) return null; throw e; });
        const list = await rpc.request('model/list', { limit: 100 }, 4000).catch(() => null);
        return { a, modelOptions: offered(list?.data) };
      });
      if (!a) return { ok: false, version, problem: ctx.tr('signInIsOver'), need: 'signIn' };
      if (a.requiresOpenaiAuth && !a.account) return { ok: false, version, problem: ctx.tr(refused ? 'signInIsOver' : 'codexIsNotSigned'), need: 'signIn' };
      refused = false;
      const a1 = obj(a.account);
      return { ok: true, version, ...(modelOptions.length ? { modelOptions } : {}), ...(a.account ? { who: typeof a1.email === 'string' ? a1.email : a1.type === 'apiKey' ? 'API key' : 'ChatGPT' } : {}) };
    }
    async function check(home: string): Promise<ExecutorCheck> {
      // One that was removed or put back since is looked at again at once.
      const bin = findCodex(join(ctx.dataDir, 'bin'));
      if (checked && checked.home === home && checked.bin === bin && checked.lang === ctx.env.lang && Date.now() - checked.at < (checked.result.ok ? 30_000 : 2000)) return checked.result;
      const result = await look(home);
      checked = { home, bin, lang: ctx.env.lang, at: Date.now(), result };
      return result;
    }

    /**
     * ChatGPT's own page, opened by the user: Codex waits for its answer on a port of this Mac and keeps the login in
     * LazyWhale's folder for it. Nothing of it passes through here but the address.
     */
    let signing: { state: ExecutorSignIn; end: () => void } | null = null;
    const IDLE: ExecutorSignIn = { state: 'idle', url: null, error: null };
    function startSignIn(home: string): ExecutorSignIn {
      if (signing && signing.state.state !== 'failed') return signing.state;
      const bin = findCodex(join(ctx.dataDir, 'bin'));
      if (!bin) return { state: 'failed', url: null, error: ctx.tr('codexIsNotInstalled') };
      const over = new AbortController(), mine = signing = { state: { state: 'starting', url: null, error: null } as ExecutorSignIn, end: () => over.abort() };
      const late = setTimeout(() => over.abort(new Error(ctx.tr('notSignedInInTime'))), 600_000);
      let told: (p: Obj) => void = () => undefined;
      const done = new Promise<Obj>((r) => { told = r; });
      ask(bin, home, async (rpc) => {
        const r = await rpc.request('account/login/start', { type: 'chatgpt' });
        mine.state = { state: 'open', url: String(r.authUrl), error: null };
        const gone = new Promise<never>((_, no) => { over.signal.addEventListener('abort', () => no(over.signal.reason), { once: true }); });
        const p = await Promise.race([done, gone]).catch(async (e) => { await rpc.request('account/login/cancel', { loginId: r.loginId }, 2000).catch(() => undefined); throw e; });
        if (p.success !== true) throw new Error(String(p.error ?? '') || ctx.tr('signInDidNotWork'));
      }, (method, p) => { if (method === 'account/login/completed' || method === 'closed') told(p); }).then(() => { if (signing === mine) signing = null; }, (e: Error) => {
        if (signing !== mine) return;
        mine.state = { state: 'failed', url: null, error: e.message };
      }).finally(() => { clearTimeout(late); checked = null; refused = false; });
      return mine.state;
    }
    async function signIn(home: string, act: 'start' | 'state' | 'cancel'): Promise<ExecutorSignIn> {
      if (act === 'start') return startSignIn(home);
      if (act === 'cancel') { const s = signing; signing = null; s?.end(); }
      return signing?.state ?? IDLE;
    }

    async function signOut(home: string): Promise<void> {
      const bin = findCodex(join(ctx.dataDir, 'bin'));
      if (!bin) throw new Error(ctx.tr('codexIsNotInstalled'));
      try { await ask(bin, home, (rpc) => rpc.request('account/logout', undefined, 15_000)); } finally { checked = null; used = null; }
    }

    /** LazyWhale's own short questions (question.ts), in an empty folder, so that no project's instructions are read. */
    async function answer(home: string, q: AgentQuestion, signal: AbortSignal): Promise<AgentAnswer> {
      const c = await check(home), bin = findCodex(join(ctx.dataDir, 'bin'));
      if (!c.ok || !bin) return { ok: false, why: 'setup', problem: c.problem ?? ctx.tr('codexIsNotInstalled') };
      const cwd = join(ctx.dataDir, 'ask'), heard = { told: (_m: string, _p: Obj): void => undefined };
      mkdirSync(cwd, { recursive: true });
      const late = AbortSignal.any([signal, AbortSignal.timeout(q.timeoutMs)]);
      try { return await ask(bin, home, (rpc) => question(rpc, heard, q, cwd, late), (m, p) => heard.told(m, p), askSettings()); } catch (e) {
        return { ok: false, why: 'other', problem: late.aborted && !signal.aborted ? ctx.tr('noAnswerInTime') : (e as Error).message };
      }
    }

    /** From OpenAI, by way of Codex. Kept a minute: two parts of the page ask for it. */
    let used: { home: string; at: number; result: Promise<ExecutorUsage> } | null = null;
    async function lookUsage(home: string): Promise<ExecutorUsage> {
      const c = await check(home), bin = findCodex(join(ctx.dataDir, 'bin'));
      if (!c.ok || !bin) throw new Error(c.problem ?? ctx.tr('codexIsNotInstalled'));
      const [limits, tokens] = await ask(bin, home, (rpc) => Promise.allSettled([rpc.request('account/rateLimits/read', undefined, 15_000), rpc.request('account/usage/read', {}, 15_000)]));
      for (const r of [limits, tokens]) if (r.status === 'rejected') ctx.log.warn(`usage: ${(r.reason as Error).message}`);
      if (limits.status === 'rejected' && tokens.status === 'rejected') throw new Error(ctx.tr('codexGaveNoUsage'));
      return { plan: null, limits: null, ...(limits.status === 'fulfilled' ? limitsOf(limits.value) : {}), tokens: tokens.status === 'fulfilled' ? tokensOf(tokens.value) : null };
    }
    function usage(home: string): Promise<ExecutorUsage> {
      if (used && used.home === home && Date.now() - used.at < 60_000) return used.result;
      const mine = { home, at: Date.now(), result: lookUsage(home) };
      used = mine;
      mine.result.catch(() => { if (used === mine) used = null; });
      return mine.result;
    }

    /** The apps the ChatGPT account is connected to (app/list, experimental). The list holds every app there is; only the account's own count. */
    async function apps(home: string): Promise<AgentApp[]> {
      const c = await check(home), bin = findCodex(join(ctx.dataDir, 'bin'));
      if (!c.ok || !bin) throw new Error(c.problem ?? ctx.tr('codexIsNotInstalled'));
      return ask(bin, home, async (rpc) => {
        const mine: AgentApp[] = [];
        let cursor: unknown = null;
        for (let page = 0; page < 30; page++) {
          const r: Obj = await rpc.request('app/list', { limit: 200, ...(cursor ? { cursor } : {}) }, 30_000);
          for (const a of (Array.isArray(r.data) ? r.data : []).map(obj)) if (a.isAccessible === true && typeof a.id === 'string') mine.push({ id: a.id, name: typeof a.name === 'string' && a.name ? a.name : a.id, state: a.isEnabled === false ? 'off' : 'ok' });
          if (!(cursor = r.nextCursor)) break;
        }
        return mine;
      }, undefined, appsSettings());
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
    /** Codex names it itself, or passes on the 401 of what it asked ({ httpConnectionFailed: { httpStatusCode: 401 } }). */
    const loginRefused = (info: unknown) => info === 'unauthorized' || Object.values(obj(info)).some((x) => obj(x).httpStatusCode === 401);
    function turnEnded(id: string, t: Talk, turn: Obj) {
      t.turn = null; t.memo.busy = false; t.save(); t.allowed.clear(); t.changes.clear();
      const e = obj(turn.error);
      if (turn.status === 'failed') {
        const text = [e.message, e.additionalDetails].filter(Boolean).join('\n') || 'Codex stopped with an error.';
        if (e.codexErrorInfo === 'usageLimitExceeded') emit(id, { kind: 'limit', text });
        else if (loginRefused(e.codexErrorInfo)) { refused = true; checked = null; emit(id, { kind: 'message', role: 'note', text: ctx.tr('signInIsOver') }); }
        else emit(id, { kind: 'message', role: 'note', text });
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
          // Typed on Codex's own screen: LazyWhale's own messages carry no id of a client.
          if (item.type === 'userMessage' && item.clientId) { const text = (Array.isArray(item.content) ? item.content : []).map((c) => obj(c).text).filter((x) => typeof x === 'string').join('\n'); if (text.trim()) emit(id, { kind: 'message', role: 'user', text }); return; }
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

    const endScreens = (t: Talk) => { const all = t.screens; t.screens = undefined; void all?.then((x) => x.close(), () => undefined); };
    /** Codex's own program on this conversation, in a folder of its own: it needs no login, and what is chosen in it changes no session. */
    async function terminal(r: SessionRef): Promise<TerminalProgram | null> {
      const t = talks.get(r.id), bin = findCodex(join(ctx.dataDir, 'bin'));
      // Codex keeps no conversation before its first message: there is nothing to show.
      if (!t || !bin || !t.memo.begun) return null;
      t.screens ??= screens(r.socket.replace(/\.sock$/, '.term'), r.socket, t.memo.thread, () => ctx.tr('notOnThisScreen'));
      const { socket } = await t.screens.catch((e) => { t.screens = undefined; throw e; });
      const home = join(ctx.dataDir, 'terminal');
      mkdirSync(home, { recursive: true, mode: 0o700 });
      return { command: bin, args: ['resume', t.memo.thread, '--remote', `unix://${socket}`, ...screenSettings(home).flatMap((x) => ['-c', x])], env: { CODEX_HOME: home }, cwd: home };
    }

    async function begin(s: SessionSpec): Promise<void> {
      // `t` is set once the conversation is known; what comes before that waits for it.
      const at: { t: Talk | null; gone: boolean } = { t: null, gone: false };
      const early: [string, Obj][] = [];
      let ready!: () => void;
      const known = new Promise<void>((r) => { ready = r; });
      const c = await connect(s.socket, {
        say: (key, values) => ctx.tr(key, values),
        told: (m, p) => { if (at.t) told(s.id, at.t, m, p); else early.push([m, p]); },
        asked: async (m, p) => { await known; if (!at.t) throw new Error('LazyWhale: no session'); return await asked(s.id, at.t, m, p); },
        closed: () => {
          at.gone = true; ready();
          const { t } = at;
          if (t) endScreens(t);
          if (!t || talks.get(s.id) !== t) return;
          talks.delete(s.id); t.memo.busy = false; t.save();
          emit(s.id, { kind: 'ended', text: ctx.tr('theCodexProcessStopped') });
        },
      });
      try {
        const { rpc } = c;
        const version = await rpc.hello();
        if (!TESTED.includes(version)) throw new Error(ctx.tr('codexHasNotBeenTested', { version }));
        const unsafe = (what: string) => new Error(ctx.tr('codexDoesNotRun', { what }));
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
        if (typeof thread.id !== 'string' || (old?.begun && thread.id !== old.thread)) throw new Error(ctx.tr('gaveNoConversation'));
        const memo: Memo = old?.begun ? old : { thread: thread.id, begun: false, said: 0, busy: false };
        // A turn override sticks to the thread, even across resume. Remember the original pair before changing it.
        if (!memo.base && typeof r.model === 'string') memo.base = { model: r.model, effort: typeof r.reasoningEffort === 'string' ? r.reasoningEffort : '' };
        if (at.gone) throw new Error(ctx.tr('connectionClosed'));
        const t: Talk = { rpc, close: () => { c.close(); endScreens(t); }, memo, save: () => saveMemo(s.id, memo), turn: null, last: '', allowed: new Map(), changes: new Map(), sending: Promise.resolve() };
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
    const talk = (r: SessionRef): Talk => { const t = talks.get(r.id); if (!t) throw new Error(ctx.tr('notConnectedToThis')); return t; };

    async function deliver(t: Talk, text: string, choice: SessionRef['choice']) {
      const input = [{ type: 'text', text, text_elements: [] }], threadId = t.memo.thread;
      // The turn may end just now: then the message begins the next one.
      if (t.turn) { try { await t.rpc.request('turn/steer', { threadId, expectedTurnId: t.turn, input }); return; } catch { /* below */ } }
      const use = choice?.model ? choice : t.memo.overridden ? t.memo.base : undefined;
      // An omitted or null effort keeps the last turn's override. Resolve the model's own default explicitly.
      let effort = use?.effort;
      if (use && !effort) {
        effort = checked?.result.modelOptions?.find(m => m.model === use.model)?.normal;
        if (!effort) {
          const list = await t.rpc.request('model/list', { limit: 100, includeHidden: true }, 4000).catch(() => null);
          effort = offered(list?.data, true).find(m => m.model === use.model)?.normal;
        }
      }
      await t.rpc.request('turn/start', { threadId, input, ...(use ? { model: use.model, effort: effort || null } : {}) });
      t.memo.overridden = !!choice?.model;
      t.save();
    }

    ctx.executors.provide('codex', {
      check, usage, signIn, signOut, ask: answer, apps, terminal,
      async launchSpec(s) {
        const command = findCodex(join(ctx.dataDir, 'bin'));
        if (!command) throw new Error(ctx.tr('codexIsNotInstalled'));
        return { command, args: ['app-server', '--listen', `unix://${s.socket}`, ...(await settings(s)).flatMap((x) => ['-c', x])], env: { CODEX_HOME: s.home } };
      },
      open,
      async send(r, text) { const t = talk(r); const p = t.sending.then(() => deliver(t, text, r.choice)); t.sending = p.catch(() => undefined); await p; },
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
