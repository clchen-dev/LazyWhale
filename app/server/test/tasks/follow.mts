/*
 * The gate through its hook endpoint, on a throwaway data folder: an allowed call, a held call, a port PR that follows
 * its source's approval, one that does not (changed lines differ), and a re-review. The PRs are
 * made up here, in place of what gh would answer: no network, nothing is posted and no model is called.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/tasks/follow.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');
// Three seconds after a card is made, the "still needed?" check looks at its PR. It is not what this test is about, so
// its lookup finds nothing here (the card then stays, "not checked").
const freshness = await import('../../src/freshness.ts');
freshness.net.prView = async () => ({ code: 1, stdout: '', stderr: 'not looked up in this test' }) as Awaited<ReturnType<typeof freshness.net.prView>>;
// 3961 and 3962 change the same lines on two branches (other positions and context); 3375 differs from 3374 in one line.
const diffOf = (at: number, near: string, ...added: string[]) => ['diff --git a/jobs.yml b/jobs.yml', '--- a/jobs.yml', '+++ b/jobs.yml', `@@ -${at},2 +${at},3 @@`, ` ${near}`, '-old: 1', ...added.map((l) => `+${l}`)].join('\n');
const PRS: Record<string, string> = {
  3961: diffOf(10, 'main', 'export: daily', 'keep: 7'), 3962: diffOf(42, 'release', 'export: daily', 'keep: 7'),
  3374: diffOf(5, 'main', 'limit: 10'), 3375: diffOf(5, 'release', 'limit: 20'),
};
const { net, changeHash } = await import('../../src/prFollow.ts');
// What "the same change" means (review of PR #1, finding 12).
const file = (body: string, head = '') => `diff --git a/x.sql b/x.sql\n${head}index 1111111..2222222 100644\n--- a/x.sql\n+++ b/x.sql\n@@ -1,2 +1,2 @@\n${body}`;
const same = (a: string, b: string) => changeHash(a) === changeHash(b);
assert.ok(same(file(' near\n-old\n+new'), file(' other\n-old\n+new').replace('1111111', '3333333').replace('@@ -1,2', '@@ -40,2')), 'the same lines elsewhere in the file');
assert.ok(!same(file('-old\n+new\n--- drop table a'), file('-old\n+new')), 'a removed line that starts with "-- "');
assert.ok(!same(file('-old\n+new\n+++ i;'), file('-old\n+new')), 'an added line that starts with "++"');
assert.ok(!same(file('-old\n+new', 'old mode 100644\nnew mode 100755\n'), file('-old\n+new')), 'a file made executable');
assert.ok(!same(file('-old\n+new\n\\ No newline at end of file'), file('-old\n+new')), 'the end of the file');
assert.ok(changeHash('diff --git a/r b/s\nsimilarity index 100%\nrename from r\nrename to s\n'), 'a rename is a change');
assert.equal(changeHash(`${file('-old\n+new')}\ndiff --git a/p.png b/p.png\nindex 1..2 100644\nBinary files a/p.png and b/p.png differ\n`), null, 'a binary file: never taken for the same');
assert.equal(changeHash(''), null);
const said = (stdout: string) => ({ code: 0, stdout, stderr: '' }) as Awaited<ReturnType<typeof net.view>>;
net.view = async (n) => said(JSON.stringify({ headRefOid: `head-of-${n}`, commits: [{ oid: `head-of-${n}`, messageHeadline: 'one', committedDate: '2026-01-01T00:00:00Z' }] }));
net.diff = async (n) => said(PRS[n]!);

const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });

const TASK = 'M-1', SESSION = 'test-session';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run(TASK, 'review', 'review the PRs', 'pr-review', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(SESSION, TASK, '/tmp', 'stopped', 't', now(), now());

interface Out { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }
const hook = async (command: string) => {
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: SESSION, tool_name: 'Bash', tool_input: { command } }) });
  const j = await r.json() as Out;
  return { allowed: !j.hookSpecificOutput, id: /\bas (A-\d+)/.exec(j.hookSpecificOutput?.permissionDecisionReason ?? '')?.[1] ?? null, reason: j.hookSpecificOutput?.permissionDecisionReason ?? '' };
};
const row = (id: string) => db.prepare('SELECT state, patch, head, pr, follows, prior FROM actions WHERE id = ?').get(id) as { state: string; patch: string | null; head: string | null; pr: string | null; follows: string | null; prior: string | null };
const until = async (what: string, f: () => boolean, ms = 60_000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 300)); } };
const facts = (id: string) => until(`PR facts for ${id}`, () => !!row(id).patch);
const settle = () => new Promise((r) => setTimeout(r, 1500));
const QA = '-R acme/e2e-tests', FP = '-R acme/web-platform';
const step = (s: string) => console.log(`ok  ${s}`);

// 1. Not an outward write: allowed.
assert.equal((await hook('ls -la')).allowed, true);
step('a local command is allowed');

// 2. A review is held, and the session is told to put the rest up too.
const a1 = await hook(`gh pr review 3961 ${QA} --approve --body "LGTM"`);
assert.equal(a1.allowed, false); assert.ok(a1.id);
assert.match(a1.reason, /Do not wait for this approval/);
const a2 = await hook(`gh pr review 3962 ${QA} --approve --body "LGTM, port of 3961"`);
assert.equal(a2.allowed, false);
await facts(a1.id!); await facts(a2.id!); await settle();
assert.equal(row(a1.id!).patch, row(a2.id!).patch, 'e2e-tests 3961 and 3962 change the same lines');
assert.equal(row(a2.id!).state, 'pending', 'nothing follows before he decides');
step('two reviews are held; the port waits while its source waits');

// 3. He approves the source: the port with identical changes follows; a second approve of it is not an error.
assert.equal((await gate.decide(a1.id!, 'approve')).ok, true);
await until('the port follows', () => row(a2.id!).state === 'approved');
assert.equal(row(a2.id!).follows, a1.id);
assert.equal((await gate.decide(a2.id!, 'approve')).ok, true);
assert.equal(gate.getAction(a2.id!)!.samePatchAs?.actionId, a1.id);
step('the identical port follows the approval');

// 4. The approved calls pass once; the same call again is held anew.
assert.equal((await hook(`gh pr review 3961 ${QA} --approve --body "LGTM"`)).allowed, true);
assert.equal((await hook(`gh pr review 3962 ${QA} --approve --body "LGTM, port of 3961"`)).allowed, true);
assert.equal(row(a1.id!).state, 'executed');
step('approved calls go through once');

// 5. A port whose changed lines differ keeps its own card.
const b1 = await hook(`gh pr review 3374 ${FP} --approve --body "LGTM"`);
await facts(b1.id!);
await gate.decide(b1.id!, 'approve');
const b2 = await hook(`gh pr review 3375 ${FP} --approve --body "LGTM, port of 3374"`);
await facts(b2.id!); await settle();
assert.notEqual(row(b1.id!).patch, row(b2.id!).patch);
assert.equal(row(b2.id!).state, 'pending');
step('a port with different changed lines still waits for him');

// 6. Findings follow only when the text says the same.
const c1 = await hook(`gh pr review 3961 ${QA} --request-changes --body "Please add the two export job configs."`);
await facts(c1.id!);
await gate.decide(c1.id!, 'approve');
const c2 = await hook(`gh pr review 3962 ${QA} --request-changes --body "Something else is wrong here."`);
await facts(c2.id!); await settle();
assert.equal(row(c2.id!).state, 'pending', 'different findings do not follow');
const c3 = await hook(`gh pr review 3962 ${QA} --request-changes --body "Please add the two export job configs."`);
assert.equal(row(c2.id!).state, 'superseded');
await until('same findings follow', () => row(c3.id!).state === 'approved');
step('a request for changes follows only with the same findings');

// 7. A re-review names his last review of the PR.
const d1 = await hook(`gh pr review 3961 ${QA} --approve --body "LGTM again"`);
await facts(d1.id!);
const prior = JSON.parse(row(d1.id!).prior ?? 'null') as { actionId: string; sameHead: boolean; sameVerdict: boolean; count: number } | null;
assert.ok(prior, 're-review has a prior');
assert.equal(prior.actionId, a1.id); assert.equal(prior.sameHead, true); assert.equal(prior.sameVerdict, true); assert.equal(prior.count, 0);
assert.equal(row(d1.id!).state, 'pending', 'a re-review of the same PR is his to decide');
step('a re-review shows the last review and what was pushed since');

console.log('all passed');
await app.close();
process.exit(0);
