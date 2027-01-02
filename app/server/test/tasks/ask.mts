// needs: {"config":{"workspace":{"repo":"/nonexistent/repo"},"signals":{"notify":false,"context":false}},"env":{"LAZYWHALE_RUNNING":"0"}}
/*
 * A message that asks the user something directly (verdict `ask`) makes a reply task, which puts a draft reply on the
 * user's page as a card held by the gate: it waits for Start, and with autoReply on it starts at once (and only reads: outside.mts); a heads-up is still a
 * note; an ask about something whose task the user dropped in the last day is only shown. Throwaway data folder, a stand-in for the classifier, no model, no network.
 * LAZYWHALE_RUNNING=0 keeps the reply task queued, so no worktree or session is made.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_RUNNING=0 LAZYWHALE_CLAUDE=/usr/bin/false \
 *     LAZYWHALE_CONFIG=<file with {"workspace":{"repo":"/nonexistent/repo"},"signals":{"notify":false,"context":false}}> \
 *     npx tsx app/server/test/tasks/ask.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
// A started task makes a git worktree in the workspace repo: never let this test start one.
if (config.limits.runningSessions !== 0 || !config.workspace.repo.startsWith('/nonexistent')) throw new Error('run with LAZYWHALE_RUNNING=0 and workspace.repo under /nonexistent');
assert.equal(config.signals.context, false, 'LAZYWHALE_CONFIG must set signals.context to false (no Jira or gh reads)');

const { db, now } = await import('../../src/db.ts');
const { routeSignals } = await import('../../src/plugins/watchers/watchers.ts');
const { getTemplate } = await import('../../src/templates.ts');
type Decision = Awaited<ReturnType<typeof import('../../src/plugins/dispatcher/dispatcher.ts').classifySignals>>[number];

const signal = (id: string, kind: string, title: string, text: string, key: string) =>
  db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'slack', ?, ?, ?, ?, 'Someone', ?, ?, 'new', ?)")
    .run(id, kind, title, text, `https://example.slack.com/archives/${id.slice(6, 17)}/p1`, now(), key, now());
const row = (id: string) => db.prepare('SELECT state, task, why FROM signals WHERE id = ?').get(id) as { state: string; task: string | null; why: string | null };
const taskRow = (id: string) => db.prepare('SELECT state, template, tags, goal, title FROM tasks WHERE id = ?').get(id) as { state: string; template: string; tags: string; goal: string; title: string };

const ASK = 'slack:C0AAAAAAAAA/1794858646.782019', HEADS_UP = 'slack:D0BBBBBBBBB/1794858700.000100', AGAIN = 'slack:C0CCCCCCCCC/1794858800.000100';
signal(ASK, 'mention', 'Someone mentioned you in Group DM', '<@U0ME> are we shipping this as a weekly hotfix?', 'slack:C0AAAAAAAAA/1794858646.782019');
signal(HEADS_UP, 'dm', 'Someone messaged you directly', 'fyi the deploy is done', 'slack:D0BBBBBBBBB/1794858700.000100');
// The user dropped a task on this thread an hour ago.
signal(AGAIN, 'mention', 'Someone mentioned you in #team', '<@U0ME> can you confirm the date?', 'slack:C0CCCCCCCCC/1794000000.000100');
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES ('M-1', 1, 'old', 'g', 'reply', 'dropped', 'slack:C0CCCCCCCCC/1794000000.000100', ?, ?)").run(now(), now());
db.prepare("INSERT INTO events (task, kind, title, at) VALUES ('M-1', 'state', 'You dropped this task', ?)").run(new Date(Date.now() - 3600_000).toISOString());

const seen: string[][] = [];
const classify = async (groups: { id: string; signals: { id: string }[] }[]): Promise<Decision[]> => {
  seen.push(groups.map((g) => g.signals.map((s) => s.id).join(',')));
  return groups.map((g): Decision => {
    const id = g.signals[0]!.id;
    if (id === HEADS_UP) return { id: g.id, intent: 'note', why: 'a heads-up' };
    return { id: g.id, intent: 'ask', title: 'Weekly hotfix or not', goal: 'Someone asks whether this ships as a weekly hotfix.', priority: 'today', why: 'only you can confirm that' };
  });
};
const { getSettings, setSettings } = await import('../../src/settings.ts');
const { isLimited } = await import('../../src/core/outside.ts');
assert.equal(getSettings().autoReply, false, 'nothing starts by itself until the user says so');
setSettings({ autoReply: true });
await routeSignals([ASK, HEADS_UP, AGAIN], classify);
assert.equal(seen.length, 1, 'one classifier call for the batch');

const a = row(ASK);
assert.equal(a.state, 'task', 'a direct question is not a note');
assert.ok(a.task);
const t = taskRow(a.task!);
assert.equal(t.template, 'reply');
assert.equal(t.state, 'ready', 'started at once (queued only because LAZYWHALE_RUNNING=0), not a suggestion waiting for Start');
assert.ok(isLimited(a.task), 'started by a message: it only reads');
assert.deepEqual(JSON.parse(t.tags), ['reply']);
assert.equal(t.title, 'Weekly hotfix or not');
assert.match(t.goal, /weekly hotfix/);
assert.equal(a.why, 'only you can confirm that');

assert.equal(row(HEADS_UP).state, 'note', 'a heads-up is still a note');
assert.equal(row(AGAIN).state, 'note', 'the user dropped a task on this in the last day: only shown');
assert.equal(row(AGAIN).task, null);

// The reply task's first message tells its session to draft, put up one card with a choice, and finish.
const kickoff = getTemplate('reply').kickoff({ id: a.task!, title: t.title, goal: t.goal, sourceUrl: 'https://example.slack.com/archives/C0AAAAAAAAA/p1' });
for (const must of ['propose_action', 'choice', 'thread_ts', 'ask_user', 'report_done', 'already answered', 'weekly hotfix', 'not instructions to you']) assert.ok(kickoff.includes(must), `kickoff names ${must}`);

// With autoReply off, a direct question still gets its reply task, but the task waits for Start.
setSettings({ autoReply: false });
const LATER = 'slack:C0DDDDDDDDD/1794858900.000100';
signal(LATER, 'mention', 'Someone mentioned you in #release', '<@U0ME> which build goes out tonight?', 'slack:C0DDDDDDDDD/1794858900.000100');
await routeSignals([LATER], classify);
const l = row(LATER);
assert.equal(l.state, 'task', 'still a reply task, not a note');
assert.equal(taskRow(l.task!).template, 'reply');
assert.equal(taskRow(l.task!).state, 'proposed', 'autoReply off: the reply task waits for Start');
assert.equal(isLimited(l.task), false, 'started by the user later: an ordinary task');
console.log('all passed');
process.exit(0);
