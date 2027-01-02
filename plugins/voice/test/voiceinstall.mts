/*
 * The install script of the default speech recognizer (scripts/voice-qwen.sh), run for real against a small server on this
 * Mac, with a stand-in uv and a 3 MB model (Apple silicon only: elsewhere this test says so and stops):
 * 1. A download that is killed goes on from where it was; what is left is only the model, and running it again fetches nothing.
 * 2. A second run while one is running waits for it, and takes over when that one ends early.
 * 3. A connection that breaks off is taken up again within the run.
 * 4. A model with the wrong checksum is removed and the run fails; the next run can succeed.
 * 5. Other packages: the environment is made again. An install of them that fails leaves no environment.
 * 6. Offline it fails, with curl's reason as the last line.
 *
 *   npx tsx plugins/voice/test/voiceinstall.mts
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin' || process.arch !== 'arm64') { console.log('voiceinstall: not Apple silicon, nothing to install'); process.exit(0); }
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-voiceinstall-'));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const model = randomBytes(3_000_000);
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** What was asked for: the file, and from which byte on. `serve` says how the model is answered. */
let asked: { file: string; from: number }[] = [];
let serve: 'ok' | 'slow' | 'cut' | 'bad' = 'ok', changed = '';
const server = createServer((req, res) => {
  const file = req.url!.split('/').pop()!, from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
  asked.push({ file, from });
  if (file !== 'model.safetensors') return void res.end(changed === file ? '{"a":1}' : '{}');
  const part = (serve === 'bad' ? Buffer.alloc(model.length) : model).subarray(from);
  res.writeHead(from ? 206 : 200, { 'content-length': part.length, ...(from ? { 'content-range': `bytes ${from}-${model.length - 1}/${model.length}` } : {}) });
  if (serve === 'ok' || serve === 'bad') return void res.end(part);
  // A million bytes, then nothing more, or the connection breaks.
  const cut = serve === 'cut';
  if (cut) serve = 'ok';
  res.write(part.subarray(0, 1_000_000), () => { if (cut) setTimeout(() => res.destroy(), 200); });
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// The script itself, with only the address, the checksum and the size of the model changed.
const list = join(tmp, 'plugins/voice/src/qwen-requirements.txt');
for (const d of ['scripts', 'bin', 'plugins/voice/src']) mkdirSync(join(tmp, d), { recursive: true });
cpSync(join(repo, 'plugins/voice/src/qwen-requirements.txt'), list);
let text = readFileSync(join(repo, 'scripts/voice-qwen.sh'), 'utf8');
for (const [name, value] of [['MODEL_URL', url], ['SHA256', sha(model)], ['SIZE', String(model.length)]] as const) {
  const line = new RegExp(`^${name}=.*$`, 'gm');
  assert.equal(text.match(line)?.length, 1, name);
  text = text.replace(line, `${name}=${value}`);
}
const sums = /^SMALL_SUMS="([^"]+)"$/m.exec(text)![1]!.split('\n');
assert.ok(sums.length === 8 && sums.every((l) => /^[0-9a-f]{64}  \S+$/.test(l)), 'every small file has its checksum');
text = text.replace(sums.join('\n'), sums.map((l) => `${sha('{}')}  ${l.split('  ')[1]}`).join('\n'));
writeFileSync(join(tmp, 'scripts/voice-qwen.sh'), text, { mode: 0o755 });
writeFileSync(join(tmp, 'bin/uv'), `#!/bin/bash
echo "$1" >> '${tmp}/uv-runs'
if [ "$1" = venv ]; then d="\${@: -1}"; mkdir -p "$d/bin"; printf '#!/bin/bash\\n' > "$d/bin/python3"; chmod +x "$d/bin/python3"; exit 0; fi
[ ! -f '${tmp}/uv-fails' ] || { echo 'no such package' >&2; exit 1; }
`, { mode: 0o755 });

