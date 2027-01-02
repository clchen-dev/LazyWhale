// needs: {"config":{"signals":{"notify":false},"workspace":{"repo":"/nonexistent/repo","taskRoot":"$T/tasks"}},"env":{"LAZYWHALE_RUNNING":"0"}}
/*
 * What a session may act on (docs/SECURITY-UPGRADE.md S11–S13, S20), on throwaway folders; nothing outside them is
 * touched, nothing is killed:
 * 1. MCP routes (app/server/src/mcpRoutes.ts, mounted on a small app): the hook secret is required and compared in full; a
 *    known session acts for its own task whatever task the call names; a call with no task withdraws no card,
 *    reports no step done and withdraws no question; another task's answer is not handed out.
 * 2. request_resource: a pid of 1, LazyWhale's own pid, LazyWhale's port, a port below 1024 are refused when
 *    registered; so is a process (or a port's listener) that neither runs in the task's folder nor was started by its
 *    session; a folder anywhere may be registered (it is listed). Only `sleep` and a tiny listener this test starts run.
 * 3. Teardown (ledger.release, releaseAll): a folder is deleted only when its real path is inside the task's own folder
 *    (not another task's, not through a link to somewhere else); a bad pid or port row left from before is kept, not
 *    acted on, also in teardown's batch; a port held by a process outside the task's folder is kept and that process
 *    keeps running; a transcript row that is not Claude Code's own file (elsewhere, a link, a pipe) is kept, not deleted.
 * 4. Hooks: a PreToolUse with no session id is denied; the hook secret check takes only the exact value.
 *
 *   T=$(mktemp -d); echo '{"signals":{"notify":false},"workspace":{"repo":"/nonexistent/repo","taskRoot":"'$T'/tasks"}}' > $T/c.json
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_RUNNING=0 LAZYWHALE_CLAUDE=/usr/bin/false LAZYWHALE_CONFIG=$T/c.json npx tsx app/server/test/gate/ownership.mts
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
if (!config.workspace.taskRoot.startsWith(tmpdir()) && !config.workspace.taskRoot.startsWith('/var/folders') && !config.workspace.taskRoot.startsWith('/tmp')) throw new Error('run with a LAZYWHALE_CONFIG whose workspace.taskRoot is a temp folder');
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');
const mcp = await import('../../src/mcpApi.ts');
const ledger = await import('../../src/ledger.ts');
const { mcpRoutes } = await import('../../src/mcpRoutes.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const addTask = (id: string, session: string) => {
  db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, Number(id.slice(2)), 't', 't', 'generic', 'running', now(), now());
  db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(session, id, '/tmp', 'stopped', 't', now(), now());
};
addTask('M-1', 's-1');
addTask('M-2', 's-2');

const app = Fastify();
await app.register(mcpRoutes);
await app.ready();
const post = async (path: string, payload: Record<string, unknown>, secret: string | null = sessions.hookSecret) =>
  app.inject({ method: 'POST', url: path, headers: secret === null ? {} : { 'x-ws-secret': secret }, payload });
const json = async (path: string, payload: Record<string, unknown>) => (await post(path, payload)).json() as Record<string, unknown>;

// 1.
assert.equal((await post('/api/mcp/task', { session: 's-1' }, null)).statusCode, 401, 'no secret');
assert.equal((await post('/api/mcp/task', { session: 's-1' }, sessions.hookSecret.slice(0, -1))).statusCode, 401, 'a shorter secret');
assert.equal((await post('/api/mcp/task', { session: 's-1' }, sessions.hookSecret + 'x')).statusCode, 401, 'a longer secret');
assert.equal((await post('/api/mcp/task', { session: 's-1' })).statusCode, 200);
// A held card of M-2.
gate.addProposal({ session: 's-2', task: 'M-2', actionClass: 'other', target: 'x', content: 'a land job', confidence: 0.9 });
const [card] = gate.holdUnseen('s-2', 'M-2');
assert.ok(card);
assert.equal((await json('/api/mcp/withdraw', { session: 's-1', task: 'M-2', id: card })).ok, false, "session of M-1 naming M-2 cannot withdraw M-2's card");
assert.equal((await json('/api/mcp/withdraw', { session: '', task: null, id: card })).ok, false, 'a call with no task withdraws nothing');
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?)').run('s-free', '/tmp', 'stopped', 't', now(), now());
assert.equal((await json('/api/mcp/withdraw', { session: 's-free', task: 'M-2', id: card })).ok, false, 'a known session with no task cannot name one');
assert.equal((await json('/api/mcp/withdraw', { id: card })).ok, false, 'no session, no task: nothing');
assert.equal((await json('/api/mcp/withdraw', { task: 'M-2', id: card })).ok, false, 'no session: a task the call only names is not used');
assert.equal((await json('/api/mcp/withdraw', { session: 's-nobody', task: 'M-2', id: card })).ok, false, 'a session LazyWhale does not know acts for no task');
assert.equal(gate.getAction(card!)?.state, 'pending');
assert.equal((await json('/api/mcp/action-done', { session: '', id: card, result: 'x' })).ok, false, 'no task: no step reported done');
assert.equal(gate.withdrawAction(card!, null, 'x').ok, false, 'the gate itself refuses a withdrawal with no task');
assert.equal((await json('/api/mcp/withdraw', { session: 's-2', id: card, reason: 'not needed' })).ok, true, 'its own session withdraws it');
// Questions.
const q2 = mcp.ask({ task: 'M-2', question: 'Which line?', options: [{ label: 'A' }], blocking: false, source: 't' });
db.prepare("UPDATE asks SET status = 'answered', answer = 'A', answered_at = ? WHERE id = ?").run(now(), q2);
assert.equal((await json('/api/mcp/answer', { session: 's-1', id: q2 })).answer, null, "another task's answer is not handed out");
assert.equal((await json('/api/mcp/answer', { session: 's-2', id: q2 })).answer, 'A', 'its own task gets it');
const q3 = mcp.ask({ task: 'M-2', question: 'Still open?', blocking: false, source: 't' });
assert.equal((await json('/api/mcp/withdraw-question', { session: 's-1', task: 'M-2', id: q3 })).ok, false);
assert.equal((await json('/api/mcp/withdraw-question', { session: '', id: q3 })).ok, false);
assert.equal((await json('/api/mcp/withdraw-question', { session: 's-2', id: q3 })).ok, true);
// A known session's task wins over what the call names.
const ev = await json('/api/mcp/event', { session: 's-1', task: 'M-2', kind: 'progress', title: 'x' });
assert.equal(ev.task, 'M-1', 'progress lands on the session’s own task');
step('MCP: secret checked in full; a session acts only for its own task; no task acts on nothing');

// 2.
for (const [kind, handle] of [['process', '1'], ['process', '0'], ['process', String(process.pid)], ['process', 'abc'], ['port', String(config.port)], ['port', '80'], ['port', '70000'], ['port', 'x']]) {
  const r = await json('/api/mcp/resource', { session: 's-1', kind, handle });
  assert.equal(r.ok, false, `${kind} ${handle} is refused when registered`);
}
const freePort = async () => { const srv = createServer().listen(0, '127.0.0.1'); await once(srv, 'listening'); const p = (srv.address() as AddressInfo).port; srv.close(); await once(srv, 'close'); return p; };
assert.equal((await json('/api/mcp/resource', { session: 's-1', kind: 'port', handle: String(await freePort()) })).ok, true, 'a port nobody listens on yet (checked at teardown)');
assert.equal((await json('/api/mcp/resource', { session: 's-1', kind: 'dir', handle: '/tmp/somewhere-else' })).ok, true, 'a folder elsewhere may be registered (it is only listed)');
const taskDir = join(config.workspace.taskRoot, 'M-1');
mkdirSync(taskDir, { recursive: true });
/** A small listener started in `cwd`, for the port checks: it prints its port. */
const listener = async (cwd: string) => {
  const c = spawn(process.execPath, ['-e', "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))"], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
  const [line] = await once(c.stdout!, 'data') as [Buffer];
  return { child: c, port: line.toString().trim() };
};
const mine = spawn('sleep', ['60'], { cwd: taskDir, stdio: 'ignore' });
const theirs = spawn('sleep', ['60'], { cwd: tmpdir(), stdio: 'ignore' });
const elsewhere = await listener(tmpdir());
try {
  assert.equal((await json('/api/mcp/resource', { session: 's-1', kind: 'process', handle: String(mine.pid) })).ok, true, "a process running in the task's folder");
  const r = await json('/api/mcp/resource', { session: 's-1', kind: 'process', handle: String(theirs.pid) });
  assert.equal(r.ok, false, 'a process elsewhere its session did not start is refused');
  assert.match(String(r.error), /not started by its session/);
  assert.equal((await json('/api/mcp/resource', { session: 's-1', kind: 'port', handle: elsewhere.port })).ok, false, "a port held by someone else's process is refused");
  assert.equal((await json('/api/mcp/resource', { session: 's-1', kind: 'process', handle: '99999' })).ok, false, 'a pid nobody runs is refused');
} finally { mine.kill(); theirs.kill(); }
step("request_resource: pid 1, LazyWhale itself, LazyWhale's port, low ports and other people's processes and ports are refused");

// 3.
const root = config.workspace.taskRoot;
mkdirSync(join(root, 'M-1', 'build'), { recursive: true });
mkdirSync(join(root, 'M-2', 'work'), { recursive: true });
const outside = mkdtempSync(join(tmpdir(), 'lazywhale-outside-'));
writeFileSync(join(outside, 'keep.txt'), 'mine');
symlinkSync(outside, join(root, 'M-1', 'lnk'));
const row = (kind: string, handle: string) => {
  const id = ledger.hold('M-1', kind as never, handle);
  return ledger.resourcesFor('M-1').find((r) => r.id === id)!;
};
const released = async (kind: string, handle: string) => { const r = row(kind, handle); await ledger.release(r); return ledger.resourcesFor('M-1').find((x) => x.id === r.id)!; };
assert.equal((await released('dir', join(root, 'M-2', 'work'))).state, 'kept', "another task's folder is kept");
assert.ok(existsSync(join(root, 'M-2', 'work')));
assert.equal((await released('dir', join(root, 'M-1', 'lnk'))).state, 'kept', 'a link out of the task folder is kept');
assert.equal((await released('dir', join(root, 'M-1', 'lnk', 'keep.txt'))).state, 'kept', 'a path through a link is kept');
assert.ok(existsSync(join(outside, 'keep.txt')), 'what the link points at is untouched');
assert.equal((await released('dir', config.dataDir)).state, 'kept', "LazyWhale's data folder is kept");
assert.ok(existsSync(config.dataDir));
assert.equal((await released('dir', join(root, 'M-1', 'build'))).state, 'released', "the task's own folder is deleted");
assert.ok(!existsSync(join(root, 'M-1', 'build')));
db.prepare("INSERT INTO resources (task, kind, handle, note, state, created_at) VALUES ('M-1', 'process', '1', NULL, 'held', ?)").run(now());
db.prepare("INSERT INTO resources (task, kind, handle, note, state, created_at) VALUES ('M-1', 'port', ?, NULL, 'held', ?)").run(String(config.port), now());
for (const r of ledger.resourcesFor('M-1').filter((x) => x.state === 'held' && (x.kind === 'process' || x.kind === 'port') && (x.handle === '1' || x.handle === String(config.port)))) {
  await ledger.release(r);
  assert.equal(ledger.resourcesFor('M-1').find((x) => x.id === r.id)!.state, 'kept', `an old ${r.kind} row ${r.handle} is kept, not acted on`);
}
// Teardown's batch checks every process row too; a port whose listener runs elsewhere is kept and the listener lives on.
addTask('M-3', 's-3');
db.prepare("INSERT INTO resources (task, kind, handle, note, state, created_at) VALUES ('M-3', 'process', '1', NULL, 'held', ?)").run(now());
db.prepare("INSERT INTO resources (task, kind, handle, note, state, created_at) VALUES ('M-3', 'process', ?, NULL, 'held', ?)").run(String(process.pid), now());
db.prepare("INSERT INTO resources (task, kind, handle, note, state, created_at) VALUES ('M-3', 'port', ?, NULL, 'held', ?)").run(elsewhere.port, now());
await ledger.releaseAll('M-3');
for (const r of ledger.resourcesFor('M-3')) assert.equal(r.state, 'kept', `teardown keeps ${r.kind} ${r.handle}`);
assert.ok(elsewhere.child.exitCode === null && elsewhere.child.signalCode === null, 'the listener outside the task folder still runs');
elsewhere.child.kill();
const own = await listener(taskDir);
const ownRow = row('port', own.port);
await ledger.release(ownRow);
assert.equal(ledger.resourcesFor('M-1').find((x) => x.id === ownRow.id)!.state, 'released');
if (own.child.exitCode === null && own.child.signalCode === null) await once(own.child, 'exit');
assert.ok(own.child.signalCode !== null || own.child.exitCode !== null, "the task's own listener was stopped");
const fake = join(outside, 'notes.jsonl');
writeFileSync(fake, '{}');
assert.equal(ledger.transcriptOk(fake), false, 'a .jsonl outside ~/.claude/projects is not a transcript');
const fifo = join(outside, 'pipe.jsonl');
execFileSync('mkfifo', [fifo]);
assert.equal(ledger.transcriptOk(fifo), false, 'a pipe is not a transcript');
assert.equal(ledger.transcriptOk(join(outside, 'missing.jsonl')), false);
assert.equal((await released('transcript', fake)).state, 'kept', 'a transcript row that is not Claude Code’s file is kept');
assert.ok(existsSync(fake));
const adopted = sessions.adoptNewConversation('new-conv', '/tmp', fifo);
assert.equal(adopted, null, 'a pipe as transcript is never opened (it would block the server)');
step("teardown deletes only inside the task's own folder (real path), never acts on old bad rows or others' listeners, keeps a non-transcript");

// 4.
const out = await sessions.onHook('PreToolUse', { session_id: '', tool_name: 'Bash', tool_input: { command: 'ls' } }) as { hookSpecificOutput?: { permissionDecision: string } };
assert.equal(out.hookSpecificOutput?.permissionDecision, 'deny', 'no session id: denied');
assert.equal(sessions.hookSecretOk(sessions.hookSecret), true);
for (const bad of ['', 'x', sessions.hookSecret.toUpperCase() === sessions.hookSecret ? 'y' : sessions.hookSecret.toUpperCase(), undefined, 42, [sessions.hookSecret]]) assert.equal(sessions.hookSecretOk(bad), false);
step('a PreToolUse with no session id is denied; the secret check takes only the exact value');

// 5. The data folder is private (S18): a folder made before as 0755 is 0700 after a start.
const open = mkdtempSync(join(tmpdir(), 'lazywhale-open-data-'));
chmodSync(open, 0o755);
execFileSync(process.execPath, [join(import.meta.dirname, '../../..', 'node_modules', 'tsx', 'dist', 'cli.mjs'), '-e', "import('./server/src/db.ts')"],
  { cwd: join(import.meta.dirname, '../../..'), env: { ...process.env, LAZYWHALE_DATA: open }, stdio: 'pipe' });
assert.equal(statSync(open).mode & 0o777, 0o700, 'the data folder is 0700 after a start');
assert.equal(statSync(config.dataDir).mode & 0o777, 0o700);
step('the data folder is made private at every start');

// 6. Small checks: a kickoff that starts with "-" is no claude option (S19); copied commands quote their paths (S22).
assert.equal(sessions.asArgument('--system-prompt=evil do it'), ' --system-prompt=evil do it');
assert.equal(sessions.asArgument('Fix INC-1'), 'Fix INC-1');
assert.equal(ledger.sq('WT__x;curl e|sh'), "'WT__x;curl e|sh'");
assert.equal(ledger.sq("it's"), "'it'\\''s'");
assert.equal(execFileSync('/bin/sh', ['-c', `printf %s ${ledger.sq("a'b;c $(x) `y`")}`], { encoding: 'utf8' }), "a'b;c $(x) `y`", 'the shell reads a quoted path back as the same text');
step('a kickoff starting with "-" is no option; copied commands quote their paths');

await app.close();
console.log('ownership: all passed');
