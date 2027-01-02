// needs: {"config":{"me":{"short":"Sam","slackUserId":"U0ME"},"signals":{"notify":false}}}
/*
 * Why a task sleeps (follow.ts), on a throwaway data folder; no network, no model:
 * 1. seenOf: the tickets and PRs of a task have all ended only when every ticket is in an end state and every PR is
 *    merged or closed.
 * 2. A look: all ended → a review ends, any other task is woken once to wrap up; nothing moved since the last look →
 *    postponed with no model call; something moved → the model is asked.
 * 3. Quiet tasks end: a review or reply that handed its part over an hour ago; any task that named no wait and whose
 *    session was quiet for follow.idleEndDays. Not one with a question open, a pinned one, or one that named a wait.
 * 4. A task that waits on the user is a card on the 等你 page and is not chased; the card's choices; his reply takes
 *    the card down; the session's own on_user flag wins over how the text reads.
 * 6. Tasks that waited on the same thing for follow.staleDays are one card; "keep" asks again after that long.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-sleepers LAZYWHALE_CLAUDE=/usr/bin/false \
 *     LAZYWHALE_CONFIG=<file with {"me":{"short":"Sam"}}> npx tsx app/server/test/tasks/sleepers.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { db, kv, now } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
assert.equal(config.me.short, 'Sam', 'run with a config whose me.short is Sam');
const tasks = await import('../../src/tasks.ts');
const follow = await import('../../src/follow.ts');
const { waitLevelOf, waitTypeOf } = await import('@ws/shared');
const step = (s: string) => console.log(`ok  ${s}`);
config.follow.hours = [0, 24];

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3600_000, DAY = 864e5;
let n = 0;
/** A sleeping task whose session went quiet `quietMs` ago. */
const make = (template: string, quietMs = 2 * HOUR, extra: Record<string, unknown> = {}) => {
  const id = `M-${++n}`;
  db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, n, extra.title ?? `task ${id}`, extra.goal ?? 'goal', template, 'sleeping', 'what it did', now(), now());
  db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`s-${id}`, id, '/tmp', 'idle', 't', ago(quietMs), ago(quietMs));
  return id;
};
const row = (id: string) => db.prepare('SELECT state, follow, follow_at, follow_on, follow_n, summary FROM tasks WHERE id = ?').get(id) as { state: string; follow: number; follow_at: string | null; follow_on: string | null; follow_n: number; summary: string };
const next = (id: string, text: string, owner: 'you' | 'claude' | 'none') => tasks.taskEvent(id, 'progress', 'reported', null, { next: text, owner });
const card = (id: string) => tasks.buildQueue().find((q) => q.id === `yours:${id}`);
const results = (id: string) => (db.prepare("SELECT title, body FROM results WHERE task = ? AND kind = 'done'").all(id) as { title: string; body: string }[]);

// ---------- 1. what the outside says ----------
const tk = (key: string, status: string, cat: string | null) => ({ key, status, statusCategory: cat, assignee: null, title: 't' });
const pr = (num: string, state: string) => ({ repo: 'o/r', n: num, state, reviewDecision: null, myReview: null, base: 'main', title: 'p' });
assert.equal(follow.seenOf({ tickets: [tk('AB-11', 'Released', 'done')], prs: [pr('1', 'MERGED'), pr('2', 'CLOSED')] }).settled, true);
assert.equal(follow.seenOf({ tickets: [tk('AB-11', 'Released', 'done')], prs: [pr('1', 'OPEN')] }).settled, false, 'an open PR');
assert.equal(follow.seenOf({ tickets: [tk('AB-11', 'Code Review', 'indeterminate')], prs: [pr('1', 'MERGED')] }).settled, false, 'a ticket still in work');
assert.equal(follow.seenOf({ tickets: [tk('AB-11', '?', null)], prs: [] }).settled, false, 'a ticket that could not be read');
assert.equal(follow.seenOf({ tickets: [], prs: [pr('1', 'MERGED')], unread: ['AB-11'] }).settled, false, 'every PR merged, and a ticket nobody could read');
assert.equal(follow.seenOf({ tickets: [], prs: [] }).settled, false, 'nothing to go by');
assert.deepEqual(follow.seenOf({ tickets: [tk('AB-11', 'To Do', 'new'), tk('AB-12', 'Done', 'done')], prs: [] }).open, ['AB-11']);
step('all ended = every ticket in an end state and every PR merged or closed');