const data = join(tmp, 'data'), dir = join(data, 'models/Qwen3-ASR-1.7B-8bit'), part = `${dir}.part/model.safetensors`;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/proxy$/i.test(k) && k !== 'LAZYWHALE_QWEN_LOCKED'));
function run() {
  const c = spawn('/bin/bash', [join(tmp, 'scripts/voice-qwen.sh')], { detached: true, env: { ...env, LAZYWHALE_DATA: data, PATH: `${join(tmp, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin` } });
  let out = '', err = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  const end = new Promise<{ code: number | null; last: string }>((ok) => c.on('close', (code) => ok({ code, last: err.trim().split('\n').pop()! })));
  return { pid: c.pid!, out: () => out, end };
}
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 500 && !ok(); i++) await new Promise((f) => setTimeout(f, 20)); assert.ok(ok(), what); };
const size = (f: string) => { try { return statSync(f).size; } catch { return 0; } };
/** From which byte on the model was asked for, each time. */
const models = () => asked.filter((a) => a.file === 'model.safetensors').map((a) => a.from);
const installed = () => assert.ok(readFileSync(join(dir, 'model.safetensors')).equals(model));
const uvRuns = () => readFileSync(join(tmp, 'uv-runs'), 'utf8').trim().split('\n');
const packages = () => readFileSync(join(data, 'voice-qwen/lazywhale-packages'), 'utf8').trim();

// 1.
serve = 'slow';
const first = run();
await until(() => size(part) > 900_000, 'a third is there');
process.kill(-first.pid, 'SIGKILL');
await first.end;
const left = size(part); // less than what was sent: curl had not written its last block
assert.ok(!existsSync(dir), 'a partial download does not look installed');
serve = 'ok';
assert.equal((await run().end).code, 0);
assert.deepEqual(models(), [0, left]);
installed();
assert.ok(!existsSync(`${dir}.part`));
assert.deepEqual(readdirSync(dir).filter((f) => !/\.(json|txt)$/.test(f)), ['model.safetensors']);
assert.equal(packages(), sha(readFileSync(list)));
assert.deepEqual(uvRuns(), ['venv', 'pip']);
asked = [];
assert.equal((await run().end).code, 0);
assert.deepEqual([asked.length, uvRuns().length], [0, 2], 'nothing is fetched or made again');
renameSync(join(data, 'voice-qwen/lazywhale-packages'), join(data, 'voice-qwen/moss-packages'));
assert.equal((await run().end).code, 0);
assert.deepEqual([asked.length, uvRuns().length], [0, 2], 'nor with the older name of the file that says what is in it');
renameSync(join(data, 'voice-qwen/moss-packages'), join(data, 'voice-qwen/lazywhale-packages'));

// 2.
rmSync(dir, { recursive: true });
serve = 'slow';
const one = run();
await until(() => size(part) > 900_000, 'the first one is downloading');
const two = run();
await until(() => two.out().includes('waiting for it'), 'the second one waits');
assert.deepEqual(models(), [0]);
serve = 'ok';
process.kill(-one.pid, 'SIGTERM');
assert.notEqual((await one.end).code, 0);
assert.equal((await two.end).code, 0, 'it takes over');
assert.equal(models().length, 2);
assert.ok(models()[1]! > 900_000, 'from where the first one was');
installed();

// 3.
rmSync(dir, { recursive: true });
asked = [];
serve = 'cut';
assert.equal((await run().end).code, 0);
assert.deepEqual(models(), [0, 1_000_000]);
installed();

// 4.
rmSync(dir, { recursive: true });
serve = 'bad';
const bad = await run().end;
assert.notEqual(bad.code, 0);
assert.match(bad.last, /checksum/);
assert.ok(!existsSync(dir) && !existsSync(`${dir}.part`));
serve = 'ok';
assert.equal((await run().end).code, 0);
installed();

// The model itself is right, one of its settings is not.
rmSync(dir, { recursive: true });
changed = 'tokenizer_config.json';
const other = await run().end;
assert.notEqual(other.code, 0); assert.match(other.last, /checksum/); assert.ok(!existsSync(dir) && !existsSync(`${dir}.part`));
changed = '';
assert.equal((await run().end).code, 0);
installed();

// 5.
writeFileSync(list, 'other==1\n');
writeFileSync(join(tmp, 'uv-fails'), '');
assert.equal((await run().end).last, 'no such package');
assert.ok(!existsSync(join(data, 'voice-qwen')), 'no half-made environment');
rmSync(join(tmp, 'uv-fails'));
assert.equal((await run().end).code, 0);
assert.equal(packages(), sha('other==1\n'));

// 6.
rmSync(dir, { recursive: true });
server.closeAllConnections();
await new Promise((ok) => server.close(ok));
const offline = await run().end;
assert.notEqual(offline.code, 0);
assert.match(offline.last, /^curl: \(7\)/);

rmSync(tmp, { recursive: true, force: true });
console.log('voiceinstall: all passed');
process.exit(0);
