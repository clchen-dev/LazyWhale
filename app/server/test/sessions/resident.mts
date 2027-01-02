/*
 * Three fixes from 2026-11-16, on a throwaway data folder and a throwaway tmux server; no model, no network:
 * 1. A Slack signal's time comes from the message's ts, not from the small model's text (it wrote US Central as
 *    +08:00), and stored rows are repaired.
 * 2. An idle session of a resident task is never put to sleep; an ordinary one still is.
 * 3. A resident task with no live session shows as down on the board after two checks, with one notification per
 *    outage.
 * 4. Keep awake (the page's ☕ switch) turns resident on and off; a done task is reopened by it, a dropped one cannot be
 *    switched on.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ LAZYWHALE_CONFIG=<file with {"me":{"slackUserId":"U0ME"},"signals":{"notify":false}}> \
 *     npx tsx app/server/test/sessions/resident.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
// sleepIdleSessions types /exit into the windows it puts to sleep: never on the real tmux server.
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');

const { db, kv, now, fixSlackTimes } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
assert.equal(config.tmuxSocket, SOCK);
assert.equal(config.me.slackUserId, 'U0ME', 'LAZYWHALE_CONFIG must set me.slackUserId to U0ME');
const { pollSlack } = await import('../lib/slacklook.ts');
const sessions = await import('../../src/sessions.ts');
const tasks = await import('../../src/tasks.ts');

// ---------- 1. Slack time ----------
// The message of 2026-11-16 13:50:46 US Central (19:50:46Z) that Haiku stored as 13:50:46+08:00.
const url = 'https://example.slack.com/archives/C0GROUPDM2/p1794858646782019?thread_ts=1794438572.363499&cid=C0GROUPDM2';
const polled = await pollSlack([
  { kind: 'mention', channel: 'Group DM', channelId: 'C0GROUPDM2', author: 'Someone', authorId: 'U0OTHER', text: '<@U0ME> can you confirm?', at: '2026-11-16T13:50:46+08:00', ts: '1794858646.782019', threadTs: null, url, bot: false },
  // A DM whose model time has no zone at all.
  { kind: 'dm', channel: 'DM', channelId: 'D0AAAAAAA', author: 'Someone', authorId: 'U0OTHER', text: 'hi', at: '2026-11-16 11:57', ts: '1794851867.243889', threadTs: null, url: 'https://example.slack.com/archives/D0AAAAAAA/p1794851867243889', bot: false },
]);
assert.equal(polled.signals.length, 2);
assert.equal(polled.signals[0]!.at, '2026-11-16T19:50:46.782Z', 'time from the permalink ts, not the model');
assert.equal(polled.signals[1]!.at, '2026-11-16T17:57:47.243Z');

// Rows stored before the fix are rewritten once.
const put = db.prepare("INSERT INTO signals (id, source, kind, title, text, at, state, created_at) VALUES (?, ?, 'mention', 't', 'x', ?, 'note', ?)");
put.run('slack:C0GROUPDM2/1794858646.782019', 'slack', '2026-11-16T13:50:46+08:00', now());
put.run('slack:D0AAAAAAA/1794851867.243889', 'slack', '2026-11-16T17:57:47.243Z', now());
put.run('jira:INC-1', 'jira', '2026-11-16T13:50:46+08:00', now());
assert.equal(fixSlackTimes(), 1, 'only the wrong Slack row changes');
const atOf = (id: string) => (db.prepare('SELECT at FROM signals WHERE id = ?').get(id) as { at: string }).at;
assert.equal(atOf('slack:C0GROUPDM2/1794858646.782019'), '2026-11-16T19:50:46.782Z');
assert.equal(atOf('jira:INC-1'), '2026-11-16T13:50:46+08:00', 'other sources are left alone');
assert.ok(kv.get('fix.slackAt'), 'the start-up repair ran and is recorded, so it runs once');

// ---------- 2. sleep ----------
const tmux = (...a: string[]) => execFileSync('tmux', ['-L', SOCK, '-f', '/dev/null', ...a], { encoding: 'utf8' });
const task = (id: string, n: number, state: string, resident: number) =>
  db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, resident, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, n, `title ${id}`, 'g', 'generic', state, resident, now(), now());
const session = (id: string, t: string, target: string | null, state: string, at: string) =>
  db.prepare('INSERT INTO sessions (id, task, cwd, target, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, t, '/nonexistent/lazywhale-test', target, state, id, at, at);
const old = new Date(Date.now() - 10 * 60_000).toISOString();
const windows = () => tmux('list-windows', '-t', 'T', '-F', '#{window_name}').split('\n').filter(Boolean);
const stateOf = (id: string) => (db.prepare('SELECT state FROM sessions WHERE id = ?').get(id) as { state: string }).state;

// A window that looks like an idle Claude Code session (its input box and footer), so sendText does not wait 60 s.
const idleClaude = "printf '\\342\\235\\257 \\n  ? for shortcuts\\n'; sleep 600";
try {
  tmux('new-session', '-d', '-s', 'T', '-n', 'plain', idleClaude);
  tmux('new-window', '-d', '-t', 'T:', '-n', 'watcher', idleClaude);
  task('M-1', 1, 'running', 0); task('M-2', 2, 'running', 1);
  session('s-plain', 'M-1', 'T:plain', 'idle', old);
  session('s-watcher', 'M-2', 'T:watcher', 'idle', old);

  assert.equal(await sessions.sleepIdleSessions(5 * 60_000, new Set()), 1, 'one session put to sleep');
  assert.ok(sessions.isAsleep('s-plain'), 'an ordinary idle session sleeps');
  assert.equal(stateOf('s-plain'), 'stopped');
  assert.ok(!sessions.isAsleep('s-watcher'), 'a resident task\'s idle session does not');
  assert.equal(stateOf('s-watcher'), 'idle');
  assert.deepEqual(windows(), ['watcher'], 'only the ordinary window was closed');
} finally {
  try { tmux('kill-server'); } catch { /* already gone */ }
}

