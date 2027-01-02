/*
 * The install script of X-ASR (scripts/voice-xasr.sh), run for real against a small server on this Mac, with small stand-in
 * archives (a Mac only: elsewhere this test says so and stops):
 * 1. A download that breaks off is taken up again where it was; only what is needed stays, in its place.
 * 2. Everything there: nothing is fetched again.
 * 3. A file with the wrong checksum is removed and the run fails, with the reason as its last line.
 *
 *   npx tsx plugins/voice/test/voicexasr.mts
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') { console.log('voicexasr: not a Mac, nothing to install'); process.exit(0); }
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-voicexasr-'));
const source = readFileSync(fileURLToPath(new URL('../../../scripts/voice-xasr.sh', import.meta.url)), 'utf8');
const MODEL = /^MODEL=(\S+)$/m.exec(source)![1]!, PROGRAM = /^PROGRAM=(\S+)$/m.exec(source)![1]!.replace('$CHIP', process.arch === 'arm64' ? 'arm64' : 'x64');
/** An archive as they publish it: a folder of its name with these files. */
function archive(name: string, files: string[]): Buffer {
  for (const f of files) { mkdirSync(join(tmp, 'make', name, f, '..'), { recursive: true }); writeFileSync(join(tmp, 'make', name, f), randomBytes(50_000)); }
  execFileSync('/usr/bin/tar', ['-cjf', join(tmp, `${name}.tar.bz2`), '-C', join(tmp, 'make'), name]);
  return readFileSync(join(tmp, `${name}.tar.bz2`));
}
const files: Record<string, Buffer> = {
  [`/v2.0.4/${PROGRAM}.tar.bz2`]: archive(PROGRAM, ['bin/sherpa-onnx-offline', 'bin/other', 'lib/libonnxruntime.dylib', 'include/a.h']),
  [`/asr-models/${MODEL}.tar.bz2`]: archive(MODEL, ['encoder-epoch-99-avg-1.int8.onnx', 'decoder-epoch-99-avg-1.onnx', 'joiner-epoch-99-avg-1.int8.onnx', 'tokens.txt', 'bpe.model']),
};
let asked: { url: string; from: number }[] = [], breaks = true, bad = false;
const server = createServer((req, res) => {
  const all = files[req.url!]!, from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0), part = (bad ? Buffer.alloc(all.length) : all).subarray(from);
  asked.push({ url: req.url!, from });
  res.writeHead(from ? 206 : 200, { 'content-length': part.length, ...(from ? { 'content-range': `bytes ${from}-${all.length - 1}/${all.length}` } : {}) });
  if (!breaks) return void res.end(part);
  breaks = false;
  res.write(part.subarray(0, 20_000), () => setTimeout(() => res.destroy(), 200));
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
let text = source;
const set = (from: RegExp, to: string) => { assert.equal(text.match(new RegExp(from, 'g'))?.length, 1, String(from)); text = text.replace(from, to); };
const sha = (url: string) => createHash('sha256').update(files[url]!).digest('hex');
set(/BASE_URL=https\S+/, `BASE_URL=http://127.0.0.1:${(server.address() as AddressInfo).port}`);
set(/MODEL_SUM=[0-9a-f]{64}/, `MODEL_SUM=${sha(`/asr-models/${MODEL}.tar.bz2`)}`);
assert.equal(text.match(/PROGRAM_SUM=[0-9a-f]{64}/g)?.length, 2, 'one for each chip');
text = text.replace(/PROGRAM_SUM=[0-9a-f]{64}/g, `PROGRAM_SUM=${sha(`/v2.0.4/${PROGRAM}.tar.bz2`)}`);
writeFileSync(join(tmp, 'install.sh'), text);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/proxy$/i.test(k) && k !== 'LAZYWHALE_XASR_LOCKED'));
const run = (data: string) => new Promise<{ code: number | null; last: string }>((ok) => {
  const c = spawn('/bin/bash', [join(tmp, 'install.sh')], { env: { ...env, LAZYWHALE_DATA: data } });
  let err = '';
  c.stderr.on('data', (d) => { err += d; });
  c.on('close', (code) => ok({ code, last: err.trim().split('\n').pop()! }));
});

// 1.
const data = join(tmp, 'data'), dir = join(data, 'models/x-asr-zh-en');
let r = await run(data);
assert.equal(r.code, 0, r.last);
assert.deepEqual(asked.map((a) => a.from), [0, 20_000, 0]);
assert.deepEqual((readdirSync(dir, { recursive: true }) as string[]).sort(), ['bin', 'bin/sherpa-onnx-offline', 'decoder.onnx', 'encoder.onnx', 'joiner.onnx', 'lib', 'lib/libonnxruntime.dylib', 'tokens.txt']);
assert.deepEqual(readFileSync(join(dir, 'encoder.onnx')), readFileSync(join(tmp, 'make', MODEL, 'encoder-epoch-99-avg-1.int8.onnx')));
assert.ok(!existsSync(`${dir}.part`), 'nothing else stays');

// 2.
asked = [];
assert.equal((await run(data)).code, 0);
assert.equal(asked.length, 0);

// 3.
bad = true;
const other = join(tmp, 'other');
r = await run(other);
assert.deepEqual([r.code, /did not have the expected checksum/.test(r.last)], [1, true], r.last);
assert.deepEqual(readdirSync(join(other, 'models/x-asr-zh-en.part')), []);

server.close(); server.closeAllConnections();
rmSync(tmp, { recursive: true, force: true });
console.log('voicexasr: all passed');
