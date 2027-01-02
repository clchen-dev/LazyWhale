/*
 * The example connector (docs/examples/connector) and the checker for connectors (scripts/check-connector.mts), against a
 * web server of this test's own.
 * 1. The example passes: baseline, the same ids, then only what is new.
 * 2. The checker finds what is wrong: a broken manifest, ids that change, a place that never moves, "wait" and "sign in".
 *
 *   npm test -- checkconnector
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../../../..'), EXAMPLE = join(ROOT, 'docs/examples/connector');
// Inside the repo, so that a copy of the example finds the SDK.
const tmp = mkdtempSync(join(ROOT, 'app/server/test/.check-'));
let asked = 0, status = 200;
const posts = [{ id: 'a', title: 'First' }, { id: 'b', title: 'Second' }];
const server = createServer((_q, r) => {
  // A new post from the fourth request on: after the test and the two looks from the start.
  const items = ++asked > 3 ? [{ id: 'c', title: 'Third' }, ...posts] : posts;
  r.writeHead(status, { 'content-type': 'application/json', 'retry-after': '120' }).end(JSON.stringify({ title: 'My feed', items }));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const address = `address=http://127.0.0.1:${(server.address() as AddressInfo).port}/feed.json`;
const check = (dir: string, ...more: string[]) => new Promise<{ code: number; out: string }>((r) => execFile(process.execPath, ['--import', 'tsx', '../scripts/check-connector.mts', dir, ...more], { cwd: join(ROOT, 'app'), timeout: 60_000 }, (e, out, err) => r({ code: e ? Number(e.code ?? 1) : 0, out: out + err })));
/** A copy of the example with one thing changed. */
function changed(name: string, file: string, from: string, to: string): string {
  const d = join(tmp, name), at = join(d, file);
  cpSync(EXAMPLE, d, { recursive: true });
  const s = readFileSync(at, 'utf8');
  assert.ok(s.includes(from), from);
  writeFileSync(at, s.replace(from, to));
  return d;
}
try {
  // 1.
  let r = await check(EXAMPLE, address);
  assert.equal(r.code, 0, r.out);
  for (const t of [/ok +manifest: example\.feed/, /signed in as My feed/, /first look, 0 messages, a baseline/, /next look, 1 messages/, /mention +Third/, /All well/]) assert.match(r.out, t);
  console.log('ok  1. the example');

  // 2.
  const all = await Promise.all([
    check(changed('manifest', 'package.json', '"category": "other"', '"category": "news"'), '--manifest'),
    check(EXAMPLE),
    check(changed('place', 'src/index.ts', 'baseline: !last', 'baseline: true'), address),
  ]);
  for (const [i, t] of [/manifest: connector feed: unknown category "news"/, /Put the feed's address/, /baseline again/].entries()) assert.match(all[i]!.out, t, all[i]!.out);
  assert.deepEqual(all.map((x) => x.code), [1, 1, 1]);
  const loud = changed('loud', 'src/index.ts', 'messages: last ? messages : [], baseline: !last', 'messages, baseline: false');
  writeFileSync(join(loud, 'src/index.ts'), readFileSync(join(loud, 'src/index.ts'), 'utf8').replace('id: `feed:${x.id}`, kind', 'id: `feed:${Math.random()}`, kind'));
  r = await check(loud, address);
  assert.match(r.out, /not a baseline/); assert.match(r.out, /gives other ids/);
  status = 429; assert.match((await check(EXAMPLE, address)).out, /LazyWhale would wait 120 s/);
  status = 401; assert.match((await check(EXAMPLE, address)).out, /stop and ask the user to sign in/);
  console.log('ok  2. what is wrong is found');
} finally { server.close(); rmSync(tmp, { recursive: true, force: true }); }
