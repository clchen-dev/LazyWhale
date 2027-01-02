// needs: {"config":{"signals":{"notify":false},"update":{"enabled":false}}}
/*
 * Tasks run by an executor of a plugin instead of Claude Code (app/server/src/core/executors.ts).
 * The agent is a stand-in written here: a small program that listens on the session's socket and does what the message
 * says. The plugin that talks to it runs in the real extension host, the agent in a real tmux window, and every step it
 * asks for goes through the real action gate. No model, no network:
 * 1. The gate's reading of a step: commands, file changes, tools and typed input become the calls it knows; what cannot
 *    be read is refused; an outward step makes a card.
 * 2. A task on it: which executors there are, the conversation, a safe step runs, a push is held and does not run, the
 *    approval is for that text only, and the approved one runs. Nothing to attach to; the secret stays here.
 * 3. What goes wrong never runs a step: the plugin's process killed while the gate is asked, a broken question, a
 *    session of another plugin. The plugin finds its sessions again after a restart.
 * 4. Sleep ends the process and all it started, a message wakes it with its conversation; an agent that dies is
 *    noticed; a start that fails leaves nothing behind and says why; the plugin off says so.
 * 5. The page's terminal: the agent's own program where it has one, checked before it is run and without the user's
 *    environment, else the conversation; what is typed in either is the user's message.
 * 6. A cleaned-up task opens again with its conversation; its files and messages go in time.
 *
 *   npm test -- executors
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lw-exec-')));
const step = (s: string) => console.log(`ok  ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (v) return v as NonNullable<T>; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(50); }
}

// ---------- the stand-in agent and its plugin ----------
/*
 * One JSON object a line. In: {say}, {answer:{id,allow,reason}}, {stop}. Out: {hello}, {event}, {ask:{id,call}}.
 * A message is a step: `run <command>`, `ask <json call>` (asks, runs nothing), `bg` (leaves a command running), `slow`
 * (never ends its turn), `die`.
 */
