import { eachLanguage, ownLanguages } from '../languages.ts';
import { join, resolve } from 'node:path';
import type { ConnectorCategory } from '@ws/shared';
import { CONNECTOR_CATEGORIES, type ConnectForm, type SetupDef, type SignIn, type Text, type WatchDef } from '@lazywhale/plugin-sdk';
import { discover, partsOf, type Found } from '@lazywhale/plugin-host';
import { type Cadence, config } from '../config.ts';

/*
 * The apps LazyWhale can connect and what each brings, as the plugins declare it in their manifests (docs/CONNECTORS.md).
 * Nothing here names an app: a connector is added by adding a plugin. The manifests are read without running a plugin, so
 * the list is there before the plugins are, and an app stays on it while its plugin is turned off.
 */

export interface Part {
  id: string;
  title: Text;
  reads: Text[];
  /** Null: it only connects, there is nothing to watch. */
  watch: WatchDef | null;
  /** The part its messages are shown as: itself, or the one it belongs to (Slack's channels are Slack). */
  source: string;
  /** The list in LazyWhale's configuration it reads from, when it has one. */
  needs: string | null;
  /** The connector it belongs to. */
  app: string;
}
export interface App {
  id: string;
  title: Text;
  category: ConnectorCategory;
  signIn: SignIn[];
  form: ConnectForm | null;
  /** What it has to know about the user first (core/filledIn.ts). */
  setup: SetupDef[];
  /** In the order they are shown. The account is remembered under the first. */
  parts: Part[];
  /** An agent's account whose apps are read (setLent): who it is. */
  lentBy?: string;
}

const text = (t: string | Text): Text => (typeof t === 'string' ? { en: t, zh: t } : t);

/** The list from the plugins' folders: by category, LazyWhale's own first. */
export function appsOf(found: Pick<Found, 'manifest' | 'problem'>[]): App[] {
  const defs = found.filter((f) => !f.problem).flatMap((f) => f.manifest.contributes?.connectors ?? []);
  const out = new Map<string, App>();
  // The one with the title is the app; the others add to it, after its own parts.
  for (const d of [...defs.filter((x) => x.title !== undefined), ...defs.filter((x) => x.title === undefined)]) {
    const app = out.get(d.id) ?? { id: d.id, title: text(d.title ?? d.id), category: d.category ?? 'other', signIn: d.signIn ?? [], form: d.form ?? null, setup: [], parts: [] };
    app.setup.push(...(d.setup ?? []).filter((x) => !app.setup.some((y) => y.key === x.key)));
    app.parts.push(...partsOf(d).map((p): Part => ({ id: p.id, title: text(p.title), reads: p.reads ?? [], watch: p.watch ?? null, source: p.shownAs ?? p.id, needs: p.needs ?? null, app: d.id })));
    out.set(d.id, app);
  }
  return [...out.values()].sort((a, b) => CONNECTOR_CATEGORIES.indexOf(a.category) - CONNECTOR_CATEGORIES.indexOf(b.category));
}

/** Where the plugins are: LazyWhale's own, and (LAZYWHALE_PLUGIN_DIRS) folders of plugins being written. */
export const pluginRoots = () => [{ dir: join(config.root, 'plugins'), builtIn: true }, ...(process.env.LAZYWHALE_PLUGIN_DIRS ?? '').split(':').filter(Boolean).map((dir) => ({ dir: resolve(dir), builtIn: false }))];

let list: App[] | null = null;
/** core/extensions.ts gives what it found; before that, or without it (a test), the folders are read here. */
export const setConnectorList = (found: Found[]) => { list = appsOf(found); };
export const apps = (): App[] => (list ??= appsOf(discover(pluginRoots(), ownLanguages())));

/*
 * Apps read through the connections of an agent's account (core/borrowed.ts makes the list): one `App` per account,
 * with a part for each app that account is connected to. They are watched like any other, but have no row of their own
 * on the Connectors page and nothing to sign in to here, so `apps` and `parts` leave them out.
 */
