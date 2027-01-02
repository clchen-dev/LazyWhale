import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { Socket } from 'node:net';
import type { AllowedBrowser } from '@ws/shared';
import { db, kv } from '../db.ts';
import { tr } from '../i18n.ts';

/*
 * Which browsers may change something (docs/SECURITY.md "The page"). An address and an Origin prove nothing on this Mac:
 * any program, and any other account, can send both. So a page shows a key of its own with every change and for its
 * live connection and terminals (core/webGuard.ts). A browser gets one when the user allows it in a dialog of macOS, which
 * shows the number that is on the page; a program that asks for one shows up as a dialog nobody was waiting for.
 *
 * - The first page of a LazyWhale that holds nothing yet is let in without asking: there is no card, no session and no
 *   message it could misuse, and if another program took that place, the user's own page is asked and shows it.
 * - LazyWhale keeps only a hash of each key, in its database. The browser keeps the key for this address and port only
 *   (not a cookie: a cookie of localhost goes to every program on any port the browser opens).
 * - The pet's window, which LazyWhale starts itself, is handed its key.
 */

interface Kept { id: string; hash: string; name: string; at: string; seen: string; pet?: boolean }
const KEY = 'page.browsers', MOST = 40;
const kept = (): Kept[] => kv.get<Kept[]>(KEY) ?? [];
let list: Kept[] | null = null;
kv.onSet(KEY, () => { list = null; });
const all = () => (list ??= kept());
const hash = (key: string) => createHash('sha256').update(key).digest('hex');
/** The live connections of each browser: one that is taken off the list loses them at once. */
const sockets = new Map<string, Set<Socket>>();

const TOKEN = /^[0-9a-f]{64}$/;
export function browserOf(key: string | undefined): Kept | null {
  if (!key || !TOKEN.test(key)) return null;
  const h = Buffer.from(hash(key), 'hex');
  return all().find((b) => timingSafeEqual(Buffer.from(b.hash, 'hex'), h)) ?? null;
}
/** The guard's question: is this key one that was given out? Notes when it was last used (once an hour) and its connection. */
export function knownBrowser(key: string | undefined, socket?: Socket | null): boolean {
  const b = browserOf(key);
  if (!b) return false;
  if (socket) { const s = sockets.get(b.id) ?? new Set(); sockets.set(b.id, s.add(socket)); socket.once('close', () => s.delete(socket)); }
  if (Date.now() - Date.parse(b.seen) > 3600_000) kv.set(KEY, kept().map((x) => (x.id === b.id ? { ...x, seen: new Date().toISOString() } : x)));
  return true;
}
function give(name: string, pet = false): string {
  const key = randomBytes(32).toString('hex'), at = new Date().toISOString();
  const before = kept().filter((b) => !(pet && b.pet)).sort((a, b) => a.seen.localeCompare(b.seen)).slice(-(MOST - 1));
  kv.set(KEY, [...before, { id: randomBytes(6).toString('hex'), hash: hash(key), name, at, seen: at, ...(pet ? { pet } : {}) }]);
  return key;
}
export const petKey = () => give('pet', true);

export const browserList = (key?: string): AllowedBrowser[] => {
  const me = browserOf(key)?.id;
  return all().filter((b) => !b.pet).map((b) => ({ id: b.id, name: b.name, at: b.at, seen: b.seen, ...(b.id === me ? { here: true } : {}) })).sort((a, b) => b.seen.localeCompare(a.seen));
};
export function dropBrowser(id: string) {
  kv.set(KEY, kept().filter((b) => b.id !== id));
  for (const s of sockets.get(id) ?? []) s.destroy();
  sockets.delete(id);
}

/** Nothing here yet: no browser was ever let in, and no task or message exists. */
export const isNew = () => kv.get(KEY) === undefined && !db.prepare('SELECT 1 FROM tasks LIMIT 1').get() && !db.prepare('SELECT 1 FROM dispatch LIMIT 1').get();

/** "Safari · iPhone", from what the browser says of itself: a help to recognise it, proof of nothing. */
export function browserName(ua: string): string {
  const on = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const by = /Edg/.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : /AppleWebKit/.test(ua) ? 'LazyWhale' : '';
  return [by, on].filter(Boolean).join(' · ') || tr('browsers.aBrowser');
}

// The text is data, never script (notify.ts osascriptArgs). Escape and the time running out both mean no.
const SHOW = 'display dialog (item 1 of argv) with title "LazyWhale" buttons {item 2 of argv, item 3 of argv} cancel button 1 with icon caution giving up after 120';
export const dialogArgs = (text: string) => ['-e', 'on run argv', '-e', `set r to ${SHOW}`, '-e', 'if gave up of r then return "late"', '-e', 'return "yes"', '-e', 'end run', '--', text, tr('browsers.dontAllow'), tr('browsers.allow')];
export type Answer = 'yes' | 'no' | 'late' | 'failed';
/** Asks at this Mac's screen. By its full path: a folder that comes first in PATH could hold another "osascript". */
const askHere = (text: string, signal: AbortSignal) => new Promise<Answer>((done) => {
  const [cmd, args] = process.platform === 'darwin' ? ['/usr/bin/osascript', dialogArgs(text)] as const
    : ['/usr/bin/zenity', ['--question', '--title=LazyWhale', '--no-markup', '--timeout=120', `--ok-label=${tr('browsers.allow')}`, `--cancel-label=${tr('browsers.dontAllow')}`, `--text=${text}`]] as const;
  execFile(cmd, args, { timeout: 130_000, signal }, (e, out, err) => {
    if (!e) return done(process.platform === 'darwin' && String(out).trim() !== 'yes' ? 'late' : 'yes');
    const code = (e as { code?: unknown }).code;
    done(/-128/.test(String(err)) || (process.platform !== 'darwin' && code === 1) ? 'no' : code === 5 ? 'late' : 'failed');
  });
});

let asking = false, quietUntil = 0;
const refused = (code: number, why: string, text: string) => Object.assign(new Error(text), { code, data: { why } });
/** A page asks to be let in: its key, or an error that says what happened. One dialog at a time; after a "no" it is quiet for half a minute. */
export async function letIn(number: unknown, ua: string, signal: AbortSignal, ask: (text: string, signal: AbortSignal) => Promise<Answer> = askHere): Promise<string> {
  const name = browserName(ua);
  if (isNew()) return give(name);
  if (typeof number !== 'string' || !/^\d{4}$/.test(number)) throw refused(400, 'failed', 'number: four digits');
  if (asking) throw refused(409, 'busy', tr('browsers.aDialogIsOpen'));
  if (Date.now() < quietUntil) throw refused(429, 'quiet', tr('browsers.waitAMoment'));
  asking = true;
  try {
    const a = await ask(tr('browsers.mayItIn', { name, number }), signal);
    if (signal.aborted) throw refused(499, 'late', tr('browsers.noAnswer'));
    if (a === 'yes') return give(name);
    if (a === 'no') quietUntil = Date.now() + 30_000;
    throw a === 'no' ? refused(403, 'no', tr('browsers.notAllowed')) : a === 'late' ? refused(408, 'late', tr('browsers.noAnswer')) : refused(500, 'failed', tr('browsers.noDialog'));
  } finally { asking = false; }
}
