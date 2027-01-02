/*
 * The message watcher reads the apps of the agents' accounts (core/borrowed.ts, lentReads.ts, claudeTools.ts). Claude Code is a
 * small program here that speaks its protocol; no network, no model.
 * 1. What can be watched: each account's connected apps, off until turned on; not what the primary account's own
 *    watchers read, no server the user set up, nothing of a signed-out account.
 * 2. A look runs as that account and may only use the app's tools that say they read and sound like it. The first one
 *    only notes what is there; the next brings what is new, and a message that is not whole is left out.
 * 3. What keeps a look from running: an app that is signed out, one without a tool that reads, one that did not connect.
 * 4. Another login on the account starts over; a full answer does not skip what it left out.
 * 5. The running watcher follows: an account that goes away takes its apps with it, one that comes back brings them.
 *
 *   npm test -- lent
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'lw-lent-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const { config } = await import('../../src/config.ts');
const { kv, db } = await import('../../src/db.ts');
const { getSettings, setSettings } = await import('../../src/settings.ts');
const list = await import('../../src/core/connectorList.ts');
const { outsideAccounts } = await import('../../src/core/accounts.ts');
const { readBorrowed, startLending } = await import('../../src/core/borrowed.ts');
const { lookAt, forget } = await import('../../src/core/appConnectors.ts');
const { accountsChanged } = await import('../../src/core/accountUsage.ts');
const { MAX_ROWS, nextCursor } = await import('../../src/core/lentReads.ts');
const { llmHeld } = await import('../../src/core/llmLog.ts');
const step = (s: string) => console.log(`ok  ${s}`);

// Claude Code: answers the protocol's questions about a server's tools, and a prompt with what `says.json` holds.
const asked = join(dir, 'asked.jsonl'), says = join(dir, 'says.json'), tools = join(dir, 'tools.json');
const claude = join(dir, 'claude');
writeFileSync(claude, `#!${process.execPath}
const fs = require('fs'), args = process.argv.slice(2), note = (x) => fs.appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ dir: process.env.CLAUDE_CONFIG_DIR ?? null, ...x }) + '\\n');
const out = (x) => process.stdout.write(JSON.stringify(x) + '\\n');
if (args.includes('--input-format')) {
  note({ what: 'tools' });
  let connected = false;
  require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l), has = JSON.parse(fs.readFileSync(${JSON.stringify(tools)}, 'utf8'));
    if (m.request.subtype === 'mcp_reconnect') connected = m.request.serverName in has;
    out({ type: 'system', subtype: 'other' });
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request.subtype === 'mcp_status' ? { mcpServers: Object.entries(has).map(([name, tools]) => ({ name, status: connected ? 'connected' : 'needs-auth', tools: connected ? tools : [] })) } : {} } });
  });
} else {
  const allowed = args[args.indexOf('--allowedTools') + 1].split(',');
  note({ what: 'look', prompt: args[args.indexOf('-p') + 1], allowed, mode: args[args.indexOf('--permission-mode') + 1] });
  const said = JSON.parse(fs.readFileSync(${JSON.stringify(says)}, 'utf8'));
  if (said.messages === 'login') { console.error('Please run /login'); process.exit(1); }
  if (said.read !== false) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: allowed[0] }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } });
  }
  out({ type: 'result', result: JSON.stringify({ messages: said.messages }), total_cost_usd: 0.01 });
}
`);
chmodSync(claude, 0o755);
(config as { claude: string }).claude = claude;
const tool = (name: string, readOnly?: boolean) => ({ name, annotations: readOnly === undefined ? {} : { readOnly } });
const offers = (x: Record<string, object[]>) => writeFileSync(tools, JSON.stringify(x));
const answers = (messages: unknown, read = true) => writeFileSync(says, JSON.stringify({ messages, read }));
const log = () => (existsSync(asked) ? readFileSync(asked, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { what: string; dir: string | null; prompt: string; allowed: string[]; mode: string }) : []);
const clear = () => rmSync(asked, { force: true });

const acc = (id: string, email: string, signedIn = true) => ({ id, email, org: null, plan: 'max', signedIn, expiresAt: null });
const accounts = (...added: object[]) => { kv.set('claude.accounts', { mac: acc('mac', 'sam@example.com'), added }); accountsChanged(); };
let mcp: Record<string, string> = {
  mac: 'claude.ai Gmail: https://g.example - ✔ Connected\nclaude.ai Google Calendar: https://c.example - ✔ Connected\nmine: npx thing - ✔ Connected\nclaude.ai Box: https://b.example - ! Needs authentication\n',
  '0a1b2c3d': 'claude.ai Gmail: https://g.example - ✔ Connected\nclaude.ai Notion: https://n.example - ✔ Connected\n',
};
outsideAccounts.apps = async (id) => mcp[id] ?? '';
accounts(acc('0a1b2c3d', 'kim@example.com'));
startLending();
await readBorrowed();

const lentIds = () => list.watchIds().filter(list.isLent);
const GMAIL = 'via:claude:0a1b2c3d:gmail', CAL = 'via:claude:mac:google-calendar', NOTION = 'via:claude:0a1b2c3d:notion';
assert.deepEqual(lentIds(), [CAL, GMAIL, NOTION], "the primary account's Gmail is read already; a server of one's own and an app that is not signed in are not offered");
assert.ok(!list.apps().some((a) => a.lentBy) && !list.parts().some((p) => list.isLent(p.id)), 'no row of their own on the Connectors page');
assert.equal(list.sourceTitle(GMAIL).en, 'Gmail · kim@example.com');
const w = await import('../../src/plugins/watchers/watchers.ts');
const { listWatches } = await import('../../src/plugins/watchers/watches.ts');
let rows = (await listWatches([])).filter((x) => list.isLent(x.id));
assert.deepEqual(rows.map((x) => [x.app, x.appName, x.part, x.on, x.costs, x.choices]), [
  ['claude/mac', 'Claude Code · sam@example.com', 'Google Calendar', false, true, [15, 30, 60]],
  ['claude/0a1b2c3d', 'Claude Code · kim@example.com', 'Gmail', false, true, [15, 30, 60]], ['claude/0a1b2c3d', 'Claude Code · kim@example.com', 'Notion', false, true, [15, 30, 60]],
]);
assert.ok(rows.every((x) => x.auto.min >= 15 && x.reads[0]));
assert.equal(w.watched(GMAIL), false);
setSettings({ channels: { [GMAIL]: true } });
assert.deepEqual([w.watched(GMAIL), w.watched(NOTION), getSettings().channels[GMAIL]], [true, false, true]);
step('1. what can be watched');

offers({ 'claude.ai Gmail': [tool('search_threads', true), tool('get_thread', true), tool('send_message', true), tool('create_draft', false), tool('list_things')] });
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
answers([{ id: 'm1', thread: 't1', title: 'Hello', text: 'hi', url: 'https://mail.example/m1', author: 'Ann', at: at(300), kind: 'mail' }]);
clear();
let r = await lookAt(GMAIL);
assert.deepEqual([r.baseline, r.signals.length], [true, 1]);
r.commit!();
let did = log();
assert.deepEqual(did.map((x) => x.what), ['tools', 'look']);
assert.ok(did.every((x) => x.dir?.endsWith('/accounts/0a1b2c3d')), 'as that account');
assert.deepEqual(did[1]!.allowed, ['mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Gmail__get_thread', 'ToolSearch'], 'only what says it reads and does not sound like a write');
assert.equal(did[1]!.mode, 'dontAsk');
assert.match(did[1]!.prompt, /I am kim@example\.com/);
clear();
answers([
  { id: 'm2', thread: 't1', title: 'Re: Hello', text: 'and?', url: 'javascript:alert(1)', author: 'Ann', at: at(1), kind: 'reply' },
  { id: 'm2', thread: 't1', title: 'Re: Hello', author: 'Ann', at: at(1), kind: 'reply' }, { id: 'old', title: 'old', at: at(300), kind: 'mail' },
  { id: '', title: 'no id', at: at(1) }, { id: 'm3', title: 'no time' }, { id: 'm4', title: 'tomorrow', at: at(-1440) }, null, 'text', { id: 7, text: 'a number as its id', at: at(2), kind: 'root' },
]);
r = await lookAt(GMAIL);
assert.deepEqual(log().map((x) => x.what), ['look'], 'its tools are asked once a day');
assert.deepEqual([r.baseline, r.signals.map((s) => [s.id, s.source, s.kind, s.title, s.url, s.sourceKey])], [false, [
  [`${GMAIL}:m2`, GMAIL, 'reply', 'Ann: Re: Hello', null, `${GMAIL}/t1`], [`${GMAIL}:7`, GMAIL, 'comment', 'a number as its id', null, `${GMAIL}/7`],
]]);
assert.equal(w.ingest(GMAIL, r), 2);
assert.equal(w.ingest(GMAIL, await lookAt(GMAIL)), 0, 'the same messages again are not new');
assert.equal((db.prepare('SELECT COUNT(*) AS c FROM signals WHERE source = ?').get(GMAIL) as { c: number }).c, 2);
step('2. a look');

const before = kv.get(`connector.${GMAIL}`);
answers([], false);
await assert.rejects(lookAt(GMAIL), /never ran/, 'an answer without a read is not used');
assert.deepEqual(kv.get(`connector.${GMAIL}`), before, 'a failed look moves nothing');
answers('login');
await assert.rejects(lookAt(GMAIL), /This Claude account's login ran out/, 'says which account');
assert.equal(llmHeld(), null, "the primary account's calls go on");
offers({}); clear();
await assert.rejects(lookAt(GMAIL), /Gmail/);
offers({ 'claude.ai Gmail': [tool('send_message', true), tool('list_things')] });
await assert.rejects(lookAt(GMAIL), /Gmail/);
assert.ok(!log().some((x) => x.what === 'look'), 'no model run without a tool that reads');
mcp = { ...mcp, '0a1b2c3d': 'claude.ai Gmail: https://g.example - ! Needs authentication\n' };
await readBorrowed(true); clear();
assert.deepEqual(lentIds(), [CAL, GMAIL], 'one that is turned on stays, to say why it is not read');
await assert.rejects(lookAt(GMAIL), /Gmail/);
assert.deepEqual(log(), [], 'signed out: nothing is run');
await assert.rejects(lookAt(NOTION), /notion/);
step('3. what keeps a look from running');

mcp = { ...mcp, '0a1b2c3d': 'claude.ai Gmail: https://g.example - ✔ Connected\n' };
accounts(acc('0a1b2c3d', 'lee@example.com'));
assert.ok(!lentIds().includes(GMAIL), "the last login's list is not this one's");
await readBorrowed();
offers({ 'claude.ai Gmail': [tool('search_threads', true)] });
answers([]);
r = await lookAt(GMAIL);
assert.equal(r.baseline, true, 'another login starts over');
forget(GMAIL);
const t0 = Date.now(), full = Array.from({ length: MAX_ROWS }, (_, i) => ({ id: i, at: new Date(t0 - 3_600_000 + i * 1000).toISOString() }));
assert.equal(nextCursor(full.slice(1), t0), t0);
assert.ok(nextCursor(full, t0) < t0 - 40 * 60_000, 'goes on from the newest it was told');
step('4. where the next look starts');

await new Promise((r) => setTimeout(r, 0));
const { WatchHub } = await import('../../src/plugins/watchers/hub.ts');
let stopped = false;
const hub = new WatchHub<number>({ accept: () => 0 } as never);
hub.add({ id: GMAIL, label: 'x', enabled: () => true, deadlineMs: 5000, everyMs: () => 60_000, look: ({ signal }) => new Promise((_, no) => { signal.addEventListener('abort', () => { stopped = true; no(new Error('stop')); }); }) });
const look = hub.checkNow(GMAIL);
hub.drop(GMAIL);
await look;
assert.deepEqual([stopped, hub.has(GMAIL), hub.health()], [true, false, []], 'a look under way ends with it');
setSettings({ channels: { [GMAIL]: false } });
w.startSignals();
const watching = () => w.watchHealth().map((h) => h.source).filter(list.isLent);
assert.deepEqual(watching(), [CAL, GMAIL]);
accounts(acc('0a1b2c3d', 'lee@example.com', false));
assert.deepEqual(watching(), [CAL]);
accounts(acc('0a1b2c3d', 'lee@example.com'));
assert.deepEqual(watching(), [CAL, GMAIL]);
assert.equal(w.watchHealth().find((h) => h.source === GMAIL)!.label, 'Gmail · lee@example.com');
kv.set('claude.primary', '0a1b2c3d'); accountsChanged();
assert.deepEqual(watching().sort(), ['via:claude:mac:gmail', CAL], "the new primary's Gmail is the watcher's own now, the other account's is offered");
step('5. the running watcher follows');
process.exit(0);
