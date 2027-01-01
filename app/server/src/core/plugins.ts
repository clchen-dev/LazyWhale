import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PluginInfo } from '@ws/shared';
import { config } from '../config.ts';
import * as bus from './bus.ts';

/*
 * The plugin host (docs/PLUGINS.md). LazyWhale is a core (tasks, sessions, the gate, the inbox, memory, the page) plus
 * plugins in app/server/src/plugins/<id>/. A plugin gets a context and talks only through it: the bus (topics and
 * requests), its own HTTP routes, its own timers and its own data folder. It may use the core's modules; it never
 * imports another plugin, and the core never imports a plugin (app/server/test/plugins.mts checks both). Only
 * app/server/src/plugins/index.ts, the list of built-in plugins, names them all, and only the entry point reads that list.
 *
 * These are parts of LazyWhale (`core`) or on their way out (`retiring`); the plugins a user turns on and off run in
 * the extension host (core/extensions.ts). A retiring one goes off with `"plugins": { "<id>": false }` in the config
 * file and a restart: its routes answer 503, its requests
 * reject with NoHandler, and whoever asks keeps working with a default.
 */

export interface Text { en: string; zh: string }
type Handler = (req: FastifyRequest, reply: FastifyReply) => unknown;

export interface PluginContext {
  id: string;
  /** dataDir/plugins/<id>, made on first use. */
  readonly dataDir: string;
  publish: typeof bus.publish;
  on: typeof bus.on;
  /** Owns a request name for this plugin; given up when the plugin stops. */
  handle: <A extends unknown[], R>(name: string, fn: (...args: A) => R) => void;
  request: typeof bus.request;
  ask: typeof bus.ask;
  /** Runs `f` every `ms` (first after `first` ms), once LazyWhale listens; never two runs at once; errors are logged. */
  every: (ms: number, f: () => unknown, first?: number) => void;
  /** Runs `f` once, `ms` after LazyWhale listens. */
  after: (ms: number, f: () => unknown) => void;
  /** Cards it puts on the waiting list, asked for whenever the list is built (keep it cheap). Kinds go in `Plugin.cards`. */
  cards: (f: () => import('@ws/shared').QueueItem[]) => void;
  /** HTTP routes under /api/. They answer 503 while the plugin is not running. */
  get: (path: string, h: Handler) => void;
  post: (path: string, h: Handler) => void;
  log: { info: (m: string) => void; warn: (m: string) => void; error: (m: unknown) => void };
}

export interface Plugin {
  id: string;
  name: Text;
  description: Text;
  /** A core plugin cannot be turned off: LazyWhale does not work without it. */
  core?: boolean;
  /** Not moved to the extension host but to be deleted: the page does not list it. */
  retiring?: boolean;
  /**
   * Safe in watch-only mode (core/observe.ts): it only reads (what it runs passes the read-only list anyway). A
   * plugin without this does not start there.
   */
  observes?: boolean;
  /** Other plugins it needs: off (or failed) while one of them is. */
  requires?: string[];
  /** Its MCP tools (app/server/src/mcp-stdio.ts): not offered to sessions while it is not running. */
  tools?: string[];
  /** The kinds of card it puts on the waiting list: left out while it is not running. */
  cards?: string[];
  /** Why it cannot run with the settings as they are (a required setting is missing), or null. Checked at start. */
  missing?: () => string | null;
  /** The config section it reads, when it has one (lazywhale.json or plugins/<section>.json). */
  section?: string;
  /**
   * The URL prefixes of its routes. A plugin that is off never starts, so it makes no routes: with these, a call to
   * one answers 503 with the reason (the plugin is off) instead of 404.
   */
  paths?: string[];
  start(ctx: PluginContext): void | Promise<void>;
  stop?(): void | Promise<void>;
}

