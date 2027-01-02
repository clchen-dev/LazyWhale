// needs: {"config":{"signals":{"notify":false},"update":{"enabled":false}},"claude":"fake","env":{"LAZYWHALE_PACE":"0.1"},"limit":120}
/*
 * The board's "+" (a task opened by hand, with no goal), end to end on throwaway folders, a throwaway tmux server and
 * a stand-in `claude` (a shell script that draws Claude Code's input box and answers -p calls with fixed JSON); no
 * model, no network:
 * 1. It gets the next M-number, a worktree and an idle session with no kickoff, sits in "needs you", is not followed
 *    up, and carries an attach command for your own terminal.
 * 2. The first thing you type in its terminal (the UserPromptSubmit hook) becomes the goal; a lone slash command and
 *    LazyWhale's own messages do not. One call names it and picks its kind, which brings the tags.
 * 3. From the page: a message to a blank task, and the task's LazyWhale chat (no model call), become the goal as well.
 * 4. The attach command's wake: a sleeping session is resumed and ready before it returns. A blank task that slept
 *    before its first instruction has no saved conversation to resume, so it starts again under the same session id.
 * 5. A terminal attached to the task's tmux session keeps it awake; the page's grouped view session does not.
 *    Woken after an account switch, Claude Code's "another account" question (Exit selected) is answered "Continue".
 * 7. A cleaned-up task is reopened under the same id: a fresh worktree; the same session when its conversation is
 *    still kept, a new one otherwise; your words to it reopen it, a message LazyWhale passes on does not.
 * 6. A fresh folder's trust question is answered "Yes" by its words: the stand-in asks it the way Claude Code 2.1.327
 *    does, with "No, exit" listed first and selected, and quits on that answer.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ LAZYWHALE_CLAUDE=<temp>/fake-claude \
 *     LAZYWHALE_CONFIG=<file with {"signals":{"notify":false},"update":{"enabled":false}}> npx tsx app/server/test/sessions/blank.mts
 *
 * The script writes the stand-in claude itself when LAZYWHALE_CLAUDE names a file that does not exist yet.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as pty from 'node-pty';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_MEMORY) throw new Error('run with LAZYWHALE_MEMORY set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const FAKE = process.env.LAZYWHALE_CLAUDE;
if (!FAKE || !/claude/.test(FAKE) || FAKE.includes('.local/bin')) throw new Error('run with LAZYWHALE_CLAUDE set to a stand-in path whose name contains "claude"');
// Where the stand-in keeps the conversations it saved, one empty file per session id (Claude Code's transcripts).
const CONV = mkdtempSync(join(tmpdir(), 'lazywhale-blank-conv-'));
if (!existsSync(FAKE)) {
  // Draws an idle Claude Code input box; answers -p (LazyWhale's one-shot calls) with a fixed name and kind; exits on /exit.
  // In a folder it has not seen, it first asks the trust question with "No, exit" selected, and quits on that answer.
  // Like Claude Code, it saves a conversation only once it gets a line, and --resume of an unsaved one fails at once.
  writeFileSync(FAKE, `#!/bin/bash
CONV='${CONV}'
sid=; mode=
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  case "\${args[i]}" in --session-id) mode=new; sid="\${args[i+1]}" ;; --resume) mode=resume; sid="\${args[i+1]}" ;; esac
done
case " $* " in
  *" --version "*) echo "0.0.0 (stand-in)"; exit 0 ;;
  *" -p "*) [ -e "$(dirname "$0")/mute" ] && exit 1; echo '{"type":"result","result":"","structured_output":{"title":"Review the cache PR","template":"code"}}'; exit 0 ;;
esac
if [ ! -e .stand-in-trusted ]; then
  sel=no
  ask() { clear; echo " Trust this repository?"; echo " Opened from $PWD"; if [ $sel = no ]; then printf '\\342\\235\\257 No, exit\\n  Yes, I trust this repository\\n'; else printf '  No, exit\\n\\342\\235\\257 Yes, I trust this repository\\n'; fi; echo "enter to confirm \\302\\267 esc to cancel"; }
  ask
  while IFS= read -rsn1 k; do
    if [ "$k" = $'\\e' ]; then read -rsn2 rest; case "$rest" in '[B'|'OB') sel=yes ;; '[A'|'OA') sel=no ;; esac; ask; continue; fi
    if [ -z "$k" ]; then
      [ $sel = yes ] && { touch .stand-in-trusted; break; }
      echo "Claude Code didn't start because this folder isn't trusted."; exit 1
    fi
  done
  clear
fi
if [ "$mode" = resume ] && [ ! -e "$CONV/$sid" ]; then echo "No conversation found with session ID: $sid"; exit 1; fi
if [ "$mode" = resume ] && [ -e "$CONV/$sid.other" ]; then
  sel=0; opts=("Exit Claude Code" "Continue" "Continue, and don't ask again for a@x \\342\\206\\222 b@x")
  copy=$(cat "$CONV/$sid.other"); [ -n "$copy" ] && opts=("Exit Claude Code" "Change login" "Copy to b@x.com (X) and continue")
  menu() { clear; printf '\\342\\235\\257 the goal typed earlier\\n  earlier reply\\n  ? for shortcuts\\n\\n  This session belongs to another account\\n'; for j in 0 1 2; do if [ $j = $sel ]; then printf '\\342\\235\\257 %b\\n' "\${opts[j]}"; else printf '  %b\\n' "\${opts[j]}"; fi; done; echo "enter to confirm \\302\\267 esc to exit"; }
  menu
  while IFS= read -rsn1 k; do
    if [ "$k" = $'\\e' ]; then read -rsn2 rest; case "$rest" in '[B'|'OB') [ $sel -lt 2 ] && sel=$((sel+1)) ;; '[A'|'OA') [ $sel -gt 0 ] && sel=$((sel-1)) ;; esac; menu; continue; fi
    if [ -z "$k" ]; then
      [ $sel = 0 ] && { echo "Resume this session with: claude --resume $sid"; exit 0; }
      [ -z "$copy" ] && [ $sel = 2 ] && touch "$CONV/$sid.dontask"
      [ -n "$copy" ] && [ $sel = 1 ] && { echo "Select login method"; exit 1; }
      break
    fi
  done
  clear
fi
prompt() { printf '\\342\\235\\257 \\n  ? for shortcuts\\n'; }
prompt
while IFS= read -r line; do
  line="\${line//$'\\e'/}" # Esc is a key, not text
  [ "$line" = "/exit" ] && exit 0
  [ -n "$sid" ] && touch "$CONV/$sid"
  echo "got: $line"; prompt
done
`, { mode: 0o755 });
}

const { config } = await import('../../src/config.ts');
assert.equal(config.tmuxSocket, SOCK);
assert.equal(config.claude, FAKE);
const { db } = await import('../../src/db.ts');
const tasks = await import('../../src/tasks.ts');
// The core reaches the dispatcher and the watchers through the bus (docs/PLUGINS.md): start the plugins, without routes or timers.
await (await import('../../src/core/plugins.ts')).startPlugins((await import('../../src/plugins/index.ts')).BUILT_IN);
const sessions = await import('../../src/sessions.ts');
const { PICKABLE } = await import('../../src/templates.ts');
const dispatcher = await import('../../src/plugins/dispatcher/dispatcher.ts');

// A throwaway workspace repo with an origin/master, and a throwaway task root: no worktree lands in the real one.
const root = mkdtempSync(join(tmpdir(), 'lazywhale-blank-'));
const origin = join(root, 'origin.git');
const repo = join(root, 'ws');
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin]);
execFileSync('git', ['init', '-q', '-b', 'master', repo]);
writeFileSync(join(repo, 'a.txt'), '1'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'one');
git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', 'origin', 'master');
config.workspace.repo = repo;
config.workspace.base = 'origin/master';
config.workspace.taskRoot = join(root, 'tasks');

const tmux = (...a: string[]) => execFileSync('tmux', ['-L', SOCK, '-f', '/dev/null', ...a], { encoding: 'utf8' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | undefined | null | false, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}
const worker = (id: string) => sessions.sessionsForTask(id).find((s) => s.role === 'worker');
const taskRow = (id: string) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as { goal: string; template: string; title: string; tags: string; follow: number; state: string };
const pending: pty.IPty[] = [];

try {
  // ---------- 1. open ----------
  assert.ok(!PICKABLE().some((t) => t.id === 'blank'), 'LazyWhale never picks the blank kind for new work');
  const t1 = await tasks.createBlankTask();
  assert.equal(t1.id, 'M-1');
  assert.equal(t1.blank, true);
  assert.equal(t1.title, 'New task');
  assert.equal(t1.state, 'running', 'started at once, never queued');
  assert.equal(t1.follow.on, false, 'no follow-up while there is no goal');
  assert.equal(t1.attach, `curl -fsS -o /dev/null -X POST http://localhost:${config.port}/api/tasks/M-1/wake && tmux -L ${SOCK} attach -t M-1`);
  assert.equal(t1.next?.owner, 'you', 'the next step is yours');
  const s1 = await until('M-1 session', () => worker('M-1'));
  assert.equal(s1.state, 'idle', 'no kickoff: the session waits idle');
  assert.ok(!existsSync(join(config.dataDir, 'sessions', `${s1.id}.prompt`)), 'no kickoff prompt file');
  assert.match(readFileSync(join(config.dataDir, 'sessions', `${s1.id}.role`), 'utf8'), /opened this task by hand, without a goal/);
  assert.ok(existsSync(join(config.workspace.taskRoot, 'M-1', 'a.txt')), 'its worktree was made in the throwaway repo');
  assert.ok(await import('../../src/tmux.ts').then((m) => m.waitReady(s1.target!, 20_000)), 'past the trust question ("Yes" chosen by its words), the stand-in drew its input box');
  assert.ok(existsSync(join(config.workspace.taskRoot, 'M-1', '.stand-in-trusted')), 'the folder was trusted, not refused');
  const { trustPrompt } = await import('../../src/tmux.ts');
  assert.ok(trustPrompt(' Do you trust the files in this folder?\n ❯ 1. Yes, proceed\n   2. No, exit\n'), 'the older wording');
  assert.ok(!trustPrompt(`> it showed\n   No, exit\n ❯ Yes, I trust this repository\n${'a later line\n'.repeat(9)}❯ \n  ? for shortcuts`), 'a conversation that quotes the question');
  // Claude Code quit in its window: a message starts it again and is not typed into the shell that is left.
  const { claudeRunning, sendMessage } = await import('../../src/sessions.ts');
  execFileSync('pkill', ['-f', `claude .*--session-id ${s1.id}`]);
  await until('the stand-in has quit', async () => !(await claudeRunning(s1.id)));
  await sendMessage(s1.id, '/status', { notify: false });
  assert.ok(await claudeRunning(s1.id), 'started again');

  // ---------- 2. the first thing typed in its terminal ----------
  await sessions.onHook('UserPromptSubmit', { session_id: s1.id, prompt: '/model' });
  await sleep(300);
  assert.equal(taskRow('M-1').goal, '', 'a lone slash command is not an instruction');
  await sessions.onHook('UserPromptSubmit', { session_id: s1.id, prompt: 'LazyWhale follow-up: check where things stand' });
  await sleep(300);
  assert.equal(taskRow('M-1').goal, '', "LazyWhale's own message is not an instruction");
  const goal = 'Review https://github.com/acme/app/pull/12 (the cache change) and DM the author';
  await sessions.onHook('UserPromptSubmit', { session_id: s1.id, prompt: goal });
  await until('goal recorded', () => taskRow('M-1').goal === goal);
  assert.equal(taskRow('M-1').follow, 1, 'follow-up turns on with the goal');
  await until('named', () => taskRow('M-1').template === 'code');
  const named = tasks.getTask('M-1')!;
  assert.equal(named.title, 'Review the cache PR');
  assert.deepEqual(named.tags, ['code'], 'the kind brings its tags');
  assert.equal(named.blank, false);
  assert.ok(!/opened this task by hand/.test(readFileSync(join(config.dataDir, 'sessions', `${s1.id}.role`), 'utf8')), 'the role is rewritten for the next resume');
  await sessions.onHook('UserPromptSubmit', { session_id: s1.id, prompt: 'also look at the tests' });
  await sleep(300);
  assert.equal(taskRow('M-1').goal, goal, 'later messages leave the goal alone');

  // A title you wrote before the first instruction is kept.
  const t2 = await tasks.createBlankTask();
  await until('M-2 session', () => worker('M-2'));
  tasks.setTitle(t2.id, 'My own title');
  // ---------- 3. from the page: a message ----------
  await tasks.sendToTask(t2.id, 'Find why the nightly job is slow', { viaChat: true });
  await until('M-2 named', () => taskRow('M-2').template !== 'blank');
  assert.equal(taskRow('M-2').goal, 'Find why the nightly job is slow');
  assert.equal(taskRow('M-2').title, 'My own title', 'your title stays');
  // A long title is kept up to TITLE_MAX characters: a ticket key and a whole Jira summary fit (it was cut at 80).
  const long = 'BUG-2008: sink-connector: eviction leaves sibling DbWriters on closed connections and the next batch fails';
  assert.ok(tasks.setTitle(t2.id, long));
  assert.equal(taskRow('M-2').title, long, 'a 110-character title is kept whole');
  tasks.setTitle(t2.id, `${long} ${'x'.repeat(300)}`);
  assert.equal(taskRow('M-2').title.length, tasks.TITLE_MAX, 'a longer one is cut at TITLE_MAX');
  tasks.setTitle(t2.id, 'My own title');

  // ... and the task's LazyWhale chat: straight to the session, no decision call (the stand-in's JSON is no decision).
  const t3 = await tasks.createBlankTask();
  await until('M-3 session', () => worker('M-3'));
  dispatcher.dispatch('Write the release notes for 2.10', t3.id);
  await until('M-3 goal', () => taskRow('M-3').goal === 'Write the release notes for 2.10', 40_000);
  const chat = db.prepare('SELECT text FROM dispatch WHERE scope = ? ORDER BY id').all(t3.id) as { text: string }[];
  await until('LazyWhale chat reply', () => (db.prepare('SELECT text FROM dispatch WHERE scope = ? ORDER BY id DESC LIMIT 1').get(t3.id) as { text: string }).text.includes('as its goal'));
  assert.ok(chat.length >= 2);

  // ---------- 4. wake before attach ----------
  const s3 = worker('M-3')!;
  // Idle for 10 minutes as far as sleep can tell.
  db.prepare('UPDATE sessions SET state = ?, updated_at = ? WHERE id = ?').run('idle', new Date(Date.now() - 10 * 60_000).toISOString(), s3.id);
  await sessions.sleepIdleSessions(5 * 60_000, new Set([s1.id, worker('M-2')!.id]));
  assert.ok(sessions.isAsleep(s3.id), 'M-3 went to sleep');
  assert.ok(!(await sessions.claudeRunning(s3.id)));
  // The stand-in saved M-3's conversation when its goal was typed in; LazyWhale finds it at the session's transcript path
  // (set only now: a transcript's age counts as activity, and sleep must see it idle).
  db.prepare('UPDATE sessions SET transcript = ? WHERE id = ?').run(join(CONV, s3.id), s3.id);
  assert.ok(existsSync(join(CONV, s3.id)), 'typing the goal saved a conversation');
  const woke = await tasks.wakeTask('M-3', 60_000);
  assert.equal(woke.tmux, 'M-3');
  assert.ok(await sessions.claudeRunning(s3.id), 'the session runs again (claude --resume)');
  assert.ok(!sessions.isAsleep(s3.id));
  // Woken after you switched Claude Code accounts: the "another account" question, with Exit selected, is answered
  // "Continue" by its words, and the session runs (M-562 quit on it, 2026-12-10).
  await sessions.sleepIdleSessions(0, new Set([s1.id, worker('M-2')!.id]));
  assert.ok(sessions.isAsleep(s3.id), 'M-3 asleep again');
  writeFileSync(join(CONV, `${s3.id}.other`), '');
  await tasks.wakeTask('M-3', 60_000);
  assert.ok(await sessions.claudeRunning(s3.id), 'past the account question, the session runs');
  assert.ok(!existsSync(join(CONV, `${s3.id}.dontask`)), '"Continue", not the choice that changes Claude Code\'s settings');
  // The same question in the words of 2.1.354 (M-734, 2026-12-21: LazyWhale went round the choices and never took one).
  await sessions.sleepIdleSessions(0, new Set([s1.id, worker('M-2')!.id]));
  assert.ok(sessions.isAsleep(s3.id), 'M-3 asleep once more');
  writeFileSync(join(CONV, `${s3.id}.other`), 'copy');
  await tasks.wakeTask('M-3', 60_000);
  assert.ok(await sessions.claudeRunning(s3.id), 'past "Copy to … and continue", the session runs');
  const { accountKey } = await import('../../src/tmux.ts');
  const ask = (sel: string) => accountKey(`❯ an earlier message\n  This session belongs to another account\n\n    Exit Claude Code\n  ❯ ${sel}\n`);
  assert.deepEqual(['Exit Claude Code', 'Change login', 'Copy to b@x.com (X) and continue', 'Copy to b@x.com (X)', 'Continue', '2. Continue', "Continue, and don't ask again for a@x"].map(ask),
    ['Down', 'Down', 'Enter', 'Enter', 'Enter', 'Enter', 'Up']);
  assert.equal(accountKey('❯ Continue\n  ? for shortcuts'), null, 'no question, no key');
  await assert.rejects(() => tasks.wakeTask('M-404'), /No such task/);

  // ---------- 5. an attached terminal keeps it awake; the page's view does not ----------
  const s3b = worker('M-3')!;
  // Idle for 10 minutes: the row and the saved conversation both untouched that long.
  const idleAgain = () => {
    const ago = new Date(Date.now() - 10 * 60_000);
    db.prepare('UPDATE sessions SET state = ?, updated_at = ? WHERE id = ?').run('idle', ago.toISOString(), s3b.id);
    utimesSync(join(CONV, s3b.id), ago, ago);
  };
  const conf = join(config.dataDir, 'tmux.conf');
  // The page's terminal: a grouped view session of its own (index.ts /ws/term).
  const view = pty.spawn('tmux', ['-L', SOCK, '-f', conf, 'new-session', '-t', 'M-3', '-s', 'view-test'], { name: 'xterm-256color', cols: 120, rows: 30 });
  pending.push(view);
  await until('view attached', () => tmux('list-clients', '-F', '#{client_session}').includes('view-test'), 10_000);
  idleAgain();
  assert.equal(await sessions.sleepIdleSessions(5 * 60_000, new Set([s1.id, worker('M-2')!.id])), 1, 'the page view does not keep it awake');
  await tasks.wakeTask('M-3', 60_000);
  // Your own terminal: attached to the task's session itself (the attach command).
  const own = pty.spawn('tmux', ['-L', SOCK, 'attach', '-t', 'M-3'], { name: 'xterm-256color', cols: 120, rows: 30 });
  pending.push(own);
  await until('terminal attached', () => tmux('list-clients', '-t', 'M-3', '-F', '#{client_tty}').trim(), 10_000);
  idleAgain();
  assert.equal(await sessions.sleepIdleSessions(5 * 60_000, new Set([s1.id, worker('M-2')!.id])), 0, 'an attached terminal keeps it awake');
  assert.ok(!sessions.isAsleep(s3b.id));

  // ---------- 6. the board ----------
  const t4 = await tasks.createBlankTask();
  assert.equal(tasks.listTasks().find((t) => t.id === t4.id)!.blank, true);
  assert.equal(tasks.listTasks().find((t) => t.id === 'M-1')!.blank, false);
  await until('M-4 session', () => worker('M-4'));
  // Left waiting, it goes to sleep with no saved conversation: --resume would fail ("No conversation found"), so the
  // wake starts it again under the same session id, still blank.
  const s4 = worker('M-4')!;
  db.prepare('UPDATE sessions SET transcript = ?, state = ?, updated_at = ? WHERE id = ?').run(join(CONV, s4.id), 'idle', new Date(Date.now() - 10 * 60_000).toISOString(), s4.id);
  await sessions.sleepIdleSessions(5 * 60_000, new Set([s1.id, worker('M-2')!.id]));
  assert.ok(sessions.isAsleep(s4.id), 'the waiting blank task went to sleep');
  assert.ok(!existsSync(join(CONV, s4.id)), 'no conversation was saved');
  await tasks.wakeTask('M-4', 60_000);
  assert.ok(await sessions.claudeRunning(s4.id), 'it runs again under the same session id, not a failed --resume');
  assert.equal(worker('M-4')!.id, s4.id);
  assert.equal(tasks.listTasks().find((t) => t.id === 'M-4')!.blank, true, 'still waiting for its first instruction');

  // ---------- 6b. written to while another is being closed; a kept message leaves the queue once it is in ----------
  for (const p of pending.splice(0)) { try { p.kill(); } catch { /* gone */ } }
  await until('the terminal is gone', () => !tmux('list-clients', '-F', '#{client_session}').includes('M-3'), 10_000);
  idleAgain();
  db.prepare('UPDATE sessions SET state = ?, updated_at = ? WHERE id = ?').run('idle', new Date(Date.now() - 20 * 60_000).toISOString(), s4.id);
  const others = new Set([s1.id, worker('M-2')!.id]);
  const round = sessions.sleepIdleSessions(5 * 60_000, others);
  await until('M-4 is being closed', () => sessions.isClosing(s4.id), 20_000);
  const words = sessions.sendMessage(s3b.id, 'one more thing', { notify: false });
  const wakes = sessions.resumeSession(s4.id);
  await round; await words; await wakes;
  assert.ok(!sessions.isAsleep(s3b.id) && await sessions.claudeRunning(s3b.id), 'M-3 was written to meanwhile: it stays awake');
  assert.ok(!sessions.isAsleep(s4.id));
  let runs = false;
  for (let i = 0; i < 100 && !runs; i++) { runs = await sessions.claudeRunning(s4.id); if (!runs) await sleep(200); }
  assert.ok(runs, 'M-4, woken while it was being closed, runs');
  await tasks.wakeTask('M-4', 60_000);
  const old4 = new Date(Date.now() - 20 * 60_000);
  if (existsSync(join(CONV, s4.id))) utimesSync(join(CONV, s4.id), old4, old4);
  db.prepare('UPDATE sessions SET state = ?, updated_at = ? WHERE id = ?').run('idle', new Date(Date.now() - 20 * 60_000).toISOString(), s4.id);
  await sessions.sleepIdleSessions(5 * 60_000, new Set([...others, s3b.id]));
  assert.ok(sessions.isAsleep(s4.id), 'M-4 asleep once more');
  const slots = await import('../../src/core/slots.ts');
  slots.setMemoryForTest(10);
  slots.queueMessage(s4.id, { text: 'approved, make the call now', notify: false });
  const types = sessions.deliverQueued();
  await until('it is on its way', () => !sessions.isAsleep(s4.id), 20_000);
  assert.equal(slots.queuedFor(s4.id).length, 1, 'on its way it is still kept: a restart now would not lose it');
  assert.equal(await types, 1);
  assert.equal(slots.queuedFor(s4.id).length, 0);

  // ---------- 7. a cleaned-up task is reopened under the same id ----------
  const held = (id: string) => (db.prepare("SELECT COUNT(*) AS n FROM resources WHERE task = ? AND kind = 'transcript' AND state = 'held'").get(id) as { n: number }).n;
  assert.equal((await tasks.reopenArchived('M-3')).ok, false, 'a task that was not cleaned up is not reopened');
  for (const p of pending.splice(0)) { try { p.kill(); } catch { /* gone */ } }
  const dir3 = join(config.workspace.taskRoot, 'M-3');
  tasks.dropTask('M-3'); await tasks.teardown('M-3', { force: true });
  assert.equal(taskRow('M-3').state, 'archived');
  assert.ok(!existsSync(dir3), 'cleanup removed its folder');
  assert.equal(held('M-3'), 1, 'its conversation is kept for a while, then deleted');
  // Its conversation is still there: the same session carries on, in a fresh worktree, and is told what happened.
  const back = await tasks.reopenArchived('M-3', 'look at the cache PR again');
  assert.deepEqual({ ok: back.ok, resumed: back.resumed }, { ok: true, resumed: true }, back.error);
  assert.equal(taskRow('M-3').state, 'running');
  assert.equal(taskRow('M-3').follow, 1, 'it is followed up again');
  assert.ok(existsSync(join(dir3, 'a.txt')), 'a fresh worktree of the workspace');
  assert.equal(worker('M-3')!.id, s3b.id, 'the same session');
  assert.ok(await sessions.claudeRunning(s3b.id));
  assert.equal(held('M-3'), 0, 'its conversation is no longer due for deletion');
  await until('the note reaches the session', () => tmux('capture-pane', '-p', '-J', '-t', worker('M-3')!.target!).includes('reopened this task'), 20_000);
  // No conversation left (past its keep time, or never saved): a new session starts from the task's brief.
  const t6 = await tasks.createBlankTask();
  const s6 = await until('a session nobody spoke to', () => worker(t6.id));
  tasks.dropTask(t6.id); await tasks.teardown(t6.id, { force: true });
  assert.equal(taskRow(t6.id).state, 'archived');
  const back6 = await tasks.reopenArchived(t6.id);
  assert.deepEqual({ ok: back6.ok, resumed: back6.resumed }, { ok: true, resumed: false }, back6.error);
  const s6b = await until('its new session', () => sessions.sessionsForTask(t6.id).filter((x) => x.role === 'worker').at(-1));
  assert.notEqual(s6b.id, s6.id, 'a new session');
  assert.equal(taskRow(t6.id).state, 'running');
  // Your words to a cleaned-up task reopen it; a message LazyWhale passes on does not.
  tasks.dropTask(t6.id); await tasks.teardown(t6.id, { force: true });
  await assert.rejects(tasks.sendToTask(t6.id, 'a signal', { fromWhale: true }));
  assert.equal(taskRow(t6.id).state, 'archived');
  await tasks.sendToTask(t6.id, 'pick this up again');
  assert.equal(taskRow(t6.id).state, 'running');
  // Naming fails (as it does without Claude Code): its first line is the title.
  writeFileSync(join(dirname(FAKE), 'mute'), '');
  const t5 = await tasks.createBlankTask();
  await until('M-5 session', () => worker(t5.id));
  await tasks.sendToTask(t5.id, 'Say which agent you are\nin one line', { viaChat: true });
  await until('M-5 to get a title', () => taskRow(t5.id).template !== 'blank');
  assert.deepEqual([taskRow(t5.id).title, taskRow(t5.id).template], ['Say which agent you are', 'generic']);
  console.log('blank.mts: all checks passed');
} finally {
  for (const p of pending) { try { p.kill(); } catch { /* gone */ } }
  try { tmux('kill-server'); } catch { /* already gone */ }
}
process.exit(0);
