import type { ServerEvent } from '@ws/shared';
import { notePush } from './core/budget.ts';

/** A listener gets the event and its JSON, made once however many pages are open. */
type Listener = (e: ServerEvent, json: string) => void;
const listeners = new Set<Listener>();

/** Pushes an event to every open browser tab. */
export function broadcast(e: ServerEvent) {
  const json = JSON.stringify(e);
  notePush(json.length);
  for (const l of listeners) {
    try { l(e, json); } catch { /* a closed socket is cleaned up by its own close handler */ }
  }
}

export function subscribe(l: Listener) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Lets the model module rebuild derived state when any collector changes its input. */
type Changed = (what: string) => void;
const changedListeners = new Set<Changed>();
export const onChanged = (f: Changed) => changedListeners.add(f);
export const changed = (what: string) => { for (const f of changedListeners) f(what); };
