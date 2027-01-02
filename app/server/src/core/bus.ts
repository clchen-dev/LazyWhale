import { logger } from './log.ts';


/*
 * The core's message bus: how the core and the plugins talk without importing each other (docs/PLUGINS.md).
 *
 * - Topics (publish / on): something happened; any number of listeners, none is fine. A listener that throws is
 *   logged and the others still run.
 * - Requests (handle / request / ask): one named service with exactly one owner. `request` is async and fails with a
 *   clear message when no plugin handles the name (it is off, or failed to start). `ask` is the synchronous form for
 *   reads that must not wait (the page's snapshot); it returns undefined when nobody answers, so the caller keeps a
 *   default.
 *
 * Names are dotted: `<area>.<what>` (`dispatch.message`, `watchers.health`, `settings.changed`).
 */

type Fn = (...args: never[]) => unknown;

const topics = new Map<string, Set<(payload: unknown) => void>>();
const handlers = new Map<string, { owner: string; fn: Fn }>();
let log: (msg: string, e: unknown) => void = (msg, e) => logger('bus').error(msg, e);

/** Where listener errors go (the server's logger once it is up). */
export const setBusLog = (f: typeof log) => { log = f; };

export function publish(topic: string, payload?: unknown): void {
  for (const f of [...(topics.get(topic) ?? [])]) {
    try {
      const r = f(payload) as unknown;
      if (r instanceof Promise) r.catch((e) => log(`bus: a listener of ${topic} failed`, e));
    } catch (e) { log(`bus: a listener of ${topic} failed`, e); }
  }
}

/** Listens to a topic; the result stops listening. */
export function on<T = unknown>(topic: string, f: (payload: T) => void | Promise<void>): () => void {
  const set = topics.get(topic) ?? new Set();
  topics.set(topic, set);
  const g = f as (payload: unknown) => void;
  set.add(g);
  return () => { set.delete(g); };
}

/** Owns a request name. A second owner is a mistake and throws; the result gives the name up. */
export function handle<A extends unknown[], R>(name: string, fn: (...args: A) => R, owner = 'core'): () => void {
  const had = handlers.get(name);
  if (had) throw new Error(`bus: ${name} is already handled by ${had.owner}`);
  const entry = { owner, fn: fn as unknown as Fn };
  handlers.set(name, entry);
  return () => { if (handlers.get(name) === entry) handlers.delete(name); };
}

export const handles = (name: string) => handlers.has(name);
export const ownerOf = (name: string) => handlers.get(name)?.owner ?? null;

export class NoHandler extends Error {
  constructor(name: string) { super(`Nothing handles ${name}: the plugin that offers it is off or did not start (Settings → About → Plugins).`); }
}

/** Calls the owner of `name`; rejects with NoHandler when there is none. */
export async function request<R = unknown>(name: string, ...args: unknown[]): Promise<R> {
  const h = handlers.get(name);
  if (!h) throw new NoHandler(name);
  return await (h.fn as (...a: unknown[]) => R)(...args);
}

/**
 * The synchronous form: the owner's answer, or undefined when nobody handles `name`. An owner that throws is logged
 * and also gives undefined, so the caller's default applies: one broken read never breaks the page's snapshot.
 */
export function ask<R = unknown>(name: string, ...args: unknown[]): R | undefined {
  const h = handlers.get(name);
  if (!h) return undefined;
  try { return (h.fn as (...a: unknown[]) => R)(...args); } catch (e) { log(`bus: ${h.owner}'s answer to ${name} failed`, e); return undefined; }
}

/** What is on the bus now (Settings → About → Plugins, and the tests). */
export const busInfo = () => ({
  handlers: [...handlers].map(([name, h]) => ({ name, owner: h.owner })),
  topics: [...topics].filter(([, s]) => s.size).map(([name, s]) => ({ name, listeners: s.size })),
});
