import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { definePlugin, type ExecutorCheck, type ExecutorSignIn, type GateAnswer, type GateCall, type SessionEvent, type SessionRef, type SessionSpec } from '@lazywhale/plugin-sdk';
import { connect, list, obj, type Acp, type Obj } from './acp.ts';
import { baseEnv, grokHome, launch, profileName, TESTED, writeConfig } from './settings.ts';
import { lineOf, stepOf } from './steps.ts';

/*
 * Grok as the executor of a task, on the user's own account (docs/MODEL-ACCESS.md). Each session is one `grok agent stdio`
 * in a sandbox that reaches only Grok's servers, in the task's tmux window; this plugin talks to it over the session's
 * socket. It asks before every step, and only a yes from LazyWhale's gate is a yes to Grok. Commands are not its own:
 * they are LazyWhale's tools `run` and `run_outside`, checked where they arrive (app/server/src/core/modelPort.ts).
 */

const shq = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;
/** `own`: where LazyWhale puts the one it installs (app/server/src/core/agentInstall.ts), before the user's own. */
function findGrok(own: string): string | null {
  const dirs = [own, ...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local/bin'), join(homedir(), '.grok/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const d of dirs) if (isAbsolute(d)) { const f = join(d, 'grok'); try { accessSync(f, constants.X_OK); return realpathSync(f); } catch { /* not here */ } }
  return null;
}
const versionOf = (bin: string, home: string) => new Promise<string>((ok, no) => {
  execFile(bin, ['--version'], { timeout: 15_000, cwd: home, env: { PATH: process.env.PATH, HOME: home, ...baseEnv(home) } }, (e, out) => (e ? no(e) : ok(/(\d+\.\d+\.\d+\S*)/.exec(out)?.[1] ?? '')));
});

/** What is remembered of a session: its conversation, the run of the agent it was opened in, and the request of the turn that is going on. */
/** `next`: what was sent while a turn went on; it begins the one after. */
interface Memo { session: string; boot: string; turn: string | null; next: string[] }
interface Talk {
  acp: Acp; cwd: string; home: string; memo: Memo; save: () => void;
  /** What it is saying, until it is whole; and the last whole thing it said in this turn. */
  text: string; last: string;
  /** What it told of each of its steps. */
  told: Map<string, Obj>;
  /** Steps the gate allowed, until they end. */
  allowed: Map<string, GateCall>;
  /** Why steps of this turn were refused. A refusal ends Grok's turn; the next one begins with this. */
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

    let checked: { lang: string; at: number; result: ExecutorCheck } | null = null;
    async function look(home: string): Promise<ExecutorCheck> {
      const bin = findGrok(join(ctx.dataDir, 'bin'));
      if (!bin) return { ok: false, problem: ctx.tr('grokIsNotInstalled'), need: 'install' };
      writeConfig(home);
      const version = await versionOf(bin, home);
      if (!TESTED.includes(version)) return { ok: false, version, problem: ctx.tr('grokHasNotBeen', { version, TESTED: TESTED.join(ctx.tr('and')) }), need: 'version' };
      // A home of LazyWhale's own, so the user's settings, hooks and tools for Grok stay out of it; the sign-in is made there.
      if (!existsSync(join(grokHome(home), 'auth.json'))) return { ok: false, version, problem: ctx.tr('grokIsNotSigned', { how: `GROK_HOME=${shq(grokHome(home))} grok login` }), need: 'signIn' };
      return { ok: true, version };
    }
    async function check(home: string): Promise<ExecutorCheck> {
      if (checked && checked.lang === ctx.env.lang && Date.now() - checked.at < (checked.result.ok ? 30_000 : 2000)) return checked.result;
      const result = await look(home);
      checked = { lang: ctx.env.lang, at: Date.now(), result };
      return result;
    }

