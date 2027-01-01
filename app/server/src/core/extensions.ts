import { mkdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PluginInfo, QueueItem, QueueKind } from '@ws/shared';
import type { Caller, Card, GateCall, NewTask, SessionEvent, TaskInfo } from '@lazywhale/plugin-sdk';
import { commandsOf, discover, ExtensionHost, settingValue, type Found, type PluginStatus } from '@lazywhale/plugin-host';
import { broadcast, changed, onChanged } from '../bus.ts';
import { config, ME, ROLE } from '../config.ts';
import { db } from '../db.ts';
import { L, lang } from '../i18n.ts';
import { childPath } from '../sh.ts';
import { createTask, dropTask, lineUp, taskEvent, teardown } from '../tasks.ts';
import { getSettings, savePluginOn, savePluginSettings } from '../settings.ts';
import { slackTerms } from '../signals/words.ts';
import { PICKABLE } from '../templates.ts';
import * as bus from './bus.ts';
import { TOPIC } from './contracts.ts';
import { liveOf, onExecutorEvent, sessionRow } from '../sessions.ts';
import { askApp, getApp, viaOf } from './appReads.ts';
import { askGate, setExecutors, specOf, type Provided } from './executors.ts';
import { setAppConnectors } from './appConnectors.ts';
import { setExtensions } from './plugins.ts';
import { conversationList, conversationPage, saveConversationFile, saveConversationOriginal } from './talkRead.ts';
import { aboutTask, askModel, ownSettings, unknownValue, valuesFor, workTexts } from './pluginServices.ts';

/*
 * The plugins that run in the extension host (docs/PLUGIN-SPEC.md): plugins/<name>/ at the top of the repo, each a
 * package that knows only the SDK. This file is what they can do to LazyWhale, and what LazyWhale shows of them. The
 * older plugins in app/server/src/plugins still run inside the server (core/plugins.ts) until they are moved.
 */

const ROOT = resolve(import.meta.dirname, '../../../..');
let found: Found[] = [];
let host: ExtensionHost | null = null;
/** The last cards each plugin gave: they stay while the host restarts. */
const cards = new Map<string, QueueItem[]>();
const held = new Map<string, string>();

const manifest = (id: string) => host!.found(id)!.manifest;
function need(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(what); }
const text = (v: unknown, name: string, max: number): string => { need(typeof v === 'string' && v.trim(), `${name} is needed`); return v.slice(0, max); };

// ----- what a plugin can ask for -----

interface Row { id: string; state: string; summary: string | null; teardown_at: string | null; source_key: string | null; no_outward: string | null }
const row = (id: unknown) => (typeof id === 'string' ? db.prepare('SELECT id, state, summary, teardown_at, source_key, no_outward FROM tasks WHERE id = ?').get(id) as Row | undefined : undefined);
const keyOf = (plugin: string, key: unknown) => `plugin:${plugin}:${text(key, 'key', 200)}`;
const findKey = (key: string) => (db.prepare('SELECT id FROM tasks WHERE source_key = ? ORDER BY n DESC LIMIT 1').get(key) as { id: string } | undefined)?.id ?? null;
const own = (plugin: string, id: unknown): Row => { const r = row(id); need(r && r.source_key?.startsWith(`plugin:${plugin}:`), `${String(id)} is not a task ${plugin} made`); return r; };
const count = (sql: string, id: string) => (db.prepare(sql).get(id) as { c: number }).c;

function setCards(plugin: string, list: unknown) {
  need(Array.isArray(list) && list.length <= 200, 'cards must be a list of at most 200');
  const kinds = manifest(plugin).contributes?.cards ?? [];
  const next = (list as Card[]).map((c): QueueItem => {
    need(kinds.includes(c.kind), `card kind ${String(c.kind)} is not in the manifest`);
    return { id: `${plugin}:${text(c.id, 'card id', 200)}`, kind: c.kind as QueueKind, urgency: 2, task: row(c.task)?.id ?? null, title: text(c.title, 'card title', 500),
      ...(typeof c.body === 'string' ? { body: c.body } : {}), source: 'LazyWhale', createdAt: text(c.createdAt, 'createdAt', 40), meta: { ...c.meta, plugin } };
  });
  if (JSON.stringify(next) === JSON.stringify(cards.get(plugin) ?? [])) return;
  cards.set(plugin, next);
  changed('queue');
}

