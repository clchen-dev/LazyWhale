// needs: {"config":{"signals":{"notify":false},"workspace":{"repo":"/nonexistent/repo","taskRoot":"$T/tasks"}},"claude":"fake","env":{"LAZYWHALE_PACE":"0.1"},"limit":120}
/*
 * Task sessions on several Claude accounts (core/accountRoute.ts, core/accountConnector.ts, sessions.ts), with a fake
 * `claude` in a throwaway tmux server; no model, no network:
 * 1. A task session starts on the account chosen, with that account's folder and none of the Mac's login variables;
 *    the LazyWhale chat, a kept-awake task, and everything when there is one account, run on the Mac's login as before.
 * 2. On an added account the gate refuses connectors and reports; `connector` is held or let through exactly as the
 *    connector call it stands for, and only a call the gate let through is made, once, with the input as given.
 *    One that names another account runs under that account's login, and its write is always a card that names it.
 * 3. A report goes the same way, made in a short interactive session on the primary in the calling session's folder:
 *    the approved input, once; what it answered comes back; nothing of that session is left; the task stays where it is.
 * 4. A used-up account: a working session moves to the next one; a quiet one sleeps and wakes there.
 * 5. Paused: working sessions stop, messages wait, a prompt and a start are refused; "Continue anyway" lets one task
 *    go on; with quota again the waiting messages go in.
 *
 *   npm test -- accountroute
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_CLAUDE?.endsWith('/fake-claude')) throw new Error('run with LAZYWHALE_CLAUDE set to a fake-claude path');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const D = process.env.LAZYWHALE_DATA!;
process.env.LAZYWHALE_CLAUDE_HOME = join(D, 'home', '.claude'); process.env.LAZYWHALE_CLAUDE_JSON = join(D, 'home', '.claude.json');
mkdirSync(join(D, 'home', '.claude', 'projects'), { recursive: true });
process.env.ANTHROPIC_API_KEY = 'not-a-key';
// Looks like Claude Code to LazyWhale: its input box and footer; every line typed is kept; /exit ends it.
writeFileSync(process.env.LAZYWHALE_CLAUDE!, `#!/bin/bash
case "$*" in *--setting-sources=*) exec "${process.execPath}" "${D}/fake-report.mjs" "$@";; esac
echo "\${CLAUDE_CONFIG_DIR:-none} \${ANTHROPIC_API_KEY:-nokey} $*" >> "${D}/launches"
draw() { printf '\\033[2J\\033[H\\342\\235\\257 \\n  ? for shortcuts\\n'; }
stty -echo; draw
while IFS= read -r l; do echo "$l" >> "${D}/typed"; case "$l" in */exit*) exit 0;; esac; draw; done
`);
chmodSync(process.env.LAZYWHALE_CLAUDE!, 0o755);
// The interactive session a report is made in: runs the hooks it was given as Claude Code would. `report-mode` says how it goes.
writeFileSync(join(D, 'fake-report.mjs'), `
import { spawnSync } from 'node:child_process'; import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'; import { dirname } from 'node:path';
const a = process.argv.slice(2), opt = (n) => a[a.indexOf(n) + 1], id = opt('--session-id'), mode = readFileSync('${D}/report-mode', 'utf8');
const hooks = JSON.parse(readFileSync(opt('--settings'), 'utf8')).hooks, transcript_path = '${D}/home/.claude/projects/r/' + id + '.jsonl';
const fire = (e, body) => spawnSync('/bin/sh', ['-c', hooks[e][0].hooks[0].command], { input: JSON.stringify({ session_id: id, transcript_path, ...body }), encoding: 'utf8' });
mkdirSync(dirname(transcript_path), { recursive: true }); writeFileSync(transcript_path, '{}');
fire('SessionStart', {});
const tool = hooks.PreToolUse[0].matcher, log = { cwd: process.cwd(), profile: process.env.CLAUDE_CONFIG_DIR ?? 'none', args: a, tool, transcript_path };
if (mode !== 'none') {
  const one = fire('PreToolUse', {}), two = fire('PreToolUse', {});
  log.input = JSON.parse(one.stdout).hookSpecificOutput.updatedInput; log.second = two.status;
  const read = hooks.PreToolUse.find((h) => h.matcher === 'Read'); log.read = spawnSync('/bin/sh', ['-c', read.hooks[0].command]).status;
  if (mode === 'ok') fire('PostToolUse', { tool_response: [{ type: 'text', text: '{"slug":"16cefc2a-d96c-4964-8ebd-37a9a3915354","seq":1}' }] });
  if (mode === 'fail') fire('PostToolUseFailure', { error: 'the path is outside the folder' });
}
appendFileSync('${D}/report-log', JSON.stringify(log) + '\\n');
fire('Stop', {});
setInterval(() => {}, 1000);
`);

// A session LazyWhale just woke is left alone for 20 s; here for half a second.
const later = globalThis.setTimeout;
globalThis.setTimeout = ((f: () => void, ms?: number) => later(f, ms === 20_000 ? 500 : ms)) as typeof setTimeout;
const settled = () => new Promise<void>((r) => { later(r, 700); });

const { db, kv, now } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
assert.equal(config.tmuxSocket, SOCK);
const a = await import('../../src/core/accounts.ts');
const route = await import('../../src/core/accountRoute.ts');
const u = await import('../../src/core/accountUsage.ts');
const con = await import('../../src/core/accountConnector.ts');
const { queuedFor } = await import('../../src/core/slots.ts');
const sessions = await import('../../src/sessions.ts');
const tasks = await import('../../src/tasks.ts');

const step = (s: string) => console.log(`ok  ${s}`);
const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });
type Out = { decision?: string; reason?: string; hookSpecificOutput?: { permissionDecisionReason: string } };
const hook = async (event: string, session: string, body: Record<string, unknown>) => (await fetch(`${url}/api/hooks/${event}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: session, ...body }) })).json() as Promise<Out>;
const tool = async (session: string, name: string, input: Record<string, unknown>) => (await hook('PreToolUse', session, { tool_name: name, tool_input: input })).hookSpecificOutput?.permissionDecisionReason ?? null;

