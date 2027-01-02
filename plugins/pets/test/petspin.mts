/*
 * A desktop pet window stuck at full CPU (plugins/pets/src/desktopPet.ts checkSpin). On 2026-12-01 the window's
 * renderer and GPU processes had each held a full core for about a day while its page was idle. With a stand-in for
 * Electron on a throwaway data folder (no window opens):
 * 1. cpuTimeSec reads `ps` CPU times; petCpu keeps only the window and its direct children.
 * 2. spinWatch: a verdict only after SPIN_CHECKS hot checks in a row; a calm check, a first look, a sleep gap and a
 *    process not seen before reset or give none.
 * 3. A stand-in whose helper spins (`yes`): the check ends the window and the helper, and the supervisor starts a
 *    fresh window after its backoff. A calm stand-in is left alone.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx plugins/pets/test/petspin.mts
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-spin-'));
const MARK = `lazywhale-petspin-${process.pid}`;
const spinner = join(tmp, 'electron-spins');
writeFileSync(spinner, `#!/bin/sh\n/usr/bin/yes ${MARK} > /dev/null &\nexec sleep 300\n`); chmodSync(spinner, 0o755);
const calm = join(tmp, 'electron-calm');
writeFileSync(calm, '#!/bin/sh\n/bin/sleep 300 &\nexec sleep 301\n'); chmodSync(calm, 0o755);
let stopWindow = () => {};
const cleanup = () => { stopWindow(); try { execFileSync('pkill', ['-f', MARK]); } catch { /* none left */ } };
process.on('exit', cleanup);

const { setSettings } = await import('../../../app/server/src/settings.ts');
const { use } = await import('../src/host.ts');
use((await import('../../../app/server/test/lib/pluginctx.ts')).pluginCtx('pets'));
const d = await import('../src/desktopPet.ts');
stopWindow = () => d.stop();
const alive = (pid: number | null | undefined) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 6000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await sleep(50); } };

// ---------- 1. reading ps ----------
assert.equal(d.cpuTimeSec('0:00.02'), 0.02);
assert.equal(d.cpuTimeSec('1871:55.79'), 1871 * 60 + 55.79);
assert.equal(d.cpuTimeSec('01:02:03'), 3723);
assert.equal(d.cpuTimeSec('1-00:00:01'), 86401);
assert.ok(Number.isNaN(d.cpuTimeSec('-')));
const cpu = d.petCpu(' 100     1   0:01.00\n 101   100  10:00.00\n 102   101   5:00.00\n 103     7   0:02.00\n', 100);
assert.deepEqual([...cpu.entries()], [[100, 1], [101, 600]], 'the window and its direct children only');
console.log('ok  cpuTimeSec and petCpu read ps');

// ---------- 2. the decision ----------
const M = d.SPIN_EVERY_MS;
const hot = (w: ReturnType<typeof d.spinWatch>, t0: number, n: number, share = 1) => {
  let r = null;
  for (let i = 1; i <= n; i++) r = w(t0 + i * M, new Map([[1, 0], [2, (i * M / 1000) * share]]));
  return r;
};
let w = d.spinWatch();
assert.equal(w(0, new Map([[1, 0], [2, 0]])), null, 'a first look gives no verdict');
assert.equal(hot(w, 0, d.SPIN_CHECKS - 1), null, 'fewer hot checks than SPIN_CHECKS: none');
w = d.spinWatch(); w(0, new Map([[1, 0], [2, 0]]));
const v = hot(w, 0, d.SPIN_CHECKS);
assert.equal(v?.pid, 2);
assert.ok(Math.abs(v!.share - 1) < 1e-9, 'the share is CPU seconds per second');
w = d.spinWatch(); w(0, new Map([[1, 0], [2, 0]]));
assert.equal(hot(w, 0, d.SPIN_CHECKS, d.SPIN_SHARE * 0.9), null, 'just under the share never counts');
w = d.spinWatch(); w(0, new Map([[2, 0]]));
w(M, new Map([[2, 60]])); w(2 * M, new Map([[2, 120]]));
assert.equal(w(2 * M + 4 * M, new Map([[2, 360]])), null, 'a check after the Mac slept starts afresh');
w = d.spinWatch(); w(0, new Map([[2, 0]]));
w(M, new Map([[2, 60]])); w(2 * M, new Map([[2, 60]]));
assert.equal(w(3 * M, new Map([[2, 120]])), null, 'a calm check in between resets the count');
w = d.spinWatch(); w(0, new Map([[2, 0]]));
for (let i = 1; i <= d.SPIN_CHECKS; i++) assert.equal(w(i * M, new Map([[2, 0], [100 + i, 999]])), null, 'a process not seen last time does not count');
console.log('ok  spinWatch: a verdict only after enough hot checks in a row');

// ---------- 3. through the supervisor ----------
process.env.LAZYWHALE_ELECTRON = spinner;
setSettings({ petWhere: 'desktop' });
const s1 = d.reconcile();
assert.equal(s1.state, 'running');
const findHelper = () => { try { return Number(execFileSync('pgrep', ['-f', MARK], { encoding: 'utf8' }).trim().split('\n')[0]); } catch { return 0; } };
await until(() => findHelper() > 0);
const helper = findHelper();
assert.ok(alive(helper), 'the spinning helper runs');
let found = null;
// The checks' clock goes by the helper's own CPU time, so a busy Mac that gives it less than a core changes nothing.
const used = () => d.cpuTimeSec(execFileSync('ps', ['-o', 'time=', '-p', String(helper)], { encoding: 'utf8' }).trim());
let at = Date.now(), before = used();
assert.equal(await d.checkSpin(at), null, 'the first check only looks');
for (let i = 0; i < d.SPIN_CHECKS + 1 && !found; i++) { await until(() => used() >= before + 1, 30_000); before = used(); found = await d.checkSpin(at += 1000); }
assert.equal(found?.pid, helper, 'the spinning helper is named');
await until(() => !alive(s1.pid) && !alive(helper));
console.log('ok  a window whose helper spins is ended, helper and all');
d.reconcile();
await sleep(5200);
const s2 = d.reconcile();
assert.equal(s2.state, 'running', 'and a fresh window starts after the backoff');
assert.notEqual(s2.pid, s1.pid);
d.stop();
await until(() => !alive(s2.pid));
cleanup();

process.env.LAZYWHALE_ELECTRON = calm;
const s3 = d.reconcile(Date.now() + 60_000);
assert.equal(s3.state, 'running');
for (let i = 0; i <= d.SPIN_CHECKS; i++) { assert.equal(await d.checkSpin(Date.now()), null); await sleep(300); }
assert.ok(alive(s3.pid), 'a calm window is left alone');
d.stop();
await until(() => !alive(s3.pid));
console.log('ok  a calm window is never ended');

console.log('petspin: all passed');
process.exit(0);
