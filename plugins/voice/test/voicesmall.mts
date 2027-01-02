/*
 * The recognizer that comes with LazyWhale (plugins/voice/src/small.ts), X-ASR (xasr.ts), and which one does a recording (voice.ts),
 * with stand-in programs; no model, no download. A Mac only: elsewhere neither runs, and this test ends after 1.
 * 1. wav.ts: what it writes it reads back; another rate or format is refused; a long recording is cut in its pauses, whole and in order.
 * 2. Nothing picked: the built-in one is used at once, without ffmpeg, whisper or a download. It gets the words to expect, and
 *    silence before and after; its words are joined as it says; what it was given is deleted.
 * 3. X-ASR picked: it is downloaded, and the built-in one does the recordings until then and says why. Once there, a long
 *    recording goes to it in pieces. A failure goes to the built-in one. Another one picked stops a download.
 * 4. Nothing picked, with X-ASR here: that one is used.
 * 5. A recording that is no WAV, without ffmpeg: the reason names ffmpeg.
 * 6. With the built-in one made (scripts/voice-small.sh), macOS' own voice is understood.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx plugins/voice/test/voicesmall.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-voicesmall-'));
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ voice: { whisper: join(tmp, 'no-whisper'), ffmpeg: join(tmp, 'no-ffmpeg'), vocabulary: ['ClickHouse'], qwenModel: join(tmp, 'no-model') }, status: { areas: [{ id: 'prod', label: 'Production', projects: ['INC'] }] }, signals: { notify: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
const { pieces, RATE, readWav, writeWav } = await import('../src/wav.ts');

// 1. A tone of `s` seconds with a pause of 0.4 s in the middle of every ten.
const tone = (s: number) => Int16Array.from({ length: s * RATE }, (_, i) => { const t = (i / RATE) % 10; return t > 7.8 && t < 8.2 ? 0 : Math.round(9000 * Math.sin(i / 9)) || 1; });
const short = tone(1);
assert.deepEqual(readWav(writeWav(short)), short);
assert.equal(readWav(writeWav(short, 100, 200))!.length, RATE + 300);
assert.deepEqual(readWav(writeWav(short).subarray(0, 1044)), short.subarray(0, 500), 'cut off: what is there');
const other = writeWav(short); other.writeUInt32LE(44_100, 24);
assert.equal(readWav(other), null);
assert.equal(readWav(Buffer.alloc(400, 1)), null);
const long = tone(35), cut = pieces(long, 5, 14);
assert.deepEqual(cut.map((p) => Math.round(p.length / RATE)), [8, 10, 10, 7]);
assert.deepEqual(Int16Array.from(cut.flatMap((p) => [...p])), long);
assert.equal(pieces(short, 5, 14).length, 1);
if (process.platform !== 'darwin') { console.log('voicesmall: not a Mac, only the recordings were checked'); process.exit(0); }

const { config } = await import('../../../app/server/src/config.ts');
const { setSettings } = await import('../../../app/server/src/settings.ts');
const { use } = await import('../src/host.ts');
use((await import('../../../app/server/test/lib/pluginctx.ts')).pluginCtx('voice'));
const voice = await import('../src/voice.ts');
const small = await import('../src/small.ts');
const xasr = await import('../src/xasr.ts');
const rec = await import('../src/voiceRecordings.ts');
const script = (file: string, body: string) => writeFileSync(file, `#!/bin/bash\n${body}`, { mode: 0o755 });
const args = (name: string) => readFileSync(join(tmp, name), 'utf8').trim().split('\n');
const until = async (ok: () => boolean) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((f) => setTimeout(f, 20)); return ok(); };
const say = (pcm = short) => voice.transcribe(writeWav(pcm), 'audio/wav', null);
const model = (id: string) => voice.voiceStatus().models.find((m) => m.id === id);

// 2.
const places = small.places.all, built = join(tmp, 'built');
small.places.all = () => [built];
assert.equal(model('tiny'), undefined, 'not made: nothing to pick');
mkdirSync(built);
for (const f of ['zh.tzf', 'vad.onnx']) writeFileSync(join(built, f), 'x');
script(join(built, 'hear'), `printf '%s\\n' "$@" > '${tmp}/small'; cp "$5" '${tmp}/small.wav'
echo '[{"text":"看一下"},{"text":"INC","join":false},{"text":"幺四六零三二","join":true}]'
echo '[{"text":"ClickHouse"},{"text":"。","join":true}]'
`);
let st = voice.voiceStatus();
assert.deepEqual([st.ready, st.engine, st.missing, st.downloads], [true, 'tiny', [], false]);
voice.warmUp();
assert.ok(st.models.every((m) => m.install.state === 'idle'), 'nothing is downloaded by itself');
let r = await say();
assert.deepEqual([r.text, r.engine, r.fallback], ['看一下 INC-146032 ClickHouse。', 'tiny', null]);
assert.match(args('small')[3]!, /ClickHouse/);
assert.equal(readWav(readFileSync(join(tmp, 'small.wav')))!.length, RATE * 1.8);
assert.deepEqual(readdirSync(join(config.dataDir, 'voice')).filter((n) => n.endsWith('.wav')), []);
assert.ok(rec.recordingFile(r.id), 'the recording itself stays');

// 3.
const dir = join(config.dataDir, 'models', 'x-asr-zh-en'), started = join(tmp, 'started');
xasr.script.path = () => join(tmp, 'install');
script(join(tmp, 'install'), `echo $$ >> '${started}'\nwhile [ ! -f '${tmp}/go' ]; do sleep 0.05; done\nmkdir -p '${dir}/bin' '${dir}/lib'; cp '${tmp}/sherpa' '${dir}/bin/sherpa-onnx-offline'; cd '${dir}'; touch lib/libonnxruntime.dylib encoder.onnx decoder.onnx joiner.onnx tokens.txt\n`);
script(join(tmp, 'sherpa'), `[ ! -f '${tmp}/broken' ] || { echo 'bad model' >&2; exit 1; }\necho "about the model" >&2\nn=0; for a in "$@"; do case "$a" in *.wav) n=$((n + 1)); echo "{\\"lang\\": \\"\\", \\"text\\": \\" part $n\\"}";; esac; done; echo $n > '${tmp}/parts'\n`);
setSettings({ voiceEngine: 'xasr' }); voice.picked('xasr');
assert.equal(model('xasr')!.install.state, 'running');
st = voice.voiceStatus();
assert.deepEqual([st.ready, st.engine], [true, 'xasr']);
r = await say();
assert.equal(r.engine, 'tiny');
assert.match(r.fallback!, /X-ASR is still downloading/);
assert.ok(await until(() => existsSync(started)));
const pid = Number(readFileSync(started, 'utf8'));
setSettings({ voiceEngine: 'tiny' }); voice.picked('tiny');
assert.equal(model('xasr')!.install.state, 'idle');
assert.ok(await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }), 'another one picked: the download stops');
setSettings({ voiceEngine: 'xasr' }); voice.picked('xasr');
writeFileSync(join(tmp, 'go'), '');
assert.ok(await until(() => model('xasr')!.ready && model('xasr')!.install.state === 'idle'));
r = await say(long);
assert.deepEqual([r.text, r.engine, r.fallback], ['part 1 part 2 part 3 part 4', 'xasr', null]);
writeFileSync(join(tmp, 'broken'), '');
r = await say();
assert.deepEqual([r.engine, r.fallback], ['tiny', 'bad model']);
rmSync(join(tmp, 'broken'));

// 4.
setSettings({ voiceEngine: 'auto' }); voice.picked('auto');
assert.equal(voice.voiceStatus().engine, 'xasr');

// 5.
await assert.rejects(voice.transcribe(Buffer.alloc(400, 1), 'audio/webm', null), /brew install ffmpeg/);

// 6.
small.places.all = places;
if (small.smallReady()) {
  execFileSync('/usr/bin/say', ['-v', 'Samantha', '-o', join(tmp, 'said.wav'), '--data-format=LEI16@16000', 'Please open the next page.']);
  setSettings({ voiceEngine: 'tiny' });
  const pcm = readFileSync(join(tmp, 'said.wav'));
  r = await voice.transcribe(pcm, 'audio/wav', null);
  assert.equal(r.engine, 'tiny', r.fallback ?? '');
  assert.match(r.text, /open the next page/i);
}

rmSync(tmp, { recursive: true, force: true });
console.log('voicesmall: all passed');
