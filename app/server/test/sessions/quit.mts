// needs: {"config":{"signals":{"notify":false},"workspace":{"repo":"/nonexistent/repo","taskRoot":"$T/tasks"}},"claude":"fake","env":{"LAZYWHALE_PACE":"0.1"},"limit":120}
/*
 * "Quit" in the Mac app (core/leaving.ts onAppQuit, sessions.ts endAll) and a Mac that went down (pickUpCutOff), with a
 * fake `claude` in a throwaway tmux server; no model, no network:
 * 1. Only the app that started the server can quit it: one line on its input, heard at once; nothing without the app.
 * 2. Quit ends every session, what it started (also a command that ignores the closed window) and the tmux server.
 *    Nothing starts any more, not by a kept message either.
 * 3. Opened again: the task that was at work and the kept-awake one go on, told once to look at what is done; the quiet
 *    one stays asleep. The conversation is the same.
 * 4. The Mac went down: the task at work goes on, once, however often the server starts.
 *
 *   npm test -- quit
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_CLAUDE?.endsWith('/fake-claude')) throw new Error('run with LAZYWHALE_CLAUDE set to a fake-claude path');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const D = process.env.LAZYWHALE_DATA, again = process.env.QUIT_TEST_AGAIN;
process.env.LAZYWHALE_CLAUDE_HOME = join(D, 'home', '.claude'); process.env.LAZYWHALE_CLAUDE_JSON = join(D, 'home', '.claude.json');
mkdirSync(join(D, 'home', '.claude', 'projects'), { recursive: true });
// Its input box and footer; every line typed is kept beside its id; "busy" starts a command that ignores a closed window.
writeFileSync(process.env.LAZYWHALE_CLAUDE, `#!/bin/bash
echo "$*" >> "${D}/launches"
draw() { printf '\\033[2J\\033[H\\342\\235\\257 \\n  ? for shortcuts\\n'; }
stty -echo; draw
while IFS= read -r l; do echo "$l" >> "${D}/typed"; case "$l" in *busy*) (trap '' HUP; exec sleep 4321) & echo $! > "${D}/left";; */exit*) exit 0;; esac; draw; done
`);
chmodSync(process.env.LAZYWHALE_CLAUDE, 0o755);

const { db, now } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
assert.equal(config.tmuxSocket, SOCK);
const { onAppQuit, tellAppLanguage } = await import('../../src/core/leaving.ts');
const { queuedFor } = await import('../../src/core/slots.ts');
const sessions = await import('../../src/sessions.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const tmux = (...a: string[]) => spawnSync('tmux', ['-L', SOCK, ...a], { encoding: 'utf8' });
const until = async (f: () => boolean, what: string) => { for (let i = 0; i < 200; i++) { if (f()) return; await new Promise((r) => { setTimeout(r, 100); }); } throw new Error(`waited for ${what}`); };
const lines = (f: string) => (existsSync(join(D, f)) ? readFileSync(join(D, f), 'utf8').split('\n').filter(Boolean) : []);
const launches = (id: string) => lines('launches').filter((l) => l.includes(id)).length;
const typed = (re: RegExp) => lines('typed').filter((l) => re.test(l)).length;
const stateOf = (id: string) => (db.prepare('SELECT state FROM sessions WHERE id = ?').get(id) as { state: string }).state;
const set = (id: string, state: string) => db.prepare('UPDATE sessions SET state = ? WHERE id = ?').run(state, id);
const alive = (pid: string) => spawnSync('kill', ['-0', pid]).status === 0;
const QUIT = /quit LazyWhale, which stopped this session/, GONE = /ended without a goodbye/;
let n = 0;
const start = async (resident = 0) => {
  const t = `M-${++n}`, cwd = join(D, 'work'); mkdirSync(cwd, { recursive: true });
  db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, resident, created_at, updated_at) VALUES (?, ?, ?, 'g', 'generic', 'running', ?, ?, ?)").run(t, n, t, resident, now(), now());
  const id = (await sessions.startSession({ task: t, cwd, title: t })).id;
  await until(() => launches(id) === 1, `the start of ${t}`);
  return id;
};
/** The same test as a new server on the same data: `quitting` is over only with the process. */
const reopened = (part: string, ids: string[]) => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url)], { env: { ...process.env, QUIT_TEST_AGAIN: JSON.stringify({ part, ids }) }, encoding: 'utf8', timeout: 50_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
};

if (again) {
  const { part, ids } = JSON.parse(again) as { part: string; ids: string[] };
  const [work, quiet, watch] = ids as [string, string, string];
  if (part === 'quit') {
    assert.equal(await sessions.pickUpCutOff(), 0, 'what was quit in order is not "cut off" as well');
    await sessions.deliverQueued();
    await until(() => typed(QUIT) >= 2, 'the two that go on');
    await sessions.deliverQueued();
    assert.equal(typed(QUIT), 2, 'told once each');
    assert.deepEqual([launches(work), launches(quiet), launches(watch)], [2, 1, 2]);
    assert.equal(queuedFor(work).length + queuedFor(watch).length, 0);
  } else {
    assert.equal(await sessions.pickUpCutOff(), 1);
    assert.equal(await sessions.pickUpCutOff(), 0, 'a second look finds nothing');
    assert.equal(queuedFor(work).length, 1);
  }
  process.exit(0);
}

try {
  // 1.
  const ack = join(D, 'heard'), env: NodeJS.ProcessEnv = { LAZYWHALE_APP: ack }, input = new PassThrough();
  let quits = 0;
  onAppQuit(input, () => { quits++; }, env);
  assert.equal(env.LAZYWHALE_APP, undefined, 'not passed on to sessions');
  input.write('something else\n'); await new Promise((r) => { setTimeout(r, 50); });
  assert.equal(quits, 0); assert.ok(!existsSync(ack));
  input.write('quit\n'); await until(() => quits === 1, 'the line'); assert.ok(existsSync(ack));
  tellAppLanguage('zh'); assert.equal(readFileSync(join(D, 'language'), 'utf8'), 'zh', "the app's menu follows LazyWhale's language");
  const other = new PassThrough(); onAppQuit(other, () => { quits++; }, {});
  other.write('quit\n'); await new Promise((r) => { setTimeout(r, 50); });
  assert.equal(quits, 1, 'a server the app did not start has no such line');
  step('the app says quit, and is heard');

  // 2.
  const work = await start(), quiet = await start(), watch = await start(1);
  await sessions.sendMessage(work, 'busy', { notify: false });
  await until(() => lines('left').length > 0, 'its command');
  const left = lines('left')[0]!;
  set(work, 'working'); set(quiet, 'idle'); set(watch, 'idle');
  const t0 = Date.now();
  assert.equal(await sessions.endAll(), 3);
  assert.ok(Date.now() - t0 < 20_000, `took ${Date.now() - t0} ms`);
  assert.ok(!alive(left), 'the command that ignores a closed window is gone too');
  assert.notEqual(tmux('list-sessions').status, 0, 'no tmux server is left');
  for (const id of [work, quiet, watch]) { assert.equal(stateOf(id), 'stopped'); assert.ok(sessions.isAsleep(id)); }
  assert.match(queuedFor(work)[0]!.text, /in the middle of your work[\s\S]*Do nothing twice/); assert.match(queuedFor(watch)[0]!.text, /set it again/);
  assert.deepEqual([work, quiet, watch].map((id) => queuedFor(id).length), [1, 0, 1]);
  await assert.rejects(sessions.resumeSession(quiet), /closing/); await assert.rejects(sessions.startSession({ task: 'M-1', cwd: D, title: 'x' }), /closing/);
  assert.equal(await sessions.deliverQueued(), 0); assert.equal(launches(work), 1);
  step('quit ends the sessions, what they started, and tmux');

  // 3.
  reopened('quit', [work, quiet, watch]);
  step('opened again: what was at work goes on, told once');

  // 4. The Mac went down with a task at work.
  tmux('kill-server'); await until(() => tmux('list-sessions').status !== 0, 'the end of tmux');
  await until(() => !spawnSync('pgrep', ['-f', `fake-claude .*${work}`], { encoding: 'utf8' }).stdout.trim(), 'the end of the process');
  set(work, 'working'); set(watch, 'stopped');
  reopened('gone', [work, quiet, watch]);
  assert.match(queuedFor(work)[0]!.text, GONE);
  step('after the Mac went down the task goes on, once');
} finally { tmux('kill-server'); }
process.exit(0);
