/*
 * Session slots and what came with them, on a throwaway data folder;
 * no model, no network, and no Claude is started:
 * 1. Up next, kept messages and the in-use mark are stored and edited as documented.
 * 2. An approval for a sleeping session waits while no slot is free (memory brake), does not run out while it
 *    waits, and its 30 minutes start when it is delivered.
 * 3. A session that began a new conversation (/clear) is recognised by the name LazyWhale gave it: its hooks count for the
 *    same session, and the gate holds its calls under its task.
 * 4. Claude's own multiple-choice question becomes a card whose answers go back as the tool's input.
 * 5. Before a session that waits on you sleeps, what it asked becomes one reply card.
 * 6. A task you line up shows its place; ps times are read right; a command below a session's pane is found, and a
 *    run waiting in the heavy line is not taken for a stuck one.
 *
 *   D=$(mktemp -d); echo '{"signals":{"notify":false}}' > $D/c.json
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-slots LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false \
 *     npx tsx app/server/test/sessions/slots.mts
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');

// Transcripts are only read from Claude Code's projects folder: here, the throwaway data folder.
process.env.LAZYWHALE_CLAUDE_PROJECTS = process.env.LAZYWHALE_DATA;
const { db, kv, now } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
const slots = await import('../../src/core/slots.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');
const tasks = await import('../../src/tasks.ts');

const DATA = process.env.LAZYWHALE_DATA!;
const task = (id: string, state: string) => db.prepare(`INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at) VALUES (?, ?, ?, '', 'generic', ?, 'today', ?, ?)`).run(id, Number(id.slice(2)), `task ${id}`, state, now(), now());
const session = (id: string, t: string, o: { state?: string; target?: string | null; cwd?: string; transcript?: string | null } = {}) =>
  db.prepare(`INSERT INTO sessions (id, task, role, cwd, target, state, title, transcript, last_text, created_at, updated_at) VALUES (?, ?, 'worker', ?, ?, ?, ?, ?, '', ?, ?)`)
    .run(id, t, o.cwd ?? DATA, o.target === undefined ? `${t}:claude-x` : o.target, o.state ?? 'stopped', `${t} · test`, o.transcript ?? null, now(), now());

// ---------- 1. storage ----------
slots.editUpNext('M-1', 'add'); slots.editUpNext('M-2', 'add'); slots.editUpNext('M-1', 'add');
assert.deepEqual(slots.upNext(), ['M-1', 'M-2'], 'adding twice keeps one place');
slots.editUpNext('M-2', 'top');
assert.deepEqual(slots.upNext(), ['M-2', 'M-1']);
slots.editUpNext('M-2', 'remove'); slots.editUpNext('M-1', 'remove');
assert.deepEqual(slots.upNext(), []);

slots.queueMessage('s-a', { text: 'one', notify: false, action: 'A-1' });
slots.queueMessage('s-a', { text: 'two', notify: true });
assert.deepEqual(slots.queuedFor('s-a').map((m) => m.text), ['one', 'two']);
assert.ok(slots.queuedActions().has('A-1'));
assert.deepEqual(slots.takeQueued('s-a').map((m) => m.text), ['one', 'two'], 'taken oldest first');
assert.deepEqual(slots.queuedFor('s-a'), []);
assert.equal(slots.queuedActions().size, 0);
// Typed in, and only then no longer kept; what came meanwhile stays.
slots.queueMessage('s-a', { text: 'one', notify: false, action: 'A-1' });
const going = slots.queuedFor('s-a');
slots.queueMessage('s-a', { text: 'three', notify: true });
assert.ok(slots.queuedActions().has('A-1'), 'still kept on its way');
slots.dropQueued('s-a', going);
assert.deepEqual(slots.queuedFor('s-a').map((m) => m.text), ['three']);
slots.dropQueued('s-a', slots.queuedFor('s-a'));
assert.ok(!slots.queuedSessions().includes('s-a'));

slots.setHandsOn('s-b', true);
assert.ok(slots.isHandsOn('s-b'));
slots.setHandsOn('s-b', false);
assert.ok(!slots.isHandsOn('s-b') && slots.handsOffAt('s-b') > Date.now() - 5000, 'idle time counts from when you left it');

// ---------- 2. an approval waits for a slot, and its clock starts on delivery ----------
task('M-10', 'sleeping');
const S10 = '10000000-0000-4000-8000-000000000010';
const t10 = join(DATA, 'fake-10.jsonl');
writeFileSync(t10, '{"type":"user"}\n');
session(S10, 'M-10', { target: null, transcript: t10 });
kv.set('sessions.asleep', [S10]);

const held = await gate.onPreToolUse(S10, 'M-10', 'Bash', { command: 'gh pr comment 12 -R acme/api --body "looks fine"' }, DATA);
assert.equal(held.decision, 'deny', 'a PR comment is held');
const A = held.actionId!;
slots.setMemoryForTest(99); // the brake: nothing automatic wakes
assert.equal(await sessions.canWake(S10), false);
assert.deepEqual(await gate.decide(A, 'approve'), { ok: true });
assert.equal(slots.queuedFor(S10).length, 1, 'the approval is kept, the session is not woken');
assert.equal(slots.queuedFor(S10)[0]!.action, A);
assert.match(slots.queuedFor(S10)[0]!.text, new RegExp(`action ${A} .* is approved`));
assert.equal(sessions.getSession(S10)!.queued, 1);
assert.equal(tasks.getTask('M-10')!.queuedMessages, 1, 'the board can say a message waits');

// 31 minutes pass while it waits: still approved, not put back as "approved but not run".
db.prepare('UPDATE actions SET decided_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 60_000).toISOString(), A);
gate.expireApproved();
assert.equal(gate.getAction(A)!.state, 'approved', 'an approval that has not reached the session does not run out');
assert.equal(await sessions.deliverQueued(), 0, 'nothing is delivered while memory is full');
assert.equal(slots.queuedFor(S10).length, 1);

// Delivered: the 30 minutes start now, and the call goes through once.
slots.takeQueued(S10);
gate.delivered(A);
assert.ok(Date.now() - Date.parse(gate.getAction(A)!.decidedAt!) < 5000);
gate.expireApproved();
assert.equal(gate.getAction(A)!.state, 'approved');
const again = await gate.onPreToolUse(S10, 'M-10', 'Bash', { command: 'gh pr comment 12 -R acme/api --body "looks fine"' }, DATA);
assert.equal(again.decision, 'allow', 'the approved call goes through');
assert.equal(gate.getAction(A)!.state, 'executed');

// Without a kept message, an old approval still runs out as before.
const held2 = await gate.onPreToolUse(S10, 'M-10', 'Bash', { command: 'gh pr comment 13 -R acme/api --body "second"' }, DATA);
slots.setMemoryForTest(10);
db.prepare("UPDATE actions SET state = 'approved', decided_at = ? WHERE id = ?").run(new Date(Date.now() - 31 * 60_000).toISOString(), held2.actionId!);
gate.expireApproved();
assert.equal(gate.getAction(held2.actionId!)!.state, 'expired');
assert.equal(gate.getAction(held2.actionId!)!.stuck, true);

// A session that is awake takes a message at once; only a sleeping one without a slot waits.
slots.setMemoryForTest(10);
assert.equal(await sessions.canWake(S10), true, 'a free slot and enough memory');
config.limits.runningSessions = 0;
assert.equal(await sessions.canWake(S10), false, 'no slot');
config.limits.runningSessions = 6;

// ---------- 3. /clear: the new conversation is the same session ----------
task('M-20', 'running');
const S20 = '20000000-0000-4000-8000-000000000020';
const cwd20 = join(DATA, 'wt-20');
mkdirSync(cwd20, { recursive: true });
session(S20, 'M-20', { state: 'idle', cwd: cwd20, transcript: join(DATA, 'old-20.jsonl') });
const NEW = '2a000000-0000-4000-8000-00000000002a';
const tNew = join(DATA, `${NEW}.jsonl`);
writeFileSync(tNew, `{"type":"custom-title","customTitle":"M-20 fix the thing","sessionId":"${NEW}"}\n`);
await sessions.onHook('UserPromptSubmit', { session_id: NEW, cwd: cwd20, transcript_path: tNew, prompt: 'carry on' });
assert.equal(kv.get<Record<string, string>>('sessions.alias')?.[NEW], S20, 'the new conversation is linked to the session');
assert.equal(sessions.transcriptOf(S20), tNew, "the session's transcript follows the new conversation");
assert.equal(sessions.getSession(S20)!.state, 'working', 'its hooks count for the session');
const r3 = await sessions.onHook('PreToolUse', { session_id: NEW, cwd: cwd20, tool_name: 'Bash', tool_input: { command: 'gh pr comment 7 -R acme/api --body "hi"' } }) as { hookSpecificOutput?: { permissionDecision?: string } };
assert.equal(r3.hookSpecificOutput?.permissionDecision, 'deny');
const a3 = db.prepare("SELECT task, session FROM actions WHERE summary LIKE '%#7%' OR target LIKE '%7%' ORDER BY n DESC LIMIT 1").get() as { task: string; session: string };
assert.equal(a3.task, 'M-20', 'the gate holds its call under the task');
assert.equal(a3.session, S20);
// A stranger (another folder, or a name that is not a task's) is not adopted.
const OTHER = '2b000000-0000-4000-8000-00000000002b';
writeFileSync(join(DATA, `${OTHER}.jsonl`), '{"type":"custom-title","customTitle":"my own notes"}\n');
assert.equal(sessions.adoptNewConversation(OTHER, cwd20, join(DATA, `${OTHER}.jsonl`)), null);
assert.equal(sessions.adoptNewConversation('2c000000-0000-4000-8000-00000000002c', join(DATA, 'elsewhere'), tNew), null);

// A branch of the session (Claude Code continues a resume under a new id, with another name): the messages it took
// over name the conversation it came from, far past the start hooks. What the gate held for it before it was known
// moves under the task, at start too.
const BR = '2d000000-0000-4000-8000-00000000002d';
const tBr = join(dirname(tNew), `${BR}.jsonl`);
writeFileSync(tBr, `{"type":"session-owner","sessionId":"${BR}"}\n{"attachment":"${'x'.repeat(9000)}"}\n{"type":"user","forkedFrom":{"sessionId":"${NEW}","messageUuid":"m1"}}\n{"type":"custom-title","customTitle":"Some problem (Branch)"}\n`);
const r4 = await sessions.onHook('PreToolUse', { session_id: BR, cwd: cwd20, tool_name: 'Bash', tool_input: { command: 'gh pr comment 8 -R acme/api --body "hi"' } }) as { hookSpecificOutput?: { permissionDecision?: string } };
assert.equal(r4.hookSpecificOutput?.permissionDecision, 'deny');
const stray = (db.prepare('SELECT id FROM actions ORDER BY n DESC LIMIT 1').get() as { id: string }).id;
db.prepare('UPDATE actions SET task = NULL, session = ? WHERE id = ?').run(BR, stray);
const alias = kv.get<Record<string, string>>('sessions.alias')!;
delete alias[BR]; kv.set('sessions.alias', alias);
sessions.adoptStrays();
assert.equal(kv.get<Record<string, string>>('sessions.alias')?.[BR], S20, 'the branch is linked to the session it came from');
const a4 = db.prepare('SELECT task, session FROM actions WHERE id = ?').get(stray) as { task: string; session: string };
assert.deepEqual([a4.task, a4.session], ['M-20', S20], 'its waiting card is under the task again');

// ---------- 4. Claude's own question, answered on the card ----------
const input = { questions: [{ question: 'Which line first?', header: 'Line', multiSelect: false, options: [{ label: 'AM3', description: 'oldest' }, { label: '11D' }] }, { question: 'Which repos?', multiSelect: true, options: [{ label: 'api' }, { label: 'ui' }] }] };
const asked = sessions.onHook('PermissionRequest', { session_id: S20, cwd: cwd20, tool_name: 'AskUserQuestion', tool_input: input });
await new Promise((r) => setTimeout(r, 20));
const card = sessions.sessionQueue().find((q) => q.kind === 'permission' && q.task === 'M-20')!;
assert.ok(card, 'a card');
assert.equal((card.meta!.questions as unknown[]).length, 2, 'the card carries the questions');
assert.equal(card.options, undefined, 'no Allow / Reject on a question');
assert.equal(sessions.getSession(S20)!.state, 'waiting');
await sessions.resolveSessionItem(card.id, 'answers', JSON.stringify({ 'Which line first?': 'AM3', 'Which repos?': 'api, ui' }));
const out = await asked as { hookSpecificOutput: { decision: { behavior: string; updatedInput: { answers: Record<string, string>; questions: unknown[] } } } };
assert.equal(out.hookSpecificOutput.decision.behavior, 'allow');
assert.deepEqual(out.hookSpecificOutput.decision.updatedInput.answers, { 'Which line first?': 'AM3', 'Which repos?': 'api, ui' });
assert.equal(out.hookSpecificOutput.decision.updatedInput.questions.length, 2, 'the questions go back with the answers');
// "Answer in the terminal": no decision, so Claude asks there.
const asked2 = sessions.onHook('PermissionRequest', { session_id: S20, cwd: cwd20, tool_name: 'AskUserQuestion', tool_input: input });
await new Promise((r) => setTimeout(r, 20));
const card2 = sessions.sessionQueue().find((q) => q.kind === 'permission' && q.task === 'M-20')!;
await sessions.resolveSessionItem(card2.id, 'terminal');
assert.deepEqual(await asked2, {});

// ---------- 5. what a session asked survives its sleep as one reply card ----------
const perm = sessions.onHook('PermissionRequest', { session_id: S20, cwd: cwd20, tool_name: 'Bash', tool_input: { command: 'rm -rf "$BUILD"' } });
await new Promise((r) => setTimeout(r, 20));
assert.ok(sessions.sessionQueue().some((q) => q.kind === 'permission' && q.task === 'M-20'));
sessions.parkCards({ id: S20, task: 'M-20', title: 'M-20 · test' });
assert.deepEqual(await perm, {}, 'the open request is let go (its Claude is about to exit)');
const parked = sessions.sessionQueue().filter((q) => q.task === 'M-20');
assert.equal(parked.length, 1);
assert.equal(parked[0]!.kind, 'answer');
assert.match(String(parked[0]!.meta!.parked), /rm -rf/);
assert.ok((kv.get<{ id: string }[]>('queue.answers') ?? []).some((i) => i.id === parked[0]!.id), 'kept across a restart');
// The reply says what it answers; with no slot it waits as a kept message.
slots.setMemoryForTest(99);
kv.set('sessions.asleep', [S10, S20]);
db.prepare("UPDATE sessions SET state = 'stopped', target = NULL WHERE id = ?").run(S20);
await sessions.resolveSessionItem(parked[0]!.id, undefined, 'yes, go ahead');
assert.match(slots.queuedFor(S20)[0]!.text, /put to sleep while waiting[\s\S]*rm -rf[\s\S]*answer: yes, go ahead/);
slots.setMemoryForTest(10);

// ---------- 6. lining a task up; ps times ----------
task('M-30', 'ready');
assert.deepEqual(tasks.lineUp('M-30', 'add'), { ok: true });
assert.equal(tasks.getTask('M-30')!.upNext, 1);
task('M-31', 'archived');
assert.equal(tasks.lineUp('M-31', 'add').ok, false, 'a cleaned-up task cannot be lined up');
assert.deepEqual(tasks.lineUp('M-30', 'remove'), { ok: true });
assert.equal(tasks.getTask('M-30')!.upNext, undefined);

assert.equal(sessions.cpuSeconds('0:03.21'), 3.21);
assert.equal(sessions.cpuSeconds('12:05'), 725);
assert.equal(sessions.cpuSeconds('1:02:03'), 3723);
assert.equal(sessions.cpuSeconds('2-01:00:00'), 2 * 86400 + 3600);

// A command below the session's pane is found without knowing how Claude was started (node …/cli.js matches no pattern).
const tree = [
  { pid: '10', ppid: '1', cmd: '-zsh' }, { pid: '11', ppid: '10', cmd: 'node /opt/claude-code/cli.js --resume abc' },
  { pid: '12', ppid: '11', cmd: "/bin/zsh -c source '/u/.claude/shell-snapshots/snapshot-zsh-1.sh' && eval 'lazywhale-heavy -- mvn test'" },
  { pid: '13', ppid: '12', cmd: 'node /m/scripts/lazywhale-heavy.mjs -- mvn test' }, { pid: '14', ppid: '11', cmd: 'npm exec some-mcp' },
  { pid: '20', ppid: '1', cmd: '-zsh' }, { pid: '21', ppid: '20', cmd: 'node /opt/claude-code/cli.js --resume def' }, { pid: '22', ppid: '21', cmd: 'npm exec some-mcp' },
];
assert.equal(sessions.workBelow(tree, '10'), true);
assert.equal(sessions.workBelow(tree, '20'), false, 'an MCP server alone is not work');
assert.equal(sessions.workBelow(tree, '99'), false);
// A run that waits for its turn in the heavy line is not "only waiting"; one that has started is judged by its CPU as before.
assert.equal(sessions.holdsQueuedRun(['12', '13'], [{ pid: 13, startedAt: null }]), true);
assert.equal(sessions.holdsQueuedRun(['12', '13'], [{ pid: 13, startedAt: '2026-12-17T10:00:00Z' }]), false);
assert.equal(sessions.holdsQueuedRun(['12'], [{ pid: 77, startedAt: null }]), false);

const st = await sessions.slotStatus();
assert.equal(st.max, 6);
assert.equal(st.memoryBrake, false);
assert.ok(st.queued.some((q) => q.session === S20 && q.n === 1));

// ---------- in use (its terminal is open in front of you), and putting a task to sleep by hand ----------
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const S50 = '50000000-0000-4000-8000-000000000050';
task('M-50', 'running');
session(S50, 'M-50', { state: 'idle', target: 'M-50:claude-gone' });
const setIdle = (id: string, min: number) => db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(ago(min), id);
const held0 = tasks.slotsHeld();
slots.setHandsOn(S50, true);
setIdle(S50, 10);
assert.equal(tasks.slotsHeld(), held0, 'in use and its last turn 10 minutes ago: it keeps its slot');
setIdle(S50, config.limits.handsOnSlotMin + 5);
assert.equal(tasks.slotsHeld(), held0 - 1, 'in use but no turn for half an hour: the slot is free for the next task');
assert.ok(slots.isHandsOn(S50), 'it is still in use (awake), only the slot is given up');
// Leaving: the mark goes at once, a repeated "away" does not move the time the idle clock counts from.
slots.setHandsOn(S50, false);
const left = slots.handsOffAt(S50);
assert.ok(!slots.isHandsOn(S50) && left > Date.now() - 5000);
await new Promise((r) => setTimeout(r, 20));
slots.setHandsOn(S50, false);
assert.equal(slots.handsOffAt(S50), left, 'a second "away" keeps the first time');
slots.setHandsOn(S50, true);
assert.equal(slots.handsOffAt(S50), 0, 'back in use: no idle clock');
db.prepare("UPDATE sessions SET state = 'working' WHERE id = ?").run(S50);
// Sleep by hand: refused mid-turn, then done; the in-use mark goes with it.
await assert.rejects(tasks.sleepTask('M-50'), /mid-turn|正在干活/);
db.prepare("UPDATE sessions SET state = 'idle' WHERE id = ?").run(S50);
await tasks.sleepTask('M-50');
assert.ok(!slots.isHandsOn(S50), 'no longer in use');
assert.ok(sessions.isAsleep(S50), 'the session is asleep');
assert.equal((db.prepare('SELECT state FROM sessions WHERE id = ?').get(S50) as { state: string }).state, 'stopped');
task('M-51', 'sleeping');
await assert.rejects(tasks.sleepTask('M-51'), /not awake|不是醒着/);

console.log('slots: ok');
process.exit(0);
