import type { AppConnection, SignalSource } from '@ws/shared';
import { kv } from '../db.ts';

/** The account each app last answered with, for the Connections page. It belongs to the way it was read: another way may be another account. */
type Via = AppConnection['via']['kind'];
const KEY = 'connections.accounts';
const all = () => kv.get<Record<string, { via: Via; name: string }>>(KEY) ?? {};
export const accountOf = (id: SignalSource, via: Via): string | null => { const a = all()[id]; return a?.via === via ? a.name : null; };
export function rememberAccount(id: SignalSource, via: Via, name: string) {
  if (name && accountOf(id, via) !== name) kv.set(KEY, { ...all(), [id]: { via, name } });
}