const LENT = 'via:';
export const lentId = (agent: string, account: string, name: string) => `${LENT}${agent}:${account}:${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}`;
export const isLent = (id: string) => id.startsWith(LENT);
let lent: App[] = [];
const onLentChange = new Set<() => void>();
/** Runs `f` whenever the list of lent apps changes. */
export const onLent = (f: () => void) => { onLentChange.add(f); };
export const lentApps = (): App[] => lent;
export function setLent(next: App[]) {
  if (JSON.stringify(next) === JSON.stringify(lent)) return;
  lent = next;
  for (const f of onLentChange) f();
}

export const appOf = (id: string): App | undefined => apps().find((a) => a.id === id) ?? lent.find((a) => a.id === id);
export const parts = (): Part[] => apps().flatMap((a) => a.parts);
const everyPart = (): Part[] => [...parts(), ...lent.flatMap((a) => a.parts)];
export const partOf = (id: string): Part | undefined => everyPart().find((p) => p.id === id);
/** What the message watcher can look at, in the page's order. */
export const watchable = (): Part[] => everyPart().filter((p) => p.watch);
export const watchIds = (): string[] => watchable().map((p) => p.id);
/** The part whose name and reader a message of this one goes by. */
export const sourceOf = (id: string): string => partOf(id)?.source ?? id;
/** What a message's source is called on its own: the app, or the part when the app brings several (Jira, not Atlassian). */
export function sourceTitle(id: string): Text {
  const p = partOf(id), app = p && appOf(p.app);
  if (p && app?.lentBy) return eachLanguage(p.title, p.title, (t) => `${t} · ${app.lentBy}`);
  return !p || !app ? { en: id } : app.parts.filter((x) => x.source === x.id).length > 1 ? p.title : app.title;
}
/** The same for something that is watched; with the app's name when a part has no name of its own to go by (Slack's channels). */
export function watchTitle(p: Part): Text {
  const app = appOf(p.app)!;
  if (app.lentBy) return sourceTitle(p.id);
  if (app.parts.length === 1) return app.title;
  if (!app.parts.some((x) => x.source !== x.id)) return p.title;
  return eachLanguage(app.title, p.title, (a, b) => `${a} · ${b}`);
}

/** How many entries the list a part reads from has; null when it needs none. */
export function needed(p: Part): number | null {
  if (!p.needs) return null;
  const v = p.needs.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), config);
  return Array.isArray(v) ? v.length : 0;
}
export const readsOf = (p: Part): Text[] => { const n = String(needed(p) ?? ''); return p.reads.map((t) => eachLanguage(t, t, (s) => s.replaceAll('{n}', n))); };

/** The shortest wait the app puts up with, in minutes. A look through Claude is a run of the model, so those come less often. */
export function atLeast(p: Part, throughClaude: boolean): number {
  if (!throughClaude) return p.watch?.atLeast ?? 1;
  // The user's own number for Jira and Confluence, which are also asked about single tickets that way.
  return p.app === 'atlassian' ? config.signals.jiraClaudeEveryMin : Math.max(p.watch?.atLeast ?? 1, p.watch?.atLeastThroughClaude ?? 2);
}

/**
 * How often a part is looked at when the user has not picked an interval: what their configuration says
 * (signals.cadence.<part>), else what the plugin declares, else LazyWhale's own default.
 */
export function cadenceOf(id: string): Cadence {
  const w = partOf(id)?.watch ?? {}, c = config.signals.cadence[id] ?? {}, was = config.signals.oneInterval[id];
  const every = w.every ?? [5, 30], off = w.offHours ?? [Math.max(15, every[0]), Math.max(60, every[1])], least = w.atLeast ?? 0.5;
  const workMin = Math.max(least, Number(c.workMin ?? was ?? every[0]));
  const offMin = Math.max(least, Number(c.offMin ?? (was ? Math.max(was, off[0]) : off[0])));
  return {
    workMin, workMax: Math.max(workMin, Number(c.workMax ?? every[1])), offMin, offMax: Math.max(offMin, Number(c.offMax ?? off[1])),
    factor: Math.max(1, Number(c.factor ?? 1.5)), deadlineSec: Math.max(30, Number(c.deadlineSec ?? w.deadline ?? 120)),
  };
}
