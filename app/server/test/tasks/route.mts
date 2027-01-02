/*
 * A follow-up on work that already has a task goes to that task, however far down the list the task is (core/board.ts,
 * plugins/watchers). What happened on 2026-11-24: a DM that did not name its ticket, a task list cut at the 40 newest,
 * and a second task (M-455) opened beside the one that owned the ticket (M-318). Throwaway data folder, a stand-in for
 * the classifier, no model, no network:
 * 1. The list the classifier is shown keeps every task the messages name, by ticket or by task id, and fills the rest
 *    with the tasks that changed last.
 * 2. When several tasks name a ticket, the one started from that ticket takes its messages.
 * 3. A classifier that asks for a new task with a known ticket in its title gets no new task: the message goes to the
 *    task on that ticket. A ticket no task is on still makes a new task.
 *
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/tasks/route.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
config.signals.context = false; // no Slack, Jira or gh reads
const { db } = await import('../../src/db.ts');
const { pickBoard, BOARD_CAP, AROUND } = await import('../../src/core/board.ts');
const { routeSignals, taskFor, mentioning } = await import('../../src/plugins/watchers/watchers.ts');
type Decision = Awaited<ReturnType<typeof import('../../src/plugins/dispatcher/dispatcher.ts').classifySignals>>[number];
const step = (s: string) => console.log(`ok  ${s}`);
const day = (n: number) => new Date(Date.UTC(2026, 10, 1 + n)).toISOString();

// 1. The list.
const many = Array.from({ length: 100 }, (_, i) => ({ id: `M-${i + 1}`, title: `task ${i + 1}`, goal: '', sourceKey: null as string | null, updatedAt: day(i % 25) }));
many[2] = { ...many[2]!, title: 'INC-500 dropdown text wraps', sourceKey: 'jira:INC-500' }; // M-3, old
many[4] = { ...many[4]!, updatedAt: day(29) }; // M-5: an old number that moved last
const shown = pickBoard(many, 'Someone: thanks for the quick fix on INC-500, one more request\nearlier: … → task M-7');
assert.equal(shown.length, BOARD_CAP);
assert.equal(shown[0]!.id, 'M-7', 'a task the context names by id comes first (it moved after M-3)');
assert.equal(shown[1]!.id, 'M-3', 'so does the task on the ticket');
assert.equal(shown[2]!.id, 'M-5', 'then the tasks that changed last, not the highest numbers');
assert.ok(!pickBoard(many, 'nothing named').some((t) => t.id === 'M-3'), 'unnamed and old: no room');
assert.equal(new Set(shown.map((t) => t.id)).size, shown.length, 'no task twice');
step('the list keeps the tasks the messages name and fills up with the ones that changed last');

// 2 and 3: the task that owns the ticket, and a newer task that only mentions it.
const task = (n: number, title: string, key: string, goal = 'g') =>
  db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES (?, ?, ?, ?, 'code', 'proposed', ?, ?, ?)").run(`M-${n}`, n, title, goal, key, day(n), day(n));
task(1, 'INC-500 dropdown text wraps', 'jira:INC-500');
task(2, 'Width cap for the list', 'slack:D0AAAAAAAAA/1795000000.000100', 'Context: INC-500, the earlier task is gone.');
const about = (source_key: string, text = '') => taskFor({ source_key, url: null, title: 'new on your PR', text })?.id;
assert.equal(about('review:INC-500'), 'M-1', 'a review comment keyed on the ticket goes to the task started from it');
assert.equal(about('slack:D0AAAAAAAAA/1795000900.000100', 'about INC-500 again'), 'M-1');
assert.equal(about('slack:D0AAAAAAAAA/1795000000.000100'), 'M-2', 'a task keeps its own thread');
step('of several tasks that name a ticket, the one started from it is the one');

// A request to review a PR joins only a review of it. An on-call task that found the ticket and its fix PRs and wrote
// them in its summary is no review (11-28: such a task took three requests, and no review started).
db.prepare("INSERT INTO tasks (id, n, title, goal, summary, template, state, source_key, created_at, updated_at) VALUES ('M-3', 3, 'FP exception count too high', 'On-call problem: alert in prod.', 'Someone opened OPS-77, fix PRs #3702/#3703 are in review.', 'generic', 'running', 'slack:C0TEAM/1795860018.815079', ?, ?)").run(day(3), day(3));
const request = (n: number) => taskFor({ kind: 'review_request', source_key: 'review:OPS-77', url: `https://github.com/acme/web/pull/${n}`, title: `Someone asked you to review fp#${n}: [OPS-77] Fix the reader`, text: '' })?.id;
assert.equal(request(3702), undefined, 'a task that only mentions the ticket and the PR in its summary does not take the request');
assert.equal(taskFor({ source_key: 'slack:C0OTHER/1795860099.000100', url: null, title: 'about OPS-77', text: '' })?.id, 'M-3', 'any other message about the ticket still goes to it');
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES ('M-4', 4, 'Review OPS-77', 'Someone asked you to review: https://github.com/acme/web/pull/3702', 'pr-review', 'proposed', 'review:OPS-77', ?, ?)").run(day(4), day(4));
assert.equal(request(3703), 'M-4', 'a port PR of the ticket joins its review task');
db.prepare("UPDATE tasks SET source_key = 'gh:acme/web#3702' WHERE id = 'M-4'").run();
assert.equal(request(3703), 'M-4', 'also when that review task is keyed on its first PR');
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES ('M-6', 6, 'look at these', 'review #3018/#3020 for me', 'code', 'running', 'chat:1', ?, ?)").run(day(6), day(6));
const pi9 = { kind: 'review_request', source_key: 'review:INC-9', url: 'https://github.com/acme/web/pull/3020', title: 'asked you to review fp#3020: [INC-9] x', text: '' };
assert.equal(taskFor(pi9), undefined, 'a task that only names the PR does not take its request');
db.prepare("INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at, pr) VALUES ('A-1', 1, 'M-6', 'Bash', 'code.approve', 'acme/web#3020', 'approve', '{}', 'f1', 'ask', 'ask', 0, '', 'rejected', ?, 'acme/web#3020')").run(day(6));
assert.equal(taskFor(pi9), undefined, 'nor one whose review of it you turned down');
db.prepare("UPDATE actions SET state = 'executed' WHERE id = 'A-1'").run();
assert.equal(taskFor(pi9)?.id, 'M-6', 'a task that already reviews that very PR takes its request');
db.prepare("UPDATE actions SET class = 'code.comment' WHERE id = 'A-1'").run();
assert.equal(taskFor(pi9)?.id, 'M-6', 'a comment on the PR counts as reviewing it too');
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES ('M-8', 8, 'Review PID-1 rename', 'Someone asked you to review PID-1.\n\nWhat LazyWhale read around it when it arrived (may be stale; check before relying on it):\n- earlier: could you review the INC-9 fix', 'pr-review', 'running', 'slack:D1/1.1', ?, ?)").run(day(8), day(8));
assert.equal(taskFor(pi9)?.id, 'M-6', 'a review whose goal only quotes the ticket from another conversation does not take it');
assert.deepEqual(mentioning(pi9, 'M-6'), [], 'and is not linked for it either');
step('a review request joins a review of its ticket or a task that already reviews its PR, never a task that only mentions them');

// A ticket a task names only in what LazyWhale read around its messages is not the task's (APP-2004). On 12-14 Sam's
// GitHub mentions on [BUG-2009] PRs went to M-590, a task on WEB-2005 whose goal quoted Sam's earlier BUG-2009
// ask from the same group DM; the task on BUG-2009 (M-588) had just been archived.
const AROUND_NOTE = '\n\nWhat LazyWhale read around it when it arrived (may be stale; check before relying on it):\n';
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES ('M-10', 10, 'Review BUG-2009', 'Sam asked you to review BUG-2009.', 'pr-review', 'archived', 'review:BUG-2010', ?, ?)").run(day(10), day(10));
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES ('M-11', 11, 'Fix WEB-2005 e2e-tests PR blockers', ?, 'code', 'running', 'slack:C0GROUPDM1/1797000600.000200', ?, ?)")
  .run(`Fix the e2e-tests PR blockers of WEB-2005 from Mila's review.${AROUND_NOTE}- Sam Porter: could you review the BUG-2009 PRs? <https://example.slack.com/archives/C0GROUPDM1/p1797000000000100> → task M-10`, day(11), day(11));
const mention = (n: number) => ({ kind: 'mention', source_key: 'review:BUG-2010', url: `https://github.com/acme/e2e-tests/pull/${n}`, title: `Sam Porter mentioned you on e2e-tests#${n}: [BUG-2009] Fix the e2e step`, text: '@you please re-review' });
assert.equal(taskFor(mention(4755)), undefined, 'a ticket a task names only in its read-around text does not route to it');
assert.equal(taskFor({ source_key: 'slack:C0GROUPDM1/1797000000.000100', url: null, title: 'Sam Porter in a group DM', text: 'any update?' }), undefined, 'nor does a Slack thread it names only there');
assert.equal(taskFor({ source_key: 'slack:C0GROUPDM1/1797000900.000300', url: null, title: 'Sam Porter in a group DM', text: 'WEB-2005 blockers: one more' })?.id, 'M-11', 'its own ticket still routes to it');
assert.equal(taskFor({ source_key: 'slack:C0GROUPDM1/1797000600.000200', url: null, title: 'Sam Porter in a group DM', text: 'and BUG-2009 too' })?.id, 'M-11', 'its own thread still routes to it, whatever ticket the message names');
const m11 = db.prepare("SELECT id, title, goal, source_key AS sourceKey, updated_at AS updatedAt FROM tasks WHERE id = 'M-11'").get() as { id: string; title: string; goal: string; sourceKey: string; updatedAt: string };
const { boardTickets } = await import('../../src/plugins/dispatcher/dispatcher.ts');
assert.deepEqual(boardTickets(m11), ['WEB-2005'], 'the classifier is not told the task is on a ticket it only read around');
assert.notEqual(pickBoard([...many.filter((t) => t.id !== 'M-11'), m11], 'Sam Porter: [BUG-2009] please re-review')[0]!.id, 'M-11', 'nor is the task put first on the list for it');
// What is added to a goal after that block (a follow-up merged into the task, your words when it started) is the task's own.
const { ownGoal } = await import('../../src/core/board.ts');
const { addToGoal } = await import('../../src/tasks.ts');
addToGoal('M-11', 'New since: Sam Porter in a group DM\nINC-777 is part of the same blockers');
const grown = (db.prepare("SELECT goal FROM tasks WHERE id = 'M-11'").get() as { goal: string }).goal;
assert.doesNotMatch(ownGoal(grown), /BUG-2009/, 'the read-around lines are still cut');
assert.match(ownGoal(grown), /^Fix the e2e-tests PR blockers[^]*\nNew since: [^]*INC-777/, 'what came after them stays');
assert.equal(taskFor({ source_key: 'slack:C0OTHER/1797000950.000100', url: null, title: 'someone', text: 'INC-777 status?' })?.id, 'M-11', 'and routes to the task');
assert.equal(ownGoal('plain goal'), 'plain goal');
step('a ticket or thread named only in what LazyWhale read around a task does not route to it');

const { relate, relatedOf } = await import('../../src/related.ts');
const { relatedKickoff } = await import('../../src/tasks.ts');
const ops77 = { kind: 'review_request', source_key: 'review:OPS-77', url: 'https://github.com/acme/web/pull/3703', title: 'asked you to review fp#3703: [OPS-77] port', text: '' };
assert.deepEqual(mentioning(ops77, 'M-4'), [{ id: 'M-3', why: 'OPS-77' }], 'the on-call task that names the ticket is found; the review itself and other reviews are not');
assert.equal(relate('M-4', 'M-3', 'OPS-77'), true);
assert.equal(relate('M-3', 'M-4', 'OPS-77'), false, 'linked once, whichever way it is said');
assert.deepEqual(relatedOf('M-3').map((t) => t.id), ['M-4']);
assert.deepEqual(relatedOf('M-4').map((t) => [t.id, t.template, t.why]), [['M-3', 'generic', 'OPS-77']]);
assert.match(relatedKickoff('M-4'), /M-3 \[generic, running\] FP exception count too high\n  Where it stands: Someone opened OPS-77/, 'a starting review is told where the related task stands');
assert.equal(relatedKickoff('M-6'), '');
step('a task that names the same ticket is linked to the review, both ways, and the review is told what it found');

const signal = (id: string, text: string) =>
  db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'slack', 'dm', 'Someone messaged you directly', ?, ?, 'Someone', ?, ?, 'new', ?)")
    .run(id, text, `https://example.slack.com/archives/${id.slice(6, 17)}/p${id.slice(18).replace('.', '')}`, day(26), id, day(26));
const row = (id: string) => db.prepare('SELECT state, task, why FROM signals WHERE id = ?').get(id) as { state: string; task: string | null; why: string | null };
const tasks = () => (db.prepare('SELECT COUNT(*) AS c FROM tasks').get() as { c: number }).c;

const FOLLOW = 'slack:D0BBBBBBBBB/1795547052.362879', OTHER = 'slack:D0CCCCCCCCC/1795547100.000100';
signal(FOLLOW, 'thanks for the quick fix, the min-width part works. One more request before we land it: cap the list width.');
signal(OTHER, 'could you look into why the export job is slow?');
const classify = async (groups: { id: string; signals: { id: string }[] }[]): Promise<Decision[]> => groups.map((g): Decision => g.signals[0]!.id === FOLLOW
  ? { id: g.id, intent: 'new', title: 'INC-500 cap the list width', goal: 'Add a width cap. The earlier task is no longer on the board.', template: 'code', priority: 'today', why: 'the earlier task is gone, so a new one' }
  : { id: g.id, intent: 'new', title: 'INC-900 slow export job', goal: 'Find out why the export job is slow.', template: 'code', priority: 'today', why: 'a new piece of work' });
const before = tasks();
await routeSignals([FOLLOW, OTHER], classify);
assert.equal(row(FOLLOW).state, 'routed', 'not a second task');
assert.equal(row(FOLLOW).task, 'M-1');
assert.doesNotMatch(row(FOLLOW).why ?? '', /gone/, 'the reason shown is not the classifier\'s reason for a new task');
assert.match((db.prepare("SELECT goal FROM tasks WHERE id = 'M-1'").get() as { goal: string }).goal, /cap the list width/, 'the task has the message');
assert.equal(row(OTHER).state, 'task', 'a ticket no task is on still makes a task');
assert.equal(tasks(), before + 1);
step('a new task asked for on a ticket that has a task becomes a message to that task');

// The classifier asks to route a message on one ticket to a task on another, with no thread or PR between them, only
// the same person in the same group DM (APP-2004): it becomes new work. Without a ticket in the message the classifier
// still decides.
db.prepare("UPDATE tasks SET state = 'proposed' WHERE id = 'M-11'").run();
const sam = (id: string, text: string) =>
  db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'slack', 'dm', 'Sam Porter in a group DM', ?, NULL, 'Sam Porter', ?, ?, 'new', ?)").run(id, text, day(27), id, day(27));
const ASK_OTHER = 'slack:C0GROUPDM1/1797001000.000400', ASK_SAME = 'slack:C0GROUPDM1/1797001100.000500';
sam(ASK_OTHER, 'could you re-review the BUG-2009 PRs?');
sam(ASK_SAME, 'any update on the blockers?');
const toM11 = async (groups: { id: string }[]): Promise<Decision[]> => groups.map((g): Decision => ({ id: g.id, intent: 'route', task: 'M-11', priority: 'today', why: 'Sam is on M-11' }));
const before2 = tasks();
await routeSignals([ASK_OTHER, ASK_SAME], toM11);
assert.equal(row(ASK_OTHER).state, 'task', 'a message on another ticket is not sent to the task: it is new work');
assert.notEqual(row(ASK_OTHER).task, 'M-11');
assert.match(row(ASK_OTHER).why ?? '', /another ticket than M-11|不是 M-11 的/);
assert.equal(tasks(), before2 + 1);
assert.equal(row(ASK_SAME).state, 'routed', 'a message that names no ticket still goes where the classifier says');
assert.equal(row(ASK_SAME).task, 'M-11');
// But a PR the task acted on, or a key it was given, ties a message to it whatever ticket the message names.
const onPr = 'gh:comment:1', onKey = 'jira:BUG-2013';
db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'github', 'comment', 'Sam Porter commented on e2e-tests#4801: [BUG-2012] fix', 'done', 'https://github.com/acme/e2e-tests/pull/4801', 'Sam Porter', ?, ?, 'new', ?)").run(onPr, day(27), onPr, day(27));
db.prepare("INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at, pr) VALUES ('A-2', 2, 'M-11', 'Bash', 'code.open', 'acme/e2e-tests', 'open PR', '{}', 'f2', 'ask', 'ask', 0, '', 'executed', ?, 'acme/e2e-tests#4801')").run(day(27));
db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'jira', 'comment', 'Comment on BUG-2013', 'port is up', NULL, 'Sam Porter', ?, ?, 'new', ?)").run(onKey, day(27), 'jira-comment:1', day(27));
const { addKey } = await import('../../src/taskKeys.ts');
addKey('M-11', 'jira:BUG-2013', 'session');
await routeSignals([onPr, onKey], toM11);
assert.equal(row(onPr).task, 'M-11', 'a message on a PR the task opened still goes to it');
assert.equal(row(onKey).task, 'M-11', 'so does one on a ticket the task was given as a key');
step('the classifier cannot send a message on one ticket to a task on another by person alone');

// A PR action you rejected never went out: it does not tie a message to the task.
const onRejected = 'gh:comment:2';
db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'github', 'comment', 'Sam Porter commented on e2e-tests#4802: [BUG-2014] fix', 'done', 'https://github.com/acme/e2e-tests/pull/4802', 'Sam Porter', ?, ?, 'new', ?)").run(onRejected, day(27), onRejected, day(27));
db.prepare("INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at, pr) VALUES ('A-3', 3, 'M-11', 'Bash', 'code.comment', 'acme/e2e-tests#4802', 'comment', '{}', 'f3', 'ask', 'ask', 0, '', 'rejected', ?, 'acme/e2e-tests#4802')").run(day(27));
await routeSignals([onRejected], toM11);
assert.notEqual(row(onRejected).task, 'M-11', 'a rejected action on the PR does not count as the task being on it');
// A turned-aside GitHub review request becomes a review task, so auto review can take it.
const reReview = 'gh:mention:3';
db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'github', 'mention', 'Sam Porter mentioned you on e2e-tests#4756: [BUG-2010] fix', 'pls re-review', 'https://github.com/acme/e2e-tests/pull/4756', 'Sam Porter', ?, 'review:BUG-2010', 'new', ?)").run(reReview, day(27), day(27));
await routeSignals([reReview], toM11);
const made = row(reReview).task;
assert.ok(made && made !== 'M-11', 'the review request is new work');
assert.equal((db.prepare('SELECT template FROM tasks WHERE id = ?').get(made) as { template: string }).template, 'pr-review', 'and a review task');
// Activity on your own PR carries the same review:<ticket> key, but is no review request.
const ownPr = 'gh:author:4';
db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'github', 'pr_activity', 'Sam Porter has new activity on your PR: e2e-tests#4757 [BUG-2011] fix', 'pls review the test', 'https://github.com/acme/e2e-tests/pull/4757', 'Sam Porter', ?, 'review:BUG-2011', 'new', ?)").run(ownPr, day(27), day(27));
await routeSignals([ownPr], toM11);
const madeOwn = row(ownPr).task;
assert.ok(madeOwn && madeOwn !== 'M-11');
assert.notEqual((db.prepare('SELECT template FROM tasks WHERE id = ?').get(madeOwn) as { template: string }).template, 'pr-review', 'activity on your own PR is not made a review task');
// A task you dropped is not "the same thing" because of a ticket it only read about around its messages.
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES ('M-30', 30, 'Tidy the board', ?, 'code', 'dropped', 'chat:30', ?, ?)").run(`Tidy the board.\n\n${AROUND} (may be stale; check before relying on it):\n- earlier: BUG-2019 is still open`, day(27), day(27));
db.prepare("INSERT INTO events (task, kind, title, at) VALUES ('M-30', 'state', 'You dropped this task', ?)").run(new Date().toISOString());
const onDropped = 'slack:C0GROUPDM1/1797002000.000600';
sam(onDropped, 'BUG-2019 needs a look');
await routeSignals([onDropped], toM11);
assert.equal(row(onDropped).state, 'task', 'a dropped task that only read about the ticket does not hide the message');
step('the turned-aside route counts only actions that went out, keeps review requests reviews, and dropped tasks own only their own goal');

console.log('route: all passed');
process.exit(0);
