/*
 * Local tools (app/server/src/core/localTools.ts) and Chrome as the first (chromeTool.ts), with a stand-in for the program
 * that drives Chrome, one for npm, and one for the Keychain; no browser is opened and nothing leaves the machine:
 * 1. Set up: a failed install says why, then the steps one after the other, the key out of the line that was pasted;
 *    a wrong key is not kept; the key is in no table and no answer.
 * 2. Hot reload: a session already running is told and has the tools; turned off, they are gone again.
 * 3. Reading runs at once; what is not a web page, LazyWhale's own page (also by a redirect, a link or a frame), fields
 *    that are not offered and elements not named by a ref are refused; a password is shown to no task.
 * 4. An act waits: the card says what the page has, not what the agent says; approved, it runs once; when the page
 *    changed in between it does not.
 * 5. A site allowed for a task holds for that task and site only, not for another site's frame, and can be taken back.
 * 6. Uploads: only the task's own files, none with a secret, and only the content that was approved.
 * 7. Each task has a program of its own. Removed: nothing is left of it.
 *
 *   npm test -- localtools
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import Fastify from 'fastify';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ActionItem, LocalTool } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
process.env.LAZYWHALE_CLAUDE_PROJECTS = process.env.LAZYWHALE_DATA;
const HERE = fileURLToPath(new URL('..', import.meta.url)), D = process.env.LAZYWHALE_DATA;
const C = join(D, 'fake'), W = join(D, 'work'), EXT = 'mmlmfjhmonkocbjadbfplnigmagldckm';
for (const d of [C, W, join(C, 'data')]) mkdirSync(d, { recursive: true });
process.env.LAZYWHALE_CHROME_DATA = join(C, 'data');
const npm = (name: string, body: string) => { const f = join(C, name); writeFileSync(f, `#!/bin/bash\n${body}\n`); chmodSync(f, 0o755); return f; };
const P = 'node_modules/@playwright/mcp';
process.env.LAZYWHALE_NPM = npm('npm-fails', "echo 'npm error code E404' >&2\necho 'npm error the registry is not there' >&2\nexit 1");

const { config } = await import('../../src/config.ts');
const { db, now } = await import('../../src/db.ts');
const gate = await import('../../src/gate.ts');
await import('../../src/core/noOutward.ts');
const T = await import('../../src/core/addedTools.ts');
const { localToolRoutes, listLocal } = await import('../../src/core/localTools.ts');
const { readSnapshot } = await import('../../src/core/chromeTool.ts');
const { mcpRoutes } = await import('../../src/mcpRoutes.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const chain = new Map<string, string>();
T.keychain.get = async (a) => chain.get(a) ?? null;
T.keychain.set = async (a, v) => { chain.set(a, v); };
T.keychain.remove = async (a) => { chain.delete(a); };

const sid = (t: string) => `10000000-0000-4000-8000-00000000000${t.slice(2)}`;
for (const t of ['M-1', 'M-2']) {
  db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at, workdir) VALUES (?, ?, 't', '', 'generic', 'running', 2, ?, ?, ?)").run(t, Number(t.slice(2)), now(), now(), W);
  db.prepare("INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, 'stopped', 't', ?, ?)").run(sid(t), t, W, now(), now());
}
const app = Fastify();
(await import('../../src/core/webGuard.ts')).installWebGuard(app, () => ({ allowedHosts: config.allowedHosts, observe: false }));
await app.register(mcpRoutes);
const page = Fastify();
localToolRoutes(page);
const url = await app.listen({ port: 0, host: '127.0.0.1' });
const post = async (what: string, body: object = {}, id = 'chrome') => { const r = await page.inject({ method: 'POST', url: `/api/tools/local/${id}/${what}`, payload: body }); return { code: r.statusCode, tool: r.json()[0] as LocalTool, error: r.json().error as string, raw: r.body }; };
const calls = (): { start?: string[]; token?: string; name?: string; a?: Record<string, unknown> }[] => existsSync(join(C, 'calls.txt')) ? readFileSync(join(C, 'calls.txt'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const made = (name: string) => calls().filter((c) => c.name === name);
const settled = async () => { while (listLocal()[0]!.state === 'installing') await sleep(20); return listLocal()[0]!; };

// ---------- the pages ----------
const SHOP = 'https://shop.example/list', PAD = 'https://pay.example';
const shop = (o: { row?: string; text?: string } = {}) => [
  '- generic [active] [ref=e1]:', '  - table [ref=e2]:',
  '    - row [ref=e3]:', '      - cell "Bob" [ref=e4]', '      - button "Delete" [ref=e5]',
  '    - row [ref=e6]:', `      - cell "${o.row ?? 'Ann'}" [ref=e7]`, '      - button "Delete" [ref=e8]',
  `  - textbox "Message" [ref=e9]: ${o.text ?? 'hi'}`, '  - textbox "Pw" [ref=e10]: s3cretpw', '  - button "Send" [ref=e11]', '  - checkbox "Agree" [checked] [ref=e12]',
  "  - 'button \"Odd: \\\"x\\\" it''s [ref=e99]\" [ref=e13]'", '  - link "Out" [ref=e14] [cursor=pointer]:', '    - /url: /go', '  - iframe [ref=e15]:', '    - /baseURI: https://pay.example/f', '    - button "Pay" [ref=f1e2]',
  '  - paragraph [ref=e16]: "button \\"Send\\" [ref=e11]"',
].join('\n');
let P0: Record<string, Record<string, unknown>> = {};
const pages = (o: Record<string, Record<string, unknown>> = {}) => { P0 = { [SHOP]: { snapshot: shop(), frames: [`${PAD}/f`], passwords: ['s3cretpw'], els: { e10: { pw: true }, f1e2: { at: `${PAD}/f` } }, links: { e14: `http://localhost:${config.port}/t/1` } }, ...o }; writeFileSync(join(C, 'pages.json'), JSON.stringify(P0)); };
const shopIs = (o: Record<string, unknown>) => pages({ [SHOP]: { ...P0[SHOP], ...o } });
pages();

// 1
assert.equal(listLocal()[0]!.state, 'off');
assert.equal((await post('setup', {}, 'nothing')).code, 400);
await post('setup');
const bad = await settled();
assert.deepEqual([bad.state, /the registry is not there/.test(bad.error!)], ['failed', true]);
process.env.LAZYWHALE_NPM = npm('npm-works', `[ "$1" = ci ] && [ "$2" = --ignore-scripts ] && [ -f package-lock.json ] || exit 9\nmkdir -p ${P}\necho '{"version":"0.0.88"}' > ${P}/package.json\necho 'process.env.LAZYWHALE_TEST_CHROME = "${C}"; import("${HERE}lib/fakechrome.mjs")' > ${P}/cli.js`);
assert.equal((await post('setup')).tool.state, 'installing');
process.env.LAZYWHALE_CHROME = '/nothing/here';
assert.deepEqual([(await settled()).state, listLocal()[0]!.step!.id, listLocal()[0]!.step!.link], ['step', 'app', 'https://www.google.com/chrome/']);
process.env.LAZYWHALE_CHROME = process.execPath;
assert.equal(listLocal()[0]!.step!.id, 'extension');
mkdirSync(join(C, 'data/Profile 2/Extensions', EXT), { recursive: true });
symlinkSync(`this-mac-${process.pid}`, join(C, 'data/SingletonLock')); // Chrome runs
writeFileSync(join(C, 'data/Local State'), '{"profile":{"last_used":"Default"}}');
assert.deepEqual([listLocal()[0]!.step!.id, listLocal()[0]!.step!.key], ['key', true]);
assert.equal((await post('key', { key: 'hello there' })).code, 400);
const TOKEN = ['tok', 'en-of', 'the-fake', 'extension'].join('_');
const wrong = await post('key', { key: `PLAYWRIGHT_MCP_EXTENSION_TOKEN=wrong-${TOKEN}` });
assert.equal(wrong.code, 400); assert.match(wrong.error, /extension/); assert.deepEqual([listLocal()[0]!.state, chain.size], ['step', 0]);
assert.deepEqual(T.toolsFor('M-1'), []);
step('set up step by step; what goes wrong is said, and a wrong key is not kept');

// 2
const mcp = new Client({ name: 't', version: '1' }, { capabilities: {} });
let told = 0;
mcp.setNotificationHandler(ToolListChangedNotificationSchema, () => { told++; });
await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(HERE, '../../node_modules/tsx/dist/cli.mjs'), join(HERE, '../src/mcp-stdio.ts')], env: { ...process.env as Record<string, string>, LAZYWHALE_URL: url, LAZYWHALE_SESSION: sid('M-1') } }));
const offered = async () => (await mcp.listTools()).tools.filter((t) => t.name.startsWith('added__chrome__'));
const until = async (f: () => Promise<boolean> | boolean) => { for (let i = 0; i < 100; i++) { if (await f()) return; await sleep(50); } assert.fail('it did not happen in time'); };
assert.equal((await offered()).length, 0);
const good = await post('key', { key: `  PLAYWRIGHT_MCP_EXTENSION_TOKEN=${TOKEN}\n` });
assert.equal(good.code, 200, good.raw); assert.deepEqual([good.tool.state, good.tool.on, good.tool.error], ['ready', true, null]);
await until(async () => told > 0 && (await offered()).length > 0);
const names = (await offered()).map((t) => t.name.slice('added__chrome__'.length));
for (const n of ['browser_evaluate', 'browser_run_code_unsafe', 'browser_network_requests']) assert.ok(!names.includes(n), n);
assert.deepEqual(Object.keys((await offered()).find((t) => t.name.endsWith('browser_snapshot'))!.inputSchema.properties!), ['target', 'depth']);
const begun = calls().filter((c) => c.start).at(-1)!;
assert.equal(begun.token, TOKEN); assert.ok(!begun.start!.join(' ').includes(TOKEN), 'the key is not on its command line');
assert.deepEqual([begun.start!.includes('--extension'), begun.start![begun.start!.indexOf('--profile-dir-name') + 1]], [true, 'Profile 2'], 'the profile that has the extension');
assert.ok(!JSON.stringify([listLocal(), db.prepare('SELECT * FROM kv').all()]).includes(TOKEN));
await post('on', { on: false }); await until(async () => (await offered()).length === 0);
await post('on', { on: true }); await until(async () => (await offered()).length > 0);
step('a running session has the tools at once, and loses them when they are turned off');

// 3
type Out = { text: string; bad: boolean } | { held: string; card: ActionItem } | { refused: string };
const go = async (tool: string, input: Record<string, unknown> = {}, t = 'M-1'): Promise<Out> => {
  const name = `mcp__lazywhale__added__chrome__browser_${tool}`, h = await gate.onPreToolUse(sid(t), t, name, input, W);
  if (h.decision !== 'allow') return h.actionId ? { held: h.actionId, card: gate.getAction(h.actionId)! } : { refused: h.reason ?? '' };
  try { const r = await T.runAdded(sid(t), t, name, input); return { text: r.content.map((x) => (x.type === 'text' ? x.text : `[${x.type}]`)).join('\n'), bad: r.isError }; } catch (e) { return { text: (e as Error).message, bad: true }; }
};
const runs = async (tool: string, input?: Record<string, unknown>, t?: string) => { const o = await go(tool, input, t); assert.ok('text' in o && !o.bad, `${tool} runs: ${JSON.stringify(o)}`); return o.text; };
const refused = async (why: RegExp, tool: string, input?: Record<string, unknown>) => { const o = await go(tool, input); assert.ok('refused' in o, `${tool} is refused: ${JSON.stringify(o)}`); assert.match(o.refused, why); };
const waits = async (tool: string, input?: Record<string, unknown>, t?: string) => { const o = await go(tool, input, t); assert.ok('held' in o, `${tool} waits: ${JSON.stringify(o)}`); return { id: o.held, card: o.card, p: JSON.parse(o.card.payload) as Record<string, unknown> }; };
const approve = (id: string) => gate.decide(id, 'approve', {});

assert.ok(!(await runs('navigate', { url: 'shop.example/list' })).includes('console'), 'a file of the program is not named');
assert.equal(made('browser_navigate').at(-1)!.a!.url, SHOP, 'https where none is given');
const seen = await runs('snapshot');
assert.ok(seen.includes('textbox "Pw" [ref=e10]: •••') && !seen.includes('s3cretpw'));
assert.equal(await runs('take_screenshot'), '[image]');
await runs('press_key', { key: 'PageDown' });
const own = /own page/, web = /only web pages/;
for (const u of [`http://localhost:${config.port}/`, `http://127.0.0.1:${config.port}`, `localhost:${config.port}`, `http://[::1]:${config.port}/x`]) await refused(own, 'navigate', { url: u });
for (const u of ['file:///etc/hosts', 'chrome://settings', 'javascript:alert(1)', 'data:text/html,x', 'https://a:b@shop.example/', 'view-source:https://shop.example']) await refused(web, 'navigate', { url: u });
await refused(own, 'tabs', { action: 'new', url: `http://localhost:${config.port}/` });
await refused(/has no field "filename"/, 'snapshot', { filename: '/tmp/x' });
await refused(/by its ref/, 'click', { target: 'button' });
await refused(/by its ref/, 'snapshot', { target: 'css=body' });
await refused(/not on the page any more/, 'click', { target: 'e77' });
await refused(/there is no such tool/, 'evaluate', { function: '() => 1' });
await refused(/password/, 'type', { target: 'e10', text: 'x' });
// Led there by the page itself: nothing of it goes to the task, and the tab leaves it.
pages({ 'https://shop.example/go': { goes: `http://localhost:${config.port}/t/1` }, 'https://shop.example/frame': { snapshot: '- generic [ref=e1]: OWN', frames: [`http://localhost:${config.port}/`] }, [`http://localhost:${config.port}/t/1`]: { snapshot: '- generic [ref=e1]: OWN' } });
for (const u of ['https://shop.example/go', 'https://shop.example/frame']) {
  const o = await go('navigate', { url: u });
  assert.ok('text' in o && o.bad && own.test(o.text) && !o.text.includes('OWN') && !o.text.includes(String(config.port)), JSON.stringify(o));
  assert.equal(made('browser_navigate').at(-1)!.a!.url, 'about:blank');
}
await runs('navigate', { url: SHOP });
const far = await waits('navigate', { url: `https://away.example/?q=${'x'.repeat(1100)}` });
assert.equal(far.p.site, 'away.example'); db.exec('DELETE FROM actions');
step('reading runs at once; other addresses, its own page, scripts and passwords are refused');

// 4
const all = readSnapshot(`### Snapshot r1\n\`\`\`yaml\n${shop()}\n\`\`\``);
assert.equal(all.find((n) => n.ref === 'e13')?.name, `Odd: "x" it's [ref=e99]`); assert.ok(!all.some((n) => n.ref === 'e99'), 'a ref in the page\'s own words is none');
assert.equal(all.filter((n) => n.ref === 'e11').length, 1);
const ann = await waits('click', { target: 'e8' });
assert.deepEqual(ann.p, { do: 'click', element: 'button "Delete"', near: 'row: Ann Delete', filled: ['Message: hi', 'Pw: •••', 'checkbox "Agree" (checked)'], page: SHOP, site: 'shop.example' });
assert.equal(ann.card.site, 'shop.example'); assert.match(ann.card.summary, /Delete.*shop\.example/);
assert.equal((await waits('click', { target: 'e8' })).id, ann.id, 'the same act is the same card');
const bob = await waits('click', { target: 'e5' });
assert.notEqual(bob.id, ann.id); assert.equal(bob.p.near, 'row: Bob Delete');
await approve(ann.id);
const n = made('browser_click').length;
assert.match(await runs('click', { target: 'e8' }), /Done/); assert.equal(made('browser_click').length, n + 1);
assert.notEqual((await waits('click', { target: 'e8' })).id, ann.id, 'an approval is for one click');
// Approved, and then the page is another: that click is a new card.
const send = await waits('click', { target: 'e11' }); await approve(send.id);
shopIs({ snapshot: shop({ text: 'something else' }) });
const again = await waits('click', { target: 'e11' });
assert.ok(again.id !== send.id && (again.p.filled as string[]).includes('Message: something else'));
// It changes between the gate and the click.
await approve(again.id);
const CLICK = 'mcp__lazywhale__added__chrome__browser_click', clicks = made('browser_click').length;
assert.equal((await gate.onPreToolUse(sid('M-1'), 'M-1', CLICK, { target: 'e11' }, W)).decision, 'allow');
shopIs({ snapshot: shop({ text: 'a third text' }) });
await assert.rejects(T.runAdded(sid('M-1'), 'M-1', CLICK, { target: 'e11' }), /the page changed/);
assert.equal(made('browser_click').length, clicks);
await assert.rejects(T.runAdded(sid('M-1'), 'M-1', CLICK, { target: 'e11' }), /did not pass the action gate/);
pages();
const type = await waits('type', { target: 'e9', text: 'Hello', submit: true });
assert.deepEqual([type.p.text, type.p.submit, type.p.element], ['Hello', true, 'textbox "Message"']);
const leak = ['ghp', 'a1B2'.repeat(9)].join('_');
await refused(/secret|token/i, 'type', { target: 'e9', text: leak });
assert.deepEqual((await waits('fill_form', { fields: [{ target: 'e9', name: 'something else', type: 'textbox', value: 'v' }] })).p.fields, ['textbox "Message" = v'], 'named as the page names it');
await refused(/password/, 'fill_form', { fields: [{ target: 'e9', name: 'a', type: 'textbox', value: 'v' }, { target: 'e10', name: 'b', type: 'textbox', value: 'v' }] });
assert.equal((await waits('click', { target: 'e14' })).p.url, '/go', 'where a link leads');
shopIs({ modal: '["confirm" dialog with message "Really?"]: can be handled by browser_handle_dialog' });
await refused(/a dialog is open: confirm: Really\?/, 'click', { target: 'e8' });
assert.equal((await waits('handle_dialog', { accept: true })).p.dialog, 'confirm: Really?');
await runs('handle_dialog', { accept: false });
pages(); db.exec('DELETE FROM actions');
step('an act waits with what the page shows, runs once when approved, and not on a page that changed');

// 5
const card = await waits('click', { target: 'e8' }), site = T.siteOnCard(card.card.tool, card.card.payload)!;
assert.deepEqual(site, { server: 'chrome', site: 'shop.example' });
T.allowSite(site.server, 'M-1', site.site);
await runs('click', { target: 'e8' }); await runs('type', { target: 'e9', text: 'x' });
await refused(/password/, 'type', { target: 'e10', text: 'x' });
const pay = await waits('click', { target: 'f1e2' });
assert.deepEqual([pay.p.site, pay.p.inside], ['pay.example', 'shop.example'], 'another site inside the page');
await runs('navigate', { url: SHOP }, 'M-2'); await waits('click', { target: 'e8' }, 'M-2');
pages({ [`http://localhost:${config.port}/t/1`]: { snapshot: '- generic [ref=e1]: OWN' } });
const led = await go('click', { target: 'e14' });
assert.ok('text' in led && led.bad && own.test(led.text), 'an allowed site does not lead to its own page');
await runs('navigate', { url: SHOP });
assert.deepEqual(listLocal()[0]!.sites, [{ task: 'M-1', site: 'shop.example' }]);
assert.deepEqual((await post('forget', { task: 'M-1', site: 'shop.example' })).tool.sites, []);
await waits('click', { target: 'e5' });
assert.equal(T.siteOnCard('mcp__other__x', '{"site":"shop.example"}'), null);
step('a site allowed for one task holds for that task and that site, until it is taken back');

// 6
shopIs({ modal: '[File chooser]: can be handled by browser_file_upload' });
writeFileSync(join(W, 'note.txt'), 'first'); writeFileSync(join(W, 'key.txt'), leak);
await refused(/outside/, 'file_upload', { paths: ['/etc/hosts'] });
await refused(/outside/, 'file_upload', { paths: ['../config.json', 'note.txt'].map((x) => (x.startsWith('..') ? '/etc/passwd' : x)) });
await refused(/secret/, 'file_upload', { paths: ['key.txt'] });
const up = await waits('file_upload', { paths: ['note.txt'] });
assert.match((up.p.files as string[])[0]!, /^note\.txt \(5 bytes, [0-9a-f]{16}\)$/);
await approve(up.id);
writeFileSync(join(W, 'note.txt'), 'other');
const up2 = await waits('file_upload', { paths: ['note.txt'] });
assert.notEqual(up2.id, up.id, 'another content is another upload');
await approve(up2.id); await runs('file_upload', { paths: ['note.txt'] });
const sent = (made('browser_file_upload').at(-1)!.a!.paths as string[])[0]!;
assert.ok(!sent.startsWith(W) && readFileSync(sent, 'utf8') === 'other');
await runs('file_upload', {});
step('uploads take the task\'s own files only, without secrets, as they were approved');

// 7
const starts = calls().filter((c) => c.start).map((c) => c.start![c.start!.indexOf('--session-name') + 1]);
assert.ok(starts.includes('LazyWhale Task-1') && starts.includes('LazyWhale Task-2'));
pages();
const gone = await post('remove');
assert.deepEqual([gone.tool.state, chain.size, existsSync(join(config.dataDir, 'tools/chrome'))], ['off', 0, false]);
assert.ok('refused' in await go('snapshot')); await until(async () => (await offered()).length === 0);
step('each task has its own; removed, nothing is left');

await mcp.close(); await T.closeAdded(); await app.close();
process.exit(0);
