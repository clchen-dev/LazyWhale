/*
 * Pets and voice input as the page meets them: the built-in plugins in their own process, behind the routes that reach
 * them (called in this process: nothing listens on a port), with stand-ins for Electron, ffmpeg, whisper and Claude on
 * a throwaway data folder:
 * 1. Both run, in one process that is not this one.
 * 2. Pets: the looks; a frame as a picture, 304 when the page has it, 404 for one that is not there. The desktop
 *    window starts and stops with the settings, and is still there after the plugins restart.
 * 3. A recording goes up as a file and comes back as text; it is kept and can be played; the file it came in is gone.
 * 4. A recognition that fails answers with the recording's id, and Retry recognizes it. One given up on is stopped.
 * 5. Polishing asks the model through LazyWhale, only once it is on in the settings.
 * 6. The dictionary: a wrong save is refused with why, a good one is used.
 * 7. A command about a file is not reached as one without, nor the other way round.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx plugins/pets/test/pluginvoicepets.mts
 * (The script writes its own LAZYWHALE_CONFIG and stand-ins.)
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DictEntry, Settings, VoiceHeard, VoiceRecording, VoiceStatus } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-pv-'));
const bin = (name: string, code: string) => { writeFileSync(join(tmp, name), `#!/bin/bash\n${code}\n`, { mode: 0o755 }); return join(tmp, name); };
const FAIL = join(tmp, 'fail'), SLOW = join(tmp, 'slow'), PID = join(tmp, 'pid');
process.env.LAZYWHALE_ELECTRON = bin('electron', 'exec sleep 300');
process.env.LAZYWHALE_CLAUDE = bin('claude', `echo '{"structured_output":{"text":"Hello, ClickHouse."}}'`);
const voice = {
  ffmpeg: bin('ffmpeg', `[ -e '${FAIL}' ] && { echo "no sound in it" >&2; exit 1; }\n` + 'in=; prev=; for a in "$@"; do [ "$prev" = "-i" ] && in="$a"; prev="$a"; done; cp "$in" "${@: -1}"'),
  whisper: bin('whisper', `[ "$1" = "--help" ] && exit 0\n[ -e '${SLOW}' ] && { echo $$ > '${PID}'; exec sleep 60; }\necho "hello ClickHouse"`),
  model: join(tmp, 'model.bin'),
};
writeFileSync(voice.model, 'x');
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ voice, signals: { notify: false }, plugins: { pets: true } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');

const { config } = await import('../../../app/server/src/config.ts');
const { getSettings, setSettings } = await import('../../../app/server/src/settings.ts');
const { settingsChanged } = await import('../../../app/server/src/core/contracts.ts');
const x = await import('../../../app/server/src/core/extensions.ts');
const { pluginRoutes } = await import('../../../app/server/src/core/pluginRoutes.ts');
const app = (await import('fastify')).default();
app.addContentTypeParser(/^audio\//, { parseAs: 'buffer' }, (_q, b, done) => done(null, b));
pluginRoutes(app);
const set = (p: Partial<Settings>) => { const before = getSettings(); settingsChanged(before, setSettings(p)); };
const step = (s: string) => console.log(`ok  ${s}`);
const at = (p: string, rest: string) => `/api/plugins/lazywhale.${p}/${rest}`;
const get = (p: string, rest: string, headers = {}) => app.inject({ method: 'GET', url: at(p, rest), headers });
async function cmd<T>(p: string, name: string, args: object = {}) { const r = await app.inject({ method: 'POST', url: at(p, `command/${name}`), payload: args }); return { status: r.statusCode, body: r.json() as T & { error?: string } }; }
async function send(n = 400) { const r = await app.inject({ method: 'POST', url: at('voice', 'file/transcribe'), headers: { 'content-type': 'audio/webm' }, payload: Buffer.alloc(n, 1) }); return { status: r.statusCode, body: r.json() as VoiceHeard & { error?: string } }; }
async function until<T>(what: string, f: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 50)); }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const programs = join(config.dataDir, 'plugins', 'lazywhale.pets', 'programs');
const pidFile = () => (existsSync(programs) ? readdirSync(programs).filter((f) => f.startsWith('window-') && f.endsWith('.json')).map((f) => join(programs, f))[0] : undefined) ?? '';
let window = 0;

setSettings({ voiceEngine: 'whisper' });
const logs: string[] = [];
x.loadExtensions({ log: (l, t) => { logs.push(`${l} ${t}`); } });
x.startExtensions();
try {
  // 1.
  const two = () => x.extensionStatus().filter((s) => ['lazywhale.pets', 'lazywhale.voice'].includes(s.id));
  await until('both run', () => two().length === 2 && two().every((s) => s.state === 'running')).catch((e) => { throw new Error(`${e}\n${JSON.stringify(two())}\n${logs.join('\n')}`); });
  assert.equal(two()[0]!.pid, two()[1]!.pid);
  assert.ok(two()[0]!.pid && two()[0]!.pid !== process.pid);
  step('1. in their own process');

  // 2.
  const view = JSON.stringify((await cmd('pets', 'view')).body);
  assert.match(view, /"lazywhale"/);
  assert.equal((JSON.parse(view) as { desktop: { state: string } }).desktop.state, 'off');
  const frame = 'file/frame?pet=lazywhale&file=blink-1.svg';
  const f = await get('pets', frame);
  assert.equal(f.statusCode, 200, f.body.slice(0, 200));
  assert.match(String(f.headers['content-type']), /^image\/svg/);
  assert.match(String(f.headers['content-security-policy']), /sandbox/);
  assert.equal(f.body, readFileSync(join(config.ui.petsBuiltinDir, 'lazywhale', 'blink-1.svg'), 'utf8'));
  assert.equal((await get('pets', frame, { 'if-none-match': f.headers.etag })).statusCode, 304);
  assert.equal((await get('pets', 'file/frame?pet=lazywhale&file=../pet.json')).statusCode, 404);
  set({ petWhere: 'desktop' });
  window = await until('the window', () => existsSync(pidFile()) && (JSON.parse(readFileSync(pidFile(), 'utf8')) as { pid: number }).pid);
  assert.ok(alive(window));
  await x.restartExtensions();
  const desk = await until('adopted', async () => { const d = (await cmd<{ desktop?: { state: string; pid: number } }>('pets', 'view')).body.desktop; return d?.state === 'running' && d; });
  assert.equal(desk.pid, window, 'the same window, not another');
  set({ petWhere: 'page' });
  await until('the window ends', () => !alive(window));
  step('2. pets');

  // 3.
  const st = (await cmd<VoiceStatus>('voice', 'status')).body;
  assert.ok(st.ready && st.engine === 'whisper', JSON.stringify(st));
  const heard = await send();
  assert.equal(heard.status, 200, JSON.stringify(heard.body));
  assert.equal(heard.body.text, 'hello ClickHouse');
  assert.equal((await cmd<VoiceRecording[]>('voice', 'recordings')).body[0]!.id, heard.body.id);
  const play = await get('voice', `file/audio?id=${heard.body.id}`);
  assert.equal(play.headers['content-type'], 'audio/webm');
  assert.equal(play.headers['cache-control'], 'no-store');
  assert.equal(play.rawPayload.length, 400);
  assert.equal((await get('voice', 'file/audio?id=../../lazywhale')).statusCode, 404);
  const incoming = join(config.dataDir, 'plugins', 'lazywhale.voice', 'incoming');
  assert.deepEqual(readdirSync(incoming), [], 'the file that came is gone');
  assert.equal((await send(100)).status, 400, 'too short to be a recording');
  step('3. a recording');

  // 4.
  writeFileSync(FAIL, '');
  const bad = await send();
  assert.equal(bad.status, 400);
  assert.match(bad.body.error!, /no sound in it/);
  assert.ok(bad.body.id, 'the page can retry it');
  rmSync(FAIL);
  const again = await cmd<VoiceHeard>('voice', 'retry', { id: bad.body.id, task: null });
  assert.equal(again.body.text, 'hello ClickHouse', JSON.stringify(again.body));
  writeFileSync(SLOW, '');
  const ac = new AbortController();
  const gone = x.runCommand('lazywhale.voice', 'retry', { id: heard.body.id, task: null }, ac.signal).then(() => 'answered', () => 'given up');
  const pid = Number(await until('whisper at work', () => existsSync(PID) && readFileSync(PID, 'utf8').trim()));
  ac.abort();
  assert.equal(await gone, 'given up');
  await until('whisper stopped', () => !alive(pid));
  rmSync(SLOW);
  step('4. failed, retried, given up');

  // 5.
  const polish = async () => (await cmd<{ text: string }>('voice', 'polish', { text: 'um hello click house', task: null, target: 'chat' })).body.text;
  assert.equal(await polish(), 'um hello click house', 'off: as heard');
  x.setPluginSettings('lazywhale.voice', { polish: true });
  assert.equal(await polish(), 'Hello, ClickHouse.');
  assert.equal((await cmd('voice', 'polish', { text: ' ', task: null })).status, 400);
  step('5. polishing');

  // 6.
  const no = await cmd('voice', 'save', { which: 'active', drop: 'x' });
  assert.equal(no.status, 400);
  assert.match(no.body.error!, /must be lists/);
  assert.equal((await cmd<{ count: number }>('voice', 'save', { which: 'active', drop: [], add: [{ term: 'Marquita', kind: 'tenant' }], star: [], unstar: [] })).body.count, 1);
  assert.equal((await cmd<DictEntry[]>('voice', 'entries', { which: 'active' })).body[0]!.term, 'Marquita');
  step('6. the dictionary');

  // 7.
  assert.equal((await cmd('voice', 'audio', { id: heard.body.id })).status, 404);
  assert.equal((await get('voice', 'file/status')).statusCode, 404);
  step('7. files and commands');
} finally {
  await x.stopExtensions();
  await app.close();
  if (window && alive(window)) process.kill(window);
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