const AGENT = join(root, 'agent.mjs');
writeFileSync(AGENT, `
import net from 'node:net'; import { exec, spawn } from 'node:child_process';
const sock = process.argv[2]; if (process.env.FAIL) { console.error('no licence found'); process.exit(3); }
let c = null, n = 0; const waiting = new Map(); const lines = [];
const out = (o) => { const s = JSON.stringify(o) + '\\n'; if (c) c.write(s); else lines.push(s); };
const ev = (event) => out({ event });
const ask = (call) => new Promise((r) => { const id = ++n; waiting.set(id, { r, call }); if (c) out({ ask: { id, call } }); });
async function turn(text) {
  ev({ kind: 'working', text: 'Thinking' });
  const [first] = text.split('\\n'); let reply = 'got: ' + text;
  if (first.startsWith('run ')) {
    const command = first.slice(4), call = { kind: 'command', command };
    ev({ kind: 'message', role: 'tool', text: command });
    const a = await ask(call);
    if (a.allow) { const [ok, o] = await new Promise((r) => exec(command, (e, so, se) => r([!e, so + se]))); ev({ kind: 'result', call, ok, output: o }); reply = 'ran: ' + o; } else reply = 'refused: ' + a.reason;
  } else if (first.startsWith('ask ')) reply = JSON.stringify(await ask(JSON.parse(first.slice(4))));
  else if (first === 'bg') spawn('sleep', ['300'], { stdio: 'ignore' });
  else if (first === 'die') process.exit(1);
  else if (first === 'slow') return;
  ev({ kind: 'message', role: 'assistant', text: reply }); ev({ kind: 'idle', text: reply });
}
net.createServer((s) => {
  c = s; let buf = '';
  s.write(JSON.stringify({ hello: process.pid }) + '\\n'); for (const l of lines.splice(0)) s.write(l);
  // Asked again on a new connection: what it still waits for.
  for (const [id, w] of waiting) s.write(JSON.stringify({ ask: { id, call: w.call } }) + '\\n');
  s.on('error', () => {}); s.on('close', () => { if (c === s) c = null; });
  s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (m.say !== undefined) void turn(m.say); if (m.answer) { waiting.get(m.answer.id)?.r(m.answer); waiting.delete(m.answer.id); } if (m.stop) ev({ kind: 'idle', text: 'stopped' }); } });
}).listen(sock);
`);
const FLAGS = join(root, 'flags.json');
const flags = (o: Record<string, unknown>) => writeFileSync(FLAGS, JSON.stringify(o));
flags({});
const plugin = (name: string, id: string, title: string, code: string) => {
  const d = join(root, 'p', name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.0' }, lazywhale: { id: `test.${name}`, displayName: { en: name, zh: name }, description: { en: 'x', zh: 'x' }, activationEvents: ['onStartup'], permissions: ['executors.provide'], contributes: { executors: [{ id, title, ...(name === 'other' ? { box: true } : { terminal: true }) }], commands: ['event', 'gate'] } } }));
  writeFileSync(join(d, 'index.ts'), `import { definePlugin } from '@lazywhale/plugin-sdk';\nimport fs from 'node:fs';\nimport net from 'node:net';\nexport default definePlugin({ async activate(ctx) {\n${code}\n} });\n`);
};
const COMMON = `
  const FLAGS = ${JSON.stringify(FLAGS)};
  ctx.commands.handle('event', (a: any) => ctx.executors.event(a.session, a.event));
  ctx.commands.handle('gate', (a: any) => ctx.executors.askGate(a.session, a.call));
  const flags = () => JSON.parse(fs.readFileSync(FLAGS, 'utf8'));
  const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));`;
plugin('agent', 'standin', 'Stand-in', `${COMMON}
  const conns = new Map<string, net.Socket>();
  const connect = (ref: any) => new Promise<void>((ok, no) => {
    if (conns.has(ref.id)) return ok();
    const s = net.connect(ref.socket); let buf = '';
    s.on('error', no);
    s.on('close', () => { if (conns.get(ref.id) === s) { conns.delete(ref.id); void ctx.executors.event(ref.id, { kind: 'ended', text: 'the agent is gone' }).catch(() => {}); } });
    const got = async (m: any) => {
      if (m.hello) { conns.set(ref.id, s); ok(); }
      if (m.event) await ctx.executors.event(ref.id, m.event);
      if (m.ask) {
        // Killed while the question is open; it comes back only when the test lets it.
        if (flags().crashOnAsk) { fs.writeFileSync(FLAGS, JSON.stringify({ hold: true })); process.kill(process.pid, 'SIGKILL'); }
        const a = await ctx.executors.askGate(ref.id, m.ask.call).catch((e) => ({ allow: false, reason: String(e.message) }));
        s.write(JSON.stringify({ answer: { id: m.ask.id, ...a } }) + '\\n');
      }
    };
    s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); void got(m); } });
  });
  const tell = (ref: any, o: unknown) => { const c = conns.get(ref.id); if (!c) throw new Error('not connected'); c.write(JSON.stringify(o) + '\\n'); };
  ctx.executors.provide('standin', {
    check: async () => (flags().problem ? { ok: false, problem: 'not signed in' } : { ok: true, version: '1.2.3' }),
    launchSpec: async (s) => { fs.writeFileSync(${JSON.stringify(join(root, 'spec.json'))}, JSON.stringify(s)); return { command: process.execPath, args: [${JSON.stringify(AGENT)}, s.socket], env: flags().fail ? { FAIL: '1' } : { STANDIN: "it's" } }; },
    open: async (s) => { if (flags().slowOpen) await nap(1500); for (let i = 0; ; i++) { try { return await connect(s); } catch (e) { if (i > 60) throw new Error('it does not listen'); await nap(50); } } },
    send: async (r, text) => tell(r, { say: text }),
    interrupt: async (r) => tell(r, { stop: true }),
    terminal: async () => flags().terminal ?? null,
    close: async (r) => { const c = conns.get(r.id); conns.delete(r.id); c?.end(); },
  });
  while (flags().hold) await nap(50);
  for (const s of await ctx.executors.live()) await connect(s);`);
plugin('other', 'second', 'Second', `${COMMON}
  const no = async () => { throw new Error('nothing here'); };
  ctx.executors.provide('second', { check: no, launchSpec: no, open: no, send: no, interrupt: no, close: no } as any);`);

// ---------- a throwaway workspace ----------
const { config } = await import('../../src/config.ts');
const origin = join(root, 'origin.git'), repo = join(root, 'ws');
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin]);
execFileSync('git', ['init', '-q', '-b', 'master', repo]);
writeFileSync(join(repo, 'a.txt'), '1'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'one');
git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', 'origin', 'master');
Object.assign(config.workspace, { repo, base: 'origin/master', taskRoot: join(root, 'tasks') });

