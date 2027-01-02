import type { Socket } from 'node:net';

/*
 * The user's other devices (docs/PHONE.md). LazyWhale listens on this Mac only. A plugin (plugins/tailscale) has a proxy
 * on this Mac bring in requests from a private network, and says here under which names they come and whose they may be.
 * The proxy writes who sends each request (Tailscale-User-Login, which it replaces when a client sends its own):
 * core/webGuard.ts lets in that one account and nobody else. Kept in memory: no plugin, no door.
 */

export interface Remote { /** Host names, in small letters. */ names: string[]; /** The only account let in. */ login: string; /** There is an https address too: a phone's notifications need it. */ secure?: boolean }

let door: (Remote & { plugin: string }) | null = null;
/** When a device last opened something, by its address in the private network. */
const seen = new Map<string, string>();
/** The live connections (page events, terminals) that came through the door: a closed door ends them. */
const sockets = new Set<Socket>();

const NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const closeAll = () => { for (const s of sockets) s.destroy(); sockets.clear(); };

export const remote = (): Remote | null => door;
/** The plugin that opened it. */
export const remoteOwner = () => door?.plugin ?? null;
export const remoteNames = (): string[] => door?.names ?? [];

export function setRemote(plugin: string, r: unknown) {
  if (r === null || r === undefined) { if (!door || door.plugin === plugin) { door = null; closeAll(); } return; }
  const { names, login, secure } = r as Partial<Remote>;
  // A name of this Mac would make every local request ask for an account; an empty account would let anybody in.
  const ok = Array.isArray(names) && names.length > 0 && names.length <= 4 && names.every((n) => typeof n === 'string' && n.length <= 253 && NAME.test(n) && n !== 'localhost' && !/^[\d.]+$/.test(n));
  if (!ok || typeof login !== 'string' || !login.trim()) throw Object.assign(new Error('names and login are needed'), { code: 400 });
  const next = { plugin, names: [...names].sort(), login: login.trim().toLowerCase() };
  if (door && JSON.stringify({ plugin: door.plugin, names: door.names, login: door.login }) !== JSON.stringify(next)) closeAll();
  door = { ...next, secure: secure === true };
}
export const remoteSeen = () => Object.fromEntries(seen);
/** A request came through the door. True: this device had not been seen for a minute. */
export function noteRemote(ip: string, socket: Socket | null): boolean {
  if (socket) { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); }
  if (!/^[\da-f.:]{3,45}$/i.test(ip)) return false;
  const was = seen.get(ip), now = new Date();
  seen.delete(ip);
  seen.set(ip, now.toISOString());
  if (seen.size > 50) seen.delete(seen.keys().next().value!);
  return !was || now.getTime() - Date.parse(was) > 60_000;
}