interface Entry {
  plugin: Plugin;
  state: PluginInfo['state'];
  error: string | null;
  undo: (() => void)[];
  timers: { ms: number; f: () => unknown; first: number; once: boolean }[];
  running: NodeJS.Timeout[];
  offers: string[];
  listens: string[];
  routes: string[];
}

const entries = new Map<string, Entry>();
let app: FastifyInstance | null = null;
let listening = false;
const logger = () => app?.log ?? { info: console.log, warn: console.warn, error: console.error };

export const enabled = (p: Plugin) => p.core || config.plugins[p.id] !== false;

/** Why a plugin that is switched on still does not start: watch-only mode, a missing setting, a plugin it needs. */
function heldBack(p: Plugin): string | null {
  if (config.observe && !p.observes) return 'watch-only mode: this plugin could change something';
  const miss = p.missing?.();
  if (miss) return `not set up: ${miss}`;
  const need = (p.requires ?? []).find((id) => entries.get(id)?.state !== 'running');
  return need ? `needs the ${need} plugin, which is not running` : null;
}

function context(e: Entry): PluginContext {
  const id = e.plugin.id;
  const log = logger();
  const route = (method: 'GET' | 'POST', path: string, h: Handler) => {
    if (!path.startsWith('/api/')) throw new Error(`plugin ${id}: route ${path} must start with /api/`);
    e.routes.push(`${method} ${path}`);
    if (!app) return;
    app.route({
      method, url: path,
      handler: (req, reply) => e.state === 'running' ? h(req, reply) : reply.code(503).send({ error: notRunning(e) }),
    });
  };
  return {
    id,
    get dataDir() { const d = join(config.dataDir, 'plugins', id); mkdirSync(d, { recursive: true }); return d; },
    publish: bus.publish,
    on: (topic, f) => { e.listens.push(topic); const off = bus.on(topic, f); e.undo.push(off); return off; },
    handle: (name, fn) => { e.undo.push(bus.handle(name, fn, id)); e.offers.push(name); },
    request: bus.request,
    ask: bus.ask,
    every: (ms, f, first = ms) => { e.timers.push({ ms, f, first, once: false }); if (listening && e.state === 'running') arm(e, e.timers.at(-1)!); },
    after: (ms, f) => { e.timers.push({ ms, f, first: ms, once: true }); if (listening && e.state === 'running') arm(e, e.timers.at(-1)!); },
    cards: (f) => { cardSources.set(id, f); e.undo.push(() => { cardSources.delete(id); }); },
    get: (path, h) => route('GET', path, h),
    post: (path, h) => route('POST', path, h),
    log: { info: (m) => log.info(`[${id}] ${m}`), warn: (m) => log.warn(`[${id}] ${m}`), error: (m) => log.error(m) },
  };
}

/** The plugins in the extension host (core/extensions.ts), which hands them over here. */
let extensions: { cards: () => import('@ws/shared').QueueItem[]; list: () => PluginInfo[] } | null = null;
export const setExtensions = (x: typeof extensions) => { extensions = x; };

const cardSources = new Map<string, () => import('@ws/shared').QueueItem[]>();
/** The waiting-list cards of the running plugins. One that throws is logged and gives none. */
export function pluginCards(): import('@ws/shared').QueueItem[] {
  const out: import('@ws/shared').QueueItem[] = [];
  for (const [id, f] of cardSources) { try { out.push(...f()); } catch (err) { logger().error(`plugin ${id}: its cards failed: ${(err as Error).message}`); } }
  out.push(...(extensions?.cards() ?? []));
  return out;
}

const notRunning = (e: Entry) => `The ${e.plugin.name.en} plugin is ${e.state === 'off' ? 'off' : 'not running'}${e.error ? `: ${e.error}` : ''}`;

/**
 * For a URL no route answered: the reason, when it belongs to a plugin that is not running (off, or failed before it
 * made that route). index.ts's not-found handler answers it with 503.
 */
