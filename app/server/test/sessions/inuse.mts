// needs: {"config":{"signals":{"notify":false},"update":{"enabled":false}},"claude":"fake"}
/*
 * The one choice of what does the work, and a task going on with another agent (core/inUse.ts, core/handover.ts,
 * tasks.ts handOver, docs/MODEL-ACCESS.md). Two stand-in agents from a plugin and a stand-in Claude Code run in real tmux
 * windows; every step goes through the real gate. No model, no network:
 * 1. What a new agent is told: the end of the conversation, the whole of it in a file git does not see, no keys in it.
 * 2. The choice: Claude at first, only what is ready can be chosen, new tasks run on it.
 * 3. A change: a busy task finishes its turn on the old agent; the next message goes to the new one, with the conversation;
 *    the page shows one conversation; the waiting card stays and its approval reaches the new agent. Messages sent
 *    together start one session, not two.
 * 4. An agent that cannot start costs nothing: the old session goes on.
 * 5. To Claude Code and back.
 * 6. No quota left: one question, one answer, and the task that was cut short goes on by itself; or by itself at once.
 * 7. Every state follows: kept awake, asleep, at work with only a command in the background; what was written during a reply
 *    waits for its end and goes once, to the chosen one, or stays with the reason when that one cannot start.
 *
 *   npm test -- inuse
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const CLAUDE_BIN = process.env.LAZYWHALE_CLAUDE ?? '';
if (!CLAUDE_BIN.endsWith('/fake-claude')) throw new Error('run with LAZYWHALE_CLAUDE set to a fake-claude path');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lw-inuse-')));
process.env.LAZYWHALE_CLAUDE_HOME = join(root, 'home', '.claude'); process.env.LAZYWHALE_CLAUDE_JSON = join(root, 'home', '.claude.json');
const projects = process.env.LAZYWHALE_CLAUDE_PROJECTS = join(root, 'home', '.claude', 'projects');
mkdirSync(projects, { recursive: true });
const step = (s: string) => console.log(`ok  ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (v) return v as NonNullable<T>; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(50); }
}

// ---------- the stand-in agents ----------
// A line in: {say} or {answer}. The first line of a message is a step, what is told at a handover aside (`run <command>`, `slow`, `limit`, `done`).
const AGENT = join(root, 'agent.mjs');
writeFileSync(AGENT, `
import net from 'node:net';
let c = null, n = 0; const waiting = new Map();
const out = (o) => c?.write(JSON.stringify(o) + '\\n'), ev = (event) => out({ event });
async function turn(text) {
  ev({ kind: 'working' });
  const last = text.split('</lazywhale-handover>').at(-1).trim().split('\\n')[0]; let reply = 'got: ' + last;
  if (last === 'slow') return;
  if (last === 'limit') { ev({ kind: 'limit', text: 'usage limit' }); ev({ kind: 'idle', text: '' }); return; }
  if (last.startsWith('run ')) {
    const call = { kind: 'command', command: last.slice(4) };
    const a = await new Promise((r) => { waiting.set(++n, r); out({ ask: { id: n, call } }); });
    reply = a.allow ? 'allowed' : 'refused: ' + a.reason;
  }
  ev({ kind: 'message', role: 'assistant', text: reply }); ev({ kind: 'idle', text: reply });
}
net.createServer((s) => { c = s; let buf = ''; out({ hello: 1 }); s.on('error', () => {});
  s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (m.say !== undefined) void turn(m.say); if (m.answer) waiting.get(m.answer.id)?.(m.answer); if (m.stop) ev({ kind: 'idle', text: 'stopped' }); } });
}).listen(process.argv[2]);
`);
const FLAGS = join(root, 'flags.json'), GOT = join(root, 'got.jsonl');
const flags = (o: Record<string, unknown>) => writeFileSync(FLAGS, JSON.stringify(o));
flags({}); writeFileSync(GOT, '');
/** What was really sent to an agent, in order. */
const got = () => readFileSync(GOT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { agent: string; session: string; text: string });
for (const [id, title] of [['alpha', 'Alpha'], ['beta', 'Beta']] as const) {
  const d = join(root, 'p', id);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name: id, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.0' }, lazywhale: { id: `test.${id}`, displayName: { en: title, zh: title }, description: { en: 'x', zh: 'x' }, activationEvents: ['onStartup'], permissions: ['executors.provide'], contributes: { executors: [{ id, title }] } } }));
  writeFileSync(join(d, 'index.ts'), `import { definePlugin } from '@lazywhale/plugin-sdk';
import fs from 'node:fs'; import net from 'node:net';
export default definePlugin({ async activate(ctx) {
  const flags = () => JSON.parse(fs.readFileSync(${JSON.stringify(FLAGS)}, 'utf8')), nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const conns = new Map<string, net.Socket>();
  const connect = (ref: any) => new Promise<void>((ok, no) => {
    const s = net.connect(ref.socket); let buf = '';
    s.on('error', no); s.on('close', () => conns.delete(ref.id));
    s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); void (async () => {
      if (m.hello) { conns.set(ref.id, s); ok(); }
      if (m.event) await ctx.executors.event(ref.id, m.event);
      if (m.ask) s.write(JSON.stringify({ answer: { id: m.ask.id, ...await ctx.executors.askGate(ref.id, m.ask.call) } }) + '\\n');
    })(); } });
  });
  const tell = (ref: any, o: unknown) => { const c = conns.get(ref.id); if (!c) throw new Error('not connected'); c.write(JSON.stringify(o) + '\\n'); };
  ctx.executors.provide('${id}', {
    check: async () => (flags().${id} ? { ok: false, problem: flags().${id}, ...(/^set up first/.test(flags().${id}) ? { need: 'signIn' } : {}) } : { ok: true, version: '1.0.0' }),
    launchSpec: async (s) => ({ command: process.execPath, args: [${JSON.stringify(AGENT)}, s.socket], env: {} }),
    open: async (s) => { for (let i = 0; ; i++) { try { return await connect(s); } catch (e) { if (i > 100) throw e; await nap(50); } } },
    send: async (r, text) => { fs.appendFileSync(${JSON.stringify(GOT)}, JSON.stringify({ agent: '${id}', session: r.id, text }) + '\\n'); tell(r, { say: text }); },
    interrupt: async (r) => tell(r, { stop: true }),
    close: async (r) => { conns.get(r.id)?.end(); conns.delete(r.id); },
  });
} });`);
}

