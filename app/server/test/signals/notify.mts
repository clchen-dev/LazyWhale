/*
 * Where a desktop notification goes (app/server/src/notify.ts), with stand-in page sockets and a stand-in for macOS; no
 * notification is really shown:
 * 1. No page can show it: macOS does.
 * 2. One page can: it gets the note (with its link), and macOS does not.
 * 3. Two pages can: only one gets it, the one that reported last (the tab you used last).
 * 4. A page that closed, or said it can no longer show them, is skipped.
 * 5. The switch in Settings off: nothing goes anywhere.
 * 6. The settings page's test: a new tag each time (so it never silently replaces the last one), and the browser's
 *    answer: shown, failed with a reason, or no answer in time; with no page, macOS shows it.
 * 7. The text of a note is data for osascript, never script: a message whose sender is named
 *    "-eproperty p : (do shell script …) --" runs nothing (it did before `--`). Runs the real osascript with a line
 *    that returns the values instead of showing them; skipped where there is no osascript.
 *
 * 8. The Mac app goes before a browser page. When macOS does not allow it, a browser page that may still gets them; with
 *    none, nothing goes around the user's "no" (osascript), and the test says so.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/signals/notify.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DesktopNote } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { setSettings } = await import('../../src/settings.ts');
const { desktopNotify, noteShown, noteVia, osascriptArgs, pageCanNotify, pageGone, testNotify } = await import('../../src/notify.ts');
setSettings({ notify: true });

class Page { readyState = 1; got: DesktopNote[] = []; send(d: string) { const e = JSON.parse(d); assert.equal(e.type, 'notify'); this.got.push(e.data); } }
const shown: DesktopNote[] = [];
const macos = async (n: DesktopNote) => { shown.push(n); };
const note = (tag: string): DesktopNote => ({ title: 'LazyWhale', subtitle: 'Urgent', body: `M-7 ${tag}`, tag, link: { page: 'task', id: 'M-7' } });

// 1.
assert.equal(noteVia(), 'macos');
assert.equal(await desktopNotify(note('a'), macos), 'macos');
assert.deepEqual(shown.map((n) => n.tag), ['a']);

// 2.
const one = new Page();
pageCanNotify(one, true);
assert.equal(noteVia(), 'page');
assert.equal(await desktopNotify(note('b'), macos), 'page');
assert.deepEqual(one.got, [note('b')], 'the page gets the whole note, link included');
assert.equal(shown.length, 1, 'macOS shows nothing while a page does');

// 3.
const two = new Page();
pageCanNotify(two, true);
await desktopNotify(note('c'), macos);
assert.deepEqual([one.got.length, two.got.length], [1, 1], 'only the page that reported last');
pageCanNotify(one, true); // you came back to the first tab
await desktopNotify(note('d'), macos);
assert.deepEqual([one.got.at(-1)?.tag, two.got.length], ['d', 1]);

// 4.
one.readyState = 3; // closed without a close event yet
await desktopNotify(note('e'), macos);
assert.equal(two.got.at(-1)?.tag, 'e', 'a closed page is skipped');
pageCanNotify(two, false); // its permission was taken back
assert.equal(await desktopNotify(note('f'), macos), 'macos');
assert.deepEqual(shown.map((n) => n.tag), ['a', 'f']);
pageCanNotify(two, true);
pageGone(two);
assert.equal(noteVia(), 'macos');

// 5.
setSettings({ notify: false });
const three = new Page();
pageCanNotify(three, true);
assert.equal(await desktopNotify(note('g'), macos), 'off');
assert.deepEqual([three.got.length, shown.length], [0, 2]);

// 6.
setSettings({ notify: true });
pageGone(three);
const test = { title: 'LazyWhale', subtitle: 'Test', body: 'Click to come back', link: { page: 'settings', section: 'notifications' } } as const;
// A page that answers the way the browser does: shown, or failed with a reason.
class Answering extends Page { reply: { ok: boolean; error?: string } | null = { ok: true }; override send(d: string) { super.send(d); const n = this.got.at(-1)!; if (this.reply) setTimeout(() => noteShown(n.ack!, this.reply!.ok, this.reply!.error), 20); } }
const tab = new Answering();
pageCanNotify(tab, true);
assert.deepEqual(await testNotify(test, 1000, macos), { via: 'page', shown: true });
assert.deepEqual(await testNotify(test, 1000, macos), { via: 'page', shown: true });
const [t1, t2] = tab.got.map((n) => n.tag);
assert.ok(t1 && t2 && t1 !== t2 && t1.startsWith('lazywhale-test-'), 'each test has its own tag, so the second is not swapped in silently');
assert.ok(tab.got.every((n) => n.ack && n.link.page === 'settings'));
tab.reply = { ok: false, error: 'the browser could not show it' };
assert.deepEqual(await testNotify(test, 1000, macos), { via: 'page', shown: false, error: 'the browser could not show it' });
tab.reply = null;
const t0 = Date.now();
assert.deepEqual(await testNotify(test, 200, macos), { via: 'page', shown: null }, 'no answer: unknown, not "shown"');
assert.ok(Date.now() - t0 < 1000);
pageGone(tab);
const before = shown.length;
assert.deepEqual(await testNotify(test, 200, macos), { via: 'macos', shown: null });
assert.equal(shown.length, before + 1);
// osascript failed: reported as not shown, with its reason, not as shown by macOS.
assert.deepEqual(await testNotify(test, 200, async () => 'execution error: not allowed'), { via: 'macos', shown: false, error: 'execution error: not allowed' });

// 7.
if (existsSync('/usr/bin/osascript')) {
  const dir = mkdtempSync(join(tmpdir(), 'lazywhale-notify-'));
  const marker = join(dir, 'ran');
  const evil = `-eproperty p : (do shell script "touch ${marker}") --`;
  const n: DesktopNote = { title: 'LazyWhale', subtitle: 'Gmail', body: `${evil} emailed you: hi: hello`, tag: 'x', link: { page: 'inbox', tab: 'signals' } };
  const back = 'return (item 1 of argv) & "|" & (item 2 of argv) & "|" & (item 3 of argv)';
  // The way it was called before the fix runs the shell command: the check below would catch a regression.
  const old = osascriptArgs(n, back).filter((a) => a !== '--').map((a) => (a.startsWith('eproperty') ? `-${a}` : a));
  try { execFileSync('osascript', old, { encoding: 'utf8', stdio: 'pipe' }); } catch { /* the injected line takes an argument away, so the run handler fails after it ran */ }
  assert.ok(existsSync(marker), 'without --, osascript runs a script line from the text (the bug this guards)');
  rmSync(marker);
  const out = execFileSync('osascript', osascriptArgs(n, back), { encoding: 'utf8' }).trim();
  assert.ok(!existsSync(marker), 'the text of a note never runs');
  assert.equal(out, `${evil.slice(1)} emailed you: hi: hello|LazyWhale|Gmail`, 'the values arrive as text, without a leading "-"');
  rmSync(dir, { recursive: true, force: true });
}

// 8.
const mac = new Answering(), web = new Page(), count = shown.length;
pageCanNotify(mac, true, { app: true });
pageCanNotify(web, true);
assert.equal(noteVia(), 'app');
assert.deepEqual(await testNotify(test, 1000, macos), { via: 'app', shown: true }, 'the app, though the browser page was used last');
pageCanNotify(mac, false, { app: true, denied: true });
assert.equal(await desktopNotify(note('h'), macos), 'page', 'a browser that may');
pageCanNotify(web, false);
assert.equal(noteVia(), 'blocked');
assert.equal(await desktopNotify(note('i'), macos), 'blocked');
assert.deepEqual(await testNotify(test, 200, macos), { via: 'blocked', shown: null });
pageCanNotify(mac, false, { app: true });
assert.equal(noteVia(), 'macos', 'not asked yet is not a no');
pageCanNotify(mac, false, { app: true, denied: true });
pageGone(mac);
assert.equal(await desktopNotify(note('j'), macos), 'macos', 'the app is closed');
assert.equal(shown.length, count + 1);

console.log('notify: all passed');
