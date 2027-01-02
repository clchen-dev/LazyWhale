// Desktop notifications shown by this page. The server sends each one to a single page that said it can show them
// (app/server/src/notify.ts). In the Mac app macOS shows them as LazyWhale's own; in a browser the browser posts them. A
// click brings this window forward on what it is about. macOS shows the rest through osascript, and a click on one of
// those opens Script Editor instead.
import type { DesktopNote, NoteLink, PageMessage } from '@ws/shared';
import { microphone } from './microphone';
import { PHONE } from './view';

export type NotePermission = NotificationPermission | 'unsupported';

/** What the Mac app offers its page (app/mac/src/main.rs PAGE). Each answer is macOS' own. */
interface AppNotes { state(): Promise<NotificationPermission>; ask(): Promise<NotificationPermission>; settings(): Promise<void>; show(n: { title: string; body: string; tag: string; link: string }): Promise<void> }
const shell = typeof window === 'undefined' ? undefined : (window as { lazywhaleApp?: { notes?: AppNotes } }).lazywhaleApp;
const app = shell?.notes;
/** This page is in the Mac app's window. */
export const inApp = !!app;
/** Opens macOS' own page for the microphone. An app from before it was there cannot. */
export const openMicSettings = microphone ? () => void microphone!.settings().catch(() => undefined) : null;
let appState: NotificationPermission = 'default';

/** Whether this page may notify. In a browser only a secure address (127.0.0.1, localhost, https) can ask at all. */
export function notePermission(): NotePermission {
  if (app) return appState;
  if (typeof window === 'undefined' || !('Notification' in window) || !window.isSecureContext) return 'unsupported';
  return Notification.permission;
}
/** The phone's page never does: its notifications come from the server (lib/push.ts), also while it is closed. */
const canNotify = () => !PHONE && notePermission() === 'granted';

const followers = new Set<(p: NotePermission) => void>();
/** Told when the permission may have changed: you came back to this window, or changed it here. */
export const onNotePermission = (f: (p: NotePermission) => void) => { followers.add(f); return () => { followers.delete(f); }; };
let last: NotePermission | null = null;
function tellPermission() { const p = notePermission(); if (p === last) return; last = p; for (const f of followers) f(p); }

let socket: WebSocket | null = null;
const send = (m: PageMessage) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m)); };
// The pet window never shows notifications: a LazyWhale page does, or macOS.
const sendNotifier = (missed?: DesktopNote) => { if (clientKind === 'page') send({ type: 'notifier', on: !missed && canNotify(), app: inApp, denied: inApp && appState === 'denied', ...(missed ? { missed } : {}) }); };

/**
 * Tells the server whether this page shows notifications. Called when /ws opens (with that socket), when you come
 * back to the tab (so the tab you used last gets them), and when the permission changes.
 */
export function reportNotifier(ws?: WebSocket) {
  if (ws) socket = ws;
  send({ type: 'client', kind: clientKind, visible: typeof document === 'undefined' || document.visibilityState === 'visible' });
  if (app) void app.state().then((s) => { appState = s; }, () => undefined).then(() => { sendNotifier(); tellPermission(); });
  else { sendNotifier(); tellPermission(); }
}

let clientKind: 'page' | 'pet' = 'page';
/** The pet's desktop window says so before it connects (main.tsx), so the server does not count it as a reader. */
export const setClientKind = (k: 'page' | 'pet') => { clientKind = k; };

let go: (link: NoteLink) => void = () => undefined;
/** The router sets where a click goes (router.tsx), so this file does not import the pages. */
export const onNoteClick = (f: (link: NoteLink) => void) => { go = f; };

/** Answers the server's test (a note with `ack`): whether it was shown. */
const answer = (n: DesktopNote, ok: boolean, error?: string) => { if (n.ack) send({ type: 'shown', ack: n.ack, ok, ...(error ? { error } : {}) }); };
/** It could not be shown after all: handed back, so another page or macOS shows it. */
const missed = (n: DesktopNote, e: unknown) => { answer(n, false, e instanceof Error ? e.message : String(e)); sendNotifier(n); };

export function showNote(n: DesktopNote) {
  const title = n.subtitle ? `${n.title} · ${n.subtitle}` : n.title;
  if (!canNotify()) { missed(n, 'not allowed here'); return; }
  if (app) {
    // Refused since it was last looked at: looked at again, so that the page and the server know.
    app.show({ title, body: n.body, tag: n.tag, link: JSON.stringify(n.link) }).then(() => answer(n, true), async (e) => { appState = await app.state().catch(() => appState); tellPermission(); missed(n, e); });
    return;
  }
  try {
    // renotify: a newer note with the same tag (the same PR, the same task) replaces the old one and still alerts;
    // without it Chrome swaps it in silently, and a second test showed nothing. (Not in TypeScript's DOM types yet.)
    const note = new Notification(title, { body: n.body, tag: n.tag, renotify: true } as NotificationOptions);
    note.onclick = () => { window.focus(); go(n.link); note.close(); };
    note.onshow = () => answer(n, true);
    note.onerror = () => missed(n, 'the browser could not show it');
  } catch (e) { missed(n, e); }
}

/** Asks macOS or the browser (from a click: browsers ignore or block an unprompted ask), then tells the server. */
export async function askNotePermission(): Promise<NotePermission> {
  if (app) appState = await app.ask();
  else if (notePermission() === 'unsupported') return 'unsupported';
  else await Notification.requestPermission();
  reportNotifier();
  return notePermission();
}
/** LazyWhale's page in System Settings → Notifications: macOS asks only once, after that only the user can change it there. */
export const openNoteSettings = async () => { await app?.settings(); };

let watching = false;
/** Re-reports on focus and on a permission change made in the browser's site settings. */
export function watchNotifier() {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  window.addEventListener('focus', () => reportNotifier());
  // Hidden or shown: the server slows background work while no LazyWhale page can be seen (core/viewers.ts).
  document.addEventListener('visibilitychange', () => reportNotifier());
  // A click on one of the app's; the app has brought its window forward already.
  window.addEventListener('lazywhale-note', (e) => { try { go(JSON.parse((e as CustomEvent<{ link: string }>).detail.link) as NoteLink); } catch { /* one without a link */ } });
  if (app) return;
  try {
    void navigator.permissions?.query({ name: 'notifications' as PermissionName }).then((s) => { s.onchange = () => reportNotifier(); }, () => undefined);
  } catch { /* no Permissions API: focus covers it */ }
}
