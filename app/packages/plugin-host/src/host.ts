import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Caller, Env, Permission, StopReason } from '@lazywhale/plugin-sdk';
import { commandsOf, partIds, type Found } from './manifest.ts';
import { endPrograms, programsIn } from './programs.ts';
import { MAX_MESSAGE, type CallKind, type FromHost, type ToHost, type Values } from './protocol.ts';

/*
 * The server's side of the extension host (docs/PLUGIN-SPEC.md). As in VS Code, the plugins share one process beside
 * the server; a plugin can be put in another group, which gets a process of its own.
 *
 * - The process crashed or stopped answering: it is started again and its plugins with it. What was asked of it fails
 *   at once with PluginUnavailable; the server never waits for a process that is gone.
 * - Three times in five minutes: when one plugin alone was at work each time, that plugin is stopped and the others go on;
 *   when it cannot be told which, the group is stopped. Either stays stopped until the user starts it again.
 */

export class PluginUnavailable extends Error { code = 503; }

/** What the server does for a plugin. `method` has passed the permission check. `signal`: the plugin no longer waits for it, or its process is gone. */
export type Api = (plugin: string, method: string, args: unknown[], signal: AbortSignal) => unknown;

const NEEDS: Record<string, Permission | null> = {
  'cards.set': null, changed: null, 'health.set': null,
  'tasks.types': 'tasks.read', 'tasks.get': 'tasks.read', 'tasks.find': 'tasks.read', 'tasks.about': 'tasks.read', 'tasks.note': 'tasks.note',
  'apps.via': 'apps.read', 'apps.get': 'apps.read', 'apps.ask': 'apps.read',
  'models.json': 'models.use', 'work.texts': 'work.read', 'work.slackTerms': 'work.read',
  'conversations.list': 'conversations.read', 'conversations.read': 'conversations.read', 'conversations.save': 'conversations.read', 'conversations.original': 'conversations.read',
  'remote.set': 'remote.open', 'remote.seen': 'remote.open',
  'executors.live': 'executors.provide', 'executors.event': 'executors.provide', 'executors.askGate': 'executors.provide',
  'tasks.create': 'tasks.create', 'tasks.drop': 'tasks.create', 'tasks.keep': 'tasks.create', 'tasks.release': 'tasks.create', 'tasks.discard': 'tasks.create',
};

export interface LogAbout { plugin?: string; data?: { [k: string]: unknown }; call?: string; task?: string | null }

export interface Options {
  api: Api;
  env: () => Env;
  dataDir: (id: string) => string;
  /** The settings and configuration a plugin's manifest names. */
  values?: (f: Found) => Values;
  /** `plugin`: whose line it is; none for the host process itself. */
  log: (level: 'info' | 'warn' | 'error', text: string, about: LogAbout) => void;
  /** A call to a plugin ended. `ok` is false when the plugin failed: not when it said no (an error with a 4xx code), nor when whoever asked gave up. */
  onCall?: (plugin: string, what: string, ms: number, ok: boolean) => void;
  /** A plugin's state changed. */
  onState?: () => void;
  /** Which process a plugin runs in; `main` unless said otherwise. */
  group?: (id: string) => string;
  /** The host process's environment. */
  processEnv?: NodeJS.ProcessEnv;
  pingMs?: number;
  /** No answer to a ping for this long: the process is stuck and is ended. */
  hangMs?: number;
  /** The wait before the first, second, … restart in a row. */
  restartMs?: number[];
  callMs?: Partial<Record<CallKind | 'activate', number>>;
  memoryMb?: number;
}

export type State = 'off' | 'idle' | 'starting' | 'running' | 'failed';
export interface PluginStatus { id: string; state: State; error: string | null; /** The last exception nothing caught; the plugin still runs. */ lastError: string | null; group: string; pid: number | null; crashes: number }

const CRASH_WINDOW = 5 * 60_000;
const CRASH_LIMIT = 3;
const CHILD = fileURLToPath(new URL('./child.ts', import.meta.url));

