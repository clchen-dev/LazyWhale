/*
 * Teardown leaves a reused pid alone (app/server/src/ledger.ts, samePids):
 * 1. `ps -o etime=` strings read as seconds.
 * 2. A process registered after it started is the task's own and is kept.
 * 3. The same pid with a row written before the process started (macOS handed the pid out again) is dropped.
 * 4. A pid that is gone is dropped; a handle that is not a pid is ignored.
 * 5. releaseAll kills a task's real process and leaves a process that only reuses a registered pid running.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/tasks/pidreuse.mts
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db } = await import('../../src/db.ts');
const ledger = await import('../../src/ledger.ts');

// 1
assert.equal(ledger.etimeSeconds('00:07'), 7);
assert.equal(ledger.etimeSeconds('  12:34'), 12 * 60 + 34);
assert.equal(ledger.etimeSeconds('01:02:03'), 3723);
assert.equal(ledger.etimeSeconds('2-01:02:03'), 2 * 86400 + 3723);
assert.equal(ledger.etimeSeconds(''), null);
assert.equal(ledger.etimeSeconds('abc'), null);

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const start = async () => { const c = spawn('sleep', ['60'], { stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 1500)); return c; };
const iso = (ms: number) => new Date(ms).toISOString();

// 2, 3, 4
const a = await start();
const pid = String(a.pid);
assert.deepEqual(await ledger.samePids([{ handle: pid, createdAt: iso(Date.now()) }]), [pid], 'registered after it started: ours');
assert.deepEqual(await ledger.samePids([{ handle: pid, createdAt: iso(Date.now() - 3600_000) }]), [], 'row older than the process: reused pid');
a.kill('SIGKILL'); await new Promise((r) => setTimeout(r, 300));
assert.deepEqual(await ledger.samePids([{ handle: pid, createdAt: iso(Date.now()) }]), [], 'gone');
assert.deepEqual(await ledger.samePids([{ handle: 'not-a-pid', createdAt: iso(Date.now()) }]), []);

// 5
const mine = await start(), stranger = await start();
ledger.hold('M-1', 'process', String(mine.pid), 'a server the task started');
const reused = ledger.hold('M-1', 'process', String(stranger.pid), 'a process that exited long ago');
db.prepare('UPDATE resources SET created_at = ? WHERE id = ?').run(iso(Date.now() - 3600_000), reused);
await ledger.releaseAll('M-1');
assert.equal(alive(mine.pid!), false, "the task's own process is stopped");
assert.equal(alive(stranger.pid!), true, 'a process that only reuses a registered pid keeps running');
assert.deepEqual(ledger.resourcesFor('M-1').map((r) => r.state), ['released', 'released']);
stranger.kill('SIGKILL');

console.log('pidreuse: ok');
process.exit(0);
