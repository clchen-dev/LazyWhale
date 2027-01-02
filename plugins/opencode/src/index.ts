import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { definePlugin, type AgentAnswer, type AgentQuestion, type ExecutorCheck, type GateAnswer, type GateCall, type SessionEvent, type SessionRef, type SessionSpec } from '@lazywhale/plugin-sdk';
import { account, envOf, signInEnded } from './account.ts';
import { connect, list, obj, type Acp, type Obj } from './acp.ts';
import { fullName, isFree, optionsOf, standardOf } from './models.ts';
import { freeIsOver, nothingLeft, question } from './question.ts';
import { askSettings, ENV, GO, goLaunch, goSettings, HOW, HOW_GO, NO_FREE, settings, TESTED } from './settings.ts';
import { accountStepOf, lineOf, stepOf, textOf } from './steps.ts';

/*
 * OpenCode as the executor of a task, in two ways (docs/MODEL-ACCESS.md): `opencode-go` on OpenCode's own models (the free
 * ones without an account, more with a Go subscription), `opencode` on a model API the user has a key for. Each session is one `opencode acp` in LazyWhale's
 * sandbox, in the task's tmux window; this plugin talks to it over the session's socket. It asks before every step, and only
 * a yes from LazyWhale's gate is a yes to OpenCode.
 */