// ---------- 3. a resident task with no live session ----------
task('M-3', 3, 'running', 1);   // alive
task('M-4', 4, 'sleeping', 1);  // its session died
task('M-5', 5, 'sleeping', 0);  // not resident: asleep is normal
task('M-6', 6, 'archived', 1);  // resident but over
session('s-4', 'M-4', null, 'stopped', '2026-11-15T23:55:00.000Z');
const live = new Set(['M-2', 'M-3']);
const told: string[] = [];
const check = () => tasks.checkResident(async (id) => live.has(id), async (id, _title, since) => { told.push(`${id} ${since}`); });
const down = (id: string) => tasks.getTask(id)!.down;
const lines = (id: string) => (db.prepare("SELECT title FROM events WHERE task = ? AND kind = 'state'").all(id) as { title: string }[]).map((e) => e.title);

await check();
assert.equal(down('M-4'), null, 'one check is not enough (a resume or a restart in between)');
assert.equal(told.length, 0);
await check();
assert.equal(down('M-4'), '2026-11-15T23:55:00.000Z', 'down, since the session\'s last sign of life');
assert.deepEqual(told, ['M-4 2026-11-15T23:55:00.000Z'], 'one notification');
assert.equal(lines('M-4').length, 1, 'one line on its timeline');
await check(); await check();
assert.equal(told.length, 1, 'still one notification for the same outage');
assert.equal(down('M-3'), null, 'a live one is not down');
assert.equal(down('M-5'), null, 'a task that is not resident is never down');
assert.equal(down('M-6'), null, 'a resident task that is over is not watched');
assert.ok(tasks.listTasks().find((t) => t.id === 'M-4')!.down, 'the board list carries it');

live.add('M-4');
await check();
assert.equal(down('M-4'), null, 'back up');
assert.equal(lines('M-4').length, 2, 'its timeline says it runs again');
live.delete('M-4');
await check(); await check();
assert.equal(told.length, 2, 'a new outage notifies again');

// ---------- 4. keep awake, switched from the page ----------
// No asleep session here, so nothing is resumed (that would start a real claude).
task('M-7', 7, 'sleeping', 0);
task('M-8', 8, 'dropped', 0);
assert.deepEqual(tasks.setResident('M-7', true), { ok: true });
assert.equal(tasks.getTask('M-7')!.resident, true, 'switched on');
assert.equal(tasks.getTask('M-7')!.follow!.on, false, 'follow-ups skip it');
assert.deepEqual(tasks.setResident('M-7', true), { ok: true }, 'switching it on again changes nothing');
assert.equal(lines('M-7').length, 1, 'one line on its timeline');
assert.deepEqual(tasks.setResident('M-7', false), { ok: true });
assert.equal(tasks.getTask('M-7')!.resident, false, 'switched off');
assert.equal(tasks.getTask('M-7')!.follow!.on, true, 'follow-ups are back');
assert.equal(lines('M-7').length, 2);
assert.equal(tasks.setResident('M-8', true).ok, false, 'a dropped task cannot be kept awake');
assert.equal(tasks.getTask('M-8')!.resident, false);
assert.equal(tasks.setResident('M-404', true).ok, false, 'no such task');
console.log('all passed');
process.exit(0);