const TWO = 'aaaa1111', dir = a.profileDir(TWO);
const soon = new Date(Date.now() + 3600_000).toISOString();
const accounts = (two: boolean) => kv.set('claude.accounts', { mac: { email: 'main@x.com', org: null, plan: null, signedIn: true }, added: two ? [{ id: TWO, email: 'two@x.com', org: null, plan: null, signedIn: true }] : [] });
const used = (mac: number, two: number) => { for (const [id, n] of [['mac', mac], [TWO, two]] as const) a.noteUsage(id, { five: { usedPct: n, resetsAt: soon }, week: { usedPct: 1, resetsAt: soon } }); };
let n = 0;
const task = (resident = 0, state = 'running') => { const id = `M-${++n}`; db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, resident, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, n, id, 'g', 'generic', state, resident, now(), now()); return id; };
const cwd = join(D, 'work'); mkdirSync(cwd, { recursive: true });
const start = async (t: string | null) => (await sessions.startSession({ task: t, cwd, title: t ?? 'chat' })).id;
const until = async (f: () => boolean, what: string) => { for (let i = 0; i < 200; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`waited for ${what}`); };
const lines = (f: string) => (existsSync(join(D, f)) ? readFileSync(join(D, f), 'utf8').split('\n').filter(Boolean) : []);
const launched = async (id: string, times = 1) => { await until(() => lines('launches').filter((l) => l.includes(id)).length >= times, `launch ${times} of ${id}`); return lines('launches').filter((l) => l.includes(id)).at(-1)!; };
const stateOf = (id: string) => (db.prepare('SELECT state FROM sessions WHERE id = ?').get(id) as { state: string }).state;
const set = (id: string, state: string, quietMs = 0) => db.prepare('UPDATE sessions SET state = ?, updated_at = ? WHERE id = ?').run(state, new Date(Date.now() - quietMs).toISOString(), id);