// ---------- 2. one look ----------
const ended = follow.seenOf({ tickets: [tk('AB-11', 'Released', 'done')], prs: [pr('1', 'MERGED')] });
const moving = (status: string) => follow.seenOf({ tickets: [tk('AB-11', status, 'indeterminate')], prs: [pr('1', 'OPEN')] });
let asked = 0;
follow.setAsker(async () => { asked++; return { wake: false, why: 'still waiting', again_hours: 24 }; });
const review = make('pr-review');
follow.setReader(async () => ended);
assert.equal(await follow.run(review), 'ended: all settled');
assert.equal(row(review).state, 'done');
assert.match(row(review).summary, /what it did[\s\S]*ended/, 'its own summary stays, with the reason after it');
assert.equal(results(review).length, 1, 'and the reason is a result card');
assert.equal(asked, 0, 'no model call');
const fix = make('own-fix');
const woke = await follow.run(fix).catch((e: Error) => `threw: ${e.message}`);
assert.match(String(woke), /woke the session to wrap up|threw: /, 'any other task is woken once to wrap up (no session to type into here)');
db.prepare("UPDATE tasks SET state = 'sleeping' WHERE id = ?").run(fix);
assert.equal(await follow.run(fix), 'postponed', 'the same ended state does not wake it twice');
assert.equal(asked, 0);
const waiting = make('own-fix');
db.prepare("UPDATE tasks SET follow_on = 'Bo to land #1' WHERE id = ?").run(waiting);
follow.setReader(async () => moving('Code Review'));
assert.equal(await follow.run(waiting), 'postponed');
assert.equal(asked, 1, 'the first look asks the model');
assert.equal(await follow.run(waiting), 'postponed');
assert.equal(asked, 1, 'nothing moved: no model call');
follow.setReader(async () => moving('QA'));
kv.set(`follow.waits.${waiting}`, null);
assert.equal(await follow.run(waiting), 'postponed');
assert.equal(asked, 2, 'a ticket moved: the model reads it again');
step('a look goes by the facts first: ended, unchanged, or changed');

// ---------- 3. quiet tasks end ----------
follow.setReader(async () => ({ text: '', mark: '', settled: false, open: [] }));
const handed = make('pr-review'); next(handed, 'the author addresses two comments', 'you');
const fresh = make('pr-review', 10 * 60_000); next(fresh, 'the author addresses two comments', 'you');
const working = make('pr-review'); next(working, 'run the review', 'claude');
const stuck = make('pr-review', 4 * DAY); next(stuck, 'run the review', 'claude');
const asking = make('reply'); next(asking, 'someone answers', 'you');
db.prepare("INSERT INTO asks (id, task, question, options, blocking, status, created_at) VALUES ('ask-1', ?, 'which one?', '[]', 0, 'open', ?)").run(asking, now());
const idle = make('generic', 4 * DAY);
const young = make('generic', 2 * DAY);
const named = make('generic', 4 * DAY); db.prepare("UPDATE tasks SET follow_on = 'Bo to deploy' WHERE id = ?").run(named);
const pinned = make('generic', 4 * DAY); db.prepare('UPDATE tasks SET pinned = 1 WHERE id = ?').run(pinned);
const awake = make('generic', 4 * DAY); db.prepare('UPDATE tasks SET resident = 1 WHERE id = ?').run(awake);
await follow.endQuietNow();
assert.equal(row(handed).state, 'done', 'a review that handed its part over an hour ago ends');
assert.equal(row(fresh).state, 'sleeping', 'not within the hour');
assert.equal(row(working).state, 'sleeping', 'not while its next step is its own');
assert.equal(row(stuck).state, 'done', 'unless its session has been quiet for days');
assert.equal(row(asking).state, 'sleeping', 'not with a question open');
assert.equal(row(idle).state, 'done', 'a task that named no wait ends after the idle days');
assert.equal(row(young).state, 'sleeping');
assert.equal(row(named).state, 'sleeping', 'a task that waits for someone is followed up instead');
assert.equal(row(pinned).state, 'sleeping');
assert.equal(row(awake).state, 'sleeping');
assert.match(results(idle)[0]!.body, /Reopen|重新开启/, 'the card says it can be reopened');
step('tasks that sleep over nothing end, and say so on a card');

