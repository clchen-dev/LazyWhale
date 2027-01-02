/*
 * What the open pages hear when the server stops (core/leaving.ts), and how a page sees that it is an older one
 * (app/web/src/lib/newer.ts); no server, no browser:
 * 1. A stop is a restart; with a fresh mark of scripts/stable.sh it is an update; an old mark says nothing.
 * 2. It is said once: the stop that follows an update does not turn it into a restart.
 * 3. A page is older when the server's HTML names a file it does not have; files it loaded later do not matter.
 * 4. A stop ends in time though a request is still waiting for its answer, and though a step fails.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/system/leaving.mts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { subscribe } = await import('../../src/bus.ts');
const { sayLeaving, stopWithin, whyLeaving } = await import('../../src/core/leaving.ts');
const { isNewer } = await import('../../../web/src/lib/newer.ts');
const step = (s: string) => console.log(`ok  ${s}`);

// 1.
const root = mkdtempSync(join(tmpdir(), 'lazywhale-leaving-')), mark = join(root, 'UPDATING');
assert.equal(whyLeaving(root), 'restart');
writeFileSync(mark, '');
assert.equal(whyLeaving(root), 'update');
const old = new Date(Date.now() - 10 * 60_000); utimesSync(mark, old, old);
assert.equal(whyLeaving(root), 'restart', 'left over from an update that did not happen');
assert.match(readFileSync(new URL('../../../../scripts/stable.sh', import.meta.url), 'utf8'), /\$APP\/UPDATING"[\s\S]*?\n\s+stop\n/, 'the mark is there before the stop');
step('an update is told from a restart');

// 2.
const heard: unknown[] = [];
subscribe((e) => heard.push(e));
sayLeaving('update'); sayLeaving();
assert.deepEqual(heard, [{ type: 'leaving', why: 'update' }]);
step('said once');

// 4.
const { createServer } = await import('node:http');
const srv = createServer(() => { /* never answers, as a session's long wait */ });
await new Promise<void>((ok) => { srv.listen(0, '127.0.0.1', ok); });
const waits = fetch(`http://127.0.0.1:${(srv.address() as { port: number }).port}/`).catch(() => null);
await new Promise((ok) => { srv.once('request', ok); });
let ended = 0;
const t0 = Date.now();
await stopWithin(300, [() => { throw new Error('a step that fails'); }, () => new Promise((ok) => { srv.close(ok); })], () => { ended++; });
assert.equal(ended, 1);
assert.ok(Date.now() - t0 >= 250 && Date.now() - t0 < 3000, 'it waited for the limit, not for the request');
srv.closeAllConnections(); await waits;
const quick = Date.now();
await stopWithin(5000, [() => undefined], () => { ended++; });
assert.ok(ended === 2 && Date.now() - quick < 1000, 'nothing to wait for: it ends at once');
step('a stop ends in time');

// 3.
const html = (n: string) => `<script type="module" src="./assets/main-${n}.js"></script><link rel="stylesheet" href="./assets/main-${n}.css">`;
const open = ['./assets/main-a.js', 'http://localhost:1/assets/main-a.css', '/assets/later-x.js', 'api/ui/theme.css?v=1'];
assert.equal(isNewer(html('a'), open), false);
assert.equal(isNewer(html('b'), open), true);
assert.equal(isNewer('<p>not the page</p>', open), false);
assert.equal(isNewer(html('b'), ['/src/main.tsx']), false, 'the development server has no built files');
step('an older page knows it');

console.log('leaving: all passed');
process.exit(0);