// Claude Code: shows its prompt line, writes its transcript, answers every prompt, leaves on /exit.
const fake = join(root, 'claude.mjs');
writeFileSync(fake, `
import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), at = (k) => { const i = a.indexOf(k); return i < 0 ? null : a[i + 1]; };
const id = at('--session-id') ?? at('--resume');
const file = path.join(${JSON.stringify(projects)}, process.cwd().replace(/[/.]/g, '-'), id + '.jsonl');
fs.mkdirSync(path.dirname(file), { recursive: true });
const put = (type, content) => fs.appendFileSync(file, JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\\n');
const say = (text) => { put('user', text); if (text === 'limit') return put('assistant', [{ type: 'text', text: "You've hit your weekly limit · resets 5pm" }]); put('assistant', [{ type: 'text', text: 'claude: ' + text.split('</lazywhale-handover>').at(-1).trim().split('\\n')[0] }]); };
const screen = () => process.stdout.write('\\x1b[2J\\x1b[H\\n❯ \\n  ? for shortcuts\\n');
// Its first prompt stands just before --settings (sessions.ts launch).
const k = a.indexOf('--settings'); if (at('--session-id') && k > 1 && !a[k - 2].startsWith('--')) say(a[k - 1]);
process.stdin.setRawMode(true); screen();
let buf = '';
process.stdin.on('data', (d) => { buf += d.toString('utf8').replace(/\\x1b\\[20[01]~/g, '').replace(/\\x1b/g, '');
  if (!/[\\r]$/.test(buf)) return; const t = buf.replace(/\\r/g, '\\n').trim(); buf = ''; if (t === '/exit') process.exit(0); if (t) say(t); screen(); });
`);
mkdirSync(join(CLAUDE_BIN, '..'), { recursive: true });
writeFileSync(CLAUDE_BIN, `#!/bin/sh\ncase "$*" in *--session-id*|*--resume*) exec "${process.execPath}" "${fake}" "$@";; esac\nexit 1\n`);
chmodSync(CLAUDE_BIN, 0o755);

// ---------- a throwaway workspace ----------
const { config } = await import('../../src/config.ts');
const origin = join(root, 'origin.git'), repo = join(root, 'ws');
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin]);
execFileSync('git', ['init', '-q', '-b', 'master', repo]);
writeFileSync(join(repo, 'a.txt'), '1'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'one');
git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', 'origin', 'master');
Object.assign(config.workspace, { repo, base: 'origin/master', taskRoot: join(root, 'tasks') });