/** A session one of this plugin's own executors runs. */
const execSession = (plugin: string, id: unknown) => {
  const r = typeof id === 'string' ? sessionRow(id) : undefined;
  need(r && manifest(plugin).contributes?.executors?.some((e) => e.id === r.executor), `${String(id)} is not a session of ${plugin}`);
  return r;
};

/** A plugin reads only the apps whose connector is its own. */
const ownApp = (plugin: string, id: unknown): string => {
  need(typeof id === 'string' && manifest(plugin).contributes?.connectors?.some((c) => c.id === id), `${String(id)} is not an app of ${plugin}`);
  return id as string;
};

const API: Record<string, (plugin: string, ...a: unknown[]) => unknown> = {
  'cards.set': setCards,
  changed: (plugin) => { broadcast({ type: 'plugin', id: plugin }); },
  'tasks.types': () => PICKABLE().map((t) => ({ id: t.id, label: t.label })),
  'tasks.get': (_p, ids) => {
    need(Array.isArray(ids) && ids.length <= 5000, 'ids must be a list of at most 5000');
    const out: Record<string, TaskInfo> = {};
    for (const id of new Set(ids)) {
      const r = row(id);
      if (r) out[r.id] = { id: r.id, state: r.state, summary: r.summary, cleanupAt: r.teardown_at,
        waiting: count("SELECT COUNT(*) AS c FROM actions WHERE task = ? AND state = 'pending'", r.id) + count("SELECT COUNT(*) AS c FROM asks WHERE task = ? AND status = 'open'", r.id) };
    }
    return out;
  },
  'tasks.about': (_p, id) => aboutTask(id),
  'apps.via': (p, id) => viaOf(ownApp(p, id)),
  'apps.get': (p, id, path, ...rest) => { const signal = rest.pop() as AbortSignal; return getApp(ownApp(p, id), path, rest[0], signal); },
  'apps.ask': (p, id, prompt, signal) => askApp(short(p), ownApp(p, id), prompt, signal as AbortSignal),
  'models.json': (p, q, signal) => askModel(short(p), q, signal as AbortSignal),
  'work.texts': (p, source, from) => workTexts(p, source, from),
  'work.slackTerms': (_p, signal) => slackTerms(signal as AbortSignal),
  'conversations.list': () => conversationList(),
  'conversations.read': (p, id, from, mask, signal) => conversationPage(p, id, from, mask, signal as AbortSignal),
  'conversations.save': (p, ref, to) => saveConversationFile(dataOf(p), ref, to),
  'conversations.original': (p, id, to, mask, signal) => saveConversationOriginal(dataOf(p), id, to, mask, signal as AbortSignal),
  'tasks.find': (p, key) => findKey(keyOf(p, key)),
  'tasks.create': async (p, t0) => {
    const t = (t0 ?? {}) as NewTask;
    const sourceKey = keyOf(p, t.key);
    const had = findKey(sourceKey);
    if (had) return had;
    const { task } = await createTask({
      title: text(t.title, 'title', 200), goal: text(t.goal, 'goal', 100_000), template: PICKABLE().some((x) => x.id === t.type) ? t.type : 'generic',
      tags: Array.isArray(t.tags) ? t.tags.map(String) : [], sourceKey, priority: 'today', start: true, noOutward: t.noOutward ? text(t.noOutward, 'noOutward', 2000) : null,
    });
    // First in line: it takes the next free session slot, ahead of older queued work.
    if (t.first) lineUp(task.id, 'top', 'lazywhale');
    return task.id;
  },
  'tasks.note': (_p, id, title, body) => { const r = row(id); need(r, `No task ${String(id)}`); taskEvent(r.id, 'state', text(title, 'title', 500), typeof body === 'string' ? body.slice(0, 20_000) : null); },
  'tasks.drop': (p, id, reason) => { dropTask(own(p, id).id, text(reason, 'reason', 500)); },
  'tasks.keep': (p, id) => { db.prepare("UPDATE tasks SET teardown_at = NULL WHERE id = ? AND state = 'done'").run(own(p, id).id); changed('tasks'); },
  'tasks.release': (p, id) => { db.prepare("UPDATE tasks SET teardown_at = ? WHERE id = ? AND state = 'done' AND teardown_at IS NULL").run(new Date(Date.now() + config.limits.graceMin * 60_000).toISOString(), own(p, id).id); changed('tasks'); },
  'tasks.discard': async (p, id) => {
    const r = own(p, id);
    // Only work that was a trial from the start: real unsaved work is the user's to throw away.
    need(r.no_outward && ['done', 'blocked', 'dropped'].includes(r.state), `${r.id} cannot be thrown away: only an ended task made with noOutward can`);
    await teardown(r.id, { force: true });
  },
};

