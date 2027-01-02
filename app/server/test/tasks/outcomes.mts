/*
 * What became of a write that went out alone (app/server/src/outcomes.ts), on a throwaway data folder. Nobody outside is
 * asked: what Jira and GitHub would say is set here.
 *
 * 1. A ticket's move: moved onward is fine, moved back to where it came from is not; the rule that let it through is
 *    turned off and says why; turning it on again clears that.
 * 2. A push forced over, a pull request closed unmerged, a comment deleted or edited by you.
 * 3. A write you approved yourself that was undone counts against the rule that would have covered it, and turns nothing off.
 * 4. Your own mark on a write turns its rule off; a write that waited for you cannot be marked.
 * 5. The daily look: once a day from 09:00, a few of the last day's writes that went out alone; seen, it is gone.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/tasks/outcomes.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { db, kv, now } = await import('../../src/db.ts');
const rules = await import('../../src/autoRules.ts');
const out = await import('../../src/outcomes.ts');
const tasks = await import('../../src/tasks.ts');
const step = (s: string) => console.log(`ok  ${s}`);
config.me.jiraAccountId = 'me-1';

let n = 0;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
function add(o: { kind: string; params?: unknown; cls: string; target?: string; payload?: string; result?: string; granted?: string | null; would?: [string, number]; min?: number; state?: string }) {
  const id = `A-${++n}`;
  db.prepare(`INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at, executed_at, decided_at)
    VALUES (?, ?, NULL, 'Bash', ?, ?, ?, ?, ?, 'L1', '', 0, '', ?, ?, ?, ?)`).run(id, n, o.cls, o.target ?? null, `${o.kind} ${o.target ?? ''}`, o.payload ?? '', id, o.state ?? 'executed', ago(o.min ?? 60), ago(o.min ?? 60), o.granted ? null : ago(o.min ?? 60));
  db.prepare('UPDATE actions SET kind = ?, params = ?, result = ?, granted = ?, auto_rule = ?, auto_would = ? WHERE id = ?').run(o.kind, JSON.stringify(o.params ?? {}), o.result ?? null, o.granted ?? null, o.would?.[0] ?? null, o.would?.[1] ?? null, id);
  return id;
}
const outcome = (id: string) => JSON.parse((db.prepare('SELECT outcome FROM actions WHERE id = ?').get(id) as { outcome: string | null }).outcome ?? 'null') as { bad: string | null; final?: boolean } | null;
const jt = (min: number) => new Date(Date.now() - min * 60_000).toISOString().replace('Z', '+0000');

// 1. A ticket's move.
for (const r of ['own.ticket.move', 'own.push', 'own.pr.housekeeping', 'plan.items']) rules.setRule(r, true);
kv.set('auto.jiraMoves', { 'INC-1:31': 'Code Review', 'INC-2:31': 'Code Review' });
const histories: Record<string, unknown[]> = {
  'INC-1': [{ created: jt(60), items: [{ field: 'status', fromString: 'In Progress', toString: 'Code Review' }] }, { created: jt(30), author: { displayName: 'Ann' }, items: [{ field: 'status', fromString: 'Code Review', toString: 'QA' }] }],
  'INC-2': [{ created: jt(60), items: [{ field: 'status', fromString: 'In Progress', toString: 'Code Review' }] }, { created: jt(30), author: { displayName: 'Ann' }, items: [{ field: 'status', fromString: 'Code Review', toString: 'In Progress' }] }],
};
let comment: unknown = { created: 'a', updated: 'a' };
out.net.jira = (async (path: string) => {
  const key = /issue\/([A-Z]+-\d+)\?/.exec(path)?.[1];
  return key ? { changelog: { histories: histories[key] ?? [] } } : comment;
}) as never;
let compare: string | null = 'ahead';
out.net.compare = async () => compare;
let prState = 'OPEN';
out.net.pr = async () => ({ state: prState });

const onward = add({ kind: 'jira.transition', params: { ticket: 'INC-1', transition: '31' }, cls: 'ticket.transition', target: 'INC-1', granted: 'own.ticket.move' });
assert.equal(await out.tick(), 0);
assert.deepEqual([outcome(onward)?.bad, rules.ruleOn('own.ticket.move')], [null, true], 'a ticket moved onward is progress');
const back = add({ kind: 'jira.transition', params: { ticket: 'INC-2', transition: '31' }, cls: 'ticket.transition', target: 'INC-2', granted: 'own.ticket.move' });
assert.equal(await out.tick(), 1);
assert.match(outcome(back)!.bad!, /INC-2 was moved back from Code Review to In Progress by Ann/);
assert.equal(rules.ruleOn('own.ticket.move'), false, 'the rule that let it through is off');
let row = rules.view(14).rules.find((r) => r.id === 'own.ticket.move')!;
assert.deepEqual([row.narrowed?.how, row.narrowed?.action, row.bad, row.ready], ['outcome', back, 1, false]);
assert.equal(rules.autoCount().narrowed, 1);
assert.equal(row.recent.find((r) => r.id === back)!.bad !== null, true);
assert.equal(await out.tick(), 0, 'found once, not again');
rules.setRule('own.ticket.move', true);
assert.equal(rules.view(14).rules.find((r) => r.id === 'own.ticket.move')!.narrowed, null, 'turned on again by you: settled');
assert.equal(rules.autoCount().narrowed, 0);
step('a ticket moved back turns its rule off and says why; moved onward does not');

// 2. The other signals.
const push = add({ kind: 'git.push.ticket_branch', cls: 'code.push', target: 'acme/api:INC-1-fix', payload: 'Repository: acme/api\nBranch: INC-1-fix\nCommits to push: 1 (not on origin/INC-1-fix as last fetched)\n  abc1234 fix the widget', granted: 'own.push' });
assert.equal(await out.tick(), 0);
db.prepare('UPDATE actions SET outcome = NULL WHERE id = ?').run(push);
compare = 'diverged';
assert.equal(await out.tick(), 1);
assert.match(outcome(push)!.bad!, /no longer holds the pushed commit abc1234/);
assert.equal(rules.ruleOn('own.push'), false);
prState = 'CLOSED';
const ready = add({ kind: 'github.pr.ready', params: { repo: 'acme/api', pr: '12' }, cls: 'code.edit', target: 'acme/api#12', granted: 'own.pr.housekeeping' });
assert.equal(await out.tick(), 1);
assert.match(outcome(ready)!.bad!, /api#12 was closed without merging/);
const res = '[{"type":"text","text":"{\\n \\"self\\": \\"https://api.atlassian.com/ex/jira/x/rest/api/3/issue/379379/comment/942700\\"}"}]';
const said = add({ kind: 'jira.comment', cls: 'ticket.comment', target: 'INC-3', result: res, granted: 'plan.items' });
assert.equal(await out.tick(), 0, 'a comment left as it was');
db.prepare('UPDATE actions SET outcome = NULL WHERE id = ?').run(said);
comment = { created: 'a', updated: 'b', updateAuthor: { accountId: 'someone-else' } };
assert.equal(await out.tick(), 0, 'edited by someone else is not your correction');
db.prepare('UPDATE actions SET outcome = NULL WHERE id = ?').run(said);
comment = { created: 'a', updated: 'b', updateAuthor: { accountId: 'me-1' } };
assert.equal(await out.tick(), 1);
assert.match(outcome(said)!.bad!, /You edited the comment/);
assert.equal(rules.ruleOn('plan.items'), false);
comment = 'gone';
const gone = add({ kind: 'jira.comment', cls: 'ticket.comment', target: 'INC-4', result: res, granted: 'plan.items' });
assert.equal(await out.tick(), 1);
assert.match(outcome(gone)!.bad!, /was deleted/);
// What could not be read says nothing, and a write older than a day is looked at a last time.
out.net.pr = async () => null;
const old = add({ kind: 'github.pr.ready', params: { repo: 'acme/api', pr: '13' }, cls: 'code.edit', granted: 'own.pr.housekeeping', min: 24 * 60 + 10 });
assert.equal(await out.tick(), 0);
assert.deepEqual(outcome(old), { ...outcome(old)!, bad: null, final: true });
step('a push forced over, a pull request closed unmerged, a comment deleted or edited by you');

// 3. A write you approved yourself.
compare = 'behind';
rules.setRule('own.push', false);
const mine = add({ kind: 'git.push.branch', cls: 'code.push', target: 'acme/api:INC-9-x', payload: 'Commits to push: 1 (x)\n  def5678 another', would: ['own.push', 1] });
assert.equal(await out.tick(), 1);
row = rules.view(14).rules.find((r) => r.id === 'own.push')!;
assert.equal(row.bad >= 2, true, 'it counts against the rule that would have covered it');
assert.equal(row.ready, false);
step('an approved write that was undone counts against the rule that would have covered it');

// 4. Your mark.
rules.setRule('own.pr.housekeeping', true);
const fine = add({ kind: 'github.pr.set_reviewers', params: { repo: 'acme/api', pr: '14' }, cls: 'code.edit', granted: 'own.pr.housekeeping' });
const marked = out.markNotAlone(fine, 'wrong reviewer');
assert.deepEqual([marked.ok, marked.rule], [true, 'own.pr.housekeeping']);
assert.equal(rules.ruleOn('own.pr.housekeeping'), false);
assert.match(rules.narrowedOf()['own.pr.housekeeping']!.why, /wrong reviewer/);
assert.equal(out.markNotAlone(mine).ok, false, 'a write that waited for you did not go out alone');
assert.equal(out.markNotAlone('A-999').ok, false);
rules.addRuleRow({ id: 'test.line', title: ['测试', 'Test'], covers: ['测试', 'Test'], defaultOn: true, grants: ['test.grant'] });
const grant = add({ kind: 'slack.thread_reply', cls: 'chat.post', granted: 'test.grant' });
assert.deepEqual([out.markNotAlone(grant).rule, rules.ruleOn('test.line')], ['test.line', false], "a plugin's grant turns its rule off");
step('your mark on a write turns off the rule that let it through');

// 5. The daily look.
const at = (h: number) => { const d = new Date(); d.setHours(h, 0, 0, 0); return d; };
kv.set('auto.look', null as never);
db.prepare("UPDATE actions SET executed_at = ? WHERE granted IS NOT NULL").run(new Date(at(10).getTime() - 3600_000).toISOString());
assert.equal(out.pickLook(at(8)) === null || out.pickLook(at(8))?.ids === undefined, true, 'not before 09:00');
const picked = out.pickLook(at(10), () => 0.5)!;
const ranAlone = (db.prepare('SELECT COUNT(*) AS n FROM actions WHERE granted IS NOT NULL AND executed_at > ?').get(new Date(at(10).getTime() - 24 * 3600_000).toISOString()) as { n: number }).n;
assert.equal(picked.ids.length, Math.min(10, ranAlone), 'ten a day in the first two weeks');
assert.deepEqual(out.pickLook(at(11))!.ids, picked.ids, 'once a day');
const card = tasks.buildQueue().find((q) => q.kind === 'look')!;
assert.equal((card.meta!.look as { items: unknown[] }).items.length, picked.ids.length);
out.lookSeen();
assert.equal(tasks.buildQueue().some((q) => q.kind === 'look'), false);
kv.set('auto.look.since', new Date(Date.now() - 20 * 24 * 3600_000).toISOString());
kv.set('auto.look', { day: '2000-01-01', ids: [], seen: true });
assert.equal(out.pickLook(at(10))!.ids.length, Math.min(5, ranAlone), 'five after that');
step('the daily look shows a few of the writes that went out alone, once a day');
process.exit(0);