export function pluginNotRunning(url: string): string | null {
  const path = url.split('?')[0]!;
  for (const e of entries.values()) {
    if (e.state === 'running') continue;
    if (e.plugin.paths?.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`))) return notRunning(e);
  }
  return null;
}

function arm(e: Entry, t: Entry['timers'][number]) {
  let busy = false;
  const tick = async () => {
    if (busy || e.state !== 'running') return;
    busy = true;
    try { await t.f(); } catch (err) { logger().error(`plugin ${e.plugin.id}: a timer failed: ${(err as Error)?.stack ?? err}`); } finally { busy = false; }
  };
  e.running.push(setTimeout(() => {
    void tick();
    if (!t.once) e.running.push(setInterval(() => void tick(), t.ms));
  }, t.first));
}

function unwind(e: Entry) {
  for (const u of e.undo.splice(0)) { try { u(); } catch { /* already gone */ } }
  for (const t of e.running.splice(0)) { clearTimeout(t); clearInterval(t); }
  e.timers = [];
  e.offers = [];
  e.listens = [];
}

/**
 * Starts the plugins, in order (a plugin that asks another at start must come after it). Call before the server
 * listens, so their routes exist; their timers start with `runPlugins`. One that throws is `failed` and the others go
 * on. Without `server` (the tests) no routes are made.
 */
export async function startPlugins(list: Plugin[], server?: FastifyInstance) {
  app = server ?? null;
  for (const plugin of list) {
    if (entries.has(plugin.id)) throw new Error(`plugin ${plugin.id} is listed twice`);
    const e: Entry = { plugin, state: 'off', error: null, undo: [], timers: [], running: [], offers: [], listens: [], routes: [] };
    entries.set(plugin.id, e);
    if (!enabled(plugin)) continue;
    const why = heldBack(plugin);
    if (why) { e.error = why; logger().warn(`plugin ${plugin.id}: off (${why})`); continue; }
    e.state = 'running';
    try {
      await plugin.start(context(e));
    } catch (err) {
      unwind(e);
      e.state = 'failed';
      e.error = (err as Error).message ?? String(err);
      logger().error(`plugin ${plugin.id} failed to start: ${e.error}`);
    }
  }
}

/** LazyWhale listens: the plugins' timers start. */
export function runPlugins() {
  listening = true;
  for (const e of entries.values()) if (e.state === 'running') for (const t of e.timers) arm(e, t);
}

/** Stops every plugin (the tests; LazyWhale's own shutdown just exits). */
export async function stopPlugins() {
  for (const e of [...entries.values()].reverse()) {
    if (e.state === 'running') { try { await e.plugin.stop?.(); } catch (err) { logger().error(err); } }
    unwind(e);
    e.state = 'off';
  }
  entries.clear();
  listening = false;
}

/** MCP tools of plugins that are not running: mcp-stdio.ts leaves them out (GET /api/plugins/tools-off). */
export const toolsOff = (): string[] => [...entries.values()].filter((e) => e.state !== 'running').flatMap((e) => e.plugin.tools ?? []);
/** Whether a waiting-list card of this kind belongs to a plugin that is not running. */
export function cardKindOff(kind: string): boolean {
  for (const e of entries.values()) if (e.state !== 'running' && (e.plugin.cards ?? []).includes(kind)) return true;
  return false;
}

export const pluginList = (): PluginInfo[] => [...[...entries.values()].map((e): PluginInfo => ({
  id: e.plugin.id, name: e.plugin.name, description: e.plugin.description, core: !!e.plugin.core, on: !!enabled(e.plugin), retiring: e.plugin.retiring,
  state: e.state, error: e.error, offers: [...e.offers], listens: [...new Set(e.listens)], routes: [...e.routes],
  tools: e.plugin.tools ?? [], cards: e.plugin.cards ?? [], requires: e.plugin.requires ?? [],
  settingsFile: e.plugin.section ? (config.pluginFiles[e.plugin.section] ?? config.pluginFile(e.plugin.section)) : null,
})), ...(extensions?.list() ?? [])];