    /** Grok's own `grok login`: it opens the page in the browser itself, waits for the user there, and keeps the login in its home. */
    let signing: { state: ExecutorSignIn; end: () => void } | null = null;
    function startSignIn(home: string): ExecutorSignIn {
      if (signing && signing.state.state !== 'failed') return signing.state;
      const bin = findGrok(join(ctx.dataDir, 'bin'));
      if (!bin) return { state: 'failed', url: null, error: ctx.tr('grokIsNotInstalled') };
      writeConfig(home);
      // Both of its outputs are read for the address: neither belongs in the log.
      const p = ctx.programs.start('sign-in', '/bin/sh', ['-c', 'exec "$0" login 2>&1', bin], { cwd: home, env: { PATH: process.env.PATH, HOME: home, ...baseEnv(home) }, onlyEnv: true, stdout: 'read', timeoutMs: 600_000 });
      p.stdin.end();
      const began = Date.now();
      const mine = signing = { state: { state: 'starting', url: null, error: null } as ExecutorSignIn, end: () => { void p.stop(); } };
      let out = '';
      const fail = (error: string) => { if (signing === mine) mine.state = { state: 'failed', url: null, error }; };
      const read = (d: unknown) => {
        out = (out + String(d)).slice(-8000);
        const url = /(https:\/\/[^\s\x00-\x1f"'<>]+)[\s\x00-\x1f"'<>]/.exec(out)?.[1];
        if (url && mine.state.state === 'starting') mine.state = { state: 'open', url, opened: true, error: null };
      };
      p.stdout.on('data', read);
      void p.ended.then(({ code }) => {
        checked = null;
        if (code === 0 && existsSync(join(grokHome(home), 'auth.json'))) { if (signing === mine) signing = null; } else fail(ctx.tr(Date.now() - began >= 600_000 ? 'notSignedInInTime' : 'signInDidNotWork'));
      });
      return mine.state;
    }
    async function signIn(home: string, act: 'start' | 'state' | 'cancel'): Promise<ExecutorSignIn> {
      if (act === 'start') return startSignIn(home);
      if (act === 'cancel') { const s = signing; signing = null; s?.end(); }
      return signing?.state ?? { state: 'idle', url: null, error: null };
    }

    // ----- a session -----

    async function asked(id: string, t: Talk, rpcId: unknown, p: Obj): Promise<void> {
      const tool = obj(p.toolCall), key = String(tool.toolCallId);
      // Only ever this once: "always" would be Grok's own rule from then on.
      const permit = (kind: string) => {
        const o = list(p.options).find((x) => x.kind === kind);
        t.acp.answer(rpcId, { outcome: o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' } });
      };
      const call = p.sessionId === t.memo.session ? stepOf(tool, t.told.get(key) ?? {}, t.cwd, t.home) : null;
      if (call === 'own') return permit('allow_once');
      const a: GateAnswer = call ? await ctx.executors.askGate(id, call).catch((e) => ({ allow: false, reason: `LazyWhale action gate: no answer (${(e as Error).message}), so this step was not let through.` })) : { allow: false, reason: UNREAD };
      if (a?.allow === true && call) { t.allowed.set(key, call); return permit('allow_once'); }
      t.refused.push(a?.reason || UNREAD);
      permit('reject_once');
    }

    /** What it was saying is whole: a step follows, another message, or the end. */
    function flush(id: string, t: Talk) {
      const { text } = t;
      t.text = '';
      if (!text.trim()) return;
      t.last = text;
      emit(id, { kind: 'message', role: 'assistant', text });
    }
    function begin(id: string, t: Talk, text: string) {
      t.memo.turn = randomUUID(); t.last = ''; t.stopped = false; t.refused = []; t.save();
      // A line that begins with a slash is an order to Grok itself: one of them turns its asking off.
      t.acp.post('session/prompt', { sessionId: t.memo.session, prompt: [{ type: 'text', text: /^\s*\//.test(text) ? `The user wrote: ${text}` : text }] }, t.memo.turn);
      emit(id, { kind: 'working' });
    }
    function turnEnded(id: string, t: Talk, error: unknown) {
      flush(id, t);
      t.allowed.clear(); t.told.clear();
      const why = t.stopped || error ? [] : t.refused, next = [...why, ...t.memo.next];
      if (error) {
        const e = obj(error), more = e.data;
        const text = [e.message, typeof more === 'string' ? more : obj(more).message ?? obj(more).details].filter((x) => typeof x === 'string').join('\n') || 'Grok stopped with an error.';
        emit(id, { kind: 'message', role: 'note', text: text.slice(0, 2000) });
      }
      if (next.length) { t.memo.next = []; return begin(id, t, next.join('\n\n')); }
      t.memo.turn = null; t.refused = []; t.save();
      emit(id, { kind: 'idle', text: t.last });
    }
    function update(id: string, t: Talk, u: Obj) {
      const key = String(u.toolCallId);
      switch (u.sessionUpdate) {
        case 'agent_message_chunk': { const c = obj(u.content); if (c.type === 'text') t.text += String(c.text); return; }
        case 'tool_call': flush(id, t); return;
        case 'tool_call_update': {
          if (u.status === undefined && u.rawInput !== undefined && !t.told.has(key)) {
            t.told.set(key, u);
            const text = lineOf(obj(u.rawInput));
            if (text.trim()) { emit(id, { kind: 'working', text }); emit(id, { kind: 'message', role: 'tool', text }); }
            return;
          }
          if (u.status !== 'completed' && u.status !== 'failed') return;
          const call = t.allowed.get(key);
          t.allowed.delete(key); t.told.delete(key);
          if (call) emit(id, { kind: 'result', call, ok: u.status === 'completed', output: list(u.content).map((c) => (c.type === 'content' ? obj(c.content).text : null)).filter((x) => typeof x === 'string').join('\n').slice(-20_000) });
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
          emit(s.id, { kind: 'ended', text: ctx.tr('theGrokProcessStopped') });
        },
      });
      const { acp } = c;
      at.acp = acp;
      try {
        let memo = readMemo(s.id);
        const same = memo?.boot === c.boot;
        if (!same || !memo) {
          const r = await acp.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'lazywhale', version: '1' } }, 60_000);
          const version = String(obj(r._meta).agentVersion);
          if (!TESTED.includes(version)) throw new Error(ctx.tr('grokHasNotBeenTested', { version }));
          if (!s.box) throw new Error(ctx.tr('noSandbox'));
          const where = { cwd: s.cwd, mcpServers: [{ type: 'http', name: 'lazywhale', url: s.box.tools.url, headers: Object.entries(s.box.headers).map(([name, value]) => ({ name, value })) }], _meta: { agentProfile: profileName(s.id) } };
          if (memo) await acp.request('session/load', { sessionId: memo.session, ...where }, 60_000);
          const session = memo?.session ?? (await acp.request('session/new', where, 60_000)).sessionId;
          if (typeof session !== 'string') throw new Error(ctx.tr('gaveNoConversation'));
          memo = { session, boot: c.boot, turn: null, next: memo?.next ?? [] };
        }
        if (at.gone) throw new Error(ctx.tr('connectionClosed'));
        const mine = memo;
        const t: Talk = { acp, cwd: s.cwd, home: s.home, memo: mine, save: () => saveMemo(s.id, mine), text: '', last: '', told: new Map(), allowed: new Map(), refused: [], stopped: false, sending: Promise.resolve() };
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
      if (t.memo.turn) { t.memo.next.push(text); t.save(); return; }
      const before = t.memo.next;
      t.memo.next = [];
      begin(id, t, [...before, text].join('\n\n'));
    }

    ctx.executors.provide('grok', {
      check, signIn,
      async launchSpec(s) {
        const command = findGrok(join(ctx.dataDir, 'bin'));
        if (!command) throw new Error(ctx.tr('grokIsNotInstalled'));
        if (!s.box?.proxy) throw new Error(ctx.tr('noSandbox'));
        return launch(s, command);
      },
      open,
      async send(r, text) { const t = talk(r); const p = t.sending.then(() => deliver(r.id, t, text)); t.sending = p.catch(() => undefined); await p; },
      async interrupt(r) { const t = talk(r); if (!t.memo.turn) return; t.stopped = true; t.acp.tell('session/cancel', { sessionId: t.memo.session }); },
      async close(r) { const t = talks.get(r.id); if (!t) return; talks.delete(r.id); t.memo.turn = null; t.save(); t.acp.close(); },
    });
    ctx.subscriptions.push({ dispose: () => { for (const [id, t] of talks) { talks.delete(id); t.acp.close(); } } });

    // After a restart of this plugin or of LazyWhale the agents still run: go on where they are.
    void ctx.executors.live().then((all) => Promise.all(all.map((s) => open(s).catch((e) => {
      ctx.log.error(e);
      emit(s.id, { kind: 'ended', text: (e as Error).message });
    })))).catch((e) => ctx.log.error(e));
  },
});