// ----- executors -----

Object.assign(API, {
  'executors.live': async (p) => (await liveOf((manifest(p).contributes?.executors ?? []).map((e) => e.id))).map(specOf),
  'executors.event': (p, id, e) => onExecutorEvent(execSession(p, id).id, e as SessionEvent),
  'executors.askGate': (p, id, c) => askGate(execSession(p, id), c as GateCall),
} satisfies typeof API);
setExecutors({
  list: () => found.filter((f) => host?.offered(f.id)).flatMap((f) => (f.manifest.contributes?.executors ?? []).map((e): Provided => ({ id: e.id, title: e.title, plugin: f.id }))),
  call: ((e: Provided, method: string, args: unknown[]) => callPlugin(e.plugin, 'executor', e.id, { method, args })) as Parameters<typeof setExecutors>[0]['call'],
});

setAppConnectors({
  plugin: (id) => { const f = found.find((x) => !x.problem && x.manifest.contributes?.connectors?.some((c) => c.id === id)); return f ? { id: f.id, on: wanted(f.id) && !held.has(f.id), connectors: f.manifest.contributes!.connectors!.map((c) => c.id) } : null; },
  call: (plugin, id, args, signal) => callPlugin(plugin, 'connector', id, args, undefined, signal),
});

// ----- starting and stopping -----

const short = (id: string) => id.replace(/^lazywhale\./, '');
const dataOf = (id: string) => join(config.dataDir, 'plugins', id);
/** Where a file the page sends waits for the plugin's command. */
export const incomingDir = (id: string) => { need(host?.has(id), `No plugin ${id}`); return join(dataOf(id), 'incoming'); };
/** On or off: the switch on the page, else `"plugins": { "<id>": false }` in the config file (a built-in one also by its short name), else the plugin's own default. */
const wanted = (id: string) => getSettings().plugins[id] ?? config.plugins[id] ?? config.plugins[short(id)] ?? manifest(id).enabledByDefault !== false;

export interface StartOptions { log?: (level: 'info' | 'warn' | 'error', text: string) => void; roots?: { dir: string; builtIn: boolean }[]; tune?: Partial<ConstructorParameters<typeof ExtensionHost>[1]> }

/** How this Mac reaches the internet, when it goes through a proxy. */
const PROXY = Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((k) => [k, k.toLowerCase()]).map((k) => [k, process.env[k]]));