interface Entry { f: Found; on: boolean; state: State; error: string | null; lastError: string | null; crashes: number[]; activating: Promise<void> | null; timers: NodeJS.Timeout[]; busy: Set<string> }
interface Group { name: string; child: ChildProcess | null; ready: Promise<void> | null; crashes: number[]; stopped: string | null; restarts: number; ping: NodeJS.Timeout | null; restart: NodeJS.Timeout | null; lastPong: number; killedFor: string | null; /** What the server is doing for its plugins. */ asked: Map<number, AbortController> }
interface Pending { begun: boolean; group: string; plugin: string; what: string; ok: (v: unknown) => void; no: (e: Error) => void; /** Its timer and its listener. */ clear: () => void }

export class ExtensionHost {
  private entries = new Map<string, Entry>();
  private groups = new Map<string, Group>();
  private pending = new Map<number, Pending>();
  private seq = 0;
  private started = false;
  private closing = false;
  private o: Options;

  constructor(found: Found[], o: Options) {
    this.o = o;
    for (const f of found) this.entries.set(f.id, { f, on: false, state: f.problem ? 'failed' : 'off', error: f.problem, lastError: null, crashes: [], activating: null, timers: [], busy: new Set() });
  }

  // ----- what the server asks -----

  has(id: string) { return this.entries.has(id); }
  found(id: string) { return this.entries.get(id)?.f; }
  status(): PluginStatus[] {
    return [...this.entries.values()].map((e) => { const g = this.groupOf(e.f.id); return { id: e.f.id, state: e.state, error: e.error, lastError: e.lastError, group: g, pid: this.groups.get(g)?.child?.pid ?? null, crashes: e.crashes.length }; });
  }
  /** Turned on and not failed: what its manifest declares is offered. */
  offered(id: string) { const e = this.entries.get(id); return !!e && e.on && e.state !== 'failed'; }

  /** Turns a plugin on. It starts now when the server is up and it asks for that, else with its first call. */
  enable(id: string) {
    const e = this.need(id);
    if (e.f.problem) return;
    e.on = true; e.state = 'idle'; e.error = null; e.lastError = null; e.crashes = [];
    const g = this.group(id);
    g.stopped = null;
    // A process that runs already does not know a plugin turned on later.
    if (g.child) this.send(g, { t: 'init', env: this.o.env(), plugins: [this.hosted(e)] });
    if (this.started) this.wake(e);
    this.o.onState?.();
  }

  /** Turns a plugin off, now. A process left without a plugin that is on ends: nothing of a plugin that is off stays loaded there. */
  async disable(id: string, why: StopReason = 'off') {
    const e = this.need(id);
    if (e.f.problem) return;
    this.disarm(e);
    const was = e.state;
    e.on = false; e.state = 'off'; e.error = null; e.lastError = null;
    this.failPending((p) => p.plugin === id, `${this.name(e)} was turned off`);
    if (was === 'running' || was === 'starting') await this.post(this.group(id), id, 'deactivate', 5000, (n) => ({ t: 'deactivate', id: n, plugin: id, why })).catch(() => undefined);
    const g = this.group(id);
    if (why === 'off') void this.sweep([e], true);
    if (!this.members(g).some((x) => x.on)) await this.end(g);
    this.o.onState?.();
  }

  /** The server is up: the plugins that start with it start. */
  start() {
    this.started = true;
    // What a LazyWhale that was cut off left running.
    for (const e of this.entries.values()) void this.sweep([e], !e.on);
    for (const e of this.entries.values()) if (e.on) this.wake(e);
  }

  /** Ends the processes and starts them again, with the plugins that had failed too. */
  async restart() {
    await this.close();
    this.closing = false;
    for (const g of this.groups.values()) { g.stopped = null; g.crashes = []; g.restarts = 0; }
    for (const e of this.entries.values()) if (e.on && !e.f.problem) { e.state = 'idle'; e.error = null; e.lastError = null; e.crashes = []; }
    this.start();
    this.o.onState?.();
  }

  async close() {
    this.closing = true;
    for (const e of this.entries.values()) this.disarm(e);
    this.failPending(() => true, 'LazyWhale is stopping its plugins');
    await Promise.all([...this.groups.values()].map((g) => this.end(g)));
  }

