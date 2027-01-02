/*
 * The auto rules (app/server/src/autoRules.ts) on a throwaway data folder and a throwaway git repo that stands in for the
 * workspace repo with its action catalog. Nothing is sent, nobody outside is asked and no model is called.
 *
 * 1. The switches: a default, the setting a row replaces, `gate.rules` in the config, your switch on the page, in
 *    that order; "all off" turns every one off and one click puts them back.
 * 2. What a rule says about a call: text and attestations are covered by no rule; a push to a branch of the task's
 *    own ticket is covered, and each failed condition says which; a ticket's move depends on the task's own goal and
 *    on the status it leads to; a redo is the very call you approved, word for word; a force push, a remote pointed
 *    elsewhere, a call with a field the rule does not know and a status that attests are covered by nothing; a row
 *    read back asks nobody outside.
 * 3. Through the hook: off, the call waits and its card says what the rule would have done; on, it goes out with no
 *    card and is kept under the rule's name.
 * 4. The page: what a rule would have let through beside what you decided, and when it could be turned on.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/autorules.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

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
const sessions = await import('../../src/sessions.ts');
// Nobody outside is asked: Jira's answer is set here.
let asked = 0;
rules.outside.transitions = async () => { asked++; return [{ id: '31', to: 'Code Review' }, { id: '301', to: 'Released' }]; };
rules.outside.pr = async () => null;
let pushesTo = 'acme/api';
rules.outside.pushSlug = async () => pushesTo;

// 1. The switches.
rules.addRuleRow({ id: 'test.line', title: ['测试', 'Test'], covers: ['测试', 'Test'], defaultOn: true, grants: ['test.grant'] });
assert.equal(rules.ruleOn('test.line'), true, 'what runs alone today is on');
assert.equal(rules.ruleOn('own.push'), false, 'a new rule is off');
assert.equal(rules.ruleOn('no.such'), false);
config.gate.followPorts = false;
assert.equal(rules.ruleOn('follow.port'), false, 'the old setting still decides until the switch is flipped');
config.gate.followPorts = true;
config.gate.rules = { 'own.push': true };
assert.equal(rules.ruleOn('own.push'), true, 'gate.rules in the config');
assert.equal(rules.setRule('own.push', false).ok, true);
assert.equal(rules.ruleOn('own.push'), false, 'your switch on the page wins');
assert.equal(rules.setRule('no.such', true).ok, false);
config.gate.rules = {};
assert.equal(rules.grantOn('test.grant'), true); assert.equal(rules.grantOn('a.grant.no.row.stands.for'), false, 'no row, no way out');
const before = rules.autoCount();
rules.allOff();
assert.deepEqual(rules.autoCount(), { pilot: false, on: 0, total: before.total, narrowed: 0 }); assert.equal(rules.grantOn('test.grant'), false);
assert.equal(rules.view().canRestore, true);
assert.equal(rules.restore().ok, true);
assert.deepEqual(rules.autoCount(), before, 'one click puts them back');
assert.equal(rules.restore().ok, false);
step('a switch: your click, else the config, else the setting it replaces, else its default; all off and back');

// 2. What a rule says.
const addTask = (id: string, template: string, title: string, goal = '') => db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)").run(id, Number(id.slice(2)), title, goal, template, now(), now());
addTask('M-1', 'own-fix', 'INC-100 fix the widget', 'Fix INC-100.\n\nWhat LazyWhale read around it when it arrived\n- Someone also spoke of INC-999.');
addTask('M-2', 'pr-review', 'Review INC-100');
const fp = (task: string, cls: string, target: string) => `${task}|${cls}|${target}`;
const push = (task: string, branch: string, command = `git push origin ${branch}`, cls = 'code.push') => rules.evaluate({ task, tool: 'Bash', cls, target: `acme/api:${branch}`, payload: 'commits', command, cwd: repo, fingerprint: fp(task, cls, branch) }, true);
const ok = await push('M-1', 'REL.202602AM3.External.INC-100');
assert.deepEqual([ok?.rule, ok?.would], ['own.push', true]);
assert.deepEqual([(await push('M-1', 'REL.202602AM3.External.INC-2000'))?.would, (await push('M-1', 'REL.202602AM3.External.INC-999'))?.would], [false, false], 'another ticket, and one LazyWhale only read about, are not the task\'s own');
assert.match((await push('M-1', 'REL.202602AM3.External'))!.why, /release line/);
assert.match((await push('M-1', 'INC-100-fix', 'git push fork INC-100-fix'))!.why, /gate\.ownRemotes/);
// A force push written as +refspec reads as a plain push in the catalog: its class says what it is.
const forced = await push('M-1', 'REL.202602AM3.External.INC-100', 'git push origin +REL.202602AM3.External.INC-100', 'code.push.force');
assert.deepEqual([forced?.rule, forced?.would], [null, false]); assert.match(forced!.why, /code\.push\.force/);
// Not one plain push: a -c that points the remote elsewhere, a -C, a + in front of the refspec.
for (const cmd of ['git -c remote.origin.pushurl=https://example.com/x.git push origin REL.202602AM3.External.INC-100', 'git -C /tmp/elsewhere push origin REL.202602AM3.External.INC-100', 'git push origin +REL.202602AM3.External.INC-100'])
  assert.match((await push('M-1', 'REL.202602AM3.External.INC-100', cmd))!.why, /not one plain git push/, cmd);
assert.equal((await push('M-1', 'REL.202602AM3.External.INC-100', 'git push -u origin HEAD:REL.202602AM3.External.INC-100'))?.would, true, 'a refspec onto the same branch is the same push');
// The remote's push URL was pointed somewhere else: the name alone is not trusted.
pushesTo = 'someone/else';
assert.match((await push('M-1', 'REL.202602AM3.External.INC-100'))!.why, /pushes to someone\/else/);
pushesTo = 'acme/api';
assert.equal(rules.plainPush('cd ../api && git push -q origin a:b')?.dst, 'b'); assert.equal(rules.plainPush('git push origin a && rm -rf x'), null);
const review = await push('M-2', 'REL.202602AM3.External.INC-100');
assert.deepEqual([review?.rule, review?.would], ['own.push', false], 'a review task pushes to someone else\'s branch');
assert.match(review!.why, /pr-review/);
const text = await rules.evaluate({ task: 'M-1', tool: 'mcp__claude_ai_Atlassian__addCommentToJiraIssue', cls: 'ticket.comment', target: 'INC-100', payload: 'done', command: null, fingerprint: 'x' }, true);
assert.deepEqual([text?.rule, text?.would], [null, false]); assert.match(text!.why, /text people read/);
const attest = await rules.evaluate({ task: 'M-1', tool: 'Bash', cls: 'code.approve', target: 'acme/api#7', payload: 'gh pr review 7 -R acme/api --approve', command: null, fingerprint: 'y' }, true);
assert.match(attest!.why, /speaks for you/);
const custom = await rules.evaluate({ task: 'M-1', tool: 'mcp__x__do_thing', cls: 'unknown.write', target: null, payload: '{}', command: null, fingerprint: 'z' }, true);
assert.match(custom!.why, /not an action of the catalog/);
const move = (task: string, ticket: string, id: string, liveNow = true, more: Record<string, unknown> = {}) => rules.evaluate({ task, tool: 'mcp__claude_ai_Atlassian__transitionJiraIssue', cls: 'ticket.transition', target: ticket, payload: JSON.stringify({ id }), command: null, callInput: JSON.stringify({ cloudId: 'c', issueIdOrKey: ticket, transition: { id }, ...more }), fingerprint: fp(task, 'ticket.transition', ticket) }, liveNow);
assert.equal(await move('M-1', 'INC-100', '31', false), null, 'read back with nothing kept: not known, and Jira is not asked');
assert.equal(asked, 0);
assert.deepEqual([(await move('M-1', 'INC-100', '31'))?.would, asked], [true, 1]);
const released = await move('M-1', 'INC-100', '301');
assert.equal(released?.would, false); assert.match(released!.why, /Released speaks for you/);
assert.equal(asked, 2, 'a call being made always asks Jira');
assert.equal((await move('M-1', 'INC-100', '31', false))?.would, true, 'what Jira said is kept for that ticket, so its rows read back can be judged');
assert.equal(await move('M-1', 'INC-101', '31', false), null, 'and for no other ticket: its workflow may be another');
assert.match((await move('M-1', 'INC-999', '31'))!.why, /not in this task's own goal/);
assert.match((await move('M-1', 'INC-100', '77'))!.why, /does not offer this transition/);
assert.match((await move('M-1', 'INC-100', '31', true, { fields: { resolution: { name: 'Done' } } }))!.why, /also carries fields/, 'a field the rule does not know');
assert.match((await move('M-1', 'INC-100', '31', true, { transition: { id: '31', comment: 'x' } }))!.why, /also carries transition\.comment/);
// A link: the two ends are the call's own two fields; a key in another field counts for nothing.
addTask('M-3', 'generic', 'INC-100 and INC-200');
const link = (input: Record<string, unknown>) => rules.evaluate({ task: 'M-3', tool: 'mcp__claude_ai_Atlassian__createIssueLink', cls: 'ticket.link', target: null, payload: JSON.stringify(input), command: null, callInput: JSON.stringify(input), input, fingerprint: 'l' }, true);
const linked = await link({ cloudId: 'c', inwardIssue: 'INC-100', outwardIssue: 'INC-200', type: 'Relates' });
{
  assert.deepEqual([linked?.rule, linked?.would], ['ticket.link', true]);
  assert.match((await link({ inwardIssue: 'INC-100', outwardIssue: 'inc-999', comment: 'INC-200' }))!.why, /also carries comment/);
  assert.match((await link({ inwardIssue: 'INC-100', outwardIssue: 'INC-999' }))!.why, /INC-999 is not in this task's own goal/);
  assert.match((await link({ inwardIssue: 'INC-100', outwardIssue: 'inc-200' }))!.why, /not two different ticket keys/);
}
// A redo is the very call you approved, unedited: the same command word for word.
const ready = (command: string) => rules.evaluate({ task: 'M-2', tool: 'Bash', cls: 'code.edit', target: 'acme/api#5', payload: command, command, fingerprint: 'M-2|code.edit|acme/api#5' }, true);
assert.equal((await ready('gh pr ready 5 -R acme/api'))?.rule, 'own.pr.housekeeping', 'nothing approved before: no redo');
db.prepare(`INSERT INTO actions (id, n, task, tool, class, target, summary, payload, command, kind, params, fingerprint, ceiling, earned, would_auto, reason, state, created_at, decided_at)
  VALUES ('A-90', 90, 'M-2', 'Bash', 'code.edit', 'acme/api#5', 'ready', 'x', 'gh pr ready 5 -R acme/api', 'github.pr.ready', '{"repo":"acme/api","pr":"5"}', 'M-2|code.edit|acme/api#5', 'L3', '', 0, '', 'executed', ?, ?)`).run(now(), now());
assert.deepEqual([(await ready('gh pr ready 5  -R acme/api'))?.rule, (await ready('gh pr ready 5 -R acme/api'))?.would], ['redo.step', true]);
assert.notEqual((await ready('gh pr ready 5 -R acme/api --undo'))?.rule, 'redo.step', 'the same parameters with another switch is another call');
db.prepare("UPDATE actions SET edited_payload = 'mine' WHERE id = 'A-90'").run();
assert.notEqual((await ready('gh pr ready 5 -R acme/api'))?.rule, 'redo.step', 'an approval you edited vouches for your text, not for the call');
// A move to a status that attests is never a redo, in any kind of task.
db.prepare(`INSERT INTO actions (id, n, task, tool, class, target, summary, payload, call_payload, call_input, kind, params, fingerprint, ceiling, earned, would_auto, reason, state, created_at, decided_at)
  VALUES ('A-91', 91, 'M-2', 'mcp__claude_ai_Atlassian__transitionJiraIssue', 'ticket.transition', 'INC-100', 'move', '{"id":"301"}', '{"id":"301"}', ?, 'jira.transition', '{"ticket":"INC-100","transition":"301"}', ?, 'L3', '', 0, '', 'executed', ?, ?)`)
  .run(JSON.stringify({ cloudId: 'c', issueIdOrKey: 'INC-100', transition: { id: '301' } }), fp('M-2', 'ticket.transition', 'INC-100'), now(), now());
const again = await move('M-2', 'INC-100', '301');
assert.deepEqual([again?.rule, again?.would], ['own.ticket.move', false]); assert.match(again!.why, /Released speaks for you/);
step('text and attestations have no rule; a push and a move are judged on the task\'s own goal, and each failed condition is named');

// 3. Through the hook.
const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });
db.prepare("INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES ('s-1', 'M-1', ?, 'stopped', 't', ?, ?)").run(repo, now(), now());
(config.gate as { classifier: string }).classifier = 'adapters';
const hook = async (id: string) => {
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: 's-1', tool_name: 'mcp__claude_ai_Atlassian__transitionJiraIssue', tool_input: { cloudId: 'c', issueIdOrKey: 'INC-100', transition: { id } }, cwd: repo }) });
  const j = await r.json() as { hookSpecificOutput?: { permissionDecision?: string } };
  return j.hookSpecificOutput?.permissionDecision !== 'deny';
};
const last = () => db.prepare('SELECT id, state, granted, auto_rule, auto_would FROM actions ORDER BY n DESC LIMIT 1').get() as { id: string; state: string; granted: string | null; auto_rule: string | null; auto_would: number | null };
assert.equal(await hook('31'), false, 'the rule is off: the call waits');
const card = last();
assert.deepEqual([card.state, card.granted, card.auto_rule, card.auto_would], ['pending', null, 'own.ticket.move', 1]);
const shown = gate.getAction(card.id)!.auto!;
assert.deepEqual([shown.rule, shown.would, shown.on], ['own.ticket.move', true, false], 'the card says what the rule would have done');
assert.equal((await gate.decide(card.id, 'approve')).ok, true);
assert.equal(await hook('31'), true, 'approved: it goes through');
rules.setRule('redo.step', true);
assert.equal(await hook('31'), true, 'the same target again with the redo rule on: no card');
assert.deepEqual([last().state, last().granted], ['executed', 'redo.step']);
rules.setRule('redo.step', false);
rules.setRule('own.ticket.move', true);
db.prepare("UPDATE actions SET state = 'rejected' WHERE state = 'pending'").run();
assert.equal(await hook('31'), true, 'the rule is on and its conditions hold: no card');
assert.deepEqual([last().state, last().granted], ['executed', 'own.ticket.move']);
assert.equal(await hook('301'), false, 'on, but this move speaks for you: a card');
assert.deepEqual([last().state, last().auto_rule, last().auto_would], ['pending', 'own.ticket.move', 0]);
assert.match(gate.getAction(last().id)!.auto!.why, /Released/);
rules.setRule('own.ticket.move', false);
step('off: a card that says what the rule would have done; on: no card, kept under the rule\'s name');

// 4. The page.
const row = (id: string) => rules.view(14).rules.find((r) => r.id === id)!;
assert.deepEqual([row('own.ticket.move').ran, row('own.ticket.move').would, row('own.ticket.move').approved, row('own.ticket.move').differs], [1, 1, 1, 0]);
assert.equal(row('redo.step').ran, 1);
assert.equal(row('own.ticket.move').ready, false, 'one task is not enough');
// Rows from before the rule: judged from what they hold. Ten tasks you approved make it ready; one you rejected, or
// set aside, does not.
const old = (n: number, task: string, state: string) => { const b = `REL.202602AM3.External.INC-${n}`; db.prepare(`INSERT INTO actions (id, n, task, tool, class, target, summary, payload, command, fingerprint, ceiling, earned, would_auto, reason, state, created_at, decided_at, reject_reason)
  VALUES (?, ?, ?, 'Bash', 'code.push', ?, 'push', 'commits', ?, ?, 'L3', '', 0, '', ?, ?, ?, ?)`).run(`A-${n}`, n, task, `acme/api:${b}`, `git push origin ${b}`, fp(task, 'code.push', b), state, now(), now(), state === 'rejected' ? 'not this one' : null); };
for (let i = 0; i < 10; i++) { addTask(`M-${500 + i}`, 'own-fix', `INC-${500 + i} a fix`); old(500 + i, `M-${500 + i}`, 'executed'); }
assert.ok(await rules.backfill() >= 10);
assert.deepEqual([row('own.push').wouldTasks, row('own.push').approved, row('own.push').ready], [10, 10, true], 'ten tasks, none differing: it could be turned on');
addTask('M-600', 'own-fix', 'INC-600 a fix'); old(600, 'M-600', 'rejected');
addTask('M-601', 'own-fix', 'INC-601 a fix'); old(601, 'M-601', 'ignored');
await rules.backfill();
const differs = row('own.push');
assert.deepEqual([differs.differs, differs.differ.map((d) => d.id).sort(), differs.differ.find((d) => d.id === 'A-600')?.reason, differs.ready], [2, ['A-600', 'A-601'], 'not this one', false], 'what you rejected or set aside is listed, and the rule is not ready');
step('the page sets what a rule would have let through beside what you decided');

// 5. Autopilot: a list of what goes; everything else waits. No command here is run: they are only put to the rule and the hook.
type P = [cls: string, target: string | null, command: string, goes: boolean];
const PILOT: P[] = [
  ['code.push', 'acme/api:fix-a', 'git push origin fix-a', true],
  ['code.push', 'acme/api:main', 'git push origin main', false],
  ['code.push', 'acme/api:release/2.1', 'git push origin release/2.1', false],
  ['code.push', 'acme/api:v2.1', 'git push origin v2.1', false],
  ['code.push', 'acme/api:REL.202602AM3.External', 'git push origin REL.202602AM3.External', false],
  ['code.push', 'fix-a', 'git push origin fix-a', false],
  ['code.push', ':fix-a', 'git push origin :fix-a', false],
  ['code.push', 'acme/api:fix-a', 'git push --delete origin fix-a', false],
  ['code.push', 'acme/api:fix-a', 'git -c remote.origin.pushurl=x push origin fix-a', false],
  ['code.push.force', 'acme/api:fix-a', 'git push --force origin fix-a', false],
  ['code.open', 'acme/api:main', 'gh pr create -R acme/api --head fix-a --base main --title t --body b', true],
  ['code.edit', '7', 'gh pr ready 7 -R acme/api', true],
  ['code.comment', '7', 'gh pr comment 7 -R acme/api --body b', true],
  ['code.review', '7', 'gh pr review 7 -R acme/api --comment --body b', true],
  ['code.approve', '7', 'gh pr review 7 -R acme/api --approve', false],
  ['code.api', 'repos/acme/api/issues/7/labels', 'gh api -X POST repos/acme/api/issues/7/labels -f x=y', true],
  ['code.api', 'repos/acme/api/pulls/7/merge', 'gh api -X PUT repos/acme/api/pulls/7/merge', false],
  ['code.api', 'repos/acme/api/issues/comments/7', 'gh api -X DELETE repos/acme/api/issues/comments/7', false],
  ['code.api', 'repos/acme/api/contents/a.txt', 'gh api -X PUT repos/acme/api/contents/a.txt -f x=y', false],
  ['code.api', 'graphql', 'gh api graphql -f query=mutation', false],
  ['code.api', 'acme/api', 'gh repo delete acme/api', false],
  ['code.api', null, 'gh run rerun 12 -R acme/api', true],
  ['api.write', 'httpbin.org', 'curl -d a=b https://httpbin.org/post', true],
  ['api.write', null, 'curl -d a=b $URL', false],
  ['api.write', 'hooks.slack.com', 'curl -d a=b https://hooks.slack.com/x', false],
  ['api.write', 'httpbin.org', 'curl -d a=b https://httpbin.org/post https://api.github.com/x', false],
  ['api.write', '10.0.0.5', 'curl -d a=b http://10.0.0.5/x', false],
  ['api.write', 'api.acme.example', 'curl -d a=b https://api.acme.example/x', false],
  ['agent.nested', null, 'claude -p hi', false],
  ['chat.post', '#general', 'slack', false],
  ['system.config', null, 'echo > lazywhale.json', false],
  ['code.commit', null, 'git commit', false],
];
const me = config.me as { email: string };
const mailWas = me.email;
me.email = 'x@acme.example';
const pilot = (cls: string, target: string | null, command: string, more: Record<string, unknown> = {}) => rules.pilot({ task: 'M-1', tool: 'Bash', cls, target, payload: command, command, fingerprint: 'x', ...more }).would;
for (const [cls, target, command, goes] of PILOT) assert.equal(pilot(cls, target, command), goes, `${cls} ${command}`);
assert.equal(pilot('code.comment', '7', 'x', { tool: 'mcp__x__send' }), false, 'a connector\'s write is not a command');
assert.equal(pilot('code.comment', '7', 'x', { asks: true }), false, 'a card with a question on it waits');
me.email = mailWas;

const bash = async (command: string) => {
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: 's-1', tool_name: 'Bash', cwd: repo, tool_input: { command } }) });
  return ((await r.json()) as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision !== 'deny';
};
const comment = 'gh pr comment 7 -R acme/api --body "looks fine"';
assert.equal(rules.ruleOn('autopilot'), false, 'off until you turn it on');
assert.equal(await bash(comment), false, 'off: the comment waits');
const waits = last();
assert.deepEqual([waits.state, waits.auto_rule, waits.auto_would], ['pending', 'autopilot', 1], 'and its card says Autopilot would let it go');
rules.setRule('autopilot', true);
assert.equal(rules.autoCount().pilot, true);
assert.equal(await bash(comment), true, 'on: the same call made again goes out');
assert.deepEqual([last().id, last().state, last().granted], [waits.id, 'executed', 'autopilot'], 'on the card that waited');
assert.equal(await bash('gh pr comment 8 -R acme/api --body "fine too"'), true, 'and a new one waits for nothing');
assert.deepEqual([last().state, last().granted], ['executed', 'autopilot'], 'with a record of it');
assert.equal(await bash('gh pr review 8 -R acme/api --approve --body ok'), false, 'an approval still waits');
assert.equal(last().state, 'pending');
assert.equal(await bash('gh pr merge 8 -R acme/api'), false, 'a merge is refused');
assert.equal(await bash('gh pr comment 8 -R acme/api --body a; gh pr comment 9 -R acme/api --body b'), false, 'two writes in one command are refused');
rules.allOff();
assert.equal(rules.ruleOn('autopilot'), false, 'All off turns it off');
rules.restore();
rules.setRule('autopilot', false);
assert.equal(await bash('gh pr comment 9 -R acme/api --body "off again"'), false, 'off: it waits again');
step('autopilot: GitHub work and outside API calls go out; trunks, force, approvals, messages and anything unclear wait');

await app.close();
console.log('auto rules: all checks passed');
process.exit(0);