/** Reads the plugins' manifests: what they offer is known from here on. None of their code runs yet. */
export function loadExtensions(o: StartOptions = {}) {
  const log = o.log ?? ((level, t) => console[level](t));
  // LAZYWHALE_PLUGIN_DIRS: folders of plugins being written, besides the built-in ones.
  const extra = (process.env.LAZYWHALE_PLUGIN_DIRS ?? '').split(':').filter(Boolean);
  found = discover(o.roots ?? [{ dir: join(ROOT, 'plugins'), builtIn: true }, ...extra.map((dir) => ({ dir: resolve(dir), builtIn: false }))]);
  held.clear();
  for (const f of found) f.problem ??= unknownValue(f.manifest);
  host = new ExtensionHost(found, {
    api: (plugin, method, args, signal) => API[method]!(plugin, ...args, signal),
    env: () => ({ lang: lang(), me: ME, role: ROLE }),
    values: (f) => valuesFor(f.manifest),
    dataDir: (id) => { const d = dataOf(id); mkdirSync(d, { recursive: true }); return d; },
    log, onState: () => { changed('queue'); broadcast({ type: 'plugin', id: '*' }); },
    group: (id) => config.pluginProcesses[id] ?? config.pluginProcesses[short(id)] ?? 'main',
    // Not the server's environment: it can hold keys and session variables no plugin asked for.
    processEnv: Object.fromEntries(Object.entries({ PATH: childPath, HOME: homedir(), TMPDIR: tmpdir(), LANG: process.env.LANG, TZ: process.env.TZ, NODE_ENV: process.env.NODE_ENV,
      // A test's stand-in for the desktop pet's Electron.
      LAZYWHALE_ELECTRON: process.env.LAZYWHALE_ELECTRON,
      // Where gh keeps its settings, when that is not its usual place.
      GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_HOST: process.env.GH_HOST, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, ...PROXY }).filter(([, v]) => v !== undefined)),
    ...o.tune,
  });
  const safe = process.env.LAZYWHALE_NO_PLUGINS === '1';
  for (const f of found) {
    if (f.problem) { log('warn', `plugin ${f.id}: ${f.problem}`); continue; }
    // What a page sent when LazyWhale stopped.
    rmSync(incomingDir(f.id), { recursive: true, force: true });
    const why = safe ? 'safe mode (LAZYWHALE_NO_PLUGINS=1)' : config.observe && !f.manifest.readOnly ? 'watch-only mode: this plugin could change something' : null;
    if (why) held.set(f.id, why); else if (wanted(f.id)) host.enable(f.id);
  }
}

let undo: (() => void)[] = [];
/** LazyWhale listens: the plugins start. Nothing waits for them. */
export function startExtensions() {
  let timer: NodeJS.Timeout | null = null;
  let on = true;
  onChanged((what) => { if (on && !timer && (what === 'tasks' || what === 'actions')) timer = setTimeout(() => { timer = null; host?.event('tasks'); }, 1000); });
  undo = [() => { on = false; if (timer) clearTimeout(timer); }, bus.on(TOPIC.settingsChanged, () => host?.event('settings'))];
  host?.start();
}
export async function stopExtensions() { for (const u of undo.splice(0)) u(); await host?.close(); }

// ----- what the server and the page use -----

/** Any call to a plugin (the tests; the page's go through runCommand). */
export const callPlugin: ExtensionHost['call'] = (...a) => { if (!host) throw new Error('no plugins'); return host.call(...a); };
/** `file`: the command is asked for as one that gives or takes a file; one that does is reached in no other way. */
export async function runCommand(plugin: string, name: string, args: unknown, signal?: AbortSignal, file?: 'in' | 'out') {
  if (!host) throw new Error('no plugins');
  const c = commandsOf(host.found(plugin)?.manifest ?? {} as Found['manifest']).find((x) => x.name === name);
  if (c && c.file !== file) throw Object.assign(new Error(`${plugin}: ${name} ${c.file ? 'is about a file' : 'has no file'}`), { code: 404 });
  return host.call(plugin, 'command', name, args, undefined, signal);
}
export function runTool(name: string, args: unknown, caller: Caller): Promise<string> {
  const f = offeredTools().find((t) => t.name === name);
  if (!host || !f) throw Object.assign(new Error(`The plugin with ${name} is not running`), { code: 503 });
  return host.call<string>(f.plugin, 'tool', name, args, caller);
}
const offeredTools = () => found.filter((f) => host?.offered(f.id)).flatMap((f) => (f.manifest.contributes?.tools ?? []).map((t) => ({ ...t, plugin: f.id })));
/** The plugins' tools for a session (mcp-stdio.ts asks once, when the session starts). */
export const pluginTools = () => offeredTools().map((t) => ({ ...t, description: t.description.replaceAll('{{me}}', ME), instruction: t.instruction?.replaceAll('{{me}}', ME) ?? null }));