  /** Ends a group's process; a later call starts a new one. */
  private end(g: Group) {
    return new Promise<void>((done) => {
      if (g.restart) clearTimeout(g.restart);
      if (g.ping) clearInterval(g.ping);
      const c = g.child;
      g.restart = null; g.ping = null; g.child = null; g.ready = null;
      this.dropAsked(g);
      if (!c || c.exitCode !== null || c.signalCode) return done();
      const t = setTimeout(() => c.kill('SIGKILL'), 2000);
      c.once('exit', () => { clearTimeout(t); void this.sweep(this.members(g), false, 300).then(done); });
      if (c.connected) c.disconnect();
    });
  }

  /** Runs a command, tool, schedule, executor or connector of a plugin, starting the plugin first when it is not up. `signal`: the answer is no longer wanted. `atMost`: how long it may take, where that is not the usual. */
  async call<T = unknown>(id: string, kind: CallKind, name: string, args: unknown = null, caller?: Caller, signal?: AbortSignal, atMost?: number): Promise<T> {
    const e = this.entries.get(id);
    if (!e) throw Object.assign(new Error(`No plugin ${id}`), { code: 404 });
    if (!this.declares(e, kind, name)) throw Object.assign(new Error(`${id} has no ${kind} ${name}`), { code: 404 });
    await this.activate(e);
    const ms = atMost ?? (kind === 'command' ? commandsOf(e.f.manifest).find((c) => c.name === name)?.timeoutMs : undefined) ?? this.o.callMs?.[kind] ?? { command: 30_000, tool: 60_000, schedule: 120_000, executor: 90_000, connector: 30 * 60_000 /* whoever asked stops it sooner: a look may stand in line for the model first */ }[kind];
    const from = performance.now(), done = (ok: boolean) => this.o.onCall?.(id, `${kind} ${name}`, performance.now() - from, ok);
    try {
      const got = await this.post(this.group(id), id, `${kind} ${name}`, ms, (n) => ({ t: 'call', id: n, plugin: id, kind, name, args, caller }), signal) as T;
      done(true);
      return got;
    } catch (err) {
      const code = (err as { code?: number }).code ?? 500;
      // Turned off or stopping: the call says nothing about the plugin.
      if (e.on && !this.closing) done(!!signal?.aborted || (code >= 400 && code < 500));
      throw err;
    }
  }

  /** Tells the plugins something happened. A plugin still starting must not miss new settings: each process that is there gets them. */
  event(name: 'tasks' | 'settings') {
    for (const g of this.groups.values()) if (g.child && (name === 'settings' || this.members(g).some((e) => e.state === 'running')))
      this.send(g, { t: 'event', name, env: this.o.env(), ...(name === 'settings' ? { values: Object.fromEntries(this.members(g).filter((e) => e.on).map((e) => [e.f.id, this.values(e)])) } : {}) });
  }

  // ----- inside -----

  /** Ends the programs of these plugins that nobody looks after any more (programs.ts); `all`: also those that may outlive a restart. */
  private async sweep(list: Entry[], all: boolean, ms?: number) {
    await Promise.all(list.map(async (e) => {
      try {
        // Listed now: one the plugin starts from here on is not among them.
        const names = await endPrograms(programsIn(this.o.dataDir(e.f.id)).filter((p) => all || !p.keep), ms);
        if (names.length) this.o.log('info', `ended what it had left running: ${names.join(', ')}`, { plugin: e.f.id });
      } catch (err) { this.o.log('error', `its programs did not end: ${(err as Error).message}`, { plugin: e.f.id }); }
    }));
  }