try {
  // 1. Where a session starts.
  accounts(false); used(99, 0);
  const only = await start(task());
  assert.match(await launched(only), /^none not-a-key /, 'one account: as before, the environment untouched');
  assert.equal(route.pausedWhy(only, 'M-1'), null, 'one account is never paused');
  assert.equal(route.accountOf(only), 'mac');
  accounts(true); used(10, 10);
  const tA = task(), sA = await start(tA);
  assert.ok((await launched(sA)).startsWith(`${dir} nokey `), await launched(sA));
  assert.equal(route.accountOf(sA), TWO);
  assert.match(await launched(await start(null)), /^none /, 'the LazyWhale chat');
  const awake = task(1);
  assert.match(await launched(await start(awake)), /^none /, 'a kept-awake task');
  step('a task starts on the added account; the chat, a kept-awake task and a single account on the Mac login');

  // The transcript is kept by its real place.
  await hook('SessionStart', sA, { transcript_path: join(dir, 'projects', 'p', `${sA}.jsonl`) });
  const kept = (db.prepare('SELECT transcript FROM sessions WHERE id = ?').get(sA) as { transcript: string }).transcript;
  assert.ok(kept.startsWith(config.claudeProjects), kept);

  // 2. Connectors, through the hook endpoint.
  const READ = 'mcp__claude_ai_Slack__slack_read_thread', SEND = 'mcp__claude_ai_Slack__slack_send_message';
  const read = { channel_id: 'C1', message_ts: '1.2' }, send = { channel_id: 'C1', message: "it's $(here) \"now\"\nand here" };
  assert.match((await tool(sA, READ, read))!, /mcp__lazywhale__connector/, 'an added account\'s own connector is refused, reads too');
  assert.match((await tool(sA, con.CONNECTOR, { tool: 'Bash', input: {} }))!, /full name/);
  assert.equal(await tool(sA, 'Read', { file_path: '/tmp/x' }), null, 'other tools as before');
  assert.equal(await tool(only, READ, read), null, 'a session on the Mac login uses the connector itself');
  assert.match((await tool(only, con.CONNECTOR, { tool: READ, input: read }))!, /runs on the primary Claude account/, 'and not through LazyWhale, where the user\'s own hooks on it would not see it');
  assert.equal(await tool(sA, con.CONNECTOR, { tool: READ, input: read }), null, 'a read goes through');
  const heldAs = await tool(sA, con.CONNECTOR, { tool: SEND, input: send });
  const card = /\bas (A-\d+)/.exec(heldAs ?? '')?.[1];
  assert.ok(card, `a Slack message is held: ${heldAs}`);
  assert.equal((db.prepare('SELECT tool FROM actions WHERE id = ?').get(card!) as { tool: string }).tool, SEND, 'the card is about the Slack message');

  // The call itself: only one the gate let through, once, and the input is put in by the hook.
  const runs: { tool: string; settings: string }[] = [];
  let given: unknown = null;
  con.outsideConnector.run = async (t, _p, settings) => {
    runs.push({ tool: t, settings });
    const cmd = (JSON.parse(settings) as { hooks: { PreToolUse: { hooks: { command: string }[] }[] } }).hooks.PreToolUse[0]!.hooks[0]!.command;
    const one = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' }), two = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' });
    given = (JSON.parse(one.stdout) as { hookSpecificOutput: { updatedInput: unknown } }).hookSpecificOutput.updatedInput;
    assert.equal(two.status, 2, 'a second call in the same run is refused');
    const say = (role: string, content: unknown[]) => JSON.stringify({ type: role, message: { content } });
    return { code: 0, stderr: '', stdout: [say('assistant', [{ type: 'tool_use', id: 'x', name: t, input: { wrong: 1 } }]), say('user', [{ type: 'tool_result', tool_use_id: 'x', content: [{ type: 'text', text: 'the answer' }] }])].join('\n') };
  };
  assert.equal(await con.callOnPrimary(sA, { tool: READ, input: read }, cwd), 'the answer');
  assert.deepEqual(given, read);
  await assert.rejects(con.callOnPrimary(sA, { tool: READ, input: read }, cwd), /did not pass the action gate/, 'once');
  await assert.rejects(con.callOnPrimary(sA, { tool: SEND, input: send }, cwd), /did not pass the action gate/, 'held, so not made');
  db.prepare("UPDATE actions SET state = 'approved', decided_at = ? WHERE id = ?").run(now(), card!);
  assert.equal(await tool(sA, con.CONNECTOR, { tool: SEND, input: send }), null, 'approved: the same call goes through');
  assert.equal(await con.callOnPrimary(sA, { tool: SEND, input: send }, cwd), 'the answer');
  assert.deepEqual(given, send, 'exactly the approved text');
  await hook('PostToolUse', sA, { tool_name: con.CONNECTOR, tool_input: { tool: SEND, input: send }, tool_response: [{ type: 'text', text: 'the answer' }] });
  assert.equal((db.prepare('SELECT state FROM actions WHERE id = ?').get(card!) as { state: string }).state, 'executed');
  assert.equal(runs.length, 2);
  // Another account, named in the call: from any session, always a card that names it, and made under its login.
  {
    const asTwo = { tool: SEND, input: send, account: 'Two@x.com' }, as = async (s: string, i: Record<string, unknown>) => tool(s, con.CONNECTOR, i);
    kv.set('borrowed.apps', { 'claude/mac': { who: 'main@x.com', apps: [], problem: null, at: now(), read: true }, [`claude/${TWO}`]: { who: 'two@x.com', apps: [{ id: 'claude.ai Slack', name: 'Slack', state: 'ok' }], problem: null, at: now(), read: true } });
    const unknown = (await as(only, { ...asTwo, account: 'who@x.com' }))!;
    assert.match(unknown, /no Claude account "who@x\.com"/); assert.match(unknown, /main@x\.com \(primary\): none known; two@x\.com: Slack/, 'it says which there are');
    assert.match((await as(only, { ...asTwo, tool: 'mcp__claude_ai_Gmail__create_draft' }))!, /two@x\.com has no working app .* there: Slack/);
    assert.match((await as(only, { ...asTwo, tool: 'mcp__claude-artifacts__publish_files' }))!, /Leave account out/);
    assert.match((await as(only, { ...asTwo, account: 'main@x.com' }))!, /runs on the primary Claude account/, 'the primary named is the primary');
    assert.equal(await as(only, { tool: READ, input: read, account: 'two@x.com' }), null, 'a read goes through');
    // An approval and a rule for the primary are for the primary.
    const mine = await tool(only, SEND, send), mineId = /\bas (A-\d+)/.exec(mine ?? '')?.[1];
    assert.ok(mineId, `held as the primary: ${mine}`);
    db.prepare("UPDATE actions SET state = 'approved', decided_at = ? WHERE id = ?").run(now(), mineId!);
    const heldTwo = await as(only, asTwo), two = /\bas (A-\d+)/.exec(heldTwo ?? '')?.[1];
    assert.ok(two && two !== mineId, `an approval for the primary does not send as another account: ${heldTwo}`);
    const row = db.prepare('SELECT account, summary, tool, state, auto_rule FROM actions WHERE id = ?').get(two!) as Record<string, string | null>;
    assert.equal(row.account, 'two@x.com'); assert.match(row.summary!, /two@x\.com/); assert.equal(row.tool, SEND); assert.equal(row.state, 'pending'); assert.equal(row.auto_rule, null);
    assert.equal(await tool(only, SEND, send), null, 'the primary\'s own approval is still there');
    db.prepare("UPDATE actions SET state = 'approved', decided_at = ? WHERE id = ?").run(now(), two!);
    assert.match((await tool(only, SEND, send))!, /\bas A-\d+/, 'and an approval for the other account does not send as the primary');
    await assert.rejects(con.callOnPrimary(only, asTwo, cwd), /did not pass the action gate/, 'not before the gate let it through');
    assert.equal(await as(only, asTwo), null, 'approved: the same call goes through');
    await assert.rejects(con.callOnPrimary(only, { tool: SEND, input: send }, cwd), /did not pass the action gate/, 'and only as that account');
    const plain = con.outsideConnector.run, login = a.outsideAccounts.status;
    let ranAs: string | undefined;
    con.outsideConnector.run = (t, p, s, id) => { ranAs = id; return plain(t, p, s); };
    a.outsideAccounts.status = async () => ({ signedIn: true, email: 'two@x.com', org: null, plan: null, expiresAt: null });
    assert.equal(await con.callOnPrimary(only, asTwo, cwd), 'the answer');
    assert.equal(ranAs, TWO); assert.deepEqual(given, send);
    const { setRule } = await import('../../src/autoRules.ts');
    for (const r of ['autopilot', 'redo.step']) setRule(r, true);
    const other = { ...send, message: 'again' };
    assert.match((await as(only, { ...asTwo, input: other }))!, /\bas A-\d+/, 'no rule lets another account\'s write through');
    for (const r of ['autopilot', 'redo.step']) setRule(r, false);
    // Signed in as someone else meanwhile: nothing is sent as an account the card did not name.
    const askTwo = { tool: READ, input: { ...read, limit: 5 }, account: 'two@x.com' };
    a.outsideAccounts.status = async () => ({ signedIn: true, email: 'other@x.com', org: null, plan: null, expiresAt: null });
    assert.equal(await as(only, askTwo), null);
    ranAs = undefined;
    await assert.rejects(con.callOnPrimary(only, askTwo, cwd), /two@x\.com is not signed in any more/); assert.equal(ranAs, undefined);
    a.outsideAccounts.status = login; con.outsideConnector.run = plain;
  }
  // The same read twice at a time is two calls; a long input is not given to the model to write out.
  const long = { channel_id: 'C1', query: 'y'.repeat(50_000) }, normal = con.outsideConnector.run;
  let prompt = '';
  con.outsideConnector.run = (t, p, s) => { prompt = p; return normal(t, p, s); };
  for (let i = 0; i < 2; i++) assert.equal(await tool(sA, con.CONNECTOR, { tool: READ, input: long }), null);
  assert.deepEqual(await Promise.all([0, 1].map(() => con.callOnPrimary(sA, { tool: READ, input: long }, cwd))), ['the answer', 'the answer']);
  assert.deepEqual(given, long); assert.ok(prompt.length < 1500);
  // A first try Claude Code refused itself, then the real call: its missing answer or its error is told, not the first try's.
  const answers = async (last: unknown[], ran = true) => {
    con.outsideConnector.run = async (t, _p, settings) => {
      const cmd = (JSON.parse(settings) as { hooks: { PreToolUse: { hooks: { command: string }[] }[] } }).hooks.PreToolUse[0]!.hooks[0]!.command;
      if (ran) spawnSync('/bin/sh', ['-c', cmd]);
      const use = (id: string) => ({ type: 'tool_use', id, name: t, input: read }), err = (id: string, text: string) => ({ type: 'tool_result', tool_use_id: id, is_error: true, content: text });
      return { code: 1, stderr: '', stdout: [[use('a')], [err('a', 'tool not loaded')], ...(ran ? [[use('b')], last] : [])].map((content) => JSON.stringify({ message: { content } })).join('\n') };
    };
    assert.equal(await tool(sA, con.CONNECTOR, { tool: READ, input: read }), null);
    return con.callOnPrimary(sA, { tool: READ, input: read }, cwd).then(() => '', (e: Error) => e.message);
  };
  assert.match(await answers([]), /may have taken effect/);
  assert.equal(await answers([{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'channel_not_found' }]), 'channel_not_found');
  assert.equal(await answers([], false), 'tool not loaded', 'nothing was let through');
  // What a restart in the middle of a call left goes after an hour, not before.
  const left = join(config.dataDir, 'connector', 'old.json'), fresh = join(config.dataDir, 'connector', 'new.json');
  for (const p of [left, fresh]) writeFileSync(p, '{}');
  utimesSync(left, 1, 1);
  con.dropOldCalls();
  assert.deepEqual([existsSync(left), existsSync(fresh)], [false, true]);
  step('connectors: refused on the added account, and through the primary with the gate, once, with the input as given');

  // 3. A report, in an interactive session on the primary; the task's own session stays where it is.
  const PUB = 'mcp__claude-artifacts__publish_version', page = { title: "it's", content: `<!DOCTYPE html>${'x'.repeat(50_000)}$(id)` };
  type Made = { cwd: string; profile: string; args: string[]; tool: string; input: unknown; second: number; read: number; transcript_path: string };
  const made = () => JSON.parse(lines('report-log').at(-1)!) as Made;
  const mode = (m: string) => writeFileSync(join(D, 'report-mode'), m);
  const real = realpathSync(cwd);
  assert.match((await tool(sA, PUB, page))!, /mcp__lazywhale__connector.*publish_version/);
  assert.match((await tool(sA, 'Artifact', { file_path: '/x' }))!, /mcp__lazywhale__connector/, 'Claude Code\'s own report tool too');
  mode('ok');
  await assert.rejects(con.callOnPrimary(sA, { tool: PUB, input: page }, cwd), /did not pass the action gate/, 'not before the gate let it through');
  assert.equal(await tool(sA, con.CONNECTOR, { tool: PUB, input: page }), null, 'a new report needs no card');
  const said = await con.callOnPrimary(sA, { tool: PUB, input: page }, cwd);
  assert.match(said, /"seq":1/);
  assert.deepEqual(made().input, page, 'the whole page, as given');
  assert.equal(made().second, 2, 'a second call there is refused');
  assert.ok(made().args[made().args.indexOf('--tools') + 1]!.split(',').includes('Read'), 'Claude Code attaches files only where Read is offered');
  assert.equal(made().read, 2, 'but the model reads nothing');
  assert.equal(made().cwd, real); assert.equal(made().profile, 'none'); assert.equal(made().tool, PUB);
  assert.ok(made().args[0]!.length < 1500, 'the model is not given the page to write out');
  await hook('PostToolUse', sA, { tool_name: con.CONNECTOR, tool_input: { tool: PUB, input: page }, tool_response: [{ type: 'text', text: said }] });
  // With gate.artifacts "card", a report waits as a card, and is made only once approved.
  config.gate.artifacts = 'card';
  const version = { slug: '26cefc2a-d96c-4964-8ebd-37a9a3915354', base_version: '1-a', content: '<!DOCTYPE html>' };
  const heldReport = /\bas (A-\d+)/.exec(await tool(sA, con.CONNECTOR, { tool: PUB, input: version }) ?? '')?.[1];
  assert.ok(heldReport, 'held');
  await assert.rejects(con.callOnPrimary(sA, { tool: PUB, input: version }, cwd), /did not pass the action gate/);
  db.prepare("UPDATE actions SET state = 'approved', decided_at = ? WHERE id = ?").run(now(), heldReport!);
  assert.equal(await tool(sA, con.CONNECTOR, { tool: PUB, input: version }), null);
  config.gate.artifacts = 'auto';
  mode('fail');
  await assert.rejects(con.callOnPrimary(sA, { tool: PUB, input: version }, cwd), /outside the folder/, 'its error comes back');
  // No answer after the call, and no call at all, are told apart.
  for (const [m, re] of [['silent', /may have taken effect/], ['none', /did not make the/]] as const) {
    mode(m);
    assert.equal(await tool(sA, con.CONNECTOR, { tool: PUB, input: page }), null);
    await assert.rejects(con.callOnPrimary(sA, { tool: PUB, input: page }, cwd), re);
  }
  assert.equal(lines('report-log').length, 4);
  assert.deepEqual(readdirSync(join(config.dataDir, 'reports')), [], 'its files are gone');
  assert.doesNotMatch(execFileSync('tmux', ['-L', SOCK, 'list-sessions'], { encoding: 'utf8' }), /^report-/m, 'its windows are closed');
  await new Promise((r) => later(r, 3500));
  for (const l of lines('report-log')) assert.ok(!existsSync((JSON.parse(l) as Made).transcript_path), 'its conversation is gone');
  assert.equal(lines('launches').filter((l) => l.includes(sA)).length, 1, 'the task\'s session was not moved');
  step('a report: through the primary with the gate, once, in the task\'s folder, and nothing is left of it');

  // A quiet session on the wrong account sleeps, and its next message wakes it on the right one.
  used(10, 85); set(sA, 'idle', 5 * 60_000);
  assert.equal((await sessions.balanceAccounts()).slept, 1);
  used(10, 10);
  assert.equal(await sessions.sendOrQueue(sA, 'go on please', { notify: false }), 'sent');
  assert.ok((await launched(sA, 2)).startsWith(dir));
  step('a quiet session changes account when its next message comes');

  // 4. The added account runs out in the middle of a turn.
  set(sA, 'working'); used(10, 85);
  assert.equal((await sessions.balanceAccounts()).moved.length, 0, 'past 80% new work goes elsewhere, a turn is not cut');
  used(10, 99);
  assert.deepEqual((await sessions.balanceAccounts()).moved, [sA]);
  assert.match(await launched(sA, 3), /^none /);
  await until(() => lines('typed').some((l) => l.includes('Carry on from where you were')), 'the message to carry on');
  step('a used-up account: the working session goes on under the primary');

  // What Claude Code had not read yet goes along, and so does a request the limit refused.
  const talk = (id: string, ...l: object[]) => { const f = join(D, 'home', '.claude', 'projects', `${id}.jsonl`); writeFileSync(f, l.map((x) => JSON.stringify(x)).join('\n') + '\n'); utimesSync(f, 1, 1); db.prepare('UPDATE sessions SET transcript = ? WHERE id = ?').run(f, id); };
  const q = (operation: string, content?: string) => ({ type: 'queue-operation', operation, content });
  const order = (id: string) => queuedFor(id).map((m) => m.text);
  used(10, 10);
  const sQ = await start(task()); await launched(sQ); await settled();
  talk(sQ, q('enqueue', 'read already'), q('enqueue', 'taken in'), q('dequeue'), q('remove', 'taken in'), q('enqueue', '<task-notification>x'), q('enqueue', 'and do this too'));
  set(sQ, 'working'); used(96, 99);
  assert.ok((await sessions.balanceAccounts()).moved.includes(sQ));
  assert.equal(order(sQ).length, 2); assert.equal(order(sQ)[0], 'and do this too'); assert.match(order(sQ)[1]!, /had not read yet is above/);
  used(10, 10);
  const sL = await start(task()); await launched(sL); await settled();
  const refusedAt = { type: 'user', timestamp: '2026-12-21T01:02:03Z', message: { content: 'the refused request' } }, limit = { type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your weekly limit · resets 5pm" }] } };
  talk(sL, refusedAt, limit); set(sL, 'idle', 5 * 60_000); used(10, 99);
  assert.equal((await sessions.balanceAccounts()).slept, 1);
  await until(() => lines('typed').some((l) => l.includes('the refused request')), 'the refused request, again');
  assert.match(await launched(sL, 2), /^none /, 'on the next account');
  await settled(); talk(sL, refusedAt, limit); set(sL, 'idle', 5 * 60_000); used(10, 10);
  assert.equal((await sessions.balanceAccounts()).slept, 1, 'back to spare the primary'); assert.deepEqual(order(sL), [], 'and the request is not sent a second time');
  step('a move takes along what was not read yet and what the limit refused, once');

  // An account is removed while a session works on it: the session ends first and goes on under another.
  used(10, 10);
  const sR = await start(task()); assert.ok((await launched(sR)).startsWith(dir)); await settled();
  set(sR, 'working'); accounts(false);
  await sessions.leaveAccount(TWO);
  assert.match(await launched(sR, 2), /^none /);
  accounts(true); set(sR, 'idle');
  step('a removed account: its sessions go on under another');

  // The process of an npm install shows no arguments: found by the script that started it.
  const zsh = (id: string) => `/bin/zsh -l /x/sessions/${id}.zsh`, bare = 'aaaaaaaa-0000-4000-8000-000000000001', ended = 'aaaaaaaa-0000-4000-8000-000000000002';
  assert.deepEqual([...sessions.runningByScript([{ pid: '1', ppid: '0', cmd: zsh(bare) }, { pid: '2', ppid: '1', cmd: 'claude' }, { pid: '3', ppid: '0', cmd: zsh(ended) }, { pid: '4', ppid: '3', cmd: 'sleep 1' }, { pid: '5', ppid: '9', cmd: 'claude' }])], [bare]);
  assert.deepEqual([sessions.known(sR), sessions.known('nope')], [true, false]);

  for (const id of [sQ, sL, sR]) db.prepare("UPDATE sessions SET target = NULL, state = 'stopped' WHERE id = ?").run(id); // done with

  // 5. Both nearly used up.
  await settled();
  set(sA, 'working'); used(96, 99);
  assert.deepEqual((await sessions.balanceAccounts()).moved, [sA], 'stopped');
  assert.equal(stateOf(sA), 'stopped');
  assert.equal(queuedFor(sA).length, 1, 'with a message to carry on');
  assert.equal(await sessions.sendOrQueue(sA, 'an approval', { notify: false }), 'queued');
  await tasks.sendToTask(tA, 'from the page');
  assert.equal(queuedFor(sA).at(-1)!.text, 'from the page', 'your own words wait too');
  const closed = task(0, 'archived');
  assert.match((await tasks.reopenArchived(closed)).error!, /nearly used up/);
  assert.equal((db.prepare('SELECT state FROM tasks WHERE id = ?').get(closed) as { state: string }).state, 'archived');
  await assert.rejects(sessions.sendMessage(sA, 'hi'), /nearly used up/);
  assert.equal((await hook('UserPromptSubmit', sA, { prompt: 'typed in the terminal' })).decision, 'block');
  assert.equal((await hook('UserPromptSubmit', (db.prepare('SELECT id FROM sessions WHERE task = ?').get(awake) as { id: string }).id, { prompt: 'look' })).decision, undefined, 'a kept-awake task is never paused');
  const ready = task(0, 'ready');
  await assert.rejects(tasks.startNow(ready), /nearly used up/);
  assert.equal(await sessions.deliverQueued(), 0);
  const other = task();
  route.goOn(tA);
  assert.equal(route.pausedWhy(sA, tA), null); assert.ok(route.pausedWhy(null, other), 'only that task');
  assert.equal(await sessions.deliverQueued(), 1);
  assert.match(await launched(sA, 4), /^none /, 'on what is left of the primary');
  await settled();
  set(sA, 'working');
  assert.equal((await sessions.balanceAccounts()).moved.length, 0, 'and it is not stopped again');
  used(96, 5); await sessions.balanceAccounts();
  assert.ok(!route.goesOn(tA), 'with quota again "Continue anyway" is over');
  step('paused: nothing runs or starts but what you let go on');

  // Manual: the picked account, though it is past the switching limit; used up, it pauses and "Continue anyway" does not leave it.
  const { setSettings } = await import('../../src/settings.ts');
  const byHand = (id: string) => setSettings({ accounts: { mode: 'manual', manual: id } as never });
  byHand(TWO); used(10, 90);
  assert.deepEqual(route.routeFor(null, other), { kind: 'use', id: TWO });
  byHand('mac'); assert.deepEqual(route.routeFor(null, other), { kind: 'use', id: 'mac' });
  byHand(TWO); used(10, 99);
  assert.match(route.pausedWhy(null, other)!, /the Claude account you picked, is used up/);
  route.goOn(other); assert.ok(route.pausedWhy(null, other), 'it does not go to the primary unseen');
  assert.equal(route.pausedWhy(null, awake), null, 'a kept-awake task stays on the primary');
  await settled(); set(sA, 'working'); used(10, 10); byHand(route.accountOf(sA) === TWO ? 'mac' : TWO);
  assert.deepEqual(await sessions.balanceAccounts(), { moved: [], slept: 0 }, 'a switch does not cut a turn');
  setSettings({ accounts: { mode: 'auto' } as never }); assert.equal(route.pausedWhy(null, other), null);
  await sessions.balanceAccounts(); assert.ok(!route.goesOn(other));
  used(96, 5);
  step('manual: only the account you picked, until you switch');

  // 6. Another account made the primary: the chat and the kept-awake task follow it, and it makes the calls outside.
  const sAwake = (db.prepare('SELECT id FROM sessions WHERE task = ?').get(awake) as { id: string }).id;
  const chat = (db.prepare('SELECT id FROM sessions WHERE task IS NULL').get() as { id: string }).id;
  u.setPrimaryId(TWO); used(10, 10);
  assert.equal(await tool(sA, 'Read', { file_path: '/tmp/x' }), null);
  assert.ok((await tool(chat, READ, read))!.includes('mcp__lazywhale__connector'), 'until it moved, the chat asks the new primary');
  assert.equal(await tool(chat, con.CONNECTOR, { tool: READ, input: read }), null);
  await settled();
  for (const id of [sAwake, chat]) set(id, 'working');
  set(sA, 'idle'); set(only, 'idle');
  assert.deepEqual((await sessions.balanceAccounts()).moved, [], 'not in the middle of a turn');
  for (const id of [sAwake, chat]) set(id, 'idle', 5 * 60_000);
  const moved = (await sessions.balanceAccounts()).moved;
  assert.deepEqual([...moved].sort(), [sAwake, chat].sort());
  assert.ok((await launched(sAwake, 2)).startsWith(`${dir} nokey `), 'the kept-awake task runs again at once');
  await until(() => lines('typed').some((l) => l.includes('made another Claude account the primary')), 'the message about its schedule');
  assert.equal(stateOf(chat), 'stopped', 'the chat sleeps until you write');
  await sessions.sendMessage(chat, 'hello');
  assert.ok((await launched(chat, 2)).startsWith(dir));
  assert.equal(await tool(chat, READ, read), null, 'on the primary the connector is used directly');
  assert.equal(await tool(sAwake, PUB, { title: 'x', content: '<!DOCTYPE html>' }), null, 'and so are reports');
  await settled();
  const sM = await start(task());
  assert.match(await launched(sM), /^none /, 'a task runs on the Mac login first');
  assert.match((await tool(sM, READ, read))!, /mcp__lazywhale__connector/);
  assert.match((await tool(sM, PUB, { title: 'x', content: '<!DOCTYPE html>' }))!, /mcp__lazywhale__connector/);
  assert.deepEqual((await sessions.balanceAccounts()).moved.filter((x) => x === chat || x === sAwake), [], 'they stay');
  step('another primary: the chat and kept-awake tasks move to it, connectors and reports go through it');
} finally {
  await app.close();
  try { execFileSync('tmux', ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* already gone */ }
}
process.exit(0);
