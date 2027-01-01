// Desktop notifications shown by this page. The server sends each one to a single page that said it can show them
// (app/server/src/notify.ts). The browser posts it, so a click brings this tab forward on what it is about. macOS shows
// the rest through osascript, and a click on one of those opens Script Editor instead.
import type { DesktopNote, NoteLink, PageMessage } from '@ws/shared';

export type NotePermission = NotificationPermission | 'unsupported';

/** The browser's answer for this page. Only a secure address (127.0.0.1, localhost, https) can ask at all. */
export function notePermission(): NotePermission {
  if (typeof window === 'undefined' || !('Notification' in window) || !window.isSecureContext) return 'unsupported';
  return Notification.permission;
}
const canNotify = () => notePermission() === 'granted';

let socket: WebSocket | null = null;
const send = (m: PageMessage) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m)); };

/**
 * Tells the server whether this page shows notifications. Called when /ws opens (with that socket), when you come
 * back to the tab (so the tab you used last gets them), and when the browser's permission changes.
 */
export function reportNotifier(ws?: WebSocket) {
  if (ws) socket = ws;
  send({ type: 'client', kind: clientKind, visible: typeof document === 'undefined' || document.visibilityState === 'visible' });
  // The pet window never shows notifications: a LazyWhale page does, or macOS.
  if (clientKind === 'page') send({ type: 'notifier', on: canNotify() });
}

let clientKind: 'page' | 'pet' = 'page';
/** The pet's desktop window says so before it connects (main.tsx), so the server does not count it as a reader. */
export const setClientKind = (k: 'page' | 'pet') => { clientKind = k; };

let go: (link: NoteLink) => void = () => undefined;
/** The router sets where a click goes (router.tsx), so this file does not import the pages. */
export const onNoteClick = (f: (link: NoteLink) => void) => { go = f; };

/** Answers the server's test (a note with `ack`): whether the browser showed it. */
const answer = (n: DesktopNote, ok: boolean, error?: string) => { if (n.ack) send({ type: 'shown', ack: n.ack, ok, ...(error ? { error } : {}) }); };

export function showNote(n: DesktopNote) {
  if (!canNotify()) { answer(n, false, 'not allowed in this browser'); send({ type: 'notifier', on: false, missed: n }); return; }
  try {
    // renotify: a newer note with the same tag (the same PR, the same task) replaces the old one and still alerts;
    // without it Chrome swaps it in silently, and a second test showed nothing. (Not in TypeScript's DOM types yet.)
    const opts = { body: n.body, tag: n.tag, renotify: true } as NotificationOptions;
    const note = new Notification(n.subtitle ? `${n.title} · ${n.subtitle}` : n.title, opts);
    note.onclick = () => { window.focus(); go(n.link); note.close(); };
    note.onshow = () => answer(n, true);
    // It failed after all: hand it back, so another page or macOS shows it.
    note.onerror = () => { answer(n, false, 'the browser could not show it'); send({ type: 'notifier', on: false, missed: n }); };
  } catch (e) {
    // The browser refused to build it: hand it back, so macOS shows it.
    answer(n, false, e instanceof Error ? e.message : String(e));
    send({ type: 'notifier', on: false, missed: n });
  }
}

/** Asks the browser (from a click: browsers ignore or block an unprompted ask), then tells the server. */
export async function askNotePermission(): Promise<NotePermission> {
  if (notePermission() === 'unsupported') return 'unsupported';
  const p = await Notification.requestPermission();
  reportNotifier();
  return p;
}

let watching = false;
/** Re-reports on tab focus and on a permission change made in the browser's site settings. */
export function watchNotifier() {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  window.addEventListener('focus', () => reportNotifier());
  // Hidden or shown: the server slows background work while no LazyWhale page can be seen (core/viewers.ts).
  document.addEventListener('visibilitychange', () => reportNotifier());
  try {
    void navigator.permissions?.query({ name: 'notifications' as PermissionName }).then((s) => { s.onchange = () => reportNotifier(); }, () => undefined);
  } catch { /* no Permissions API: focus covers it */ }
}
