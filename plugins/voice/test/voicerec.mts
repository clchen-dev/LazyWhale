/*
 * Saved voice recordings (plugins/voice/src/voiceRecordings.ts, voice.ts) on throwaway folders, with stand-in ffmpeg and
 * whisper scripts; no model, no Claude (the cleanup is off by default):
 * 1. A recording is saved before it is recognized; what was heard and the cleaned-up text are recorded beside it.
 * 2. A recognition that fails keeps the recording with its error; Retry recognizes the same audio again.
 * 3. Only the newest voice.keep recordings stay, audio and record.
 * 4. An unknown or crafted id finds nothing; voice.keep 0 keeps nothing once the text is out.
 * 5. Your correction is compared with the text the edit box showed (not what was heard), and the term learns from it.
 * 6. Whisper's prompt stays within its budget with a long Chinese task title, starred terms first.
 * 7. whisper-cli gets --carry-initial-prompt and --vad only when its --help lists them (an older whisper.cpp stops on them).
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx plugins/voice/test/voicerec.mts
 * (The script writes its own LAZYWHALE_CONFIG and stand-ins.)
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-voicerec-'));
const FAIL = join(tmp, 'fail');
writeFileSync(join(tmp, 'ffmpeg'), `#!/bin/bash
# Copies the input (after -i) to the output (the last argument).
in=; prev=; for a in "$@"; do [ "$prev" = "-i" ] && in="$a"; prev="$a"; done
cp "$in" "\${@: -1}"
`, { mode: 0o755 });
const ARGS = join(tmp, 'args');
writeFileSync(join(tmp, 'whisper'), `#!/bin/bash
[ "$1" = "--help" ] && { echo "usage: whisper-cli [options] file0 file1 ..."; echo "  -sns, --suppress-nst  suppress non-speech tokens"; exit 0; }
[ -e '${FAIL}' ] && { echo "whisper crashed" >&2; exit 1; }
echo "$@" > '${ARGS}'
echo "hello ClickHouse world"
`, { mode: 0o755 });
// A newer whisper.cpp: its help lists both flags.
writeFileSync(join(tmp, 'whisper-new'), `#!/bin/bash
[ "$1" = "--help" ] && { echo "  --carry-initial-prompt  always prepend the initial prompt"; echo "  --vad  enable voice activity detection"; exit 0; }
echo "$@" > '${ARGS}'
echo "hello ClickHouse world"
`, { mode: 0o755 });
writeFileSync(join(tmp, 'model.bin'), 'x');
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ voice: { whisper: join(tmp, 'whisper'), ffmpeg: join(tmp, 'ffmpeg'), model: join(tmp, 'model.bin'), keep: 3 }, signals: { notify: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');

const { config } = await import('../../../app/server/src/config.ts');
const { setSettings } = await import('../../../app/server/src/settings.ts');
setSettings({ voiceEngine: 'whisper' });
const { use } = await import('../src/host.ts');
use((await import('../../../app/server/test/lib/pluginctx.ts')).pluginCtx('voice'));
(await import('../src/small.ts')).places.all = () => []; // what may have been built in this checkout
const voice = await import('../src/voice.ts');
const rec = await import('../src/voiceRecordings.ts');
const dict = await import('../src/voiceDict.ts');
const audio = (n: number) => Buffer.alloc(400, n);
const dir = join(config.dataDir, 'voice', 'recordings');
assert.equal(config.voice.keep, 3);
assert.ok(voice.voiceStatus().ready, voice.voiceStatus().missing.join('; '));

// 1.
const a = await voice.transcribe(audio(1), 'audio/webm;codecs=opus', null);
assert.equal(a.text, 'hello ClickHouse world');
let list = rec.listRecordings();
assert.equal(list.length, 1);
assert.deepEqual({ id: list[0]!.id, raw: list[0]!.raw, error: list[0]!.error, tries: list[0]!.tries, ext: list[0]!.ext, mime: list[0]!.mime }, { id: a.id, raw: 'hello ClickHouse world', error: null, tries: 1, ext: 'webm', mime: 'audio/webm' });
assert.ok(existsSync(join(dir, `${a.id}.webm`)), 'the audio is kept');
assert.ok(!readdirSync(join(config.dataDir, 'voice')).some((n) => n.endsWith('.wav')), 'the converted wav is not');
await voice.polish('hello ClickHouse world', null, 'chat', undefined, a.id);
assert.equal(rec.listRecordings()[0]!.text, 'hello ClickHouse world', 'the cleaned-up text is recorded');

// 5.
dict.saveReviewed('active', [], [{ term: 'Marquita', kind: 'tenant' }]);
assert.deepEqual(voice.noteEdited(a.id, 'hello Marquita world', 'hello makita world'), { learned: [{ term: 'Marquita', heard: 'makita' }] }, 'compared with the shown text');
assert.deepEqual(voice.noteEdited(a.id, 'hello Marquita world', 'hello Marquita world'), { learned: [] }, 'what the cleanup step changed from what was heard is not learned');

// 2.
writeFileSync(FAIL, '');
let thrown: { recordingId?: string } = {};
await assert.rejects(() => voice.transcribe(audio(2), 'audio/webm', null).catch((e) => { thrown = e; throw e; }), /whisper crashed/);
const failed = rec.listRecordings()[0]!;
assert.equal(thrown.recordingId, failed.id, 'the error names the kept recording, so the page retries it instead of uploading again');
assert.equal(failed.raw, null);
assert.match(failed.error ?? '', /whisper crashed/);
assert.ok(rec.recordingFile(failed.id), 'a failed recording is kept for Retry');
rmSync(FAIL);
const again = await voice.retranscribe(failed.id, null);
assert.equal(again.id, failed.id);
const after = rec.listRecordings()[0]!;
assert.deepEqual({ raw: after.raw, error: after.error, tries: after.tries }, { raw: 'hello ClickHouse world', error: null, tries: 2 });

// 3.
for (let i = 3; i <= 5; i++) await voice.transcribe(audio(i), 'audio/mp4', null);
list = rec.listRecordings();
assert.equal(list.length, 3, 'only voice.keep stay');
assert.ok(!list.some((r) => r.id === a.id || r.id === failed.id), 'the oldest went');
assert.equal(readdirSync(dir).length, 6, 'audio and record for each of the 3');
assert.ok(list[0]!.id > list[1]!.id && list[1]!.id > list[2]!.id, 'newest first');
assert.equal(list[0]!.ext, 'm4a');

// 4.
assert.equal(rec.recordingFile('../../etc/passwd'), null);
assert.equal(rec.recordingFile('zzzzzzzz-000000'), null);
await assert.rejects(() => voice.retranscribe(a.id, null), /no longer kept/);
config.voice.keep = 0;
const gone = await voice.transcribe(audio(9), 'audio/webm', null);
assert.equal(gone.text, 'hello ClickHouse world');
assert.equal(rec.recordingFile(gone.id), null, 'keep 0: nothing stays once the text is out');

// 6.
const terms = Array.from({ length: 120 }, (_, i) => ({ term: `Term${i}x`, kind: 'tool' as const, heard: [], zh: null, zhHeard: [], count: 120 - i, sources: ['jira' as const], ...(i < 3 ? { pinned: true } : {}) }));
const title = '升级生产环境的数据库集群并检查每个租户的配置是否正确迁移完成以及回滚方案是否可行需要和团队确认上线时间'.repeat(2);
config.voice.lang = 'zh';
const prompt = voice.whisperPromptFor(title, title, ['LazyWhale', 'Claude'], terms);
assert.ok(dict.tokensOf(prompt) <= 200, `the whole prompt fits: ${dict.tokensOf(prompt)} tokens`);
assert.ok(prompt.startsWith('术语：Term0x, Term1x, Term2x'), 'starred terms first');
assert.ok(prompt.endsWith('用简体中文。'), 'the steering sentence last');
assert.ok(voice.whisperPromptFor(null, '', ['LazyWhale'], terms).split(', ').length > prompt.split(', ').length, 'without a title the list gets more room');

config.voice.lang = 'en';
const inEnglish = voice.whisperPromptFor('Fix the login page', '', ['LazyWhale', 'Claude'], terms);
assert.ok(inEnglish.startsWith('Terms: Term0x') && inEnglish.endsWith('Working on: Fix the login page.') && !/[\u4e00-\u9fff]/.test(inEnglish), 'English speech is not announced as Chinese');
assert.ok(dict.tokensOf(inEnglish) <= 200);
config.voice.lang = 'auto';
writeFileSync(join(config.dataDir, 'voice', '0123456789ab.wav'), 'x');
writeFileSync(join(config.dataDir, 'voice', 'mine.wav'), 'x');
voice.dropLeftovers();
assert.deepEqual(readdirSync(join(config.dataDir, 'voice')).filter((n) => n.endsWith('.wav')), ['mine.wav'], 'a plain copy left by a stop is gone');

// 7.
config.voice.keep = 3;
await voice.transcribe(audio(10), 'audio/webm', null);
assert.ok(!readFileSync(ARGS, 'utf8').includes('--carry-initial-prompt'), 'an older whisper.cpp does not get the new flag');
assert.deepEqual(await voice.whisperFlags(), { carry: false, vad: false });
config.voice.whisper = join(tmp, 'whisper-new');
config.voice.vadModel = join(tmp, 'model.bin');
await voice.transcribe(audio(11), 'audio/webm', null);
const args = readFileSync(ARGS, 'utf8');
assert.ok(args.includes('--carry-initial-prompt') && args.includes('--vad'), 'a newer one does');

console.log('voicerec: all passed');
process.exit(0);
