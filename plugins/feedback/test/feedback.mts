// needs: {"config":{"signals":{"notify":false},"update":{"enabled":false}},"claude":"fake","env":{"LAZYWHALE_PACE":"0.1"}}
/*
 * Requests and feedback about LazyWhale itself (feedback.ts), end to end on throwaway folders, a throwaway tmux server
 * and a stand-in `claude` that writes down what is typed to it; no model, no network:
 * 1. The plugin is built in, on when LazyWhale is new, and its page is one a manifest may name.
 * 2. The first request makes the one task, with its tag and its rules; each way of handling says so to the session and
 *    in the chat.
 * 3. Two requests at once, and one while that task is still being made, go to that same task.
 * 4. A done one and a cleaned-up one are used again; a task tagged by hand counts and gets the rules with the request.
 * 5. Said in the main chat it goes the same way, with the user's own words; when they did not say who is to change it,
 *    it is this Mac and the answer names the other way.
 * 6. Only when there is none left that can be used is a new one made.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ LAZYWHALE_CLAUDE=<temp>/fake-claude \
 *     LAZYWHALE_CONFIG=<file with {"signals":{"notify":false},"update":{"enabled":false}}> npx tsx plugins/feedback/test/feedback.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX, FAKE = process.env.LAZYWHALE_CLAUDE;
if (!SOCK || /^lazywhale(-dev)?$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
if (!FAKE || !/claude/.test(FAKE) || FAKE.includes('.local/bin')) throw new Error('run with LAZYWHALE_CLAUDE set to a stand-in path whose name contains "claude"');
const step = (s: string) => console.log(`ok  ${s}`);
const SEEN = mkdtempSync(join(tmpdir(), 'lazywhale-feedback-'));
writeFileSync(join(SEEN, 'decision'), '{}');
writeFileSync(FAKE, `#!/bin/bash
SEEN='${SEEN}'
for a in "$@"; do case "$a" in --version) echo "0.0.0 (stand-in)"; exit 0 ;; -p) printf '{"type":"result","result":"","structured_output":%s}' "$(cat "$SEEN/decision")"; exit 0 ;; esac; done
put() { printf '%s\\n' "$1" >> "$SEEN/$(basename "$PWD")"; }
# The opening message stands before --settings; a resumed session has none.
case " $* " in *" --resume "*) ;; *) for a in "$@"; do [ "$a" = --settings ] && break; first="$a"; done; put "$first" ;; esac
prompt() { printf '\\342\\235\\257 \\n  ? for shortcuts\\n'; }
prompt
while IFS= read -r line; do
  [ "$line" = "/exit" ] && exit 0
  put "$line"
  prompt
done
`, { mode: 0o755 });

const { config } = await import('../../../app/server/src/config.ts');
const { db } = await import('../../../app/server/src/db.ts');
const { DEV_TAG } = await import('@ws/shared');
const tasks = await import('../../../app/server/src/tasks.ts');
await (await import('../../../app/server/src/core/plugins.ts')).startPlugins((await import('../../../app/server/src/plugins/index.ts')).BUILT_IN);
const { discover } = await import('../../../app/packages/plugin-host/src/manifest.ts');
const feedback = await import('../../../app/server/src/feedback.ts');
const { dispatch } = await import('../../../app/server/src/plugins/dispatcher/dispatcher.ts');
const { listAllChat } = await import('../../../app/server/src/taskChat.ts');

const root = mkdtempSync(join(tmpdir(), 'lazywhale-feedback-ws-'));
const origin = join(root, 'origin.git'), repo = join(root, 'ws');
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin]);
execFileSync('git', ['init', '-q', '-b', 'master', repo]);
writeFileSync(join(repo, 'a.txt'), '1'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'one');
git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', 'origin', 'master');
Object.assign(config.workspace, { repo, base: 'origin/master', taskRoot: join(root, 'tasks') });

async function until(what: string, f: () => unknown, ms = 40_000): Promise<void> {
  for (const end = Date.now() + ms; !f(); await new Promise((r) => setTimeout(r, 100))) if (Date.now() > end) { console.log(execFileSync("bash", ["-c", `ls -la ${SEEN}; head -c 1500 ${SEEN}/M-*; for s in $(tmux -L ${SOCK} ls -F "#{session_name}"); do echo "== $s"; tmux -L ${SOCK} capture-pane -p -t $s | grep -v "^$" | head -30; done`], { encoding: "utf8" })); throw new Error(`timed out waiting for ${what}`); }
}
/** What was typed to a task's session so far. */
const typed = (id: string) => { const f = join(SEEN, id); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
const count = () => (db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n;
const lastSaid = () => listAllChat().filter((d) => d.role === 'lazywhale').at(-1)!;
const set = (id: string, state: string) => db.prepare('UPDATE tasks SET state = ? WHERE id = ?').run(state, id);

try {
  // 1.
  const plugin = discover([{ dir: new URL('../..', import.meta.url).pathname, builtIn: true }]).find((p) => p.manifest?.id === 'lazywhale.feedback')!;
  assert.equal(plugin.problem ?? null, null);
  assert.notEqual(plugin.manifest!.enabledByDefault, false);
  assert.deepEqual(plugin.manifest!.contributes?.pages, ['feedback']);
  step('1. a built-in plugin, on by default');

  // 2 and 3.
  assert.equal(feedback.devTask(), undefined);
  await Promise.all([feedback.sendFeedback('make the left column narrower', 'local'), feedback.sendFeedback('the bell never rings', 'official')]);
  const id = feedback.devTask()!.id;
  assert.equal(count(), 1, 'two requests at once make one task');
  assert.deepEqual(tasks.getTask(id)!.tags, [DEV_TAG]);
  await until('both requests in the session', () => typed(id).includes('the bell never rings'));
  const first = typed(id);
  assert.ok(first.indexOf('make the left column narrower') < first.indexOf('the bell never rings'), 'in the order they came');
  assert.match(first, /Change it on this Mac only\. Nothing goes to GitHub\./);
  assert.match(first, /one issue on clchen-dev\/LazyWhale\. Do not change LazyWhale on this Mac\./);
  assert.match(first, /The branch is local-development/);
  assert.match(first, /- macOS \d+/);
  assert.equal(first.split('How you work on LazyWhale:').length, 2, 'the rules come once');
  const said = listAllChat().filter((d) => d.role === 'lazywhale').map((d) => d.text);
  assert.deepEqual(said, [`I opened ${id} for this. It changes LazyWhale on this Mac only.`, `I gave this to ${id}, which looks after LazyWhale itself. It writes an issue for the LazyWhale developers. You approve it first, unless autopilot is on.`]);
  assert.ok(listAllChat().every((d) => d.task === id && !d.pending), 'both lines of the chat lead to the task');
  step('2. one task with its tag and rules, told how to handle each request');
  step('3. two at once go to the same task, in order');

  // 4.
  for (const state of ['done', 'dropped']) {
    set(id, state);
    await feedback.sendFeedback(`again after ${state}`, 'both');
    await until(`the request after ${state}`, () => typed(id).includes(`again after ${state}`));
    assert.equal(tasks.getTask(id)!.state, 'running', `${state} is open again`);
  }
  assert.match(typed(id), /Both: change it on this Mac first, then ask/);
  tasks.dropTask(id); await tasks.teardown(id, { force: true });
  assert.equal(tasks.getTask(id)!.state, 'archived');
  await feedback.sendFeedback('again after the cleanup', 'local');
  await until('the request after the cleanup', () => typed(id).includes('again after the cleanup'));
  assert.equal(count(), 1, 'still the one task');
  assert.equal(tasks.getTask(id)!.state, 'running');
  step('4. a done, a dropped and a cleaned-up one are used again');

  // 5.
  const ask = async (decision: object, text: string, on: string | null = null) => {
    writeFileSync(join(SEEN, 'decision'), JSON.stringify(decision));
    dispatch(text, on);
    await until('the answer', () => !lastSaid().pending && listAllChat().some((d) => d.role === 'you' && d.text === text));
    return lastSaid().text;
  };
  assert.equal(await ask({ intent: 'lazywhale', reply: 'ok' }, 'I want the send button to be green'), `I gave this to ${id}, which looks after LazyWhale itself. It changes LazyWhale on this Mac only. If you want the developers to change it for everyone as well, tell me.`);
  assert.match(await ask({ intent: 'lazywhale', how: 'official', reply: 'ok' }, 'tell the developers the clock is wrong'), /writes an issue .* unless autopilot is on\.$/);
  await until('the words themselves', () => typed(id).includes('I want the send button to be green') && typed(id).includes('tell the developers the clock is wrong'));
  assert.equal(count(), 1);
  step('5. the main chat hands it on the same way');

  // 4, by hand; and 6.
  const own = (await tasks.createTask({ title: 'My own work on it', goal: 'g', template: 'generic' })).task.id;
  await until('its session', () => typed(own));
  tasks.setTags(id, []); tasks.setTags(own, ['ui', DEV_TAG]);
  await feedback.sendFeedback('this one is for my task', 'local');
  await until('the request in it', () => typed(own).includes('After each request: report_done'));
  assert.match(typed(own), /this one is for my task/, 'with the rules, which it never got');
  tasks.setTags(own, []);
  await feedback.sendFeedback('nobody has the tag', 'local');
  const fresh = feedback.devTask()!.id;
  assert.ok(![id, own].includes(fresh));
  step('6. a task tagged by hand takes them; without one a new task is made');
} finally {
  try { execFileSync('tmux', ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* none left */ }
  rmSync(SEEN, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true });
}
process.exit(0);
