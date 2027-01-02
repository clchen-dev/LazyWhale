// Desktop notifications. The LazyWhale page shows them itself when it can: in the Mac app macOS shows them as LazyWhale's
// own, in a browser the browser posts them. Either way a click brings that window forward on the task or list the notification is about. When no open page can (none is open, or the browser has
// not been allowed to notify, or the page is not on a secure address), macOS shows them through osascript instead.
// Those carry no link: macOS counts them as Script Editor's, and a click opens Script Editor's file picker.
import { isDeferred, waitLevelOf, type DesktopNote, type NoteTest, type NoteVia, type QueueItem } from '@ws/shared';
import { config } from './config.ts';
import { tr } from './i18n.ts';
import { pushNote } from './push.ts';
import { getSettings } from './settings.ts';
import { run } from './sh.ts';
import { logger } from './core/log.ts';

const log = logger('notify');

/** What notify needs of a page's /ws socket. */
export interface NoteSocket { readyState: number; send(data: string): void }

// The pages that said they can notify, the one to use last: a page says so again when you switch to it, so the tab you
// used most recently gets it. One page shows each notification, so two open tabs do not ring twice. The Mac app goes
// before a browser: its notifications are LazyWhale's own.
const pages = new Map<NoteSocket, 'app' | 'page'>();
/** Windows of the Mac app that macOS does not let notify. */
const denied = new Set<NoteSocket>();

/** A page reports whether it can show notifications: on connect, when the permission changes, on focus. */
export function pageCanNotify(socket: NoteSocket, on: boolean, of: { app?: boolean; denied?: boolean } = {}) {
  pageGone(socket);
  if (on) pages.set(socket, of.app ? 'app' : 'page'); else if (of.app && of.denied) denied.add(socket);
}

export const pageGone = (socket: NoteSocket) => { pages.delete(socket); denied.delete(socket); };

function notifyingPage(): { socket: NoteSocket; kind: 'app' | 'page' } | undefined {
  let last: { socket: NoteSocket; kind: 'app' | 'page' } | undefined;
  for (const [socket, kind] of pages) if (socket.readyState !== 1) pages.delete(socket); else if (kind === 'app' || last?.kind !== 'app') last = { socket, kind };
  return last;
}
/** The user told macOS "no" for the app: going around that through osascript would not respect it. */
const blocked = () => [...denied].some((s) => s.readyState === 1);

/** Who shows the next notification (the settings page says so). */
export const noteVia = (): NoteVia => notifyingPage()?.kind ?? (blocked() ? 'blocked' : 'macos');

const SHOW = 'display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)';
/**
 * osascript's arguments for one notification. The text is data, never script: osascript reads options until `--`, so
 * without it a body that starts with "-e" (an email sender named "-eproperty p : (do shell script …) --") became one
 * more script line and ran a shell command. A leading "-" is dropped from each value as well. `show` is the line that
 * uses them (a test returns them instead of showing them).
 */
export const osascriptArgs = (n: DesktopNote, show = SHOW) => {
  const data = (s: string) => s.replace(/^-+/, '');
  return ['-e', 'on run argv', '-e', show, '-e', 'end run', '--', data(n.body.slice(0, 180)), data(n.title), data(n.subtitle ?? '')];
};

/**
 * notify-send's arguments for one notification (Linux). As with osascript the text is data: options end at `--`, and
 * a leading "-" is dropped from each value, so a title or a body can never be read as an option.
 */
export const notifySendArgs = (n: DesktopNote) => {
  const data = (s: string) => s.replace(/^-+/, '');
  return ['--app-name', 'LazyWhale', '--', data(n.subtitle ? `${n.title} · ${n.subtitle}` : n.title), data(n.body.slice(0, 180))];
};

/**
 * Shows it through the desktop: macOS (osascript), or notify-send where there is one (Linux). Returns why it could
 * not, or nothing when it was shown. A machine with neither (a headless VM) has no desktop to show it on: that is
 * not an error, the page is then the only place.
 */
let noDesktop = false;
async function osascriptNotify(n: DesktopNote): Promise<string | void> {
  if (process.platform !== 'darwin') {
    if (noDesktop) return;
    const r = await run('notify-send', notifySendArgs(n));
    if (r.code !== 0 && /ENOENT|not found/i.test(r.stderr)) { noDesktop = true; return; }
    if (r.code !== 0) return (r.stderr.trim() || `notify-send exited ${r.code}`).slice(0, 200);
    return;
  }
  const r = await run('osascript', osascriptArgs(n));
  if (r.code !== 0) return (r.stderr.trim() || `osascript exited ${r.code}`).slice(0, 200);
}

type Fallback = (n: DesktopNote) => Promise<string | void>;