const refuse = (code: number, zh: string, en: string) => Object.assign(new Error(L(zh, en)), { code });
const known = (id: string) => { const f = host?.found(id); if (!f) throw refuse(404, `没有找到插件 ${id}`, `No plugin ${id}`); return f; };
/** Turning a plugin on, off and on again quickly: one step after the other. */
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(f: () => Promise<T>) => { const p = turn.then(f); turn = p.catch(() => undefined); return p; };

export async function restartExtensions(id?: string) {
  if (!host) return;
  if (!id) return inTurn(() => host!.restart());
  known(id);
  return inTurn(async () => {
    if (!wanted(id) || held.has(id)) throw refuse(409, '这个插件已关闭', 'This plugin is off');
    await host!.disable(id, 'restart');
    host!.enable(id);
  });
}

/** The switch on the page: kept, and done at once. Off, none of the plugin's code runs; LazyWhale itself does not restart. */
export async function setPluginOn(id: string, on: boolean) {
  const f = known(id);
  return inTurn(async () => {
    if (on && f.problem) throw refuse(409, `这个插件无法使用：${f.problem}`, `This plugin cannot be used: ${f.problem}`);
    const busy = on ? [] : await liveOf((f.manifest.contributes?.executors ?? []).map((e) => e.id));
    if (busy.length) throw refuse(409, `还有 ${busy.length} 个任务正在使用它，请先停止这些任务再关闭`, `${busy.length} running ${busy.length === 1 ? 'task uses' : 'tasks use'} it; stop ${busy.length === 1 ? 'it' : 'them'} first`);
    savePluginOn(id, on);
    if (f.problem || held.has(id)) return;
    if (!on) await host!.disable(id);
    else if (!host!.offered(id)) host!.enable(id);
  });
}

/** The plugin's own settings (its manifest's contributes.settings), checked and kept; the plugin hears of it. */
export function setPluginSettings(id: string, patch: unknown) {
  const defs = known(id).manifest.contributes?.settings ?? [];
  const next: Record<string, boolean | number | string> = {};
  for (const [k, v] of Object.entries((patch ?? {}) as Record<string, unknown>)) {
    const d = defs.find((x) => x.key === k), ok = d && settingValue(d, v);
    if (ok === undefined) throw refuse(400, `设置 ${k} 的值无效`, `The setting ${k} does not take this value`);
    next[k] = ok;
  }
  savePluginSettings(id, next);
  host!.event('settings');
  broadcast({ type: 'plugin', id: '*' });
}
export const extensionStatus = (): PluginStatus[] => host?.status() ?? [];

setExtensions({
  cards: () => found.flatMap((f) => (host?.offered(f.id) ? cards.get(f.id) ?? [] : [])),
  list: () => extensionStatus().map((s): PluginInfo => {
    const f = host!.found(s.id)!, c = f.manifest.contributes ?? {};
    return {
      id: s.id, name: f.manifest.displayName, description: f.manifest.description, core: false, on: wanted(s.id), settings: ownSettings(f.manifest),
      // Idle: it starts with its first call; to the user that is running.
      state: s.state === 'off' ? 'off' : s.state === 'failed' ? 'failed' : 'running', error: s.error ?? held.get(s.id) ?? null,
      offers: commandsOf(f.manifest).map((x) => x.name), listens: [], routes: [], settingsFile: null, tools: (c.tools ?? []).map((t) => t.name), cards: c.cards ?? [], requires: [], agents: (c.executors ?? []).map((e) => ({ id: e.id, title: e.title })), connectors: (c.connectors ?? []).map((e) => e.id),
      hosted: { version: f.version, builtIn: f.builtIn, process: s.group, pid: s.pid, lastError: s.lastError, permissions: f.manifest.permissions ?? [] },
    };
  }),
});
