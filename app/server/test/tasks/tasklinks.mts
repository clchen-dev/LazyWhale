/*
 * Which PRs a task's Overview lists (app/server/src/taskLinks.ts prRefs), on a throwaway data folder; GitHub is not asked:
 * 1. A PR the task opened is found from what `gh pr create` printed (its action's target is the base branch, whose
 *    digits are not a PR number).
 * 2. A PR the task only commented on or edited (code.comment, code.edit) is found from the action's target.
 * 3. A held comment, a link in the goal and a push that printed an open PR's link are found; a push's "create a pull
 *    request" link and another task's actions are not.
 * 4. Which tickets could not be read is said (a stand-in for Jira): the network, a sign-in that ended, Jira's "not found" to
 *    somebody it does not know. A key Jira really does not have is not one of them, and neither is any without Jira.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false LAZYWHALE_CONFIG=<file with {"signals":{"notify":false}}> \
 *     npx tsx app/server/test/tasks/tasklinks.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const { prRefs } = await import('../../src/taskLinks.ts');

const TASK = 'M-1', OTHER = 'M-2';
for (const [id, n] of [[TASK, 1], [OTHER, 2]] as const) {
  db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, n, 'Metrics exporter', id === TASK ? 'Finish https://github.com/o/charts/pull/1510 and its ports' : 'other work', 'generic', 'running', now(), now());
}
let n = 0;
const act = (task: string, cls: string, target: string | null, command: string, result: string | null) => {
  n++;
  db.prepare(`INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, result, command, created_at)
    VALUES (?, ?, ?, 'Bash', ?, ?, 's', '', ?, 'L1', 'L1', 0, '', 'executed', ?, ?, ?)`).run(`A-${n}`, n, task, cls, target, `f${n}`, result, command, now());
};
const out = (url: string) => JSON.stringify({ stdout: url, stderr: '', interrupted: false });

// 1. Opened by the task: only the printed link names it.
act(TASK, 'code.open', 'REL.202602AM3.External', 'gh pr create -R o/e2e-tests --head REL.202602AM3.External.WEB-1 --base REL.202602AM3.External --title t --body-file b.md', out('https://github.com/o/e2e-tests/pull/4376'));
act(TASK, 'code.open', null, 'gh pr create -R o/e2e-tests -B REL.202611D.External -H REL.202611D.External.WEB-1 -t t -F b.md', out('https://github.com/o/e2e-tests/pull/4377'));
// 2. PRs the task only commented on or edited.
act(TASK, 'code.comment', '1511', 'gh pr comment 1511 -R o/charts --body-file c.md', out('https://github.com/o/charts/pull/1511#issuecomment-1'));
act(TASK, 'code.edit', '1512', 'gh pr edit 1512 -R o/charts --title t', null);
// 3. A held comment, a push to an open PR, a push that only offers to create one, another task.
act(TASK, 'code.comment', '354', 'gh pr comment 354 -R o/infra --body-file c.md', null);
act(TASK, 'code.push', 'o/tsh:REL.202602AM3.External.WEB-1', 'git -C /x push origin REL.202602AM3.External.WEB-1', out('remote: View pull request for REL.202602AM3.External.WEB-1:\nremote:   https://github.com/o/tsh/pull/91'));
act(TASK, 'code.push', 'o/tsh:REL.202611D.External.WEB-1', 'git -C /x push origin REL.202611D.External.WEB-1', out("remote: Create a pull request for 'x' on GitHub by visiting:\nremote:   https://github.com/o/tsh/pull/new/REL.202611D.External.WEB-1"));
act(OTHER, 'code.open', 'master', 'gh pr create -R o/other --head b --base master --title t --body-file b.md', out('https://github.com/o/other/pull/7'));

const got = prRefs(TASK).map((p) => `${p.repo}#${p.n}`).sort();
assert.deepEqual(got, ['o/charts#1510', 'o/charts#1511', 'o/charts#1512', 'o/e2e-tests#4376', 'o/e2e-tests#4377', 'o/infra#354', 'o/tsh#91']);
assert.ok(!got.some((x) => /#2026/.test(x)), 'a base branch is not read as a PR number');
console.log('ok  links: PRs the task opened, PRs it commented on or edited, held comments, the goal\'s link and a push\'s open PR are listed; a "create a PR" link and other tasks are not');
// 4. Tickets that could not be read.
const { config } = await import('../../src/config.ts');
const { writeFileSync } = await import('node:fs');
const { taskLinks } = await import('../../src/taskLinks.ts');
const file = `${process.env.LAZYWHALE_DATA}/jira-token`;
writeFileSync(file, 'not-a-real-one', { mode: 0o600 });
Object.assign(config.signals, { jiraVia: 'api', jiraSite: 'jira.test', jiraTokenFile: file });
config.me.email = 'sam@example.com';
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-3', 3, 'AB-11 and AB-12', 'GPT-55 too', 'generic', 'running', ?, ?)").run(now(), now());
let jira: (path: string) => number = () => 200;
globalThis.fetch = (async (url: string) => {
  const path = new URL(url).pathname, code = jira(path);
  return new Response(JSON.stringify({ key: path.split('/').pop(), fields: { summary: 's', status: { name: 'Done', statusCategory: { key: 'done' } } } }), { status: code, headers: { 'retry-after': '0.01' } });
}) as typeof fetch;
const look = async () => { const l = await taskLinks('M-3', true); return [l.tickets.map((t) => t.key).join(' '), (l.unread ?? []).join(' ')]; };
jira = (p) => (/GPT/.test(p) ? 404 : 200);
assert.deepEqual(await look(), ['AB-11 AB-12', ''], 'GPT-55 is no ticket');
jira = (p) => (/AB-12/.test(p) ? 400 : /GPT/.test(p) ? 404 : 200);
assert.deepEqual(await look(), ['AB-11', 'AB-12'], 'one could not be read');
jira = () => 401;
assert.deepEqual(await look(), ['', 'AB-11 AB-12 GPT-55'], 'the sign-in ended');
jira = (p) => (/myself/.test(p) ? 401 : 404);
assert.deepEqual(await look(), ['', 'AB-11 AB-12 GPT-55'], '"not found" to somebody Jira does not know');
jira = (p) => (/myself/.test(p) ? 200 : 404);
assert.deepEqual(await look(), ['', ''], 'Jira knows who asks: there are no such tickets');
config.signals.jiraSite = '';
assert.deepEqual(await look(), ['', ''], 'Jira is not used');
console.log('ok  a ticket that could not be read is named, a key that is no ticket is not');
console.log('all task-link checks passed');
process.exit(0);
