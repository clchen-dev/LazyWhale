/*
 * Builds and test runs take turns (scripts/lazywhale-heavy, app/server/src/plugins/heavy), on a throwaway data folder; the
 * "builds" here are `sleep` and `echo`:
 * 1. Which commands are a build or a test run, and which are not (a read, an install, one already in the line or
 *    under the local stack's lease).
 * 2. The gate refuses one a task session starts directly and gives the same command through the line; through the
 *    line it is let through. A session with no task is not sent to the line.
 * 3. The line: with a limit of 1 the second run starts when the first has ended and exits with its command's exit
 *    code; with a limit of 2 both run together. A ticket whose process is gone does not block it.
 * 4. A run that ended is told to its task's session when the session was at rest before the end, and only then.
 * 5. A review limit of 1 stored before this existed moves to the new default; one chosen after stays.
 *
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-heavy LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false \
 *     npx tsx app/server/test/heavy.mts
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
process.env.LAZYWHALE_CLAUDE_PROJECTS = process.env.LAZYWHALE_DATA;
// Set when this test itself runs through the line; the runs it starts would then skip the queue.
delete process.env.LAZYWHALE_HEAVY;
const DATA = process.env.LAZYWHALE_DATA!;
const { db, kv, now } = await import('../src/db.ts');
// 5 starts here: what an older LazyWhale stored, before the settings are first read.
kv.set('settings', { lang: 'en', reviewLimit: 1, autoReview: true });
const { getSettings, setSettings } = await import('../src/settings.ts');
const { config } = await import('../src/config.ts');
config.gate.explicitWrites = false;
const heavy = await import('../src/plugins/heavy/heavy.ts');
const { tokens } = await import('../src/core/gateHarden.ts');
const gate = await import('../src/gate.ts');
const step = (s: string) => console.log(`ok  ${s}`);

// 1. What is heavy.
const is = (cmd: string) => heavy.isHeavy(tokens(cmd));
for (const cmd of [
  'mvn test', 'mvn -q -o clean install -DskipTests', './mvnw -pl core verify', 'mvn surefire:test -Dtest=FooTest', 'JAVA_HOME=/x mvn package',
  './gradlew :api:test', 'gradle build', 'ng test --watch=false', 'npx ng build --configuration production', 'yarn exec jest src/a.spec.ts',
  'npm test', 'npm t', 'npm run test:ci', 'npm run build', 'yarn build', 'yarn test', 'pnpm run e2e', 'npx jest', 'npx playwright test', 'npx karma start',
  'pytest -x tests/', 'python3 -m pytest tests', 'timeout 600 mvn test', 'nohup mvn test',
]) assert.equal(is(cmd), true, cmd);
for (const cmd of [
  'mvn -v', 'mvn --version', 'mvn dependency:tree', 'mvn -q spotless:apply', 'mvn clean', 'mvn help:evaluate -Dexpression=project.version', './gradlew dependencies',
  'ng version', 'ng serve', 'npm install', 'npm ci', 'npm run lint', 'npm run start', 'yarn install', 'yarn add left-pad', 'npx prettier --check .', 'npx playwright install',
  'python3 script.py', 'git status', 'ls test', 'echo mvn test', 'grep -rn "mvn test" docs',
  `${heavy.SCRIPT} --task M-1 -- mvn test`, 'lazywhale-heavy -- npm test', '/opt/bin/devstack lease run --ticket M-1 --wait -- mvn verify',
]) assert.equal(is(cmd), false, cmd);
assert.equal(heavy.unqueued('cd api && mvn -q test -pl core 2>&1 | tail -20'), 'mvn -q test -pl core 2>&1');
assert.equal(heavy.unqueued('cd web && npm install && npm run lint'), null);
assert.equal(heavy.unqueued('bash -c "cd x && npm test"'), 'npm test', 'inside a shell given its commands as text');
assert.equal(heavy.unqueued(`cd api && ${heavy.SCRIPT} --task M-1 -- mvn test`), null);
assert.equal(heavy.unqueued(`nohup ${heavy.SCRIPT} --task M-1 -- 'cd api && mvn test' > /tmp/log 2>&1 &`), null);
step('builds and test runs are told from reads, installs and runs already in a line');

// 5. The stored review limit of 1 was the old default.
assert.equal(getSettings().reviewLimit, 4, 'a stored 1 from before heavy runs took turns moves up');
assert.equal(getSettings().heavyLimit, 1);
assert.equal(setSettings({ reviewLimit: 1 }).reviewLimit, 1, 'chosen now, it stays');
assert.equal(setSettings({ heavyLimit: 9 }).heavyLimit, 4);
assert.equal(setSettings({ heavyLimit: 1 }).heavyLimit, 1);
step('the old review default moves up once; the heavy limit is kept between 1 and 4');

// 2. At the gate.
db.prepare(`INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at) VALUES ('M-1', 1, 't', '', 'generic', 'running', 'today', ?, ?)`).run(now(), now());
gate.addRule('heavy', ({ shell, task }) => (shell && task ? heavy.refusal(shell, task) : null));
const S = '10000000-0000-4000-8000-000000000001';
const pre = (command: string, task: string | null = 'M-1') => gate.onPreToolUse(S, task, 'Bash', { command }, DATA);
const direct = await pre('cd api && mvn -q test -pl core 2>&1 | tail -20');
assert.equal(direct.decision, 'deny');
assert.equal(direct.actionId, undefined, 'no card: nothing for you to decide');
assert.match(direct.reason ?? '', /take turns \(at most 1 at a time\)/);
assert.ok((direct.reason ?? '').includes(`cd api && ${heavy.SCRIPT} --task M-1 -- mvn -q test -pl core 2>&1 | tail -20`), 'the same command, through the line');
assert.equal((await pre(`cd api && ${heavy.SCRIPT} --task M-1 -- mvn -q test -pl core 2>&1 | tail -20`)).decision, 'allow');
assert.equal((await pre('git status && ls')).decision, 'allow');
assert.equal((await pre('mvn test', null)).decision, 'allow', 'not a task session');
step('a build started directly is refused with the command to run; through the line it goes');

// 3. The line itself. What LazyWhale does when a run ends is recorded here and read in 4.
const told: string[] = [];
const asked: [string, number][] = [];
heavy.outside.event = async () => undefined;
heavy.outside.tell = async (task, text) => { told.push(`${task}: ${text}`); };
heavy.outside.missed = async (task, since) => { asked.push([task, since]); return task === 'M-1'; };
const OUT = join(DATA, 'out.txt');
writeFileSync(OUT, '');
const start = (task: string, sh: string) => new Promise<number>((done) => {
  spawn(heavy.SCRIPT, ['--task', task, '--', sh], { stdio: 'ignore', env: { ...process.env, LAZYWHALE_HEAVY_POLL_MS: '100' } }).on('exit', (code) => done(code ?? -1));
});
const until = async (f: () => boolean, what: string) => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out: ${what}`); };
const out = () => readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean);
await heavy.poll();
assert.equal(readFileSync(join(heavy.DIR, 'limit'), 'utf8').trim(), '1', 'the setting is where the script reads it');
// A ticket left by a process that is gone: the first in line by its name, and dead.
mkdirSync(heavy.DIR, { recursive: true });
writeFileSync(join(heavy.DIR, '000000000000001-999999.json'), JSON.stringify({ task: 'M-9', cmd: 'gone', cwd: '/', pid: 999999, at: now(), startedAt: now() }));
const first = start('M-1', `echo a-start >> ${OUT}; sleep 1.2; echo a-end >> ${OUT}`);
await until(() => out().includes('a-start'), 'the first run starts past the dead ticket');
const second = start('M-2', `echo b-start >> ${OUT}; exit 7`);
await until(() => heavy.view().waiting.length === 1, 'the second run waits');
assert.deepEqual(heavy.view().running.map((r) => r.task), ['M-1']);
assert.deepEqual(heavy.view().waiting.map((r) => r.task), ['M-2']);
assert.equal(await first, 0);
assert.equal(await second, 7, 'the exit code is the command\'s');
assert.deepEqual(out(), ['a-start', 'a-end', 'b-start'], 'one after the other');
assert.equal(readdirSync(heavy.DIR).filter((f) => f.endsWith('.json')).length, 0, 'no ticket is left');
// Two at once.
setSettings({ heavyLimit: 2 });
await heavy.poll();
writeFileSync(OUT, '');
const both = [start('M-1', `echo c-start >> ${OUT}; sleep 0.8; echo c-end >> ${OUT}`), start('M-2', `echo d-start >> ${OUT}; sleep 0.8; echo d-end >> ${OUT}`)];
await Promise.all(both);
assert.deepEqual(out().slice(0, 2).sort(), ['c-start', 'd-start'], 'with a limit of 2 both start before either ends');
setSettings({ heavyLimit: 1 });
step('the line: one at a time, the command\'s exit code, two at once when the limit says so, a dead ticket is no block');

// 4. A run that ended, told to a session that did not see it end.
// The runs above left their notes: M-1's session was at rest (told), M-2's was in its turn (not told).
assert.ok(existsSync(join(heavy.DIR, 'done')));
await heavy.poll();
assert.equal(told.length, 2, 'M-1 ran twice');
assert.ok(told.every((t) => t.startsWith('M-1: ')), 'only the task whose session was at rest');
assert.match(told[0]!, /has ended with exit code 0/);
assert.ok(asked.some(([t]) => t === 'M-2'));
assert.equal(readdirSync(join(heavy.DIR, 'done')).length, 0, 'each note is read once');
assert.equal(await heavy.poll(), 0);
step('a run that ended is told to the session that was at rest, once');

console.log('heavy: all passed');
process.exit(0);
