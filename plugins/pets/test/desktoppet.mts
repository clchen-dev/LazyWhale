/*
 * The desktop pet's supervisor (plugins/pets/src/desktopPet.ts), with a stand-in for Electron (a script that sleeps, or one
 * that exits at once) on a throwaway data folder; no window opens:
 * 1. Not wanted (shown in the page): nothing runs, state off.
 * 2. Wanted: it starts once, which process it is gets written down, and a second pass does not start another.
 * 3. After LazyWhale restarts, a window still running is adopted, not doubled. A file whose process is not that window (a
 *    pid reused after a reboot) is not adopted and the process is never signalled; a window running app files an update has
 *    changed is ended and started again, and so is one of a LazyWhale that kept a pid file of its own.
 * 4. A window that dies is started again after the backoff; one that keeps dying is "failed" after five exits; Try
 *    again starts it once more.
 * 5. Switching to the page stops it.
 * 6. Without Electron it installs it by itself (a stand-in for npm): "installing", once, and then the window runs. Half an
 *    install (the leftovers of one that was cut off, or one that fails) is never started; a failure is "missing" with the
 *    reason, is not tried over and over, and Try again installs again. Another version asked for is installed anew.
 *    Switching to the page while it installs ends it.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx plugins/pets/test/desktoppet.mts
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-desk-'));
const sleeper = join(tmp, 'electron-sleeps');
writeFileSync(sleeper, '#!/bin/sh\nexec sleep 300\n'); chmodSync(sleeper, 0o755);
const crasher = join(tmp, 'electron-crashes');
writeFileSync(crasher, '#!/bin/sh\necho "GPU process crashed" >&2\nexit 3\n'); chmodSync(crasher, 0o755);
process.env.LAZYWHALE_ELECTRON = sleeper;

const { config } = await import('../../../app/server/src/config.ts');
const { setSettings } = await import('../../../app/server/src/settings.ts');
const { use } = await import('../src/host.ts');
use((await import('../../../app/server/test/lib/pluginctx.ts')).pluginCtx('pets'));
const d = await import('../src/desktopPet.ts');
const oldFile = join(config.dataDir, 'desktop-pet.pid'), folder = join(config.dataDir, 'plugins', 'lazywhale.pets', 'programs');
const files = () => (existsSync(folder) ? readdirSync(folder).filter((f) => f.startsWith('window-')) : []);
const left = (pid: number, started: string, tag: string) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, `window-${pid}.json`), JSON.stringify({ pid, name: 'window', started, keep: true, tag })); };
const alive = (pid: number | null) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f: () => boolean, ms = 5000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 50)); } };

// 1.
setSettings({ petWhere: 'page' });
assert.equal(d.reconcile().state, 'off', 'shown in the page: no window');
assert.deepEqual(files(), []);

// 2.
setSettings({ petWhere: 'desktop' });
const s1 = d.reconcile();
assert.equal(s1.state, 'running');
assert.ok(alive(s1.pid));
const rec = JSON.parse(readFileSync(join(folder, files()[0]!), 'utf8')) as { pid: number; started: string | null; tag: string; keep: boolean };
assert.equal(rec.pid, s1.pid);
assert.ok(rec.started, 'the start time is kept');
assert.equal(rec.tag, d.desktopBuild(), 'and the app files it runs');
assert.equal(rec.keep, true, 'it goes on while LazyWhale starts again');
assert.equal(d.reconcile().pid, s1.pid, 'a second pass does not start another');

// 3. LazyWhale restarts: the module's own record is gone, the window is still there.
const { spawn, execFileSync } = await import('node:child_process');
d.stop();
await until(() => !alive(s1.pid));
const started = (pid: number) => execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { PATH: '/bin:/usr/bin', LC_ALL: 'C', TZ: 'UTC' } }).trim();
const orphan = spawn(sleeper, [], { stdio: 'ignore', detached: true });
left(orphan.pid!, started(orphan.pid!), d.desktopBuild());
const s2 = d.reconcile();
assert.equal(s2.state, 'running');
assert.equal(s2.pid, orphan.pid, 'the window from before is adopted, not doubled');
d.stop();
await until(() => !alive(orphan.pid!));
// One that does not listen to being asked (an error box is up) is ended all the same.
const deaf = spawn('/bin/sh', ['-c', "trap '' TERM; while :; do sleep 0.2; done"], { stdio: 'ignore', detached: true });
await new Promise((r) => setTimeout(r, 300));
left(deaf.pid!, started(deaf.pid!), 'an older one');
assert.equal(d.reconcile().state, 'starting', 'it runs files an update changed');
await until(() => !alive(deaf.pid!), 8000);
d.reconcile(Date.now() + 2000);
d.stop();

// 3b. A pid reused by an unrelated process (an older pid-only file, or a different start time): not adopted, not signalled.
setSettings({ petWhere: 'page' }); d.reconcile();
const stranger = spawn('/bin/sleep', ['300'], { stdio: 'ignore', detached: true });
writeFileSync(oldFile, String(stranger.pid));
setSettings({ petWhere: 'desktop' });
const s3 = d.reconcile();
assert.notEqual(s3.pid, stranger.pid, 'an unrelated process is not adopted');
d.stop();
await new Promise((r) => setTimeout(r, 300));
assert.ok(alive(stranger.pid!), 'and it is never signalled');
setSettings({ petWhere: 'page' }); d.reconcile();
left(stranger.pid!, 'Mon Jan  1 00:00:00 2001', d.desktopBuild());
setSettings({ petWhere: 'desktop' });
assert.notEqual(d.reconcile().pid, stranger.pid, 'a different start time is not adopted');
d.stop();
assert.ok(alive(stranger.pid!));
stranger.kill();

// 3c. An update changed the app's files: the window from before is ended and started again.
setSettings({ petWhere: 'page' }); d.reconcile();
const outdated = spawn(sleeper, [], { stdio: 'ignore', detached: true });
left(outdated.pid!, started(outdated.pid!), 'older-build');
setSettings({ petWhere: 'desktop' });
assert.equal(d.reconcile().state, 'starting', 'the outdated window is ended');
await until(() => !alive(outdated.pid!));
await new Promise((r) => setTimeout(r, 1600));
const fresh = d.reconcile();
assert.equal(fresh.state, 'running');
assert.notEqual(fresh.pid, outdated.pid, 'a new window runs the new files');
d.stop();
await until(() => !alive(fresh.pid));

// 3d. An older pid file (the pid alone) of this app's window: it is ours, but which files it runs is unknown, so it is
// ended and started again once (after an update from a LazyWhale that wrote that format).
setSettings({ petWhere: 'page' }); d.reconcile();
const legacy = spawn('/bin/sh', ['-c', `sleep 300; : ${sleeper}`], { stdio: 'ignore', detached: true });
writeFileSync(oldFile, String(legacy.pid));
setSettings({ petWhere: 'desktop' });
assert.equal(d.reconcile().state, 'starting', 'a window from an older pid file is ended');
await until(() => !alive(legacy.pid!));
await new Promise((r) => setTimeout(r, 1600));
const renewed = d.reconcile();
assert.equal(renewed.state, 'running');
assert.notEqual(renewed.pid, legacy.pid);
assert.equal(existsSync(oldFile), false, 'and its file is gone');
d.stop();
await until(() => !alive(renewed.pid));

// 4.
process.env.LAZYWHALE_ELECTRON = crasher;
let s = d.reconcile();
const first = s.pid;
await until(() => d.desktopPetState().state !== 'running');
s = d.desktopPetState();
assert.equal(s.state, 'starting', 'it stopped; it will be started again');
assert.match(s.error ?? '', /exit 3.*GPU process crashed/);
assert.equal(d.reconcile().pid, null, 'not again before the backoff');
assert.notEqual(first, null);
// Run the clock forward through the backoffs: five exits within ten minutes is "failed".
// Each pass is past the longest backoff (5 min) and still inside the ten-minute window.
const at = () => Date.now() + 301_000;
for (let i = 0; i < 6 && d.desktopPetState().state !== 'failed'; i++) {
  d.reconcile(at());
  await until(() => d.desktopPetState().state !== 'running');
}
assert.equal(d.desktopPetState().state, 'failed', 'it keeps stopping: failed');
assert.equal(d.reconcile(at()).state, 'failed', 'and stays failed');
process.env.LAZYWHALE_ELECTRON = sleeper;
const again = d.retry();
assert.equal(again.state, 'running', 'Try again starts it once more');

// 5.
setSettings({ petWhere: 'page' });
const pid = again.pid;
assert.equal(d.reconcile().state, 'off');
await until(() => !alive(pid));
await until(() => !files().length);

// 6.
delete process.env.LAZYWHALE_ELECTRON;
const wants = (JSON.parse(readFileSync(new URL('../../../app/desktop/package.json', import.meta.url), 'utf8')) as { dependencies: { electron: string } }).dependencies.electron;
const calls = join(tmp, 'npm-calls'), home = join(config.dataDir, 'electron');
const npm = (name: string, body: string) => { const f = join(tmp, name); writeFileSync(f, `#!/bin/sh\necho "$@" >> ${calls}\n${body}\n`); chmodSync(f, 0o755); return f; };
const count = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0);
const half = `mkdir -p node_modules/electron/dist; echo '{"version":"${wants}"}' > node_modules/electron/package.json; cp ${sleeper} node_modules/electron/dist/electron`;
// Cut off half way earlier: only the folder it was being made in.
mkdirSync(join(`${home}.new`, 'node_modules', 'electron', 'dist'), { recursive: true });
writeFileSync(join(`${home}.new`, 'node_modules', 'electron', 'dist', 'electron'), 'half');
process.env.LAZYWHALE_NPM = npm('npm-fails', `${half}\necho 'npm error code 1' >&2\necho 'Error: failed to create symlink: Operation not permitted' >&2\nexit 1`);
setSettings({ petWhere: 'desktop' });
assert.equal(d.reconcile().state, 'installing', 'it installs by itself');
assert.equal(d.reconcile().state, 'installing');
await until(() => d.desktopPetState().state === 'missing');
assert.equal(d.desktopPetState().error, 'Error: failed to create symlink: Operation not permitted', 'and says why it did not work');
assert.equal(d.electronBin(), null, 'half an install is not started');
assert.equal(existsSync(`${home}.new`), false, 'and is cleared away');
assert.equal(d.reconcile().state, 'missing');
assert.equal(count(), 1, 'one install, not one per pass');
process.env.LAZYWHALE_NPM = npm('npm-works', `[ -f package-lock.json ] || exit 9\nsleep 0.3\n${half}`);
assert.equal(d.retry().state, 'installing', 'Try again installs again');
await until(() => d.desktopPetState().state === 'running');
assert.ok(alive(d.desktopPetState().pid), 'and the window opens by itself');
assert.equal(count(), 2);
assert.match(readFileSync(calls, 'utf8'), /^ci /m);
d.stop();
writeFileSync(join(home, 'node_modules', 'electron', 'package.json'), '{"version":"1.0.0"}');
assert.equal(d.reconcile().state, 'installing', 'another version is installed anew');
await until(() => d.desktopPetState().state === 'running');
d.stop();
writeFileSync(join(home, 'node_modules', 'electron', 'package.json'), '{"version":"1.0.0"}');
process.env.LAZYWHALE_NPM = npm('npm-slow', 'exec sleep 30');
assert.equal(d.reconcile().state, 'installing');
setSettings({ petWhere: 'page' });
assert.equal(d.reconcile().state, 'off', 'no longer wanted: the install ends');
await until(() => !existsSync(`${home}.new`));
assert.equal(d.desktopPetState().state, 'off');
d.stop();

// The window's key for the page comes through a pipe: arguments and variables can be read by other programs.
const got = join(tmp, 'got'), reader = join(tmp, 'electron-reads');
writeFileSync(reader, `#!/bin/sh\n{ echo "args: $*"; env; } > ${got}.seen\ncat > ${got}.part\nmv ${got}.part ${got}\nexec sleep 300\n`); chmodSync(reader, 0o755);
process.env.LAZYWHALE_ELECTRON = reader;
setSettings({ petWhere: 'desktop' });
await until(() => d.reconcile().state === 'running');
await until(() => existsSync(got));
assert.equal(readFileSync(got, 'utf8'), 'a'.repeat(64));
assert.ok(!readFileSync(`${got}.seen`, 'utf8').includes('a'.repeat(64)), 'neither an argument nor a variable');
d.stop();
console.log('desktoppet: all passed');
process.exit(0);
