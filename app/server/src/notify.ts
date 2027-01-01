// Desktop notifications. The LazyWhale page shows them itself when it can: the browser posts them, so a click brings that
// tab forward on the task or list the notification is about. When no open page can (none is open, or the browser has
// not been allowed to notify, or the page is not on a secure address), macOS shows them through osascript instead.
// Those carry no link: macOS counts them as Script Editor's, and a click opens Script Editor's file picker.
import type { DesktopNote, NoteTest } from '@ws/shared';
import { config } from './config.ts';
import { run } from './sh.ts';

/** What notify needs of a page's /ws socket. */
export interface NoteSocket { readyState: number; send(data: string): void }

// The pages that said they can notify, the one to use last: a page says so again when you switch to it, so the tab you
// used most recently gets it. One page shows each notification, so two open tabs do not ring twice.
const pages = new Set<NoteSocket>();

/** A page reports whether it can show notifications: on connect, when the browser's permission changes, on focus. */
export function pageCanNotify(socket: NoteSocket, on: boolean) {
  pages.delete(socket);
  if (on) pages.add(socket);
}

export const pageGone = (socket: NoteSocket) => { pages.delete(socket); };

function notifyingPage(): NoteSocket | undefined {
  let last: NoteSocket | undefined;
  for (const s of pages) if (s.readyState === 1) last = s; else pages.delete(s);
  return last;
}

/** Whether a page will show the next notification (the settings page says which path is in use). */
export const pageNotifies = () => !!notifyingPage();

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
async function deliver(n: DesktopNote, fallback: Fallback): Promise<{ via: 'page' | 'macos' | 'off'; error?: string }> {
  if (!config.signals.notify) return { via: 'off' };
  const page = notifyingPage();
  if (page) {
    try { page.send(JSON.stringify({ type: 'notify', data: n })); return { via: 'page' }; } catch { pages.delete(page); }
  }
  const error = await fallback(n);
  if (error) { console.warn(`notify: macOS could not show "${n.title}": ${error}`); return { via: 'macos', error }; }
  return { via: 'macos' };
}

/**
 * One desktop notification, if `signals.notify` is on. `fallback` is a stand-in in a test.
 * Returns where it went: the page, macOS, or nowhere (notifications are off).
 */
export async function desktopNotify(n: DesktopNote, fallback: Fallback = osascriptNotify): Promise<'page' | 'macos' | 'off'> {
  return (await deliver(n, fallback)).via;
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
    if (via !== 'page') return { via, shown: null };
    const a = await answer;
    return a ? { via, shown: a.ok, ...(a.error ? { error: a.error } : {}) } : { via, shown: null };
  } finally {
    answers.delete(ack);
  }
}
