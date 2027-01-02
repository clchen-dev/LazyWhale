import type { AppConnection, SignalSource } from '@ws/shared';
import { kv } from '../db.ts';

/** The account each app last answered with, for the Connectors page. It belongs to the way it was read: another way may be another account. */
type Via = AppConnection['via']['kind'];
const KEY = 'connections.accounts';
/** gh's login was kept as its own way ('gh') before there were other programs. */
const same = (kept: string | undefined, via: Via) => kept === via || (kept === 'gh' && via === 'cli');
const all = () => kv.get<Record<string, { via: Via; name: string }>>(KEY) ?? {};
export const accountOf = (id: SignalSource, via: Via): string | null => { const a = all()[id]; return a && same(a.via, via) ? a.name : null; };
export function rememberAccount(id: SignalSource, via: Via, name: string) {
  if (name && accountOf(id, via) !== name) kv.set(KEY, { ...all(), [id]: { via, name } });
  if (failedOf(id, via)) kv.set(FAILED, { ...failed(), [id]: null });
}

/** Why an app's last test failed, until it answers again: all there is to go by for one the message watcher does not look at. */
const FAILED = 'connections.failed';
const failed = () => kv.get<Record<string, { via: Via; text: string } | null>>(FAILED) ?? {};
export const failedOf = (id: SignalSource, via: Via): string | null => { const f = failed()[id]; return f?.via === via ? f.text : null; };
export const rememberFailure = (id: SignalSource, via: Via, text: string) => { kv.set(FAILED, { ...failed(), [id]: { via, text } }); };