const { db, now } = await import('../../src/db.ts');
const gate = await import('../../src/gate.ts');
const sessions = await import('../../src/sessions.ts');
const tasks = await import('../../src/tasks.ts');
const x = await import('../../src/core/executors.ts');
const ext = await import('../../src/core/extensions.ts');
const { keptFor } = await import('../../src/core/conversations.ts');
const { pruneSessionFiles, runRetention } = await import('../../src/core/retention.ts');
await (await import('../../src/core/plugins.ts')).startPlugins((await import('../../src/plugins/index.ts')).BUILT_IN);
ext.loadExtensions({ log: () => undefined, roots: [{ dir: join(root, 'p'), builtIn: false }], tune: { pingMs: 200, restartMs: [50, 50, 50], group: (id) => id } });

const cards = (task: string) => db.prepare("SELECT id FROM actions WHERE task = ? AND state = 'pending'").all(task) as { id: string }[];
const allCards = () => (db.prepare('SELECT count(*) AS n FROM actions').get() as { n: number }).n;
const ps = () => execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => !!m).map((m) => ({ pid: m[1]!, ppid: m[2]!, cmd: m[3]! }));

try {
  // ---------- 1. the gate's reading of a step ----------
  const cwd = join(root, 'work');
  const calls = (c: unknown) => x.gateCalls(c as never, cwd);
  assert.deepEqual(calls({ kind: 'command', command: 'ls', cwd: 'sub' }), [{ tool: 'Bash', input: { command: 'ls' }, cwd: join(cwd, 'sub') }]);
  assert.deepEqual(calls({ kind: 'files', changes: [{ path: 'a', op: 'add', text: 'A' }, { path: '/b', op: 'update', text: 'B' }, { path: "it's", op: 'delete', text: '' }, { path: 'c', op: 'update', text: 'C', moveTo: '../d' }] }), [
    { tool: 'Write', input: { file_path: join(cwd, 'a'), content: 'A' }, cwd },
    { tool: 'Edit', input: { file_path: '/b', old_string: '', new_string: 'B' }, cwd },
    { tool: 'Bash', input: { command: `rm -- '${cwd}/it'\\''s'` }, cwd },
    { tool: 'Bash', input: { command: `rm -- '${cwd}/c'` }, cwd }, { tool: 'Write', input: { file_path: join(root, 'd'), content: 'C' }, cwd },
  ]);
  assert.deepEqual(calls({ kind: 'tool', server: 'slack', tool: 'post', input: { a: 1 } }), [{ tool: 'mcp__slack__post', input: { a: 1 }, cwd }]);
  for (const bad of [null, {}, { kind: 'command' }, { kind: 'command', command: ' ' }, { kind: 'command', command: ['ls'] }, { kind: 'command', command: 'a\0b' }, { kind: 'files', changes: [] }, { kind: 'files', changes: [{ path: '', op: 'add', text: '' }] },
    { kind: 'files', changes: [{ path: 'a', op: 'chmod', text: '' }] }, { kind: 'files', changes: [{ path: 'a', op: 'add' }] }, { kind: 'tool', server: 'a__b', tool: 'c', input: {} }, { kind: 'tool', server: 'a', tool: 'b c', input: {} }, { kind: 'tool', server: 'a', tool: 'b', input: 'x' }, { kind: 'network', host: 'a' }]) assert.throws(() => calls(bad), `${JSON.stringify(bad)} is refused`);

  db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at, tags, executor) VALUES ('M-1', 1, 't', 'g', 'code', 'running', 'today', ?, ?, '[]', 'standin')").run(now(), now());
  const mk = (id: string, executor: string, role = 'worker') => db.prepare("INSERT INTO sessions (id, task, role, cwd, target, state, title, transcript, last_text, created_at, updated_at, executor) VALUES (?, 'M-1', ?, ?, NULL, 'idle', 's', NULL, '', ?, ?, ?)").run(id, role, repo, now(), now(), executor);
  const S = '00000000-0000-4000-8000-000000000001', S3 = S.replace(/1$/, '3');
  mk(S, 'standin'); mk(S3, 'standin', 'retired');
  const ask = (c: unknown, id = S) => x.askGate(sessions.sessionRow(id)!, c as never);
  assert.deepEqual(await ask({ kind: 'command', command: 'git status' }), { allow: true });
  assert.deepEqual(await ask({ kind: 'files', changes: [{ path: 'notes.md', op: 'add', text: 'hi' }] }), { allow: true });
  assert.equal((await ask({ kind: 'command', command: 'git status' }, S3)).allow, false, 'a session that ended asks in vain');
  assert.equal(allCards(), 0, 'none of that made a card');
  const PUSH = `git -C ${repo} push origin feature-x`;
  const held = await ask({ kind: 'command', command: PUSH });
  assert.equal(held.allow, false);
  assert.equal(cards('M-1').length, 1, 'a push makes a card');
  assert.match(held.reason!, /A-\d+/);
  assert.equal((await ask({ kind: 'command', command: `/bin/zsh -lc '${PUSH}'` })).allow, false, 'nor inside a shell');
  assert.equal((await ask({ kind: 'files', changes: [{ path: 'ok.txt', op: 'add', text: 'x' }, { path: join(config.dataDir, 'lazywhale.db'), op: 'update', text: 'x' }] })).allow, false, "one bad file refuses the lot: LazyWhale's own data");
  assert.equal((await ask({ kind: 'tool', server: 'slack', tool: 'slack_send_message', input: { channel: 'C1', text: 'hello' } })).allow, false, 'a Slack message is held');
  assert.equal((await ask({ kind: 'nonsense' })).allow, false);
  // Typed input: only Ctrl-C and Ctrl-D pass by themselves. Halves of a command go on a card, never through.
  for (const t of ['', '\x03', '\x04']) assert.deepEqual(await ask({ kind: 'input', text: t }), { allow: true });
  for (const t of ['git pu', 'sh origin main\n', `${PUSH}\n`, 'print(1)\n', '\x03ls\n', 'ls\n']) assert.equal((await ask({ kind: 'input', text: t })).allow, false, `typing ${JSON.stringify(t)} waits`);
  step('1. the gate reads every kind of step, and refuses what it cannot read');

  // ---------- 2. a task on it ----------
  for (const t of ['actions', 'sessions', 'tasks']) db.prepare(`DELETE FROM ${t}`).run();
  ext.startExtensions();
  await until('the plugins', () => ext.extensionStatus().every((s) => s.state === 'running'));
  const list = await x.listExecutors();
  assert.equal(list[0]!.id, 'claude');
  assert.deepEqual(new Map(list.map((e) => [e.id, [e.title, e.version, e.problem]])), new Map<string, unknown>([['claude', ['Claude', null, null]], ['standin', ['Stand-in', '1.2.3', null]], ['second', ['Second', null, 'nothing here']]]));
  assert.equal(await x.executorUsage('standin'), null, 'an agent that cannot tell its use');
  await assert.rejects(x.executorUsage('nope'), /nope/);
  await assert.rejects(tasks.createBlankTask('nope'), /nope/);
  const t = await tasks.createBlankTask('standin');
  assert.equal(t.executor, 'standin');
  const worker = () => sessions.sessionsForTask(t.id).find((s) => s.role === 'worker')!;
  const s = await until('its session', () => { const w = worker(); return w?.target ? w : null; });
  assert.equal(s.executor, 'standin');
  assert.equal(s.state, 'idle', 'no kickoff: it waits');
  assert.equal(tasks.getTask(t.id)!.attach, null, 'nothing to attach to');
  assert.ok(await sessions.claudeRunning(s.id), 'its process runs');
  const spec = JSON.parse(readFileSync(join(root, 'spec.json'), 'utf8'));
  assert.equal(spec.id, s.id); assert.equal(spec.task, t.id);
  assert.match(spec.instructions, /opened this task by hand/);
  assert.equal(spec.mcp.env.LAZYWHALE_TASK, t.id);
  const secret = join(config.dataDir, 'hook-secret');
  if (existsSync(secret)) assert.ok(!JSON.stringify(spec).includes(readFileSync(secret, 'utf8').trim()), "LazyWhale's secret is not handed to the plugin");
  assert.equal(statSync(spec.home).mode & 0o777, 0o700, 'its folder is private');

  const say = (text: string) => sessions.sendMessage(s.id, text, { notify: false });
  const talk = () => x.messagesOf(s.id);
  const last = () => talk().filter((m) => m.role === 'assistant').at(-1)?.text ?? '';
  const idle = () => until('the turn to end', () => worker().state === 'idle');
  const turn = async (text: string) => { const n = talk().filter((m) => m.role === 'assistant').length; await say(text); await until(`an answer to ${text}`, () => talk().filter((m) => m.role === 'assistant').length > n); await idle(); return last(); };
  // Your first words, the way the page sends them.
  await tasks.sendToTask(t.id, 'hello there');
  await until('its answer', () => last() !== '');
  await idle();
  assert.match(last(), /^got: hello there/);
  assert.deepEqual(talk().map((m) => m.role), ['user', 'assistant']);
  assert.equal(talk()[0]!.text, 'hello there', 'the page shows what was typed, not what LazyWhale adds');
  assert.ok(worker().lastText?.startsWith('got: hello there'));
  await until('the first message to be the goal', () => (db.prepare('SELECT goal FROM tasks WHERE id = ?').get(t.id) as { goal: string }).goal === 'hello there');

  const wt = worker().cwd;
  assert.match(await turn(`run echo fine > ${wt}/made.txt && cat ${wt}/made.txt`), /^ran: fine/);
  assert.equal(readFileSync(join(wt, 'made.txt'), 'utf8'), 'fine\n');
  git(wt, 'branch', 'feature-x'); git(wt, 'branch', 'feature-y');
  const onRemote = (b: string) => git(origin, 'branch', '--list', b) !== '';
  const push = (b: string) => `run git -C ${wt} push origin ${b}`;
  assert.match(await turn(push('feature-x')), /^refused: /);
  assert.ok(!onRemote('feature-x'), 'the push did not run');
  const [card] = cards(t.id);
  assert.ok(card, 'it is a card');
  const yes = await gate.decide(card.id, 'approve');
  assert.ok(yes.ok, yes.error);
  await until("LazyWhale's word that it was approved", () => talk().some((m) => m.role === 'user' && m.text.includes(card.id)));
  await idle();
  assert.match(await turn(push('feature-y')), /^refused: /, 'the approval is not for another branch');
  assert.ok(!onRemote('feature-y'));
  assert.match(await turn(push('feature-x')), /^ran: /);
  assert.ok(onRemote('feature-x'), 'the approved push ran');
  assert.equal((db.prepare('SELECT state FROM actions WHERE id = ?').get(card.id) as { state: string }).state, 'executed', 'and its card says so');
  await say('slow');
  assert.equal(worker().state, 'working');
  await sessions.interrupt(s.id);
  await idle();
  // Words written while the agent still starts wait for it, and do not start a second one.
  flags({ slowOpen: true });
  const early = await tasks.createBlankTask('standin');
  const its = await until('its session', () => sessions.sessionsForTask(early.id).find((w) => w.role === 'worker'));
  assert.equal(sessions.sessionRow(its.id)!.target, null, 'it is still starting');
  await Promise.all([sessions.sendMessage(its.id, 'early one', { notify: false }), sessions.sendMessage(its.id, 'early two', { notify: false })]);
  flags({});
  const said = () => x.messagesOf(its.id).map((m) => m.text).join('\n');
  await until('both to be heard', () => /got: early one/.test(said()) && /got: early two/.test(said()));
  assert.equal(execFileSync('tmux', ['-L', SOCK, 'list-windows', '-a', '-F', '#W'], { encoding: 'utf8' }).split('\n').filter((w) => w === `agent-${its.id.slice(0, 6)}`).length, 1, 'one agent runs');
  await sessions.endForeign(early.id);
  step('2. a task: conversation, steps through the gate; early words wait for the start');

  // ---------- 3. what goes wrong never runs a step ----------
  const plug = (name: string, cmd: string, a: unknown) => ext.callPlugin(name, 'command', cmd, a) as Promise<unknown>;
  await assert.rejects(plug('test.other', 'gate', { session: s.id, call: { kind: 'command', command: 'ls' } }), /not a session of test\.other/);
  await assert.rejects(plug('test.other', 'event', { session: s.id, event: { kind: 'idle' } }), /not a session of test\.other/);
  await assert.rejects(plug('test.agent', 'event', { session: s.id, event: { kind: 'takeover' } }), /unknown event/);
  // A sandboxed agent's plugin cannot say that a step runs outside: only LazyWhale's own tool does that.
  const BOXED = '00000000-0000-4000-8000-00000000000b';
  db.prepare("INSERT INTO sessions (id, task, role, cwd, target, state, title, transcript, last_text, created_at, updated_at, executor) VALUES (?, ?, 'helper', ?, NULL, 'idle', 's', NULL, '', ?, ?, 'second')").run(BOXED, t.id, s.cwd, now(), now());
  const out = await plug('test.other', 'gate', { session: BOXED, call: { kind: 'command', command: PUSH, outside: true } }) as { allow: boolean; reason: string };
  assert.equal(out.allow, false);
  assert.match(out.reason, /your sandbox has no network/);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(BOXED);
  assert.match(await turn('ask {"kind":"command","command":["ls"]}'), /"allow":false/);
  const status = () => ext.extensionStatus().find((p) => p.id === 'test.agent')!;
  const pid = status().pid;
  const crashed = join(wt, 'crashed.txt');
  flags({ crashOnAsk: true });
  await say(`run touch ${crashed}`);
  await until('the plugin to be gone', () => status().pid !== pid && readFileSync(FLAGS, 'utf8').includes('hold'));
  await sleep(500);
  assert.ok(!existsSync(crashed), 'nobody answered: it did not run');
  // Back again, it finds the session, is asked again and the turn goes on.
  flags({});
  await until('the turn to go on', () => existsSync(crashed));
  await idle();
  assert.ok(await sessions.claudeRunning(s.id), 'the agent was not touched');
  step('3. a crash, a broken question, a stranger: nothing runs');

  // ---------- 4. sleep, wake, death, a failed start ----------
  await turn('bg');
  const agentPid = () => ps().find((p) => p.cmd.includes(AGENT) && p.cmd.includes(spec.socket) && !p.cmd.includes('zsh'))?.pid;
  const agent = await until('the agent', agentPid);
  const kid = ps().find((p) => p.ppid === agent && p.cmd.startsWith('sleep'))?.pid;
  assert.ok(kid, 'its background command runs');
  assert.ok(x.execWork(ps(), s.id), 'which counts as work');
  const alive = (p: string) => { try { process.kill(Number(p), 0); return true; } catch { return false; } };
  await tasks.sleepTask(t.id);
  assert.ok(sessions.isAsleep(s.id));
  assert.ok(!alive(agent) && !alive(kid), 'the agent and what it started are gone');
  assert.ok(!existsSync(spec.socket), 'and its socket');
  const before = talk().length;
  assert.match(await turn('back again'), /^got: back again/);
  assert.ok(talk().length > before && talk()[0]!.text === 'hello there', 'the same conversation');
  assert.ok(!sessions.isAsleep(s.id));
  await say('die');
  await until('its end is noticed', () => worker().state === 'stopped');
  assert.ok(talk().some((m) => m.role === 'note' && /gone/.test(m.text)));
  assert.match(await turn('still there?'), /^got: still there/);

  const count = () => (db.prepare('SELECT count(*) AS n FROM sessions').get() as { n: number }).n;
  const had = count();
  const start = (executor = 'standin') => sessions.startSession({ task: null, cwd: repo, title: 'x', executor });
  flags({ problem: true });
  await assert.rejects(start(), /not signed in|尚未登录/);
  flags({ fail: true });
  let t0 = Date.now();
  await assert.rejects(start(), (e: Error) => /no licence found/.test(e.message) && /code 3|代码 3/.test(e.message), 'with what the agent said, and its code');
  assert.ok(Date.now() - t0 < 6000, 'at once, not after the time a slow start may take');
  flags({});
  // tmux says the window is made, and it is gone again (its server died with it): tried once more, then said.
  const shim = join(root, 'shim'), LOST = join(root, 'lost'), real = execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  mkdirSync(shim);
  writeFileSync(join(shim, 'tmux'), `#!/bin/sh
"${real}" "$@"; code=$?
n=$(cat ${LOST} 2>/dev/null || echo 0)
case "$*" in *new-session*agent-*|*new-window*agent-*) if [ "$n" -gt 0 ]; then echo $((n-1)) > ${LOST}; "${real}" -L ${SOCK} kill-server; fi;; esac
exit $code
`, { mode: 0o755 });
  const sh = await import('../../src/sh.ts');
  assert.equal((await sh.run(join(shim, 'tmux'), ['-V'])).code, 0);
  const tm = await import('../../src/tmux.ts');
  tm.useProgram(join(shim, 'tmux'));
  writeFileSync(LOST, '2'); t0 = Date.now();
  await assert.rejects(start(), /closed by itself|自己关掉了/);
  assert.ok(Date.now() - t0 < 8000);
  assert.equal(readFileSync(LOST, 'utf8').trim(), '0', 'it was tried twice');
  writeFileSync(LOST, '1');
  const second = await start();
  assert.ok(second.id, 'the second try worked');
  tm.useProgram('tmux');
  await sessions.retireSession(second.id);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(second.id);
  assert.equal(count(), had, 'no session is left of a failed start');
  assert.ok(!ps().some((p) => p.cmd.includes('.run.zsh') && p.cmd.includes(config.dataDir) && !p.cmd.includes(s.id)), 'nor a process');
  await assert.rejects(start('gone'), /not on; turn it on|没有打开/);
  step('4. sleep, wake, death, failed starts');

  // ---------- 5. the page's terminal ----------
  const { agentSession, agentTerminal } = await import('../../src/agentTerminal.ts');
  assert.equal(agentSession(`agent:${s.id}`), s.id);
  for (const bad of ['main:1', 'agent:', `agent:${s.id};ls`, `x agent:${s.id}`]) assert.equal(agentSession(bad), null);
  let seen = '', ended = 0;
  const show = (session: string) => { seen = ''; ended = 0; return agentTerminal({ session, size: () => ({ cols: 80, rows: 20 }), out: (d) => { seen += d; }, ended: () => { ended++; }, over: () => false }); };
  assert.equal(await show('no-such'), null);
  assert.equal(await show(S3), null, 'a session that ended has none');
  process.env.SOME_KEY = 'of-the-user';
  flags({ terminal: { command: '/bin/sh', args: ['-c', 'echo "own:$MARK:$SOME_KEY:"; read x; echo "typed $x"'], env: { MARK: 'here' }, cwd: wt } });
  const own = (await show(s.id))!;
  await until('its own program', () => seen.includes('own:here::'));
  own.write('abc\r');
  await until('its end', () => seen.includes('typed abc') && ended === 1);
  own.kill();
  for (const bad of [{ command: 'sh', args: [] }, { command: '/bin/sh', args: [], env: { 'A;B': 'x' } }, { command: '/bin/sh', args: [], cwd: 'here' }, null]) {
    flags({ terminal: bad });
    const talked = (await show(s.id))!;
    assert.ok(seen.includes('hello there') && seen.includes('\x1b[?2004h'), 'the conversation instead');
    talked.kill();
  }
  flags({});
  const typed = (await show(s.id))!;
  typed.write('from the terminal\r');
  await until('its answer, on the terminal too', () => seen.includes('got: ') && /got: .*from the terminal/.test(last()) && seen.slice(seen.lastIndexOf('got: ')).includes('from the terminal'));
  await idle();
  typed.write('slow\r');
  await until('it to work', () => worker().state === 'working');
  typed.write('\x1b');
  await idle();
  typed.kill();
  const was = seen;
  await turn('nobody looks');
  assert.equal(seen, was, 'a closed one is told nothing');
  // Words typed in the agent's own program come as an event: a message of the user's, and the session works.
  await plug('test.agent', 'event', { session: s.id, event: { kind: 'message', role: 'user', text: 'typed over there' } });
  assert.equal(talk().at(-1)!.role, 'user');
  assert.equal(worker().state, 'working');
  await plug('test.agent', 'event', { session: s.id, event: { kind: 'idle' } });
  await idle();
  step("5. the page's terminal: its own program, or the conversation");

  // ---------- 6. cleaned up and opened again ----------
  await tasks.teardown(t.id, { force: true });
  assert.equal(tasks.getTask(t.id)!.state, 'archived');
  assert.ok(!agentPid(), 'cleaning up ends the agent');
  // It comes back on the agent that is in use now (core/inUse.ts), here the one it ran on.
  await (await import('../../src/core/inUse.ts')).use('standin');
  const back = await tasks.reopenArchived(t.id, 'one more thing');
  assert.ok(back.ok && back.resumed, JSON.stringify(back));
  await until('its answer', () => last().includes('one more thing'));
  assert.equal(worker().id, s.id, 'the same session');
  assert.equal(talk()[0]!.text, 'hello there');
  await idle();
  await tasks.teardown(t.id, { force: true });
  assert.ok(pruneSessionFiles(Date.now() + 40 * 86400_000) > 0);
  assert.deepEqual(readdirSync(join(config.dataDir, 'sessions')).filter((f) => f.startsWith(s.id)), [], 'its scripts and sandbox rules are gone with the task');
  await runRetention(Date.now() + 4000 * 86400_000);
  assert.equal(talk()[0]!.text, 'hello there', 'its conversation stays, however long ago it was');
  assert.equal(keptFor(t.id)?.count, 1, 'and is written out as a file');
  step('6. cleaned up, opened again, kept for good');
  console.log('executors: all passed');
} finally {
  await ext.stopExtensions();
  try { execFileSync('tmux', ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* none */ }
  rmSync(root, { recursive: true, force: true });
}
process.exit(0);