/** Where a note went, and why macOS could not show it (when it could not). */
async function deliver(n: DesktopNote, fallback: Fallback): Promise<{ via: NoteVia | 'off'; error?: string }> {
  if (!getSettings().notify) return { via: 'off' };
  const page = notifyingPage();
  if (page) {
    try { page.socket.send(JSON.stringify({ type: 'notify', data: n })); return { via: page.kind }; } catch { pages.delete(page.socket); }
  }
  if (blocked()) return { via: 'blocked' };
  const error = await fallback(n);
  if (error) { log.warn(`macOS could not show "${n.title}": ${error}`); return { via: 'macos', error }; }
  return { via: 'macos' };
}

/**
 * One desktop notification, if they are on (Settings → Notifications). `fallback` is a stand-in in a test.
 * Returns where it went: a page, macOS, or nowhere (off, or macOS does not allow the app). The user's phone gets it too when it joined
 * (push.ts), but not `again`, when a page hands one back that it could not show.
 */
export async function desktopNotify(n: DesktopNote, fallback: Fallback = osascriptNotify, again = false): Promise<NoteVia | 'off'> {
  if (!again) void pushNote(n).catch((e) => log.warn('push:', e));
  return (await deliver(n, fallback)).via;
}

// Cards that wait on the user: the Mac and the phone tell of each once, as soon as it is on the page. The second in between makes
// one notification of cards that come together. What was there when LazyWhale started is not news.
// `settle`: with the autopilot on, a step that is held gets this long first. Most of those few are changed, taken back or let
// through by the session within seconds, and a phone that rings for a card that is gone is worse than one that rings later.
let known: Set<string> | null = null;
let wait: NodeJS.Timeout | undefined;
let latest: readonly QueueItem[] = [];
/** What is to be told, and from when. */
const fresh = new Map<string, number>();
const waiting = (q: QueueItem) => waitLevelOf(q) === 'block' && !isDeferred(q, Date.now());
export const SETTLE_MS = 20_000;
export function cardsNow(queue: readonly QueueItem[], ms = 1_000, fallback: Fallback = osascriptNotify, settle = 0) {
  if (config.observe) return;
  latest = queue;
  const open = queue.filter(waiting);
  if (!known) { known = new Set(open.map((q) => q.id)); return; }
  for (const q of open) if (!known.has(q.id)) { known.add(q.id); fresh.set(q.id, Date.now() + (q.kind === 'action' ? Math.max(ms, settle) : ms)); }
  // A card that is gone may come back later (put aside until then): that is news again.
  const there = new Set(open.map((q) => q.id));
  for (const id of known) if (!there.has(id)) { known.delete(id); fresh.delete(id); }
  ring(fallback);
}
function ring(fallback: Fallback) {
  clearTimeout(wait);
  if (!fresh.size) return;
  wait = setTimeout(() => {
    const due = new Set([...fresh].filter(([, at]) => at <= Date.now() + 5).map(([id]) => id));
    const now = latest.filter((q) => due.has(q.id) && waiting(q));
    for (const id of due) fresh.delete(id);
    ring(fallback);
    if (!now.length) return;
    const one = now.length === 1 ? now[0]! : null;
    void desktopNotify({
      title: one ? tr('push.waitsForYou') : tr('push.nWaitForYou', { n: now.length }), subtitle: null,
      body: now.map((q) => q.title).join(' · '), tag: one ? `card:${one.id}` : 'cards',
      link: { page: 'inbox', tab: 'now', ...(one?.task ? { task: one.task } : {}) },
    }, fallback);
  }, Math.max(0, Math.min(...fresh.values()) - Date.now()));
  wait.unref();
}

// The test's answers from the page: the browser showed it, or could not.
const answers = new Map<string, (r: { ok: boolean; error?: string }) => void>();
/** The page's answer to a note sent with `ack`. */
export function noteShown(ack: string, ok: boolean, error?: string) { answers.get(ack)?.({ ok, error }); }

/**
 * The settings page's test. A new tag each time, so it never replaces an earlier test without alerting. When a page
 * shows it, waits up to `waitMs` for the browser's answer: it showed it, or failed (and the page hands it to macOS).
 */
export async function testNotify(n: Omit<DesktopNote, 'tag' | 'ack'>, waitMs = 4000, fallback: Fallback = osascriptNotify): Promise<NoteTest> {
  const ack = `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const answer = new Promise<{ ok: boolean; error?: string } | null>((resolve) => {
    answers.set(ack, resolve);
    setTimeout(() => resolve(null), waitMs);
  });
  try {
    const { via, error } = await deliver({ ...n, tag: `lazywhale-${ack}`, ack }, fallback);
    // macOS failed (osascript's exit code): not shown, and why.
    if (error) return { via, shown: false, error };
    if (via !== 'page' && via !== 'app') return { via, shown: null };
    const a = await answer;
    return a ? { via, shown: a.ok, ...(a.error ? { error: a.error } : {}) } : { via, shown: null };
  } finally {
    answers.delete(ack);
  }
}
