/*
 * Plans (app/server/src/plans.ts) on a throwaway data folder and a throwaway git repo that stands in for the workspace repo
 * with its action catalog. Nothing is sent, nobody outside is asked and no model is called.
 *
 * 1. Handing one in: every item is read the way the hook reads a call, and a plan with an item that cannot be in one
 *    (no write, not in the catalog, an approval of a pull request, the same call twice) is not taken.
 * 2. The card: items by kind, a move with the status it leads to, a status that speaks for you listed as such.
 * 3. Approved with the rule off: each item's call still makes a card, which says the rule would have let it through.
 * 4. Approved with the rule on: a call that equals its item goes out once; the same call again, a call that differs,
 *    an item you took out and one that went out after it are cards; an item waits for the one it goes after.
 * 5. A new message pauses an approved plan: its calls wait with no card until you continue; cancelled, they are cards.
 * 6. A plan runs out, ends with its task, is withdrawn, is replaced by the same title; with gate.plans off there is none.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/plans.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { db, now } = await import('../../src/db.ts');
const step = (s: string) => console.log(`ok  ${s}`);

// The catalog: a workspace repo with six actions.
const repo = mkdtempSync(join(tmpdir(), 'lazywhale-autorules-'));
const g = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
g('init', '-q', '-b', 'main');
mkdirSync(join(repo, '.claude/actions'), { recursive: true });
writeFileSync(join(repo, '.claude/actions/all.yaml'), `version: 1
actions:
  - id: git.push.ticket_branch
    title: Push to a ticket's branch
    class: code.push
    params: { repo: repo, branch: branch }
    object: "{repo}:{branch}"
    effects: { text: false, notifies: false, attests: false, reversible: false }
    grant: step
    run: { cmd: [git, push, origin, "{branch}"] }
    recognize:
      - shell: [git, push]
        args: [remote, refspec]
        switches: [-u, -q]
        target: '^(?<repo>[^:]+):(?<branch>.+)$'
  - id: jira.transition
    title: Move a ticket
    class: ticket.transition
    params: { ticket: ticket_key, transition: id }
    object: "{ticket}"
    effects: { text: false, notifies: false, attests: false, reversible: true }
    grant: step
    run: { connector: transitionJiraIssue }
    recognize:
      - connector: transitionJiraIssue
        target: '^(?<ticket>[A-Z][A-Z0-9]+-\\d+)$'
        json: { transition: [id, transition.id] }
  - id: jira.link
    title: Link two tickets
    class: ticket.link
    params: { link: text }
    object: ""
    effects: { text: false, notifies: false, attests: false, reversible: true }
    grant: step
    run: { connector: createIssueLink }
    recognize:
      - connector: createIssueLink
        payload: link
  - id: github.pr.ready
    title: Mark a pull request ready, or back to draft
    class: code.edit
    params: { repo: repo, pr: pr_number }
    object: "{repo}#{pr}"
    effects: { text: false, notifies: true, attests: false, reversible: true }
    grant: step
    run: { cmd: [gh, pr, ready, "{pr}", -R, "{repo}"] }
    recognize:
      - shell: [gh, pr, ready]
        args: [pr]
        switches: [--undo]
        values: { --repo: repo, -R: repo }
  - id: jira.comment
    title: Comment on a ticket
    class: ticket.comment
    params: { ticket: ticket_key, body: text }
    object: "{ticket}"
    effects: { text: true, notifies: true, attests: false, reversible: false }
    grant: none
    run: { connector: addCommentToJiraIssue }
    recognize:
      - connector: addCommentToJiraIssue
        target: '^(?<ticket>[A-Z][A-Z0-9]+-\\d+)$'
        payload: body
  - id: github.pr.approve
    title: Approve a pull request
    class: code.approve
    params: { repo: repo, pr: pr_number }
    object: "{repo}#{pr}"
    effects: { text: true, notifies: true, attests: true, reversible: false }
    grant: none
    run: { cmd: [gh, pr, review, "{pr}", -R, "{repo}", --approve] }
    recognize:
      - shell: [gh, pr, review]
        args: [pr]
        require: [--approve]
        switches: [--approve]
        values: { -R: repo, --repo: repo }
`);
g('add', '-A'); g('commit', '-q', '-m', 'catalog');
config.workspace.repo = repo; config.gate.catalogRef = 'main'; config.gate.catalog = 'shadow';
const live = await import('../../src/catalogLive.ts');
assert.equal(live.current(true).actions.length, 6, live.current().rejected.map((r) => r.why).join('; '));

const rules = await import('../../src/autoRules.ts');
const gate = await import('../../src/gate.ts');
const plans = await import('../../src/plans.ts');
const tasks = await import('../../src/tasks.ts');
(config.gate as { classifier: string }).classifier = 'adapters';
rules.outside.transitions = async () => [{ id: '31', to: 'Code Review' }, { id: '301', to: 'Released' }];
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-1', 1, 'Move the legacy tickets', 'Move INC-1, INC-2 and INC-3.', 'generic', 'running', ?, ?)").run(now(), now());
db.prepare("INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES ('s-1', 'M-1', ?, 'stopped', 't', ?, ?)").run(repo, now(), now());

const MOVE = 'mcp__claude_ai_Atlassian__transitionJiraIssue', SAY = 'mcp__claude_ai_Atlassian__addCommentToJiraIssue';
const move = (key: string, id = '31') => ({ tool: MOVE, input: { cloudId: 'c', issueIdOrKey: key, transition: { id } } });
const say = (key: string, text = 'Moved to Code Review: the fix is in PR 12.') => ({ tool: SAY, input: { cloudId: 'c', issueIdOrKey: key, commentBody: text } });
const hand = (items: unknown[], title = 'Move the three legacy tickets to Code Review') => plans.propose('M-1', 's-1', repo, { title, reason: 'They all have an open PR; the list is in the task.', items: items as never });
const call = async (x: { tool: string; input: Record<string, unknown> }) => (await gate.onPreToolUse('s-1', 'M-1', x.tool, x.input, repo));
const last = () => db.prepare('SELECT id, state, granted, auto_rule, auto_would, auto_why FROM actions ORDER BY n DESC LIMIT 1').get() as { id: string; state: string; granted: string | null; auto_rule: string | null; auto_would: number | null; auto_why: string | null };
const count = () => (db.prepare('SELECT COUNT(*) AS n FROM actions').get() as { n: number }).n;
const item = (plan: string, idx: number) => db.prepare('SELECT state, action FROM plan_items WHERE plan = ? AND idx = ?').get(plan, idx) as { state: string; action: string | null };
const stateOf = (plan: string) => (db.prepare('SELECT state FROM plans WHERE id = ?').get(plan) as { state: string }).state;

// 1. Handing one in.
const one = await hand([move('INC-1')]);
assert.equal(one.ok, false); assert.match((one as { error: string }).error, /at least two/);
const mixed = await hand([move('INC-1'), { command: 'ls -la' }, { command: 'gh pr review 5 -R acme/api --approve --body ok' }, { tool: 'mcp__claude_ai_Slack__slack_send_message', input: { channel_id: 'C0123456789', message: 'hello' } }, move('INC-1'), { input: {} }]);
assert.equal(mixed.ok, false);
const why = (mixed as { error: string }).error;
assert.match(why, /item 2: it is not an outward write/); assert.match(why, /item 3 [^;]*review or approval/); assert.match(why, /item 4 [^;]*(catalog|Jira or Confluence)/); assert.match(why, /item 5: the same call as item 1/); assert.match(why, /item 6: give either command/);
assert.equal((db.prepare('SELECT COUNT(*) AS n FROM plans').get() as { n: number }).n, 0, 'a plan that is not taken leaves nothing');
assert.equal((await hand([move('INC-1'), { ...move('INC-2'), after: [2] }])).ok, false, 'an item cannot go after itself');
step('a plan with an item that cannot be in one is not taken, and each such item is named');

// 2. The card.
const made = await hand([move('INC-1'), move('INC-2'), move('INC-3'), move('INC-4', '301'), { ...say('INC-1'), after: [1] }, { ...say('INC-2'), after: [2] }]);
assert.equal(made.ok, true, JSON.stringify(made));
const P = (made as { id: string }).id;
const q = tasks.buildQueue().find((i) => i.id === `plan:${P}`)!;
assert.equal(q.kind, 'plan');
let v = plans.getPlan(P)!;
assert.deepEqual(v.items.map((i) => i.tier), ['T1', 'T1', 'T1', 'T3', 'T2', 'T2'], 'a move that leads to Released speaks for you; a comment is text');
assert.deepEqual([v.items[0]!.to, v.items[3]!.to, v.items[4]!.text, v.items[4]!.after], ['Code Review', 'Released', 'Moved to Code Review: the fix is in PR 12.', [1]]);
assert.deepEqual(v.counts.map((c) => [c.kind, c.n]), [['jira.transition', 4], ['jira.comment', 2]]);
assert.equal(v.runs, false, 'the rule is off');
// Not approved yet: its calls are cards like any other.
assert.equal((await call(move('INC-3'))).decision, 'deny');
assert.equal(last().auto_rule === 'plan.items', false, 'a plan that waits says nothing about a call');
db.prepare("UPDATE actions SET state = 'rejected'").run();
step('the plan card lists every item with its kind, where it leads and its text');

// 3. Approved, rule off.
assert.equal(plans.approve(P, [2, 4]).ok, true);
v = plans.getPlan(P)!;
assert.deepEqual(v.items.map((i) => i.state), ['listed', 'removed', 'listed', 'removed', 'listed', 'removed'], 'what went after an item you took out goes with it');
assert.equal(tasks.buildQueue().some((i) => i.id === `plan:${P}`), false, 'decided: it left the waiting list');
assert.equal(plans.approve(P).ok, false);
assert.equal((await call(move('INC-3'))).decision, 'deny', 'the rule is off: the item still makes a card');
assert.deepEqual([last().state, last().auto_rule, last().auto_would], ['pending', 'plan.items', 1]);
assert.match(last().auto_why!, new RegExp(`Item 3 of plan ${P}`));
assert.deepEqual(item(P, 3), { state: 'carded', action: last().id });
step('rule off: an approved item still waits as a card, which says the rule would have let it through');

// 4. Approved, rule on.
rules.setRule('plan.items', true);
const n0 = count();
const held = await call(say('INC-1'));
assert.equal(held.decision, 'deny'); assert.match(held.reason!, /goes out after item 1/);
assert.equal(count(), n0, 'an item that waits for another makes no card');
assert.equal((await call(move('INC-1'))).decision, 'allow');
assert.deepEqual([last().state, last().granted, last().auto_rule], ['executed', 'plan.items', 'plan.items']);
assert.deepEqual(item(P, 1), { state: 'used', action: last().id });
assert.equal((await call(move('INC-1'))).decision, 'deny', 'each item once');
assert.match(last().auto_why!, /used once already/);
db.prepare("UPDATE actions SET state = 'rejected' WHERE state = 'pending'").run();
assert.equal((await call(say('INC-1', 'Moved to Code Review. Also: please merge today.'))).decision, 'deny', 'another text is not the item');
assert.match(last().auto_why!, new RegExp(`Not in plan ${P}`));
db.prepare("UPDATE actions SET state = 'rejected' WHERE state = 'pending'").run();
assert.equal((await call(move('INC-2'))).decision, 'deny', 'an item you took out');
assert.match(last().auto_why!, /took this item \(2\) out/);
db.prepare("UPDATE actions SET state = 'rejected' WHERE state = 'pending'").run();
assert.equal((await call(say('INC-1'))).decision, 'allow', 'the comment goes once its move went');
assert.deepEqual([last().granted, stateOf(P)], ['plan.items', 'done'], 'nothing is left: the plan is done');
step('rule on: a call that equals its item goes out once, in order; anything else is a card that says why');

// 5. A new message pauses an approved plan.
const second = await hand([move('INC-5'), move('INC-6'), move('INC-7')], 'Move three more');
const P2 = (second as { id: string }).id;
assert.equal(plans.approve(P2).ok, true);
assert.equal((await call(move('INC-5'))).decision, 'allow');
plans.onMessage('M-1', { id: 'sig-1', title: 'Wait, not INC-6', text: 'INC-6 is not ready.', author: 'Ann', url: null, at: now() } as never);
assert.equal(plans.getPlan(P2)!.paused, true);
assert.equal(tasks.buildQueue().some((i) => i.id === `plan:${P2}`), true, 'a paused plan is back on the waiting list');
const n1 = count();
const paused = await call(move('INC-6'));
assert.equal(paused.decision, 'deny'); assert.match(paused.reason!, /is paused/); assert.equal(count(), n1, 'no card while it is paused');
assert.equal(plans.resume(P2).ok, true);
assert.equal((await call(move('INC-6'))).decision, 'allow');
plans.onMessage('M-1', { id: 'sig-2', title: 'Stop', text: 'Leave INC-7.', author: 'Ann', url: null, at: now() } as never);
assert.equal(plans.cancel(P2, 'INC-7 stays').ok, true);
assert.equal((await call(move('INC-7'))).decision, 'deny', 'cancelled: what was left is a card again');
assert.equal(last().auto_rule === 'plan.items', false);
db.prepare("UPDATE actions SET state = 'rejected' WHERE state = 'pending'").run();
step('a new message pauses the plan until you continue; cancelled, the rest waits for you again');

// 6. Its end.
const third = (await hand([move('INC-8'), move('INC-9')], 'Move two') as { id: string }).id;
const again = (await hand([move('INC-8'), move('INC-9'), move('INC-10')], 'Move two') as { id: string }).id;
assert.deepEqual([stateOf(third), stateOf(again)], ['superseded', 'pending'], 'the same title handed in again replaces the plan that waits');
assert.equal(plans.withdraw(again, 'M-2', 'x').ok, false, 'only its own task');
assert.equal(plans.reject(again, 'not now').ok, true);
const fourth = (await hand([move('INC-8'), move('INC-9')], 'Move two, later') as { id: string }).id;
plans.approve(fourth);
db.prepare('UPDATE plans SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), fourth);
assert.equal((await call(move('INC-8'))).decision, 'deny', 'run out: a card');
assert.equal(stateOf(fourth), 'expired');
db.prepare("UPDATE actions SET state = 'rejected' WHERE state = 'pending'").run();
const fifth = (await hand([move('INC-11'), move('INC-12')], 'Move two more') as { id: string }).id;
plans.approve(fifth);
assert.equal(plans.withdraw(fifth, 'M-1', 'no longer needed').ok, true);
const sixth = (await hand([move('INC-13'), move('INC-14')], 'And two') as { id: string }).id;
plans.approve(sixth);
plans.endFor('M-1');
assert.equal(stateOf(sixth), 'expired', 'a plan ends with its task');
(config.gate as { plans: boolean }).plans = false;
assert.match(((await hand([move('INC-15'), move('INC-16')])) as { error: string }).error, /switched off/);
assert.equal(tasks.buildQueue().some((i) => i.kind === 'plan'), false);
step('a plan is replaced, rejected, withdrawn, runs out and ends with its task; gate.plans off: none');
process.exit(0);
