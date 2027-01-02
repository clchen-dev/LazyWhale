/*
 * The local time when macOS knows a change of clocks that Node does not (core/zone.ts):
 * 1. A data package of ICU is taken apart into its files; something else is refused.
 * 2. With the time zone this Mac is in, and some others: a program started through useSystemZones says the same local
 *    time as macOS now and through the coming year, keeps its process id and its arguments, starts again at most once,
 *    and not at all when the two agree or outside production. On a Mac whose Node is up to date no zone differs: then
 *    only the agreement is checked.
 *
 *   npx tsx app/server/test/system/zone.mts
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { unpack } from '../../src/core/zone.ts';

const step = (s: string) => console.log(`ok  ${s}`);
const dir = mkdtempSync(join(tmpdir(), 'lw-zone-'));

{
  const files: [string, string][] = [['icutz44l/a.res', 'first file'], ['icutz44l/b.res', 'second']];
  const head = Buffer.alloc(32); head.writeUInt16LE(32, 0); head.writeUInt16LE(0x27da, 2);
  const names = Buffer.from(files.map(([n]) => `${n}\0`).join('')), table = Buffer.alloc(4 + files.length * 8);
  table.writeUInt32LE(files.length, 0);
  let name = table.length, at = table.length + names.length;
  files.forEach(([n, body], i) => { table.writeUInt32LE(name, 4 + i * 8); table.writeUInt32LE(at, 8 + i * 8); name += n.length + 1; at += body.length; });
  const got = unpack(Buffer.concat([head, table, names, ...files.map(([, b]) => Buffer.from(b))]));
  assert.deepEqual([...got].map(([n, b]) => [n, b.toString()]), [['a.res', 'first file'], ['b.res', 'second']]);
  assert.throws(() => unpack(Buffer.from('not a package at all, whatever its length is')), /not an ICU data package/);
}
step('1. a data package is taken apart');

if (process.platform === 'darwin') {
  const script = join(dir, 'say.mts');
  writeFileSync(script, `import { useSystemZones } from '${resolve(import.meta.dirname, '../../src/core/zone.ts')}';
console.log('start', process.pid);
useSystemZones(process.argv[2]);
console.log(JSON.stringify({ pid: process.pid, arg: process.argv[3], at: process.argv[4].split(',').map((t) => 0 - new Date(t * 1000).getTimezoneOffset()) }));`);
  const at = Array.from({ length: 24 }, (_, i) => Math.floor(Date.now() / 1000) + i * 15 * 86_400);
  const real = (TZ?: string) => at.map((t) => { const z = execFileSync('/bin/date', ['-r', String(t), '+%z'], { encoding: 'utf8', env: TZ ? { TZ } : {} }); return Number(`${z[0]}1`) * (Number(z.slice(1, 3)) * 60 + Number(z.slice(3, 5))); });
  const run = (TZ: string | undefined, NODE_ENV = 'production') => {
    const to = mkdtempSync(join(dir, 'z-'));
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV, ICU_TIMEZONE_FILES_DIR: undefined, TZ };
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), script, to, 'an argument', String(at)], { encoding: 'utf8', env });
    const lines = r.stdout.trim().split('\n');
    return { starts: lines.filter((l) => l.startsWith('start')), said: JSON.parse(lines.at(-1)!) as { pid: number; arg: string; at: number[] }, unpacked: existsSync(join(to, 'zoneinfo64.res')) };
  };
  let differed = 0;
  for (const TZ of [undefined, 'America/Edmonton', 'America/Vancouver', 'Asia/Shanghai', 'Europe/Berlin', 'Asia/Kolkata']) {
    const r = run(TZ), name = TZ ?? 'this Mac';
    assert.deepEqual(r.said.at, real(TZ), `${name}: the same local time as macOS`);
    assert.equal(r.said.arg, 'an argument');
    assert.equal(r.starts.length, r.unpacked ? 2 : 1, `${name}: started again only when it needs to be, and once`);
    assert.equal(new Set([...r.starts, `start ${r.said.pid}`]).size, 1, `${name}: the same process`);
    if (r.unpacked) { differed++; assert.equal(run(TZ, 'development').starts.length, 1, 'not under npm run dev'); }
  }
  step(`2. the local time is the one macOS has (${differed} time zones needed its newer list)`);
}
rmSync(dir, { recursive: true, force: true });
console.log('all passed');