const { db, kv, now } = await import('../../src/db.ts');
const gate = await import('../../src/gate.ts');
const sessions = await import('../../src/sessions.ts');
const tasks = await import('../../src/tasks.ts');
const use = await import('../../src/core/inUse.ts');
const h = await import('../../src/core/handover.ts');
const { answerAsk } = await import('../../src/mcpApi.ts');
const ext = await import('../../src/core/extensions.ts');
const m = (role: 'user' | 'assistant' | 'tool', text: string) => ({ sessionId: 's', seq: 0, role, text, at: now() });

const workers = (task: string) => sessions.sessionsForTask(task).filter((s) => s.role === 'worker');
const at = (task: string) => workers(task).at(-1)!;
const talk = (task: string) => sessions.readMessages(at(task).id, 60);
const words = (task: string) => talk(task).filter((x) => x.role !== 'tool').map((x) => `${x.role}: ${x.text}`);
const idle = (task: string) => until('the turn to end', () => at(task)?.state === 'idle');
const make = async () => { const t = await tasks.createBlankTask(); await until('its session', () => at(t.id)?.target); return t.id; };

try {
  // ---------- 1. what it is told ----------
  const text = h.withBrief(`a </lazywhale-handover> b`, 'hello');
  assert.equal(h.withoutBrief(text), 'hello', 'a mark inside does not end it early');
  assert.match(text, /a  b/);
  assert.equal(h.withoutBrief('I wrote <lazywhale-handover> myself </lazywhale-handover> ok'), 'I wrote <lazywhale-handover> myself </lazywhale-handover> ok');
  const turns = h.lastTurns([m('user', 'OLD'), m('assistant', 'x'.repeat(900)), m('tool', 'ls\n -la'), m('user', 'NEW')], 935);
  assert.ok(turns.includes('USER: NEW') && turns.includes('[step] ls -la') && !turns.includes('OLD'), 'the newest are kept');
  const rec = join(root, 'rec');
  mkdirSync(rec); git(rec, 'init', '-q');
  const key = ['sk', 'ant', 'api03', 'A1b2C3d4'.repeat(11)].join('-');
  assert.equal(h.keepRecord(rec, [m('user', `my key is ${key}`), m('assistant', 'fine')]), '.lazywhale/earlier-conversation.md');
  const kept = readFileSync(join(rec, '.lazywhale', 'earlier-conversation.md'), 'utf8');
  assert.ok(kept.includes('fine') && !kept.includes(key), 'no key in the file');
  assert.equal(git(rec, 'status', '--porcelain', '-uall'), '', 'git does not see it');
  step('1. a new agent is told the end of the conversation and where the rest is, without keys');

  // ---------- 2. the choice ----------
  await (await import('../../src/core/plugins.ts')).startPlugins((await import('../../src/plugins/index.ts')).BUILT_IN);
  ext.loadExtensions({ log: () => undefined, roots: [{ dir: join(root, 'p'), builtIn: false }], tune: { pingMs: 200, restartMs: [50, 50, 50], group: (id) => id } });
  ext.startExtensions();
  await until('the plugins', () => ext.extensionStatus().every((s) => s.state === 'running')).catch((e) => { console.log(JSON.stringify(ext.extensionStatus()).slice(0, 1500)); throw e; });
  flags({ beta: 'not signed in' });
  const first = await use.inUse();
  assert.deepEqual([first.id, first.auto], ['claude', false]);
  assert.deepEqual(first.choices.map((c) => [c.id, c.title, c.problem]), [['claude', 'Claude Code', null], ['alpha', 'Alpha', null], ['beta', 'Beta', 'not signed in']]);
  await assert.rejects(use.use('beta'), /not signed in/);
  await assert.rejects(use.use('nope'));
  assert.equal(use.chosen(), 'claude');
  flags({});
  await use.use('alpha');
  const t = await make();
  assert.equal(at(t).executor, 'alpha', 'a new task runs on the chosen one');
  step('2. only what is ready can be chosen, and new tasks run on it');

  // ---------- 3. a change ----------
  await tasks.sendToTask(t, 'paint it blue'); await idle(t);
  const PUSH = `git -C ${repo} push origin feature-x`;
  await tasks.sendToTask(t, `run ${PUSH}`); await idle(t);
  const card = (db.prepare("SELECT id FROM actions WHERE task = ? AND state = 'pending'").get(t) as { id: string }).id;
  await tasks.sendToTask(t, 'slow');
  const old = at(t).id;
  await use.use('beta');
  await sleep(300);
  assert.equal(at(t).id, old, 'nothing happens to a busy one');
  const before = got().length;
  await tasks.sendToTask(t, 'now green');
  assert.equal(at(t).id, old, 'the reply ends where it began');
  assert.equal(got().length, before, 'and what is written meanwhile does not go into it');
  assert.deepEqual([at(t).kept?.to, at(t).kept?.said.map((x) => x.text)], ['Beta', ['now green']], 'the page says who gets it');
  await sessions.interrupt(old);
  await until('the old session to end', () => !workers(t).some((x) => x.id === old));
  await tasks.sendToTask(t, 'and quick');
  await until('both messages', () => got().length >= before + 2);
  await idle(t);
  assert.equal(got().length, before + 2, 'each went once');
  const s = at(t);
  assert.equal(s.executor, 'beta');
  assert.equal(workers(t).length, 1); assert.equal(sessions.sessionsForTask(t).length, 2, 'two messages at once: one new session');
  const sent = got().filter((x) => x.session === s.id);
  assert.equal(sent.length, 2);
  const told = sent[0]!.text;
  for (const part of ['take this task over from another agent (Alpha)', 'USER: paint it blue', 'AGENT: got: paint it blue', card, PUSH, '.lazywhale/earlier-conversation.md']) assert.ok(told.includes(part), `it is told: ${part}`);
  assert.ok(!sent[1]!.text.includes('take this task over'), 'once');
  const w = words(t);
  assert.ok(!w.some((x) => x.includes('take this task over')), 'the page does not show what only the agent reads');
  const line = w.indexOf('note: Beta goes on from here');
  assert.ok(line > w.indexOf('user: paint it blue') && w.indexOf('user: paint it blue') >= 0, 'what was said before is still there, then the line');
  assert.ok([w.indexOf('user: now green'), w.indexOf('user: and quick')].every((i) => i > line), 'then the new messages');
  const seqs = talk(t).map((x) => x.seq);
  assert.deepEqual(seqs, [...new Set(seqs)].sort((a, b) => a - b), 'in one order the page can keep');
  assert.ok(existsSync(join(s.cwd, '.lazywhale', 'earlier-conversation.md')));
  // The card: still there; approved, the new agent is told and its call goes through.
  await gate.decide(card, 'approve');
  const call = await until('the approval', () => got().find((x) => x.session === s.id && x.text.includes(`action ${card}`) && x.text.includes('is approved')));
  assert.ok(call.text.includes(PUSH)); await idle(t);
  await tasks.sendToTask(t, `run ${PUSH}`); await idle(t);
  assert.equal(talk(t).at(-1)!.text, 'allowed', 'the approved step is done by the new agent');
  // What still knows the old session by its number reaches the new one.
  await sessions.sendOrQueue(old, 'LazyWhale: late word', { notify: false });
  assert.equal(got().at(-1)!.session, s.id); await idle(t);
  step('3. the task goes on with the other agent: same conversation, same card, one session');

  // ---------- 4. one that cannot start ----------
  await use.use('alpha');
  flags({ alpha: 'signed out' });
  await assert.rejects(tasks.sendToTask(t, 'hello?'), /signed out/);
  assert.equal(at(t).id, s.id); assert.equal(at(t).state, 'idle', 'the old session is as it was');
  flags({});
  await use.use('beta');
  await tasks.sendToTask(t, 'still there?'); await idle(t);
  assert.equal(at(t).id, s.id, 'changed back: nothing to change');
  // LazyWhale ended between the two sessions: at the next start the task has its old one again.
  db.prepare("UPDATE sessions SET role = 'retired' WHERE id = ?").run(s.id); kv.set('inUse.half', { [t]: s.id });
  tasks.mendHandOvers();
  assert.equal(at(t).id, s.id);
  assert.equal(talk(t).at(-1)!.text, 'got: still there?');
  step('4. an agent that cannot start costs the task nothing');

  // ---------- 5. Claude Code ----------
  await use.use('claude');
  await tasks.sendToTask(t, 'over to claude');
  const c = at(t);
  assert.equal(c.executor, 'claude');
  await until('its first answer', () => words(t).includes('assistant: claude: over to claude'));
  assert.ok(words(t).includes('user: over to claude') && words(t).includes('note: Claude Code goes on from here') && words(t).includes('user: paint it blue'), 'two changes, one conversation');
  assert.ok(!words(t).some((x) => x.includes('take this task over')));
  const raw = readFileSync((db.prepare('SELECT transcript FROM sessions WHERE id = ?').get(c.id) as { transcript: string }).transcript, 'utf8');
  assert.ok(raw.includes('take this task over from another agent (Beta)') && raw.includes('USER: paint it blue'));
  await sessions.onHook('Stop', { session_id: c.id, last_assistant_message: 'claude: over to claude' });
  await use.use('alpha');
  await tasks.sendToTask(t, 'and back'); await idle(t);
  assert.equal(at(t).executor, 'alpha');
  assert.ok(got().at(-1)!.text.includes('AGENT: claude: over to claude'), 'what Claude said goes along');
  assert.equal(await sessions.claudeRunning(c.id), false, 'its process ended');
  step('5. to Claude Code and back');

  // ---------- 6. nothing left ----------
  const asks = () => db.prepare("SELECT id, question, options FROM asks WHERE status = 'open' AND task IS NULL").all() as { id: string; question: string; options: string }[];
  await tasks.sendToTask(t, 'limit'); await idle(t);
  const q = await until('the question', () => asks()[0]);
  assert.match(q.question, /Alpha has no quota left/);
  assert.deepEqual((JSON.parse(q.options) as { label: string }[]).map((o) => o.label), ['Change to Claude Code', 'Change to Beta', 'Wait until it has quota again']);
  answerAsk(q.id, 'Change to Beta');
  await until('the task to go on by itself', () => at(t)?.executor === 'beta' && got().at(-1)!.text.includes('Carry on from where it stands'), 30_000);
  await idle(t);
  assert.equal(use.chosen(), 'beta');
  assert.equal(asks().length, 0);
  use.setAuto(true);
  await tasks.sendToTask(t, 'limit');
  // Alpha ran out a moment ago, so it is not the next one.
  await until('the change by itself', () => use.chosen() === 'claude', 30_000);
  assert.equal(asks().length, 0, 'nothing is asked');
  await until('it goes on there', () => at(t)?.executor === 'claude', 30_000);
  assert.ok(db.prepare("SELECT 1 FROM results WHERE title LIKE '%Claude Code is in use now%'").get(), 'it is said');
  // The same from Claude Code, whose refusal is only in its transcript.
  use.setAuto(false);
  const last = at(t).id;
  await until('its prompt', () => words(t).some((x) => x.startsWith('assistant: claude: LazyWhale: the agent that worked')));
  await sessions.onHook('Stop', { session_id: last, last_assistant_message: '' });
  await tasks.sendToTask(t, 'limit');
  await until('the refusal', () => words(t).at(-1)?.includes('hit your weekly limit'));
  await sessions.onHook('Stop', { session_id: last, last_assistant_message: '' });
  await use.use('alpha');
  await until('it goes on after Claude', () => at(t)?.executor === 'alpha' && got().at(-1)!.text.includes('Carry on from where it stands'), 30_000);
  await idle(t);
  step('6. with no quota left the user is asked once, or it changes by itself');

  // ---------- 7. every state ----------
  const chosenFor = (id: string) => (db.prepare('SELECT executor FROM tasks WHERE id = ?').get(id) as { executor: string }).executor;
  const SAY = async (text: string, by: string) => { const n = got().length; await tasks.sendToTask(t, text); if (by !== 'claude') await until(`"${text}" at ${by}`, () => got().length > n); assert.equal(at(t).executor, by, `"${text}" is for ${by}`); };
  const claudeDone = () => sessions.onHook('Stop', { session_id: at(t).id, last_assistant_message: 'done' });
  // Kept awake, in every direction; on Claude Code only a command of its own still runs.
  db.prepare('UPDATE tasks SET resident = 1 WHERE id = ?').run(t);
  await use.use('claude', true);
  await SAY('first of all: the word is heron', 'claude');
  await until('its answer', () => words(t).includes('assistant: claude: first of all: the word is heron'));
  await claudeDone();
  db.prepare("UPDATE sessions SET state = 'working' WHERE id = ?").run(at(t).id);
  const watcher = at(t).id;
  await use.use('beta', true);
  assert.equal(chosenFor(t), 'beta', 'kept awake: it follows too');
  await SAY('go on, beta', 'beta'); await idle(t);
  assert.equal(await sessions.claudeRunning(watcher), false, 'the old process does not stay beside it');
  const brief = got().at(-1)!.text;
  for (const part of ['the word is heron', 'kept awake', 'cron_list', 'CronCreate']) assert.ok(brief.includes(part), `a kept-awake task is told: ${part}`);
  await use.use('alpha', true); await SAY('go on, alpha', 'alpha'); await idle(t);
  assert.ok(got().at(-1)!.text.includes('the word is heron'), 'two changes later it is still known');
  // Asleep.
  await sessions.sleepSessions([at(t).id]);
  await use.use('beta', true); await SAY('awake again', 'beta'); await idle(t);
  db.prepare('UPDATE tasks SET resident = 0 WHERE id = ?').run(t);
  // Chosen and changed back during one reply: nothing waits, the same session goes on.
  await tasks.sendToTask(t, 'slow');
  const same = at(t).id;
  await use.use('alpha', true); await use.use('beta', true);
  await tasks.sendToTask(t, 'same one'); assert.equal(at(t).kept, undefined); await idle(t);
  assert.equal(at(t).id, same);
  // Written during a reply, and the chosen one cannot start: kept with the reason, said once, sent to nobody else.
  await tasks.sendToTask(t, 'slow');
  await use.use('alpha', true);
  await tasks.sendToTask(t, 'do not lose me');
  flags({ alpha: 'broken today' });
  const n7 = got().length;
  await sessions.interrupt(same);
  await until('the reason', () => at(t).kept?.problem);
  assert.match(at(t).kept!.problem!, /broken today/);
  for (let i = 0; i < 3; i++) await sessions.deliverQueued();
  assert.deepEqual([got().length, at(t).id, at(t).kept!.said.map((x) => x.text)], [n7, same, ['do not lose me']], 'it went to nobody');
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM events WHERE task = ? AND text LIKE '%broken today%'").get(t) as { n: number }).n, 1, 'said once');
  flags({});
  await use.use('alpha', true);
  await until('the kept message', () => got().length > n7); await idle(t);
  assert.deepEqual([got().length, at(t).executor, at(t).kept], [n7 + 1, 'alpha', undefined]);
  assert.equal(words(t).filter((x) => x === 'user: do not lose me').length, 1, 'once in the conversation');
  // A version before this one left some tasks on the old agent; the next start sets that right. One that is over is left as it was.
  const row = db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at, tags, resident, executor) VALUES (?, ?, 'watch', 'g', 'code', ?, 'today', ?, ?, '[]', 1, 'claude')");
  row.run('M-90', 90, 'running', now(), now()); row.run('M-91', 91, 'archived', now(), now());
  use.alignTasks();
  assert.deepEqual([chosenFor('M-90'), chosenFor('M-91')], ['alpha', 'claude']);
  step('7. every state follows, and what was written during a reply goes once, to the chosen one');

  // ---------- 8. the one in use cannot work until it is set up ----------
  use.settleMs.again = 50;
  const told8 = () => (db.prepare("SELECT COUNT(*) AS n FROM results WHERE body LIKE '%cannot be used on this Mac now%'").get() as { n: number }).n;
  const agentOf = (id: string) => (db.prepare('SELECT executor FROM tasks WHERE id = ?').get(id) as { executor: string }).executor;
  flags({ alpha: 'it starts again' });
  await use.settle();
  assert.equal(use.chosen(), 'alpha', 'a passing trouble changes nothing');
  flags({ alpha: 'set up first' });
  await use.settle();
  assert.equal(use.chosen(), 'alpha', 'the user chose it: what they write does not go to another one');
  await tasks.sendToTask(t, 'not elsewhere'); await idle(t);
  assert.equal(got().at(-1)!.agent, 'alpha');
  use.signedOut('alpha');
  await use.settle();
  assert.deepEqual([use.chosen(), agentOf(t), told8()], ['claude', 'claude', 1], 'signed out: the next one that works takes over, and it is said');
  const bin = process.env.LAZYWHALE_CLAUDE!;
  renameSync(bin, `${bin}.gone`);
  flags({ alpha: 'set up first', beta: 'set up first' });
  await use.settle();
  assert.equal(use.chosen(), 'claude', 'nothing else works: nothing to change to');
  flags({ alpha: 'set up first' });
  await use.settle();
  assert.deepEqual([use.chosen(), agentOf(t), agentOf('M-90'), told8()], ['beta', 'beta', 'beta', 2], 'Claude Code is gone: every task follows, one that is kept awake too');
  renameSync(`${bin}.gone`, bin);
  step('8. an agent that is not set up any more is left for one that works, unless the user chose it');
  console.log('inuse: all checks passed');
} finally {
  await ext.stopExtensions();
  try { execFileSync('tmux', ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* none */ }
  rmSync(root, { recursive: true, force: true });
}
process.exit(0);