  private need(id: string) { const e = this.entries.get(id); if (!e) throw new Error(`No plugin ${id}`); return e; }
  private name(e: Entry) { return `The ${e.f.manifest.displayName.en} plugin`; }
  private groupOf(id: string) { return this.o.group?.(id) ?? 'main'; }
  private group(id: string): Group {
    const name = this.groupOf(id);
    let g = this.groups.get(name);
    if (!g) { g = { name, child: null, ready: null, crashes: [], stopped: null, restarts: 0, ping: null, restart: null, lastPong: 0, killedFor: null, asked: new Map() }; this.groups.set(name, g); }
    return g;
  }
  private members(g: Group) { return [...this.entries.values()].filter((e) => this.groupOf(e.f.id) === g.name); }
  private hosted(e: Entry) { return { id: e.f.id, dir: e.f.dir, main: e.f.main, dataDir: this.o.dataDir(e.f.id), manifest: e.f.manifest, languages: e.f.languages, values: this.values(e) }; }
  private values(e: Entry): Values { return this.o.values?.(e.f) ?? { settings: {}, config: {} }; }
  private declares(e: Entry, kind: CallKind, name: string) {
    const c = e.f.manifest.contributes ?? {};
    return kind === 'command' ? commandsOf(e.f.manifest).some((x) => x.name === name) : kind === 'tool' ? !!c.tools?.some((t) => t.name === name) : kind === 'executor' ? !!c.executors?.some((x) => x.id === name) : kind === 'connector' ? partIds(e.f.manifest).includes(name) : !!c.schedules?.some((s) => s.id === name);
  }
  private send(g: Group, m: ToHost) { try { if (g.child?.connected) g.child.send(m, () => undefined); } catch { /* it is going; its exit answers for it */ } }

  private wake(e: Entry) {
    this.arm(e);
    if (e.f.manifest.activationEvents?.includes('onStartup')) void this.activate(e).catch(() => undefined);
  }

  private arm(e: Entry) {
    this.disarm(e);
    for (const s of e.f.manifest.contributes?.schedules ?? []) {
      const run = async () => {
        if (e.busy.has(s.id) || !e.on || e.state === 'failed') return;
        e.busy.add(s.id);
        try { await this.call(e.f.id, 'schedule', s.id); } catch (err) { if (!(err instanceof PluginUnavailable)) this.o.log('error', `schedule ${s.id} failed: ${(err as Error).message}`, { plugin: e.f.id }); } finally { e.busy.delete(s.id); }
      };
      e.timers.push(setTimeout(() => { void run(); e.timers.push(setInterval(() => void run(), s.everyMs)); }, s.firstMs ?? s.everyMs));
    }
  }
  private disarm(e: Entry) { for (const t of e.timers.splice(0)) { clearTimeout(t); clearInterval(t); } }

  private async activate(e: Entry): Promise<void> {
    if (!e.on || e.state === 'failed') throw new PluginUnavailable(`${this.name(e)} is ${e.on ? 'not running' : 'off'}${e.error ? `: ${e.error}` : ''}`);
    if (e.state === 'running') return;
    e.activating ??= (async () => {
      e.state = 'starting';
      const g = this.group(e.f.id);
      try {
        await this.process(g);
        await this.post(g, e.f.id, 'activate', this.o.callMs?.activate ?? 15_000, (n) => ({ t: 'activate', id: n, plugin: e.f.id }));
        if (e.on) e.state = 'running';
        g.restarts = 0;
      } catch (err) {
        // The process went away under it: onExit decides what becomes of the plugin.
        if (!(err instanceof PluginUnavailable)) { e.state = 'failed'; e.error = (err as Error).message; this.disarm(e); this.o.log('error', `failed to start: ${e.error}`, { plugin: e.f.id }); }
        else if (e.state === 'starting') e.state = 'idle';
        throw err;
      } finally { e.activating = null; this.o.onState?.(); }
    })();
    return e.activating;
  }