// ---------- 4. waiting on the user ----------
const yours = make('generic', 4 * DAY); db.prepare("UPDATE tasks SET follow_on = 'Sam decides which batch goes first' WHERE id = ?").run(yours);
const zh = make('pr-review'); next(zh, '等你批 A-12', 'you');
const theirs = make('generic'); db.prepare("UPDATE tasks SET follow_on = 'Bo to land #4 (Sam approved it)' WHERE id = ?").run(theirs);
const flagged = make('generic'); assert.equal(follow.setFollow(flagged, 24, 'the silence in Alertmanager', 'session', true).ok, true);
const notYou = make('generic'); assert.equal(follow.setFollow(notYou, 24, 'Sam Other to review', 'session', false).ok, true);
for (const id of [yours, zh, theirs, flagged, notYou]) db.prepare("UPDATE tasks SET state = 'sleeping' WHERE id = ?").run(id);
assert.ok(card(yours), 'a task that waits on him is a card');
assert.ok(card(zh), 'read from its open next step when it named no wait');
assert.equal(card(theirs), undefined, 'his name later in the text is not a wait on him');
assert.ok(card(flagged), 'the session said so');
assert.equal(card(notYou), undefined, 'the session said it is someone else');
assert.equal(waitTypeOf(card(yours)!), 'answer');
assert.equal(waitLevelOf(card(yours)!), 'block');
assert.equal(tasks.getTask(yours)!.needsYou, 1, 'it counts on the task row');
// The card comes from the task being asleep: it must not turn the task to waiting (that took the card away, and back).
{
  // refreshStates goes by the sessions, and the other tasks' stand-in sessions here are not marked asleep: put their states back after.
  const before = db.prepare('SELECT id, state FROM tasks').all() as { id: string; state: string }[];
  db.prepare("UPDATE sessions SET state = 'stopped' WHERE task = ?").run(yours); // no session of it is awake
  for (let i = 0; i < 3; i++) { tasks.refreshStates(tasks.buildQueue()); assert.equal(row(yours).state, 'sleeping', 'it stays asleep'); assert.ok(card(yours), 'and keeps its card'); }
  for (const t of before) db.prepare('UPDATE tasks SET state = ? WHERE id = ?').run(t.state, t.id);
}
asked = 0;
assert.equal(await follow.run(yours), 'waits on the user');
assert.equal(asked, 0, 'not chased: no model call, no wake');
await follow.endQuietNow();
assert.equal(row(yours).state, 'sleeping', 'and not ended for being quiet');
assert.equal(row(zh).state, 'sleeping');
assert.equal(await follow.resolveYours(`yours:${yours}`, 'done'), true);
assert.equal(row(yours).state, 'done');
assert.equal(await follow.resolveYours(`yours:${flagged}`, 'self'), true);
assert.equal(row(flagged).follow, 0, '"I follow it myself" stops the follow-up');
assert.equal(card(flagged), undefined);
tasks.markYouReplied(zh);
assert.equal(card(zh), undefined, 'once he has spoken to the task the next move is the session\'s');
step('a task that waits on the user is a card, not a row under Asleep');

// ---------- 6. long asleep ----------
config.follow.staleDays = 14;
const old = make('generic'); db.prepare("UPDATE tasks SET follow_on = 'infra to resize the disk' WHERE id = ?").run(old);
kv.set(`follow.since.${old}`, { on: 'infra to resize the disk', at: ago(20 * DAY) });
const digest = () => tasks.buildQueue().find((q) => q.id === 'yours:sleepers');
assert.deepEqual(digest()?.meta?.tasks, [old], 'only the one that waited that long (the others began to wait today)');
assert.equal(waitLevelOf(digest()!), 'read', 'worth a look; nothing stands still over it');
assert.equal(await follow.resolveYours('yours:sleepers', 'keep'), true);
assert.equal(digest(), undefined, 'kept: asked again after another stretch');
kv.set(`follow.since.${old}`, { on: 'infra to resize the disk', at: ago(15 * DAY) });
assert.equal(await follow.resolveYours('yours:sleepers', 'end'), true);
assert.equal(row(old).state, 'done');
step('tasks long asleep over the same wait are one card');

console.log('all passed');
process.exit(0);
