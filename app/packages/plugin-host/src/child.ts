/*
 * The extension host process (docs/PLUGIN-SPEC.md "Isolation"), started by host.ts. All plugins of a group run here,
 * away from the server. An exception nothing caught is reported and the host goes on; an endless loop or running out
 * of memory takes this process down, never the server.
 */
import { mkdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { Caller, Connector, ConversationPage, Disposable, Env, Executor, Json, Plugin, PluginContext, StopReason, WorkText } from '@lazywhale/plugin-sdk';
import { commandsOf } from './manifest.ts';
import { MAX_MESSAGE, type FromHost, type HostedPlugin, type ToHost, type WireError } from './protocol.ts';

// Every plugin gets this LazyWhale's SDK, wherever its folder is.
const SDK = import.meta.resolve('@lazywhale/plugin-sdk');
registerHooks({ resolve: (spec, ctx, next) => (spec === '@lazywhale/plugin-sdk' ? { url: SDK, shortCircuit: true } : next(spec, ctx)) });

interface Live { p: HostedPlugin; mod: Plugin; handlers: Map<string, (args: never, call: Caller & { signal: AbortSignal }) => unknown>; events: Map<string, Set<() => unknown>>; subscriptions: Disposable[] }
const known = new Map<string, HostedPlugin>();
const live = new Map<string, Live>();
let env: Env = { lang: 'en', me: 'the user', role: '' };
/** The calls it works on, to tell one that it is no longer wanted. */
const running = new Map<number, AbortController>();

const send = (m: FromHost) => { if (process.connected) process.send!(m); };
const textOf = (e: unknown) => (e instanceof Error ? e.stack ?? e.message : String(e));
const wire = (e: unknown): WireError => { const x = e as { message?: string; code?: unknown; data?: WireError['data'] }; return { message: x?.message ?? String(e), ...(typeof x?.code === 'number' ? { code: x.code } : {}), ...(x?.data && typeof x.data === 'object' ? { data: x.data } : {}) }; };
const fits = (v: unknown, what: string) => { const n = JSON.stringify(v)?.length ?? 0; if (n > MAX_MESSAGE) throw new Error(`${what} is too large: ${n} characters, the limit is ${MAX_MESSAGE}`); };

// ----- calls to the server -----
let seq = 0;
const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
function api<T>(plugin: string, method: string, args: unknown[], signal?: AbortSignal): Promise<T> {
  return new Promise((ok, no) => {
    try { fits(args, method); signal?.throwIfAborted(); } catch (e) { no(e as Error); return; }
    const id = ++seq;
    const drop = () => { if (waiting.delete(id)) { send({ t: 'api-cancel', id }); no(signal!.reason as Error); } };
    signal?.addEventListener('abort', drop, { once: true });
    const over = <V>(f: (v: V) => void) => (v: V) => { signal?.removeEventListener('abort', drop); f(v); };
    waiting.set(id, { ok: over(ok as (v: unknown) => void), no: over(no) });
    send({ t: 'api', id, plugin, method, args });
  });
}

function contextOf(l: Live): PluginContext {
  const { p } = l;
  const keep = (d: Disposable) => { l.subscriptions.push(d); return d; };
  const handle = (kind: string, declared: string[], name: string, f: never): Disposable => {
    if (!declared.includes(name)) throw new Error(`${kind} ${name} is not in the manifest of ${p.id}`);
    const key = `${kind}:${name}`;
    if (l.handlers.has(key)) throw new Error(`${kind} ${name} already has a handler`);
    l.handlers.set(key, f);
    return keep({ dispose: () => { if (l.handlers.get(key) === f) l.handlers.delete(key); } });
  };
  const c = p.manifest.contributes ?? {};
  const log = (level: 'info' | 'warn' | 'error') => (m: unknown) => send({ t: 'log', plugin: p.id, level, text: textOf(m).slice(0, 8000) });
  const call = <T>(m: string, ...a: unknown[]) => api<T>(p.id, m, a);
  // The plugin's own values, read when asked for: they change under it.
  const value = (kind: 'settings' | 'config') => ({ get: <T>(key: string) => {
    if (!p.manifest[kind]?.includes(key) && !(kind === 'settings' && c.settings?.some((s) => s.key === key))) throw new Error(`${kind} ${key} is not in the manifest of ${p.id}`);
    return known.get(p.id)!.values[kind][key] as T;
  } });
  return {
    id: p.id, dataDir: p.dataDir,
    get env() { return { ...env }; },
    l: (zh, en) => (env.lang === 'zh' ? zh : en),
    log: { info: log('info'), warn: log('warn'), error: log('error') },
    commands: { handle: (n, f) => handle('command', commandsOf(p.manifest).map((x) => x.name), n, f as never) },
    tools: { handle: (n, f) => handle('tool', (c.tools ?? []).map((t) => t.name), n, f as never) },
    schedules: { handle: (n, f) => handle('schedule', (c.schedules ?? []).map((s) => s.id), n, f as never) },
    cards: { set: (cards) => call('cards.set', cards) },
    settings: value('settings'), config: value('config'),
    models: { json: (q, signal) => api(p.id, 'models.json', [q], signal) },
    work: {
      async *texts(source) {
        for (let from: string | null = ''; from !== null;) {
          const page: { items: WorkText[]; next: string | null } = await call('work.texts', source, from);
          yield page.items;
          from = page.next;
        }
      },
      slackTerms: () => call('work.slackTerms'),
    },
    conversations: {
      list: () => call('conversations.list'),
      async *read(id, { mask = true, signal } = {}) {
        for (let from: string | null = ''; from !== null;) {
          const page: ConversationPage = await api(p.id, 'conversations.read', [id, from, mask], signal);
          yield page;
          from = page.next;
        }
      },
      save: (ref, to) => call('conversations.save', ref, to),
      original: (id, to, { mask = true, signal } = {}) => api(p.id, 'conversations.original', [id, to, mask], signal),
    },
    tasks: {
      types: () => call('tasks.types'), get: (ids) => call('tasks.get', ids), about: (id) => call('tasks.about', id), find: (key) => call('tasks.find', key), create: (t) => call('tasks.create', t),
      note: (id, title, text = null) => call('tasks.note', id, title, text), drop: (id, reason) => call('tasks.drop', id, reason),
      keep: (id) => call('tasks.keep', id), release: (id) => call('tasks.release', id), discard: (id) => call('tasks.discard', id),
    },
    executors: {
      provide: (id, e) => handle('executor', (c.executors ?? []).map((x) => x.id), id, ((a: { method: keyof Executor; args: unknown[] }) => {
        const f = e[a.method] as unknown;
        if (typeof f !== 'function' && a.method === 'usage') return null;
        if (typeof f !== 'function') throw new Error(`executor ${id} has no ${a.method}`);
        return (f as (...x: unknown[]) => unknown).apply(e, a.args);
      }) as never),
      live: () => call('executors.live'), event: (session, e) => call('executors.event', session, e), askGate: (session, x) => call('executors.askGate', session, x),
    },
    connectors: {
      provide: (id, x: Connector) => handle('connector', (c.connectors ?? []).map((d) => d.id), id, ((a: { method: 'test' | 'look'; state: Json; others?: { [id: string]: Json } }, { signal }: { signal: AbortSignal }) =>
        {
        if (a.method === 'look') return x.look(a.state, signal, a.others ?? {});
        if (!x.test) throw new Error(`connector ${id} has no test`);
        return x.test(signal);
      }) as never),
    },
    apps: {
      via: (id) => call('apps.via', id), get: (id, path, body, signal) => api(p.id, 'apps.get', body === undefined ? [id, path] : [id, path, body], signal),
      ask: (id, prompt, signal) => api(p.id, 'apps.ask', [id, prompt], signal),
    },
    on: (event, f) => { const s = l.events.get(event) ?? new Set(); l.events.set(event, s); s.add(f); return keep({ dispose: () => { s.delete(f); } }); },
    changed: () => { void call('changed').catch(() => undefined); },
    subscriptions: l.subscriptions,
  };
}

async function stop(l: Live, why: StopReason) {
  if (live.get(l.p.id) === l) live.delete(l.p.id);
  try { await l.mod.deactivate?.(why); } catch (e) { send({ t: 'log', plugin: l.p.id, level: 'error', text: `deactivate failed: ${textOf(e)}` }); }
  for (const d of l.subscriptions.splice(0).reverse()) { try { d.dispose(); } catch { /* already gone */ } }
}

async function activate(id: string) {
  const p = known.get(id);
  if (!p) throw new Error(`unknown plugin ${id}`);
  if (live.has(id)) return;
  mkdirSync(p.dataDir, { recursive: true });
  const mod = ((await import(pathToFileURL(p.main).href)) as { default?: Plugin }).default;
  if (typeof mod?.activate !== 'function') throw new Error(`${p.main} has no default export made with definePlugin`);
  const l: Live = { p, mod, handlers: new Map(), events: new Map(), subscriptions: [] };
  live.set(id, l);
  try { await mod.activate(contextOf(l)); } catch (e) { await stop(l, 'restart'); throw e; }
}

/** The starts still running. A plugin turned off meanwhile is stopped after its start: else that start would go on, and its end could take away the next one. */
const starting = new Map<string, Promise<void>>();
function begin(id: string) {
  const p = activate(id).finally(() => { if (starting.get(id) === p) starting.delete(id); });
  starting.set(id, p);
  return p;
}

async function answer(id: number, f: (signal: AbortSignal) => unknown) {
  const ac = new AbortController();
  running.set(id, ac);
  send({ t: 'begin', id });
  try { const ok = await f(ac.signal); fits(ok, 'the answer'); send({ t: 'reply', id, ok: ok ?? null }); } catch (e) { send({ t: 'reply', id, err: wire(e) }); } finally { running.delete(id); }
}

process.on('message', (m: ToHost) => {
  if (m.t === 'ping') send({ t: 'pong', n: m.n });
  else if (m.t === 'init') { env = m.env; for (const p of m.plugins) known.set(p.id, p); }
  else if (m.t === 'activate') void answer(m.id, () => begin(m.plugin));
  else if (m.t === 'deactivate') void answer(m.id, async () => { await starting.get(m.plugin)?.catch(() => undefined); const l = live.get(m.plugin); if (l) await stop(l, m.why); });
  else if (m.t === 'cancel') running.get(m.id)?.abort();
  else if (m.t === 'call') void answer(m.id, (signal) => {
    const f = live.get(m.plugin)?.handlers.get(`${m.kind}:${m.name}`);
    if (!f) throw new Error(`${m.plugin} has no handler for ${m.kind} ${m.name}`);
    return f(m.args as never, { ...(m.caller ?? { task: null }), signal });
  });
  else if (m.t === 'reply') { const w = waiting.get(m.id); waiting.delete(m.id); if (m.err) w?.no(Object.assign(new Error(m.err.message), m.err.code ? { code: m.err.code } : {}, m.err.data ? { data: m.err.data } : {})); else w?.ok(m.ok); }
  else if (m.t === 'event') {
    env = m.env;
    for (const [id, v] of Object.entries(m.values ?? {})) { const p = known.get(id); if (p) p.values = v; }
    for (const l of live.values()) for (const f of l.events.get(m.name) ?? [])
      void (async () => f())().catch((e) => send({ t: 'log', plugin: l.p.id, level: 'error', text: `its ${m.name} listener failed: ${textOf(e)}` }));
  }
});

const uncaught = (e: unknown) => {
  const text = textOf(e);
  const p = [...known.values()].find((x) => text.includes(pathToFileURL(x.dir).href + '/') || text.includes(`${x.dir}/`));
  send({ t: 'uncaught', plugin: p?.id ?? null, text: text.slice(0, 8000) });
};
process.on('uncaughtException', uncaught);
process.on('unhandledRejection', uncaught);
// The server is gone: so is this process. A plugin cannot end the process the others run in.
const exit = process.exit.bind(process);
process.on('disconnect', () => exit(0));
process.exit = ((): never => { throw new Error('a plugin may not call process.exit'); }) as typeof process.exit;
send({ t: 'ready' });
