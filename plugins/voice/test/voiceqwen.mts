/*
 * Qwen3-ASR, the most accurate of the speech recognizers (plugins/voice/src/qwen.ts, qwenInstall.ts, voice.ts), with stand-in ffmpeg, whisper, Qwen
 * and install programs; no model, no download (Apple silicon only: elsewhere whisper is used and this test says so and stops):
 * 1. Picked but not installed: whisper does it and says why; a Python or model of your own is never installed over.
 * 2. Installed: Qwen's text is used, one worker serves several recordings, and it gets no ticket key and not the title.
 * 3. A failed answer, a worker that dies, no words: whisper does it, and the reason is kept on the recording.
 * 4. Its own word list read back: it listens again without a list; the same words again were really said.
 * 5. Cancelled while it listens: the request ends as cancelled, whisper does not run, the worker is gone. A model that does
 *    not load in time: whisper does it, and the reason is that.
 * 6. Recognizing again with other words drops the old cleaned-up text; whisper picked again ends the worker.
 * 7. Spoken ticket keys become keys; amounts, other numbers and words stay.
 * 8. LazyWhale installs it by itself: at the first recording, once at a time, not again right after a failure unless you ask;
 *    voice input without whisper then only waits for the download. Picking it in Settings starts it, picking whisper stops it.
 *    An environment made from other packages, or half made, counts as missing.
 * 9. The Claude cleanup is off unless it is turned on.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx plugins/voice/test/voiceqwen.mts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-voiceqwen-'));
const script = (name: string, body: string) => writeFileSync(join(tmp, name), body, { mode: 0o755 });
script('ffmpeg', '#!/bin/bash\nin=; prev=; for a in "$@"; do [ "$prev" = "-i" ] && in="$a"; prev="$a"; done\ncp "$in" "${@: -1}"\n');
script('whisper', `#!/bin/bash\n[ "$1" = "--help" ] && { echo usage; exit 0; }\necho run >> '${tmp}/whisper-runs'\necho "whisper words"\n`);
// The Qwen stand-in: keeps what it was asked, and answers as the file `mode` says.
script('python', `#!${process.execPath}
const fs = require('fs');
fs.appendFileSync('${tmp}/starts', 'x');
if (fs.readFileSync('${tmp}/mode', 'utf8') !== 'no-load') console.log(JSON.stringify({ ready: true }));
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const q = JSON.parse(l), mode = fs.readFileSync('${tmp}/mode', 'utf8');
  fs.appendFileSync('${tmp}/asked', l + '\\n');
  const say = (o) => console.log(JSON.stringify({ id: q.id, ...o }));
  if (mode === 'die') { console.error('out of memory'); process.exit(3); }
  if (mode === 'hang') return;
  if (mode === 'error') return say({ error: 'ValueError: bad audio' });
  if (mode === 'empty') return say({ text: ' ' });
  if (mode === 'echo-always' || (mode === 'echo' && q.context)) return say({ text: 'LazyWhale, Claude, Claude Code, PR, Jira.' });
  say({ text: mode === 'key' ? '看一下 inc 幺四六零三二这个 ticket' : 'qwen words' });
}).on('close', () => process.exit(0));
`);
const mode = (m: string) => writeFileSync(join(tmp, 'mode'), m);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (ok: () => boolean) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((f) => setTimeout(f, 20)); return ok(); };
const lines = (f: string) => { try { return readFileSync(join(tmp, f), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
writeFileSync(join(tmp, 'model.bin'), 'x');
const qmodel = join(tmp, 'qwen-model');
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ voice: { vocabulary: ['ClickHouse'], whisper: join(tmp, 'whisper'), ffmpeg: join(tmp, 'ffmpeg'), model: join(tmp, 'model.bin'), qwenPython: join(tmp, 'python'), qwenModel: qmodel }, status: { areas: [{ id: "prod", label: "Production", projects: ["INC"] }] }, signals: { notify: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');

const { getSettings, savePluginSettings, setSettings } = await import('../../../app/server/src/settings.ts');
const { use } = await import('../src/host.ts');
const { pluginCtx } = await import('../../../app/server/test/lib/pluginctx.ts');
use(pluginCtx('voice'));
const voice = await import('../src/voice.ts');
const q = await import('../src/qwen.ts');
const rec = await import('../src/voiceRecordings.ts');
const install = await import('../src/qwenInstall.ts');
const { config } = await import('../../../app/server/src/config.ts');
// The built-in one may have been made in this checkout; here whisper is the other one.
(await import('../src/small.ts')).places.all = () => [];
const qwen = () => voice.voiceStatus().models.find((m) => m.id === 'qwen')!;
if (!install.qwenSupported()) { assert.equal(voice.voiceStatus().engine, 'whisper'); console.log('voiceqwen: not Apple silicon, whisper is used'); process.exit(0); }
const say = (n: number, signal?: AbortSignal) => voice.transcribe(Buffer.alloc(400, n), 'audio/webm', null, signal);

// 1.
assert.equal(getSettings().voiceEngine, 'auto');
setSettings({ voiceEngine: 'whisper' });
mode('ok');
let r = await say(1);
assert.deepEqual([r.text, r.engine, r.fallback], ['whisper words', 'whisper', null]);
voice.warmUp();
assert.equal(q.qwenRunning(), null, 'nothing is loaded while whisper is picked');
setSettings({ voiceEngine: 'siri' as never });
assert.equal(getSettings().voiceEngine, 'whisper', 'an unknown recognizer is refused');
setSettings({ voiceEngine: 'qwen' });
assert.equal(qwen().missing.length, 1);
r = await say(2);
assert.equal(r.engine, 'whisper');
assert.match(r.fallback ?? '', /not installed.*qwen-model/);
install.installer.script = () => join(tmp, 'install');
voice.warmUp();
assert.equal(install.qwenInstaller.now().state, 'idle', 'your own qwenModel is not installed over');
assert.equal(lines('starts').length, 0);

// 2.
mkdirSync(qmodel);
for (const f of ['config.json', 'model.safetensors']) writeFileSync(join(qmodel, f), '{}');
assert.deepEqual(qwen().missing, []);
voice.warmUp();
const pid = q.qwenRunning();
assert.ok(pid, 'the warm-up starts it');
const whisperRuns = lines('whisper-runs').length;
r = await say(3);
assert.deepEqual([r.text, r.engine, r.fallback], ['qwen words', 'qwen', null]);
await say(4);
assert.equal(q.qwenRunning(), pid, 'the same worker');
assert.equal(lines('starts').join(''), 'x');
assert.equal(lines('whisper-runs').length, whisperRuns);
const plain = (JSON.parse(lines('asked')[0]!) as { context: string }).context;
assert.ok(plain.startsWith('Terms: ') && !/[\u4e00-\u9fff]/.test(plain), 'an English page: nothing about Chinese');
setSettings({ lang: 'zh' });
const earlier = lines('asked').length;
await say(4);
setSettings({ lang: 'en' });
const asked = JSON.parse(lines('asked')[earlier]!) as { context: string; language: string | null };
assert.ok(asked.context.startsWith('术语：') && asked.context.includes('ClickHouse') && asked.context.endsWith('英文术语保留英文。'), 'the list first, the sentence last');
assert.equal(asked.language, null);
assert.deepEqual(q.qwenTerms(['LazyWhale', 'INC-146032', 'api-server', 'sup-6903']), ['LazyWhale', 'api-server']);

// 3.
for (const [m, why] of [['error', /bad audio/], ['empty', /no words/], ['die', /out of memory/]] as const) {
  mode(m);
  r = await say(5);
  assert.deepEqual([r.text, r.engine], ['whisper words', 'whisper'], m);
  assert.match(r.fallback ?? '', why);
  assert.match(rec.listRecordings()[0]!.fallback ?? '', why);
}
mode('ok');
assert.equal((await say(6)).engine, 'qwen', 'a new worker after one died');

// 4.
mode('echo');
r = await say(7);
assert.deepEqual([r.text, r.engine], ['qwen words', 'qwen'], 'the second try, without a list, is what was said');
assert.equal((JSON.parse(lines('asked').at(-1)!) as { context: string }).context, '');
mode('echo-always');
assert.equal((await say(7)).text, 'LazyWhale, Claude, Claude Code, PR, Jira.');
assert.ok(q.echoes('术语：a。以下是普通话夹着英文术语的口述', []));
assert.ok(!q.echoes('LazyWhale 用 Claude Code 写 PR，然后发到 Slack', ['LazyWhale', 'Claude', 'Claude Code', 'PR', 'Jira', 'Slack']));

// 5.
mode('hang');
const before = lines('whisper-runs').length;
const ac = new AbortController();
const held = say(8, ac.signal);
const n = lines('asked').length;
assert.ok(await until(() => lines('asked').length > n));
const listening = q.qwenRunning()!;
ac.abort();
await assert.rejects(held, /Cancelled/);
assert.equal(lines('whisper-runs').length, before);
assert.equal(q.qwenRunning(), null);
assert.ok(await until(() => !alive(listening)), 'the process itself is gone, not only forgotten');
mode('no-load');
q.limits.loadMs = 300;
r = await say(8);
assert.deepEqual([r.engine, r.fallback], ['whisper', 'the model did not load within a minute']);
q.limits.loadMs = 60_000;

// 6.
mode('ok');
r = await say(9);
rec.noteRecording(r.id, { text: 'cleaned up' });
await voice.retranscribe(r.id, null);
assert.equal(rec.listRecordings()[0]!.text, 'cleaned up', 'the same words keep their cleaned-up text');
setSettings({ voiceEngine: 'whisper' });
await voice.retranscribe(r.id, null);
const last = rec.listRecordings()[0]!;
assert.deepEqual([last.raw, last.text, last.engine, last.tries], ['whisper words', null, 'whisper', 3]);
assert.equal(q.qwenRunning(), null, 'its memory is given back');

// 7.
setSettings({ voiceEngine: 'qwen' });
mode('key');
assert.equal((await say(10)).text, '看一下 INC-146032这个 ticket');
const keys = (t: string) => q.ticketKeys(t, ['INC', 'PID', 'BUG', 'SUP']);
assert.equal(keys('B U G两万一千五百七十已经 fix 了'), 'BUG-21570已经 fix 了');
assert.equal(keys('SUP 六千九百零三，PID一百零三'), 'SUP-6903，PID-103');
for (const same of ['QA 一百二十个 case 都过了', 'INC 三百五十 条', '这个 INC 万一一直没人看', 'INC 二零二六年', 'PR 二十三', 'API 一百二十个', 'INC 三个', '一共两万一千五百七十', 'SUP 6903']) assert.equal(keys(same), same);
for (const [s, d] of [['三百五', '350'], ['两万一', '21000'], ['一万零五十', '10050'], ['一百二十三', '123'], ['一二零二', '1202']]) assert.equal(q.chineseNumber(s!), d);

// 8. The stand-in install waits for a `go` file, then fails or puts the model there.
q.stopQwen();
// An environment as the script makes it: python in bin/, and the checksum of the package list as its last step.
const env = join(tmp, 'env'), stamp = join(env, 'lazywhale-packages');
const packages = createHash('sha256').update(readFileSync(new URL('../src/qwen-requirements.txt', import.meta.url))).digest('hex');
mkdirSync(join(env, 'bin'), { recursive: true });
script('env/bin/python3', readFileSync(join(tmp, 'python'), 'utf8'));
Object.assign(config.voice, { qwenChosen: false, whisper: join(tmp, 'no-whisper'), qwenPython: join(env, 'bin', 'python3') });
assert.equal(q.qwenMissing().length, 1, 'half made: no checksum yet');
writeFileSync(stamp, 'of other packages');
assert.match(q.qwenMissing()[0]!, /Python environment/);
writeFileSync(stamp, packages);
assert.deepEqual(q.qwenMissing(), []);
rmSync(stamp); writeFileSync(join(env, 'moss-packages'), packages);
assert.deepEqual(q.qwenMissing(), [], 'the older name of that file counts');
rmSync(join(env, 'moss-packages')); writeFileSync(stamp, packages);
rmSync(qmodel, { recursive: true });
script('install', `echo x >> '${tmp}/installs'; echo $$ >> '${tmp}/install-pid'\nwhile [ ! -f '${tmp}/go' ]; do sleep 0.05; done\nr=$(cat '${tmp}/go'); rm '${tmp}/go'\n[ "$r" = bad ] && { echo 'no network' >&2; exit 1; }\nmkdir -p '${qmodel}'; echo '{}' > '${qmodel}/config.json'; echo x > '${qmodel}/model.safetensors'\n`);
const go = async (how: string) => { writeFileSync(join(tmp, 'go'), how); await until(() => install.qwenInstaller.now().state !== 'running'); };
let st = voice.voiceStatus();
assert.deepEqual([st.ready, st.downloads, st.missing.length], [false, true, 1], 'the mic can be pressed: that starts the download');
voice.warmUp(); voice.warmUp();
assert.equal(install.qwenInstaller.now().state, 'running');
assert.match(voice.voiceStatus().missing[0]!, /still downloading \(0%\)/);
await go('bad');
assert.deepEqual([install.qwenInstaller.now().state, install.qwenInstaller.now().error], ['failed', 'no network']);
assert.match(voice.voiceStatus().missing[0]!, /no network/);
voice.warmUp();
assert.equal(install.qwenInstaller.now().state, 'failed', 'not tried again by itself right after a failure');
assert.equal(lines('installs').length, 1);
config.voice.whisper = join(tmp, 'whisper');
assert.ok(voice.voiceStatus().ready, 'whisper does the recordings until then');
assert.match((await say(11)).fallback ?? '', /no network/);
install.qwenInstaller.start(true);
await go('good');
assert.deepEqual([install.qwenInstaller.now().state, lines('installs').length], ['idle', 2]);
config.voice.whisper = join(tmp, 'no-whisper');
st = voice.voiceStatus();
assert.deepEqual([st.ready, st.downloads, st.missing], [true, false, []], 'whisper is not needed once it is there');
mode('ok');
assert.equal((await say(12)).engine, 'qwen');
mode('error');
await assert.rejects(say(13), /bad audio.*no other recognizer/);
mode('empty');
r = await say(13);
assert.deepEqual([r.text, r.engine], ['', 'qwen'], 'no words and no whisper: an empty text, not a broken setup');
// Settings, through the plugin's own listener.
let changed!: () => void;
const plugin = (await import('../src/index.ts')).default;
await plugin.activate({ ...pluginCtx('voice'), commands: { handle() {} }, on: (_: string, f: typeof changed) => { changed = f; } } as never);
const pick = (to: 'qwen' | 'whisper') => { setSettings({ voiceEngine: to }); changed(); };
const loaded = q.qwenRunning()!;
assert.ok(loaded);
savePluginSettings('lazywhale.voice', { polish: false }); changed();
assert.equal(q.qwenRunning(), loaded, 'another setting changed');
pick('whisper');
assert.ok(await until(() => !alive(loaded)), 'whisper picked: its memory is given back at once');
rmSync(qmodel, { recursive: true });
pick('qwen');
assert.equal(install.qwenInstaller.now().state, 'running', 'picked: downloaded now');
assert.ok(await until(() => lines('install-pid').length === 3));
const installing = Number(lines('install-pid').at(-1));
pick('whisper');
assert.equal(install.qwenInstaller.now().state, 'idle');
assert.ok(await until(() => !alive(installing)), 'whisper picked: the download stops');
config.voice.enabled = false;
install.qwenInstaller.start(true);
assert.equal(install.qwenInstaller.now().state, 'idle', 'nothing is downloaded while voice input is off');
config.voice.enabled = true;
mkdirSync(qmodel);
for (const f of ['config.json', 'model.safetensors']) writeFileSync(join(qmodel, f), '{}');

// 9.
setSettings({ voiceEngine: 'qwen' });
assert.equal(voice.voiceStatus().polish, false);
mode('ok');
assert.equal((await say(14)).polish, false);
assert.equal((await voice.polish('as heard', null, 'chat')).text, 'as heard', 'no Claude call');
savePluginSettings('lazywhale.voice', { polish: true });
assert.equal((await say(15)).polish, true);
await assert.rejects(voice.polish('as heard', null, 'chat'), /Could not polish/, 'now it asks Claude (a stand-in that fails here)');

q.stopQwen();
rmSync(tmp, { recursive: true, force: true });
assert.ok(!existsSync(tmp));
console.log('voiceqwen: all passed');
process.exit(0);