  /** The group's process, started when it is not there. */
  private process(g: Group): Promise<void> {
    if (this.closing) return Promise.reject(new PluginUnavailable('LazyWhale is stopping its plugins'));
    if (g.stopped) return Promise.reject(new PluginUnavailable(g.stopped));
    if (g.ready) return g.ready;
    // Plain node, not the server's own flags: node runs the plugins' TypeScript as it is.
    const child = fork(CHILD, [], { execArgv: [`--max-old-space-size=${this.o.memoryMb ?? 512}`, '--disable-warning=ExperimentalWarning'], env: this.o.processEnv ?? process.env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], serialization: 'json' });
    g.child = child; g.killedFor = null; g.lastPong = Date.now();
    let tail = '', oom = false;
    for (const s of [child.stdout, child.stderr]) s?.on('data', (d) => { tail += String(d); oom ||= tail.includes('heap out of memory'); tail = tail.slice(-4000); });
    g.ready = new Promise<void>((ok, no) => {
      child.once('error', (err) => { no(new PluginUnavailable(`the extension host could not start: ${err.message}`)); });
      child.once('exit', () => no(new PluginUnavailable('the extension host ended')));
      child.on('message', (m: FromHost) => {
        if (g.child !== child) return;
        g.lastPong = Date.now();
        if (m.t === 'ready') { this.send(g, { t: 'init', env: this.o.env(), plugins: this.members(g).filter((e) => e.on && !e.f.problem).map((e) => this.hosted(e)) }); ok(); } else this.onMessage(g, m);
      });
    });
    g.ready.catch(() => undefined);
    // What it wrote last (out of memory, say) can arrive just after its end: wait for it, but not long.
    child.once('exit', (code, signal) => {
      let done = false;
      const end = () => { if (done) return; done = true; if (g.child === child) this.onExit(g, g.killedFor ?? `it ${oom ? 'ran out of memory' : `ended (${signal ?? `exit code ${code}`})`}`, tail); };
      child.once('close', end);
      setTimeout(end, 200);
    });
    let n = 0;
    if (g.ping) clearInterval(g.ping);
    const pingMs = this.o.pingMs ?? 3000, hangMs = this.o.hangMs ?? 15_000;
    let lastTick = Date.now();
    g.ping = setInterval(() => {
      const t = Date.now();
      // The Mac slept, or the server itself was busy: that silence is not the host's.
      if (t - lastTick > pingMs * 3) g.lastPong = t;
      lastTick = t;
      if (t - g.lastPong > hangMs) { g.killedFor = `it did not answer for ${Math.round(hangMs / 1000)} s`; child.kill('SIGKILL'); return; }
      this.send(g, { t: 'ping', n: ++n });
    }, pingMs);
    return g.ready;
  }

  private onExit(g: Group, why: string, tail: string) {
    if (g.ping) clearInterval(g.ping);
    g.child = null; g.ready = null; g.ping = null;
    this.dropAsked(g);
    if (this.closing) return;
    void this.sweep(this.members(g), false);
    const now = Date.now();
    const recent = (l: number[]) => l.filter((t) => now - t < CRASH_WINDOW);
    // Who was at work: only when it is one plugin alone can it be blamed.
    const busy = new Set([...this.pending.values()].filter((p) => p.group === g.name && p.begun).map((p) => p.plugin));
    const up = this.members(g).filter((e) => e.state === 'running' || e.state === 'starting');
    const suspect = busy.size === 1 ? this.entries.get([...busy][0]!)! : up.length === 1 ? up[0]! : null;
    this.o.log('error', `the plugins' process (${g.name}) stopped: ${why}${suspect ? `, while ${suspect.f.id} was at work` : ''}`, { plugin: suspect?.f.id, ...(tail.trim() && { data: { output: tail.trim().slice(-1500) } }) });
    this.failPending((p) => p.group === g.name, 'The extension host stopped');
    for (const e of up) e.state = 'idle';
    if (suspect) {
      suspect.crashes = [...recent(suspect.crashes), now];
      if (suspect.crashes.length >= CRASH_LIMIT) { suspect.state = 'failed'; suspect.error = `it took the extension host down ${CRASH_LIMIT} times in 5 minutes; the last time, ${why}`; this.disarm(suspect); }
    } else {
      g.crashes = [...recent(g.crashes), now];
      if (g.crashes.length >= CRASH_LIMIT) {
        g.stopped = `the extension host stopped ${CRASH_LIMIT} times in 5 minutes; the last time, ${why}`;
        for (const e of this.members(g)) if (e.on && !e.f.problem) { e.state = 'failed'; e.error = g.stopped; this.disarm(e); }
      }
    }
    this.o.onState?.();
    const again = up.filter((e) => e.state === 'idle');
    if (g.stopped || !again.length) return;
    const waits = this.o.restartMs ?? [500, 2000, 10_000];
    g.restart = setTimeout(() => { g.restart = null; for (const e of again) if (e.on && e.state === 'idle') void this.activate(e).catch(() => undefined); }, waits[Math.min(g.restarts++, waits.length - 1)]);
  }

  private onMessage(g: Group, m: FromHost) {
    if (m.t === 'reply') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id); p.clear();
      if (m.err) p.no(Object.assign(new Error(m.err.message), m.err.code ? { code: m.err.code } : {}, m.err.data ? { data: m.err.data } : {})); else p.ok(m.ok);
    } else if (m.t === 'api-cancel') g.asked.get(m.id)?.abort();
    else if (m.t === 'begin') { const p = this.pending.get(m.id); if (p) p.begun = true; } else if (m.t === 'api') void this.onApi(g, m);
    else if (m.t === 'log') { if (this.entries.has(m.plugin)) this.o.log(m.level, m.text, { plugin: m.plugin, data: m.data, call: m.call, task: m.task }); }
    else if (m.t === 'uncaught') {
      const e = m.plugin ? this.entries.get(m.plugin) : undefined;
      if (e) { e.lastError = m.text.split('\n')[0]!; this.o.onState?.(); }
      this.o.log('error', `an exception nothing caught: ${m.text.split('\n')[0]}`, { plugin: m.plugin ?? undefined, data: { error: m.text } });
    }
  }

  private dropAsked(g: Group) { for (const ac of g.asked.values()) ac.abort(); g.asked = new Map(); }

  private async onApi(g: Group, m: Extract<FromHost, { t: 'api' }>) {
    const ac = new AbortController(), { child, asked } = g;
    asked.set(m.id, ac);
    // Ids start again with a new process: an answer for the old one must not reach it.
    const reply = (r: { ok: unknown } | { err: { message: string } }) => { if (g.child === child && !ac.signal.aborted) this.send(g, { t: 'reply', id: m.id, ...r }); };
    try {
      const e = this.entries.get(m.plugin);
      if (!e || !e.on || !Object.hasOwn(NEEDS, m.method)) throw new Error(`${m.method} is not available`);
      const need = NEEDS[m.method];
      if (need && !e.f.manifest.permissions?.includes(need)) throw new Error(`${m.plugin} did not declare the permission ${need}`);
      const ok = await this.o.api(m.plugin, m.method, m.args, ac.signal) ?? null;
      if ((JSON.stringify(ok)?.length ?? 0) > MAX_MESSAGE) throw new Error(`the answer to ${m.method} is too large`);
      reply({ ok });
    } catch (err) { reply({ err: { message: (err as Error).message } }); } finally { asked.delete(m.id); }
  }

  private post(g: Group, plugin: string, what: string, ms: number, make: (id: number) => ToHost, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(signal.reason as Error);
    if (!g.child) return Promise.reject(new PluginUnavailable('The extension host is not running'));
    const id = ++this.seq;
    return new Promise((ok, no) => {
      // Given up on: the plugin is told, so what it does for this call can stop.
      const drop = (e: Error) => { this.pending.get(id)?.clear(); this.pending.delete(id); this.send(g, { t: 'cancel', id }); no(e); };
      const gone = () => drop(signal!.reason as Error);
      const timer = setTimeout(() => drop(Object.assign(new Error(`${plugin}: ${what} took over ${Math.round(ms / 1000)} s`), { code: 504 })), ms);
      signal?.addEventListener('abort', gone, { once: true });
      this.pending.set(id, { begun: false, group: g.name, plugin, what, ok, no, clear: () => { clearTimeout(timer); signal?.removeEventListener('abort', gone); } });
      this.send(g, make(id));
    });
  }
  private failPending(which: (p: Pending) => boolean, why: string) {
    for (const [id, p] of this.pending) if (which(p)) { this.pending.delete(id); p.clear(); p.no(new PluginUnavailable(why)); }
  }
}