/** The instructions, in the part of its home that it cannot write itself. */
function instructionsIn(home: string, text: string): string {
  const dir = join(home, '.config/opencode'), file = join(dir, 'lazywhale.md');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, text.trim());
  return file;
}
/** `own`: where LazyWhale puts the one it installs (app/server/src/core/agentInstall.ts), before the user's own. */
function findOpenCode(own: string): string | null {
  const dirs = [own, ...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.opencode/bin'), join(homedir(), '.local/bin')];
  for (const d of dirs) if (isAbsolute(d)) { const f = join(d, 'opencode'); try { accessSync(f, constants.X_OK); return realpathSync(f); } catch { /* not here */ } }
  return null;
}
const versionOf = (bin: string, home: string) => new Promise<string>((ok, no) => {
  execFile(bin, ['--version'], { timeout: 15_000, cwd: home, env: { PATH: process.env.PATH, HOME: home, ...ENV } }, (e, out) => (e ? no(e) : ok(/(\d+\.\d+\.\S+)/.exec(out)?.[1] ?? '')));
});

/** What is remembered of a session: its conversation, the run of the agent it was opened in, and the request of the turn that is going on. */
interface Memo { session: string; boot: string; turn: string | null }
interface Talk {
  /** On the user's account: where the task works, and the folder with their sign-in. */
  account: { cwd: string; home: string } | null;
  acp: Acp; memo: Memo; save: () => void;
  /** What it is saying, until it is whole; and the last whole thing it said in this turn. */
  text: string; part: unknown; last: string;
  tools: Map<string, string>;
  /** What the page shows of each of them: a command that runs is told again with every piece of its output. */
  shown: Map<string, string>;
  /** Steps the gate allowed, until they end: OpenCode asks twice about one that leaves the folder. */
  allowed: Map<string, { asked: string; call: GateCall }>;
  /** Why steps of this turn were refused. A refusal ends OpenCode's turn; the next one begins with this. */
  refused: string[]; stopped: boolean;
  /** One message at a time. */
  sending: Promise<unknown>;
}

const UNREAD = 'LazyWhale action gate: this step could not be read, so it was not let through.';

export default definePlugin({
  async activate(ctx) {
    const talks = new Map<string, Talk>(), opening = new Map<string, Promise<void>>();
    const readMemo = (id: string) => ctx.storage.get<Memo>(`sessions/${id}`), saveMemo = (id: string, m: Memo) => { ctx.storage.set(`sessions/${id}`, m); };
    // In the order they happened, whatever each one takes.
    let events: Promise<unknown> = Promise.resolve();
    const emit = (id: string, e: SessionEvent) => { events = events.then(() => ctx.executors.event(id, e)).catch((err) => ctx.log.warn(`${e.kind}: ${(err as Error).message}`)); };

    // ----- can it be used -----

    const bin = () => findOpenCode(join(ctx.dataDir, 'bin'));
    async function program(home: string): Promise<ExecutorCheck> {
      const b = bin();
      if (!b) return { ok: false, problem: ctx.tr('opencodeIsNotInstalled'), need: 'install' };
      const version = await versionOf(b, home);
      if (!TESTED.includes(version)) return { ok: false, version, problem: ctx.tr('opencodeHasNotBeen', { version, TESTED: TESTED.join(ctx.tr('and')) }), need: 'version' };
      return { ok: true, version };
    }
    /** Kept a while, for the program that was there: one that was removed or put back since is looked at again at once. */
    function kept<T extends ExecutorCheck>(look: (home: string) => Promise<T>) {
      let was: { bin: string | null; lang: string; at: number; result: Promise<T>; ok: boolean } | null = null;
      return {
        forget: () => { was = null; },
        get(home: string): Promise<T> {
          const b = bin();
          if (was && was.bin === b && was.lang === ctx.env.lang && Date.now() - was.at < (was.ok ? 30_000 : 2000)) return was.result;
          const mine = { bin: b, lang: ctx.env.lang, at: Date.now(), result: look(home), ok: true as boolean };
          was = mine;
          mine.result.then((c) => { mine.at = Date.now(); mine.ok = c.ok; }, () => { if (was === mine) was = null; });
          return mine.result;
        },
      };
    }
    const onApi = kept(program);
    const mine = account(ctx, bin, () => onAccount.forget());
    const onAccount = kept(async (home): Promise<ExecutorCheck & { models?: string[] }> => { const p = await program(home); return p.ok ? mine.look(home, p.version!) : p; });

    // ----- a session -----

    async function asked(id: string, t: Talk, rpcId: unknown, p: Obj): Promise<void> {
      const tool = obj(p.toolCall), key = String(tool.toolCallId), what = JSON.stringify([tool.name, tool.rawInput, tool.content ?? null]), mine = p.sessionId === t.memo.session;
      // Only ever this once: "always" would be OpenCode's own rule from then on.
      const permit = (kind: string) => {
        const o = list(p.options).find((x) => x.kind === kind);
        t.acp.answer(rpcId, { outcome: o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' } });
      };
      if (mine && t.allowed.get(key)?.asked === what) return permit('allow_once');
      const call = !mine ? null : t.account ? accountStepOf(tool, t.account.cwd, t.account.home) : stepOf(tool);
      const a: GateAnswer = call ? await ctx.executors.askGate(id, call).catch((e) => ({ allow: false, reason: `LazyWhale action gate: no answer (${(e as Error).message}), so this step was not let through.` })) : { allow: false, reason: UNREAD };
      if (a?.allow === true && call) { t.allowed.set(key, { asked: what, call }); return permit('allow_once'); }
      t.refused.push(a?.reason || UNREAD);
      permit('reject_once');
    }

    /** What it was saying is whole: a step follows, another message, or the end. */
    function flush(id: string, t: Talk) {
      const { text } = t;
      t.text = ''; t.part = undefined;
      if (!text.trim()) return;
      t.last = text;
      emit(id, { kind: 'message', role: 'assistant', text });
    }
    function begin(id: string, t: Talk, text: string) {
      t.memo.turn = randomUUID(); t.last = ''; t.stopped = false; t.refused = []; t.save();
      t.acp.post('session/prompt', { sessionId: t.memo.session, prompt: [{ type: 'text', text }] }, t.memo.turn);
      emit(id, { kind: 'working' });
    }
    function turnEnded(id: string, t: Talk, error: unknown) {
      flush(id, t);
      t.allowed.clear(); t.tools.clear(); t.shown.clear();
      if (t.refused.length && !t.stopped && !error) return begin(id, t, t.refused.join('\n\n'));
      t.memo.turn = null; t.refused = []; t.save();
      if (error) {
        const e = obj(error), more = obj(e.data);
        // What the model API said is already in the conversation (app/server/src/core/modelPort.ts).
        const said = JSON.stringify(error);
        // Its account's sign-in ended in the middle: OpenCode's own words name neither the account nor what to do.
        if (!said.includes('LazyWhale model API:') && signInEnded(said)) { onAccount.forget(); emit(id, { kind: 'message', role: 'note', text: ctx.tr('signInIsOver') }); }
        else if (!said.includes('LazyWhale model API:')) {
          const text = [e.message, more.message ?? more.details].filter((x) => typeof x === 'string').join('\n') || 'OpenCode stopped with an error.';
          emit(id, t.account && nothingLeft(said) ? { kind: 'limit', text: freeIsOver(said) ? ctx.tr('freeIsUsedUp') : text } : { kind: 'message', role: 'note', text });
        }
      }
      emit(id, { kind: 'idle', text: t.last });
    }
    function update(id: string, t: Talk, u: Obj) {
      const key = String(u.toolCallId);
      switch (u.sessionUpdate) {
        case 'agent_message_chunk': {
          const c = obj(u.content);
          if (u.messageId !== undefined && u.messageId !== t.part) { flush(id, t); t.part = u.messageId; }
          if (c.type === 'text') t.text += String(c.text);
          return;
        }
        case 'tool_call': flush(id, t); t.tools.set(key, String(u.name)); return;
        case 'tool_call_update': {
          if (u.status === 'in_progress') {
            const text = lineOf(t.tools.get(key) ?? '', obj(u.rawInput));
            if (text.trim() && t.shown.get(key) !== text) { t.shown.set(key, text); emit(id, { kind: 'working', text }); emit(id, { kind: 'message', role: 'tool', text }); }
            return;
          }
          if (u.status !== 'completed' && u.status !== 'failed') return;
          const step = t.allowed.get(key), code = obj(obj(u.rawOutput).metadata).exit;
          t.allowed.delete(key);
          if (step) emit(id, { kind: 'result', call: step.call, ok: u.status === 'completed' && (typeof code !== 'number' || code === 0), output: textOf(u.content).slice(-20_000) });
          return;
        }
      }
    }
    function line(id: string, t: Talk, m: Obj) {
      const p = obj(m.params);
      if (m.method === 'session/request_permission') return void asked(id, t, m.id, p).catch((e) => ctx.log.error(e));
      if (m.method === 'session/update') { if (p.sessionId === t.memo.session) update(id, t, obj(p.update)); return; }
      if (m.method !== undefined) { if (m.id !== undefined) t.acp.refuse(m.id, 'LazyWhale: not allowed'); return; }
      if (t.memo.turn && m.id === t.memo.turn) turnEnded(id, t, m.error);
    }

    async function start(s: SessionSpec): Promise<void> {
      // Until the conversation is open, what comes is kept; what a loaded one repeats of its past is not.
      const at: { t: Talk | null; acp: Acp | null; gone: boolean } = { t: null, acp: null, gone: false };
      const early: { n: number; m: Obj }[] = [];
      let got: Obj | null = null;
      const c = await connect(s.socket, {
        say: (key, values) => ctx.tr(key, values),
        line: (m) => { if (at.t) line(s.id, at.t, m); else got = m; },
        done: (n) => {
          if (!at.t) { if (got) early.push({ n, m: got }); got = null; return; }
          // What it is in the middle of saying is not acked: it would be lost with this process.
          if (!at.t.text) void events.then(() => at.acp?.ack(n));
        },
        closed: () => {
          at.gone = true;
          const { t } = at;
          if (!t || talks.get(s.id) !== t) return;
          talks.delete(s.id); t.memo.turn = null; t.save();
          emit(s.id, { kind: 'ended', text: ctx.tr('theOpencodeProcessStopped') });
        },
      });
      const { acp } = c;
      at.acp = acp;
      try {
        let memo = readMemo(s.id);
        const same = memo?.boot === c.boot;
        if (!same || !memo) {
          const r = await acp.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'lazywhale', version: '1' } }, 60_000);
          const version = String(obj(r.agentInfo).version);
          if (!TESTED.includes(version)) throw new Error(ctx.tr('opencodeHasNotBeenTested', { version }));
          const where = { cwd: s.cwd, mcpServers: [] };
          if (memo) await acp.request('session/load', { sessionId: memo.session, ...where }, 60_000);
          const session = memo?.session ?? (await acp.request('session/new', where, 60_000)).sessionId;
          if (typeof session !== 'string') throw new Error(ctx.tr('gaveNoConversation'));
          memo = { session, boot: c.boot, turn: null };
        }
        if (at.gone) throw new Error(ctx.tr('connectionClosed'));
        const mine = memo;
        const t: Talk = { account: s.box?.proxy ? { cwd: s.cwd, home: s.home } : null, acp, memo: mine, save: () => saveMemo(s.id, mine), text: '', part: undefined, last: '', tools: new Map(), shown: new Map(), allowed: new Map(), refused: [], stopped: false, sending: Promise.resolve() };
        t.save();
        at.t = t;
        talks.set(s.id, t);
        if (mine.turn) emit(s.id, { kind: 'working' });
        if (same) for (const e of early) line(s.id, t, e.m);
        const last = early.at(-1);
        if (last && !t.text) void events.then(() => acp.ack(last.n));
      } catch (e) { acp.close(); throw e; }
    }
    function open(s: SessionSpec): Promise<void> {
      if (talks.has(s.id)) return Promise.resolve();
      let p = opening.get(s.id);
      if (!p) { p = start(s).finally(() => opening.delete(s.id)); opening.set(s.id, p); }
      return p;
    }
    const talk = (r: SessionRef): Talk => { const t = talks.get(r.id); if (!t) throw new Error(ctx.tr('notConnectedToThis')); return t; };

    async function deliver(id: string, t: Talk, text: string) {
      // The turn may end just now: then the message begins the next one.
      if (t.memo.turn) { const r = await t.acp.request('_session/steering', { sessionId: t.memo.session, prompt: [{ type: 'text', text }] }); if (r.outcome === 'injected') return; }
      begin(id, t, text);
    }

    const talking = {
      open,
      async send(r: SessionRef, text: string) { const t = talk(r); const p = t.sending.then(() => deliver(r.id, t, text)); t.sending = p.catch(() => undefined); await p; },
      async interrupt(r: SessionRef) { const t = talk(r); if (!t.memo.turn) return; t.stopped = true; t.acp.tell('session/cancel', { sessionId: t.memo.session }); },
      async close(r: SessionRef) { const t = talks.get(r.id); if (!t) return; talks.delete(r.id); t.memo.turn = null; t.save(); t.acp.close(); },
    };
    ctx.executors.provide('opencode', {
      check: (home) => onApi.get(home),
      async launchSpec(s) {
        const command = bin(), model = s.box?.model;
        if (!command) throw new Error(ctx.tr('opencodeIsNotInstalled'));
        if (!s.box || !model) throw new Error(ctx.tr('thereIsNoModel'));
        return { command, args: ['acp'], env: { ...ENV, ...NO_FREE, OPENCODE_CONFIG_CONTENT: JSON.stringify(settings({ ...s.box, model }, instructionsIn(s.home, `${s.instructions}\n\n${HOW}`))) } };
      },
      ...talking,
    });
    /** The one that was chosen, else the usual one. Said here when it is not there: OpenCode itself would go on with another one. */
    async function modelFor(home: string, wanted: string | undefined): Promise<{ command: string; model: string } | { problem: string }> {
      const command = bin(), c = await onAccount.get(home), all = c.models ?? [], model = wanted || standardOf(all);
      if (!command) return { problem: ctx.tr('opencodeIsNotInstalled') };
      if (!c.ok || !model) return { problem: c.problem ?? ctx.tr('noModels') };
      return all.includes(model) ? { command, model } : { problem: ctx.tr('noSuchModel', { model }) };
    }
    /** In an empty folder, so that no project's instructions are read. */
    async function answer(home: string, q: AgentQuestion, signal: AbortSignal): Promise<AgentAnswer> {
      const m = await modelFor(home, q.model);
      if ('problem' in m) return { ok: false, why: 'setup', problem: m.problem };
      const cwd = join(ctx.dataDir, 'ask');
      mkdirSync(cwd, { recursive: true });
      const p = ctx.programs.start('question', m.command, ['acp'], { cwd, env: { ...envOf(home, askSettings(fullName(m.model))), ...(isFree(m.model) ? {} : NO_FREE) }, onlyEnv: true, stdout: 'read', timeoutMs: q.timeoutMs + 5000 });
      try {
        const a = await question(p, q, m.model, cwd, AbortSignal.any([signal, AbortSignal.timeout(q.timeoutMs)]), ctx.tr);
        if (!a.ok && a.why === 'setup') onAccount.forget();
        return a;
      } finally { void p.stop(); }
    }
    ctx.executors.provide(GO, {
      async check(home) { const { models, ...c } = await onAccount.get(home); return { ...c, ...(models ? { modelOptions: optionsOf(models, ctx.tr) } : {}) }; },
      signIn: mine.signIn, signOut: mine.signOut, ask: answer,
      async launchSpec(s) {
        const m = await modelFor(s.home, s.choice?.model);
        if ('problem' in m) throw new Error(m.problem);
        if (!s.box?.proxy) throw new Error(ctx.tr('noSandbox'));
        return goLaunch(m.command, s.home, s.box, goSettings(s.box, fullName(m.model), instructionsIn(s.home, `${s.instructions}\n\n${HOW_GO}`)), isFree(m.model));
      },
      ...talking,
    });
    ctx.subscriptions.push({ dispose: () => { for (const [id, t] of talks) { talks.delete(id); t.acp.close(); } } });

    // After a restart of this plugin or of LazyWhale the agents still run: go on where they are.
    void ctx.executors.live().then((all) => Promise.all(all.map((s) => open(s).catch((e) => {
      ctx.log.error(e);
      emit(s.id, { kind: 'ended', text: (e as Error).message });
    })))).catch((e) => ctx.log.error(e));
  },
});
