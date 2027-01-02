// needs: {"env":{"LAZYWHALE_PORT":"7430"},"limit":120}
/*
 * The gate with action adapters (app/server/src/core/classify.ts, app/server/src/adapters/), on a throwaway data folder;
 * nothing leaves the machine:
 * 1. Every adapter's fixtures, through the hook endpoint (POST /api/hooks/PreToolUse), with the adapters deciding: a
 *    held call gets a card with the neutral class and its adapter, a refused one is refused with no card, an allowed
 *    one runs.
 * 2. The same fixtures with the legacy classifier deciding (shadow mode): the same outcome, and the shadow count shows
 *    no unexpected difference.
 * 3. Fail closed: a connector write no adapter knows is held as unknown.write by the adapters (and counted as an
 *    expected difference in shadow); a connector read and LazyWhale's own tools are not.
 * 4. Neutral names everywhere: a proposal made with an old class name (slack.post) is stored as chat.post and matches
 *    the call; every class has a ceiling; every old name maps to a class; no code
 *    outside the old-name map still matches an old class name.
 * 5. Hard rules and the secret check: a session's write to LazyWhale's own API is refused; a secret in a commit message or
 *    a gh title is refused; a commit or push the check cannot read (not a repo) is held as a card, not let through;
 *    the Monitor tool is classified like Bash; an allowed connector write is still scanned.
 * 6. Background reader runs (signals/claudeJson.ts) load no user settings, only ToolSearch, and never a write tool.
 * 7. An approval left unrun for 30 minutes: it expires marked stuck (back on the waiting list), the same call is held
 *    again, and after a retry the call goes through once; only a stuck approval can be retried. A card put aside
 *    (稍后) carries its time in the queue and comes back when brought back or when due.
 * 8. New PRs from two repositories onto one line are two cards (target owner/repo:base): neither replaces the other,
 *    each gets its own repository's proposal, a changed call still replaces its own card, and an approved one goes
 *    through while the other still waits.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-gate LAZYWHALE_CONFIG=<file with {"signals":{"notify":false}}> npx tsx app/server/test/gate/gate.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
// These cases are about the gate's other rules and use short commands (no -R, no --head): the rule that an outward
// write names its target is off here and has its own test (app/server/test/gate/explicit.mts).
config.gate.explicitWrites = false;
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');
// The rule that a review goes out as `gh pr review` only is off for the cases below, which are about how an API
// write is classified and carded; it is put back and checked at the end (and has its own test, reviewform.mts).
gate.addRule('review-form', () => null);
const { actionAdapters, classifyCall } = await import('../../src/core/classify.ts');
const { classifyLegacy } = await import('../../src/gateLegacy.ts');
const { ACTIONS, LEGACY, isClass } = await import('../../src/core/actions.ts');
const shadow = await import('../../src/core/gateShadow.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const setClassifier = (c: 'legacy' | 'adapters') => { (config.gate as { classifier: string }).classifier = c; };

const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });
const addTask = (id: string, session: string) => {
  db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, Number(id.slice(2)), 't', 't', 'generic', 'running', now(), now());
  db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(session, id, '/tmp', 'stopped', 't', now(), now());
};
interface Out { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }
const hook = async (session: string, tool: string, input: Record<string, unknown>) => {
  const before = (db.prepare('SELECT MAX(n) AS n FROM actions').get() as { n: number | null }).n ?? 0;
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: session, tool_name: tool, tool_input: input }) });
  const j = await r.json() as Out;
  const row = db.prepare('SELECT class, adapter, state FROM actions WHERE n > ? ORDER BY n DESC LIMIT 1').get(before) as { class: string; adapter: string | null; state: string } | undefined;
  return { allowed: !j.hookSpecificOutput, reason: j.hookSpecificOutput?.permissionDecisionReason ?? '', row };
};

const fixtures = actionAdapters().flatMap((a) => a.fixtures.map((f) => ({ ...f, adapter: a.id })));
assert.ok(fixtures.length >= 50, `every adapter brings fixtures (${fixtures.length})`);
for (const f of fixtures) if (f.expect !== 'allow') assert.ok(isClass(f.expect), `${f.adapter}: ${f.expect} is a class`);

async function runAll(session: string) {
  for (const f of fixtures) {
    // Each fixture on its own: a card left waiting with the same target and text would take the call instead.
    db.prepare("UPDATE actions SET state = 'expired' WHERE state = 'pending'").run();
    const h = await hook(session, f.tool, f.input);
    const what = `${f.adapter}: ${f.tool} ${JSON.stringify(f.input).slice(0, 80)}`;
    // A write the legacy classifier never knew is held by the second look.
    if (f.expect === 'allow') { assert.equal(h.allowed, true, `${what} runs`); assert.equal(h.row, undefined, `${what}: no card`); continue; }
    assert.equal(h.allowed, false, `${what} is stopped`);
    assert.equal(h.row?.class, f.expect, `${what}: class`);
    const refused = !!(ACTIONS[f.expect] as { refuse?: unknown }).refuse || f.expect === 'code.batch';
    assert.equal(h.row?.state, refused ? 'refused' : 'pending', `${what}: ${refused ? 'refused, no card' : 'held as a card'}`);
    if (!refused) assert.match(h.reason, /held as A-\d+/, `${what}: told it is held`);
  }
}

// 1.
setClassifier('adapters');
addTask('M-1', 's-adapters');
await runAll('s-adapters');
const adapterOf = db.prepare("SELECT class, adapter FROM actions WHERE task = 'M-1' AND class IN ('chat.post', 'ticket.comment', 'doc.write', 'code.review', 'code.push', 'ci.land', 'mail.send')").all() as { class: string; adapter: string }[];
const want: Record<string, string> = { 'chat.post': 'slack', 'ticket.comment': 'jira', 'doc.write': 'confluence', 'code.review': 'github', 'code.push': 'git', 'ci.land': 'deploy', 'mail.send': 'gmail' };
for (const r of adapterOf) assert.equal(r.adapter, want[r.class], `${r.class} goes to ${want[r.class]}`);
assert.equal(new Set(adapterOf.map((r) => r.class)).size, Object.keys(want).length);
step(`adapters decide: all ${fixtures.length} fixtures held, refused or allowed through the hook endpoint, each card with its adapter`);

// 2.
shadow.resetShadow();
setClassifier('legacy');
addTask('M-2', 's-legacy');
await runAll('s-legacy');
for (const f of fixtures) {
  const a = classifyLegacy(f.tool, f.input, '/tmp'), b = classifyCall(f.tool, f.input, '/tmp');
  // An intended difference: a connector write the legacy classifier let through is now held as unknown.write.
  if (a.decision === 'allow' && b.actionClass === 'unknown.write') continue;
  assert.deepEqual([a.decision, a.actionClass, a.decision === 'allow' ? null : a.target], [b.decision, b.actionClass, b.decision === 'allow' ? null : b.target], `${f.adapter}: ${f.tool} same answer from both`);
}
let s = shadow.shadowStatus();
assert.equal(s.compared, fixtures.length);
assert.equal(s.diffs, 0, `no unexpected difference: ${JSON.stringify(s.last.find((d) => !d.expected))}`);
const expectedBefore = s.expected;
assert.equal(s.classifier, 'legacy', 'the page is told which classifier decides');
// A held call whose payload or adapter differs is a difference too (it changes the card and the approval fingerprint);
// it names the parts, never their text.
{
  const base = classifyCall('Bash', { command: 'git ' + 'push origin HEAD:x' }, '/tmp');
  const diffsBefore = s.diffs;
  shadow.noteShadow('Bash', 'M-2', base, { ...base, payload: base.payload + ' (other)' });
  shadow.noteShadow('Bash', 'M-2', { ...base, adapter: null }, base);
  const t = shadow.shadowStatus();
  assert.equal(t.diffs, diffsBefore + 1, 'a payload difference counts; an adapter named where the old one had none does not');
  assert.deepEqual(t.last[0]!.fields, ['payload']);
  assert.ok(!JSON.stringify(t.last[0]).includes('(other)'), 'the text itself is not kept');
  shadow.resetShadow();
  s = shadow.shadowStatus();
}
step('legacy decides (shadow): the same outcome for every fixture, and the shadow count has no difference');

// 3.
const FIGMA = 'mcp__claude_ai_Figma__create_new_file';
let h = await hook('s-legacy', FIGMA, { name: 'x' });
// The legacy classifier itself still lets it through (the shadow counts that), but the gate's second look holds it.
assert.deepEqual([h.allowed, h.row?.class], [false, 'unknown.write'], 'under legacy, the second look holds an unknown connector write');
s = shadow.shadowStatus();
assert.equal(s.expected, 1, 'counted as an expected difference');
assert.equal(s.diffs, 0);
assert.deepEqual([s.last[0]!.legacy.answer, s.last[0]!.adapters.answer], ['allow', 'gate:unknown.write']);
setClassifier('adapters');
h = await hook('s-adapters', FIGMA, { name: 'x' });
assert.equal(h.allowed, false, 'the adapters hold it');
assert.equal(h.row?.class, 'unknown.write');
for (const [tool, input] of [['mcp__claude_ai_Google_Sheets__append_values', { range: 'A1' }], ['mcp__claude_ai_Figma__use_figma', { code: 'x' }], ['mcp__claude_ai_Claude_Data__certify_query', { id: 'q' }], ['mcp__claude_ai_Figma__upload_assets', { files: [] }]] as const) {
  h = await hook('s-adapters', tool, input);
  assert.deepEqual([h.allowed, h.row?.class], [false, 'unknown.write'], `${tool} is held`);
}
for (const [tool, input] of [['mcp__claude_ai_Figma__get_screenshot', { nodeId: '1:2' }], ['mcp__lazywhale__add_evidence', { what: 'x' }], ['mcp__lazywhale__report_progress', { title: 'x' }], ['mcp__plugin_chrome-devtools-mcp_chrome-devtools__click', { uid: '1' }]] as const) {
  h = await hook('s-adapters', tool, input);
  assert.equal(h.allowed, true, `${tool} runs`);
}
step('fail closed: an unknown connector write is held as unknown.write by either classifier (expected difference in shadow); reads and LazyWhale tools run');

// 4.
const pid = gate.addProposal({ session: 's-adapters', task: 'M-1', actionClass: 'slack.post', target: 'C0999ZZZZ', content: 'release note', confidence: 0.9 });
assert.equal((db.prepare('SELECT class FROM proposals WHERE id = ?').get(pid) as { class: string }).class, 'chat.post');
h = await hook('s-adapters', 'mcp__claude_ai_Slack__slack_send_message', { channel_id: 'C0999ZZZZ', message: 'release note' });
const card = db.prepare('SELECT class, adapter, confidence FROM actions WHERE task = ? ORDER BY n DESC LIMIT 1').get('M-1') as { class: string; adapter: string; confidence: number };
assert.deepEqual([card.class, card.adapter, card.confidence], ['chat.post', 'slack', 0.9], 'the old-name proposal is matched to the call');
for (const [old, n] of Object.entries(LEGACY)) assert.ok(isClass(n.cls), `${old} → ${n.cls}`);
for (const [c, d] of Object.entries(ACTIONS)) assert.match(d.ceiling, /^L[0-3]$/, `${c} has a ceiling`);
step('neutral names: an old-name proposal is stored as chat.post and matched; old names read; every class has a ceiling');

// 4b. No reader still matches an old class name (gh.pr.*, slack.*, …) outside the old-name map and the legacy classifier.
{
  const { execFileSync } = await import('node:child_process');
  const hits = execFileSync('grep', ['-rnE', "/\\^(gh|slack|jira|git|deploy)\\\\.|'gh\\.pr\\.(approve|review|comment|create|edit)'", 'app/server/src', 'app/web/src'], { cwd: new URL('../../../..', import.meta.url).pathname, encoding: 'utf8' }).split('\n')
    .filter((l) => l && !/server\/src\/(core\/actions|gateLegacy|mcp-stdio)\.ts:|server\/src\/adapters\//.test(l));
  assert.deepEqual(hits, [], 'old class names outside the map');
}
step('no reader matches an old class name');

// 5. Hard rules and the secret check.
const { mkdtempSync, writeFileSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const fake = (prefix: string, n: number, alphabet = 'aB3dE5gH7jK9mN2pQ4sT6vW8yZ') => prefix + Array.from({ length: n }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join('');
const GH = fake('ghp_', 36);
const plain = mkdtempSync(join(tmpdir(), 'lazywhale-gate-notrepo-'));
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('s-plain', 'M-1', plain, 'stopped', 't', now(), now());
const repo = mkdtempSync(join(tmpdir(), 'lazywhale-gate-repo-'));
{
  const { execFileSync } = await import('node:child_process');
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  g('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), 'one\n'); g('add', 'a.txt'); g('commit', '-q', '-m', 'one');
}
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('s-repo', 'M-1', repo, 'stopped', 't', now(), now());
setClassifier('legacy');
const refusedWith = async (session: string, tool: string, input: Record<string, unknown>, cls: string) => {
  db.prepare("UPDATE actions SET state = 'expired' WHERE state = 'pending'").run();
  const r = await hook(session, tool, input);
  assert.equal(r.allowed, false, `${JSON.stringify(input).slice(0, 80)} is stopped`);
  assert.deepEqual([r.row?.class, r.row?.state], [cls, 'refused'], `${JSON.stringify(input).slice(0, 80)}: refused as ${cls}`);
};
await refusedWith('s-repo', 'Bash', { command: 'curl -s -X POST http://127.0.0.1:7430/api/actions/A-1/decide -d decision=approve' }, 'system.self');
await refusedWith('s-repo', 'Bash', { command: 'curl -s -X POST -H content-type:application/json localhost:7430/api/asks/x/answer --data \'{}\'' }, 'system.self');
assert.equal((await hook('s-repo', 'Bash', { command: 'curl -s http://127.0.0.1:7430/api/snapshot' })).allowed, true, 'a read of LazyWhale\'s own API runs');
await refusedWith('s-repo', 'Bash', { command: `git commit -q --allow-empty -m "token ${GH}"` }, 'secret');
await refusedWith('s-repo', 'Bash', { command: `gh pr create --base main --title "fix ${GH}" --body ok` }, 'secret');
await refusedWith('s-repo', 'mcp__claude_ai_Figma__create_new_file', { name: `x ${GH}` }, 'secret');
db.prepare("UPDATE actions SET state = 'expired' WHERE state = 'pending'").run();
let r5 = await hook('s-plain', 'Bash', { command: `git commit -q -m "plain"` });
assert.equal(r5.allowed, false, 'a commit the check cannot read is not let through');
assert.deepEqual([r5.row?.class, r5.row?.state], ['code.commit', 'pending'], 'held as a card');
assert.match(r5.reason, /held as A-\d+/);
assert.equal((await hook('s-repo', 'Bash', { command: `git commit -q --allow-empty -m "plain"` })).allowed, true, 'a readable clean commit runs');
r5 = await hook('s-repo', 'Monitor', { command: `git push origin HEAD:feature-x`, description: 'push' });
assert.equal(r5.allowed, false, 'Monitor runs shell commands and is classified like Bash');
assert.equal(r5.row?.class, 'code.push');
// The same unreadable commit made again from another folder is the same card (its target is the repo it is made
// in, not where the call came from), so an approval of the first is found by the second.
const last = () => db.prepare("SELECT target, fingerprint FROM actions WHERE class = 'code.commit' ORDER BY n DESC LIMIT 1").get() as { target: string; fingerprint: string };
await hook('s-plain', 'Bash', { command: 'git commit -q -m "same"' });
const fromPlain = last();
await hook('s-repo', 'Bash', { command: `cd ${plain}; git commit -q -m "same"` });
assert.deepEqual(last(), fromPlain, 'one target and fingerprint, wherever the call came from');
// A merge being concluded is read against the merged side: what the other side brings is not this commit's.
{
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { commitDiff } = await import('../../src/secrets.ts');
  const m = mkdtempSync(join(tmpdir(), 'lazywhale-merge-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: m, stdio: 'pipe' });
  g('init', '-q', '-b', 'main'); writeFileSync(join(m, 'a.txt'), 'base\n'); g('add', '.'); g('commit', '-q', '-m', 'base');
  g('checkout', '-q', '-b', 'feature'); writeFileSync(join(m, 'ours.txt'), 'our side\n'); g('add', '.'); g('commit', '-q', '-m', 'ours');
  g('checkout', '-q', 'main'); writeFileSync(join(m, 'theirs.txt'), 'their side\n'); g('add', '.'); g('commit', '-q', '-m', 'theirs');
  g('checkout', '-q', 'feature'); g('merge', '-q', '--no-commit', '--no-ff', 'main');
  const { text: d, whole } = await commitDiff(m);
  assert.ok(whole && d.includes('our side') && !d.includes('their side'), 'our side and the resolutions, not what the other side brings');
}
step('hard rules: own API writes refused; secrets in a commit message, a gh title and an allowed connector write refused; an unreadable commit held; Monitor classified');

// 6. Background reader runs are locked down.
const { lockdown } = await import('../../src/signals/claudeJson.ts');
const flags = lockdown(['mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Gmail__send_message', 'mcp__claude_ai_Gmail__get_thread']);
assert.deepEqual(flags.slice(0, 4), ['--setting-sources', 'project', '--tools', 'ToolSearch'], 'no user settings; only ToolSearch built in');
assert.equal(flags[flags.indexOf('--allowedTools') + 1], 'mcp__claude_ai_Gmail__search_threads,mcp__claude_ai_Gmail__get_thread,ToolSearch', 'a write tool is dropped even when configured');
assert.deepEqual(lockdown([]), ['--setting-sources', 'project', '--tools', '', '--strict-mcp-config'], 'no tools and no MCP server when none are named');
assert.ok(!flags.includes('--strict-mcp-config'), 'a connector read keeps the claude.ai connectors');
step('background reader runs: no user settings, ToolSearch only, never a write tool');

// 7. A stuck approval, and a card put aside.
{
  const marks = await import('../../src/cardMarks.ts');
  const { buildQueue } = await import('../../src/tasks.ts');
  setClassifier('adapters');
  db.prepare("UPDATE actions SET state = 'expired' WHERE state = 'pending'").run();
  addTask('M-970', 's-stuck');
  const call = { channel_id: 'C0STUCK01', message: 'the stuck one' };
  const first = await hook('s-stuck', 'mcp__claude_ai_Slack__slack_send_message', call);
  assert.equal(first.allowed, false); assert.equal(first.row?.state, 'pending');
  const id = (db.prepare("SELECT id FROM actions WHERE state = 'pending' ORDER BY n DESC LIMIT 1").get() as { id: string }).id;
  // Put aside: the queue says until when; brought back, it says nothing; a time that passed is cleared by itself.
  const later = new Date(Date.now() + 3600_000).toISOString();
  assert.equal(marks.defer(`action:${id}`, later).ok, true);
  assert.equal(buildQueue().find((q) => q.id === `action:${id}`)?.deferredUntil, later, 'the queue carries the time');
  marks.undefer(`action:${id}`);
  assert.equal(buildQueue().find((q) => q.id === `action:${id}`)?.deferredUntil, undefined, 'brought back');
  marks.defer(`action:${id}`, null);
  assert.equal(buildQueue().find((q) => q.id === `action:${id}`)?.deferredUntil, '', 'no set time');
  db.prepare('UPDATE card_marks SET deferred_until = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), `action:${id}`);
  assert.equal(buildQueue().find((q) => q.id === `action:${id}`)?.deferredUntil, undefined, 'due: back by itself');
  // Approved, then left for 31 minutes.
  assert.equal((await gate.retryApproved(id)).ok, false, 'a waiting card cannot be retried');
  assert.equal((await gate.decide(id, 'approve')).ok, true);
  assert.equal(gate.recentActions().find((a) => a.id === id)?.state, 'approved', 'while it is being carried out the page has it (处理中)');
  db.prepare('UPDATE actions SET decided_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 60_000).toISOString(), id);
  const seen = gate.recentActions().find((a) => a.id === id);
  assert.equal(seen?.state, 'expired'); assert.equal(seen?.stuck, true, 'expired and marked stuck');
  // With gate.stuckResend off the run-out approval lets nothing through, as it always did.
  const { config } = await import('../../src/config.ts');
  config.gate.stuckResend = false;
  const again = await hook('s-stuck', 'mcp__claude_ai_Slack__slack_send_message', call);
  assert.equal(again.allowed, false, 'the run-out approval lets nothing through: the call is held');
  // The new card is now the latest for the target, so the old approval is not used behind it either.
  config.gate.stuckResend = true;
  assert.equal((await hook('s-stuck', 'mcp__claude_ai_Slack__slack_send_message', call)).allowed, false, 'a newer card for the target wins');
  db.prepare("DELETE FROM actions WHERE state = 'pending'").run();
  // On: a different call does not use it; the same call does, once, and the card is no longer stuck.
  const other = await hook('s-stuck', 'mcp__claude_ai_Slack__slack_send_message', { ...call, message: 'not what was approved' });
  assert.equal(other.allowed, false, 'another text is a new action');
  db.prepare("DELETE FROM actions WHERE state = 'pending'").run();
  assert.equal(gate.getAction(id)?.stuck, true);
  const resent = await hook('s-stuck', 'mcp__claude_ai_Slack__slack_send_message', call);
  assert.equal(resent.allowed, true, 'the same call uses the run-out approval');
  assert.equal(gate.getAction(id)?.state, 'executed'); assert.equal(gate.getAction(id)?.stuck, false);
  assert.equal((await hook('s-stuck', 'mcp__claude_ai_Slack__slack_send_message', call)).allowed, false, 'once only');
  db.prepare("DELETE FROM actions WHERE state = 'pending'").run();
  // Given up: the same call is a new action. Several are given up in one call.
  db.prepare("UPDATE actions SET state = 'expired', executed_at = NULL WHERE id = ?").run(id); marks.markStuck(`action:${id}`);
  assert.deepEqual(gate.dismissStuckAll([id, 'A-nope']), { dismissed: [id], failed: [{ id: 'A-nope', error: gate.dismissStuckAll(['A-nope']).failed[0]!.error }] });
  assert.equal((await hook('s-stuck', 'mcp__claude_ai_Slack__slack_send_message', call)).allowed, false, 'given up: held as new');
  db.prepare("DELETE FROM actions WHERE state = 'pending'").run();
  marks.clearStuck(`action:${id}`); marks.markStuck(`action:${id}`);
  config.gate.stuckResend = false;
  assert.equal((await gate.retryApproved(id)).ok, true);
  assert.equal(gate.getAction(id)?.state, 'approved'); assert.equal(gate.getAction(id)?.stuck, false);
  const through = await hook('s-stuck', 'mcp__claude_ai_Slack__slack_send_message', call);
  assert.equal(through.allowed, true, 'after the retry the call goes through');
  assert.equal(gate.getAction(id)?.state, 'executed');
  assert.equal((await gate.retryApproved(id)).ok, false, 'only a stuck approval can be retried');
  assert.equal(gate.dismissStuck(id).ok, false);
  config.gate.stuckResend = true;
  step('a stuck approval is held, retried and let through once; a deferred card carries its time');
}

// 8. What LazyWhale wants to send itself is held like a session's call, run by LazyWhale once approved, and a plugin's rule can
//    only refuse.
{
  db.prepare("DELETE FROM actions WHERE tool = 'lazywhale'").run();
  const ask = (target: string, cmd = '/usr/bin/true') => gate.holdSystem({ task: 'M-sys', actionClass: 'code.edit', adapter: 'github', target, summary: `Ask bob to review ${target}`, payload: `request a review from bob on ${target}`, run: { kind: 'run', cmd, args: [] } });
  const first = await ask('acme/api#1');
  assert.equal(first.state, 'pending', 'a write of its own waits as a card');
  const card = gate.getAction(first.id!)!;
  assert.equal(card.tool, 'lazywhale'); assert.equal(card.actionClass, 'code.edit'); assert.equal(card.command, '/usr/bin/true');
  assert.ok(gate.pendingQueue().some((q) => q.meta?.actionId === first.id), 'it is on the waiting list');
  assert.equal((await ask('acme/api#1')).state, 'known', 'asking again makes no second card');
  assert.deepEqual(await gate.decide(first.id!, 'approve'), { ok: true });
  assert.equal(gate.getAction(first.id!)!.state, 'executed', 'approved: LazyWhale ran it');
  assert.equal((await ask('acme/api#1')).state, 'executed', 'done once, not asked again');

  const no = await ask('acme/api#2');
  await gate.decide(no.id!, 'reject', { reason: 'not this one' });
  assert.equal(gate.getAction(no.id!)!.state, 'rejected');
  assert.equal((await ask('acme/api#2')).state, 'rejected', 'a rejected write is not asked again');
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM actions WHERE tool = 'lazywhale'").get() as { c: number }).c, 2);

  const bad = await ask('acme/api#3', '/usr/bin/false');
  await gate.decide(bad.id!, 'approve');
  const failed = gate.getAction(bad.id!)!;
  assert.equal(failed.state, 'expired'); assert.equal(failed.stuck, true, 'a write that failed comes back with Retry');
  assert.match(failed.result ?? '', /did not work|操作失败/);
  assert.equal((await ask('acme/api#3', '/usr/bin/false')).state, 'known');
  db.prepare("UPDATE actions SET system = ? WHERE id = ?").run(JSON.stringify({ kind: 'run', cmd: '/usr/bin/true', args: [] }), bad.id);
  assert.deepEqual(await gate.retryApproved(bad.id!), { ok: true });
  assert.equal(gate.getAction(bad.id!)!.state, 'executed', 'the retry runs it again');

  // The command on the card is what runs: its text cannot be edited into another one.
  const fixed = await ask('acme/api#6');
  const tried = await gate.decide(fixed.id!, 'approve', { editedPayload: 'request a review from alice instead' });
  assert.equal(tried.ok, false); assert.equal(gate.getAction(fixed.id!)!.state, 'pending', 'an edit is refused and nothing runs');
  await gate.decide(fixed.id!, 'reject');
  // Failed, then given up: not asked again (it used to come back as a new card on the next pass).
  const lost = await ask('acme/api#7', '/usr/bin/false');
  await gate.decide(lost.id!, 'approve');
  assert.equal(gate.getAction(lost.id!)!.stuck, true);
  // However old, and however many decisions came after it, it stays on the list until retried or given up.
  db.prepare('UPDATE actions SET decided_at = ? WHERE id = ?').run(new Date(Date.now() - 3 * 864e5).toISOString(), lost.id);
  assert.ok(gate.recentActions().some((a) => a.id === lost.id && a.stuck), 'a stuck approval older than a day is still listed');
  assert.deepEqual(gate.dismissStuck(lost.id!), { ok: true });
  assert.ok(!gate.recentActions().some((a) => a.id === lost.id && a.stuck));
  assert.equal((await ask('acme/api#7', '/usr/bin/false')).state, 'rejected', 'given up: no new card');
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM actions WHERE tool = 'lazywhale' AND target = 'acme/api#7'").get() as { c: number }).c, 1);
  // (One more approved as it stands, so the class's run of unedited approvals is not left ending on the rejection above.)
  const again = await ask('acme/api#8');
  await gate.decide(again.id!, 'approve');
  assert.equal(gate.getAction(again.id!)!.state, 'executed');

  // A refused class is never held, and nothing of an unknown kind runs.
  assert.equal((await gate.holdSystem({ task: null, actionClass: 'code.merge', adapter: 'github', target: 'acme/api#4', summary: 'merge', payload: 'merge', run: { kind: 'run', cmd: '/usr/bin/true', args: [] } })).state, 'rejected');
  const odd = await gate.holdSystem({ task: null, actionClass: 'ticket.edit', adapter: 'jira', target: 'BUG-1', summary: 'set a field', payload: 'x', run: { kind: 'jira-fields', key: 'BUG-1' } });
  await gate.decide(odd.id!, 'approve');
  assert.equal(gate.getAction(odd.id!)!.stuck, true, 'no runner for its kind: it does not pretend to have run');
  gate.registerSystemRunner('jira-fields', async () => ({ ok: true, text: 'written' }));
  await gate.retryApproved(odd.id!);
  assert.equal(gate.getAction(odd.id!)!.result, 'written');

  // Nothing of LazyWhale's own runs because a class was approved often: without a grant it is a card, however many
  // approvals came before. With a grant it runs while that grant's auto rule is on (autoRules.ts), and waits when off.
  for (let i = 0; i < 3; i++) { const x = await ask(`acme/api#5${i}`); assert.equal(x.state, 'pending'); await gate.decide(x.id!, 'approve'); }
  assert.equal((await ask('acme/api#59')).state, 'pending', 'approvals in a row earn nothing');
  const rules = await import('../../src/autoRules.ts');
  rules.addRuleRow({ id: 'test.line', title: ['测试', 'Test'], covers: ['测试', 'Test'], defaultOn: true, grants: ['test.grant'] });
  const lineOf = (target: string) => gate.holdSystem({ task: null, actionClass: 'chat.post', adapter: 'slack', target, summary: 'a line', payload: 'fired again', grant: 'test.grant', run: { kind: 'run', cmd: '/usr/bin/true', args: [] } });
  const ran = await lineOf('C1/1.1');
  assert.equal(ran.state, 'executed', 'a grant whose rule is on runs with no card');
  assert.equal((db.prepare('SELECT granted FROM actions WHERE id = ?').get(ran.id) as { granted: string }).granted, 'test.grant');
  assert.equal(rules.setRule('test.line', false).ok, true);
  const waits = await lineOf('C1/1.2');
  assert.equal(waits.state, 'pending', 'its rule switched off: the same write waits as a card');
  assert.deepEqual({ ...gate.getAction(waits.id!)!.auto, why: '' }, { rule: 'test.line', title: rules.ruleTitle('test.line'), would: true, on: false, why: '' }, 'and the card says which rule would have let it run');
  assert.equal((db.prepare('SELECT granted FROM actions WHERE id = ?').get(waits.id) as { granted: string | null }).granted, null);
  rules.setRule('test.line', true);

  // A plugin's rule: it can refuse a call, and it never lets one through that the gate holds.
  const off = gate.addRule('test', ({ shell }) => (/\bgh\s+pr\s+create\b.*--base\s+retired/.test(shell) ? 'LazyWhale: retired is no longer a release line.' : null));
  const refused = await hook('s-rule', 'Bash', { command: 'gh pr create --base retired --title x' });
  assert.equal(refused.allowed, false); assert.match(refused.reason ?? '', /no longer a release line/);
  assert.equal((await hook('s-rule', 'Bash', { command: 'ls -la' })).allowed, true, 'a call the rule has nothing against goes on as usual');
  assert.equal((await hook('s-rule', 'Bash', { command: 'gh pr create --base main --title x' })).allowed, false, 'and the gate still holds what it holds');
  gate.addRule('broken', () => { throw new Error('boom'); });
  assert.equal((await hook('s-rule', 'Bash', { command: 'ls' })).allowed, true, 'a rule that throws refuses nothing');
  off();
  // Production: connecting to a named production host, or using it as a jump.
  const { prodAccessReason } = await import('../../src/core/prodGuard.ts');
  config.gate.prodHosts.push('jump.prod.example.com', 'pj');
  // With a path, in quotes, behind a wrapper, or continued on the next line (the first form of the rule let these through).
  for (const cmd of ['/usr/bin/ssh pj', '"ssh" pj', "'ssh' deploy@pj", 'time /opt/homebrew/bin/rsync -a x pj:/d', 'sudo -E ssh pj', 'env A=1 ~/bin/scp f pj:', 'ssh \\\n  -o StrictHostKeyChecking=no \\\n  pj uptime']) {
    assert.ok(prodAccessReason(cmd), `refused: ${JSON.stringify(cmd)}`);
  }
  for (const cmd of ['ssh jump.prod.example.com', 'ssh -t deploy@jump.prod.example.com "ls"', 'cd /x && scp a.txt pj:/tmp/', 'rsync -a ./out pj:/data', 'ssh -J pj inner-host', 'ssh -o ProxyJump=pj inner']) {
    assert.ok(prodAccessReason(cmd), `refused: ${cmd}`);
  }
  for (const cmd of ['grep -r jump.prod.example.com docs/', 'echo "the jump host is pj" > note.md', 'ssh dev-box', 'ssh pjx', 'scp a.txt staging:/tmp/', 'cat ~/.ssh/config', 'git push origin fix']) {
    assert.equal(prodAccessReason(cmd), null, `fine: ${cmd}`);
  }
  // Text that spells the command out is refused too: the rule reads the command line, and errs on the safe side.
  assert.ok(prodAccessReason('echo "ask them to ssh pj by hand" > note.md'));
  const prod = await hook('s-prod', 'Bash', { command: 'ssh pj "kubectl get pods"' });
  assert.equal(prod.allowed, false); assert.match(prod.reason ?? '', /no session may connect to the production host pj/);
  assert.equal((await hook('s-prod', 'Bash', { command: 'grep -c pj notes.txt' })).allowed, true, 'a mention of the host is fine');
  config.gate.prodHosts.length = 0;
  // The user's own list, through the hook.
  const { setSettings } = await import('../../src/settings.ts');
  setSettings({ neverRun: ['kubectl'] });
  const own = await hook('s-prod', 'Bash', { command: 'kubectl get pods' });
  assert.equal(own.allowed, false); assert.match(own.reason, /own rule.*kubectl/);
  assert.equal((await hook('s-prod', 'Bash', { command: 'grep -rn kubectl docs/' })).allowed, true, 'a search for the word is fine');
  setSettings({ neverRun: [] });
  step('a write of LazyWhale\'s own is held, run once approved, not asked twice, and comes back when it fails; a plugin rule only refuses');
}

// 9. One outward write per command, and a declared step the gate cannot see.
{
  const { simpleCommands } = await import('../../src/core/shellParts.ts');
  assert.deepEqual(simpleCommands('cd /x && gh pr view 1 | tail -1; echo "a; b" 2>&1'), ['cd /x', 'gh pr view 1', 'tail -1', 'echo "a; b" 2>&1']);
  assert.deepEqual(simpleCommands('bash -c "gh pr comment 1 --body x; gh pr comment 2 --body y"'), ['gh pr comment 1 --body x', 'gh pr comment 2 --body y']);
  assert.deepEqual(simpleCommands("cat > b.md <<'EOF'\ngh pr comment 9 --body no; not a command\nEOF\ngh pr comment 5 --body-file b.md"), ["cat > b.md <<'EOF'", 'gh pr comment 5 --body-file b.md']);
  for (const classifier of ['adapters', 'legacy'] as const) {
    setClassifier(classifier);
    db.prepare("UPDATE actions SET state = 'expired' WHERE state = 'pending'").run();
    addTask(classifier === 'adapters' ? 'M-980' : 'M-981', `s-chain-${classifier}`);
    const two = await hook(`s-chain-${classifier}`, 'Bash', { command: 'cd /tmp && gh pr review 11 --approve --body ok; echo rc=$?; gh pr review 12 --approve --body ok' });
    assert.equal(two.allowed, false); assert.equal(two.row?.state, 'refused', `${classifier}: two writes in one command are refused, no card`);
    assert.match(two.reason, /one outward write per command/);
    const sub = await hook(`s-chain-${classifier}`, 'Bash', { command: 'x=$(gh pr comment 11 --body a) && gh pr comment 12 --body b' });
    assert.equal(sub.row?.state, 'refused', `${classifier}: also inside a command substitution`);
    const one = await hook(`s-chain-${classifier}`, 'Bash', { command: 'cd /tmp && gh pr view 11 --json state && gh pr review 11 --approve --body ok; echo rc=$?' });
    assert.equal(one.row?.state, 'pending', `${classifier}: one write chained with reads is held as usual`);
    config.gate.ownBranches = ['mine_*'];
    const own = await hook(`s-chain-${classifier}`, 'Bash', { command: ['git', 'push origin HEAD:refs/heads/mine_x && gh pr create --base master --title t --body b'].join(' ') });
    assert.equal(own.row?.state, 'pending', `${classifier}: a push to your own branch and the PR it opens are one write`);
    const other = await hook(`s-chain-${classifier}`, 'Bash', { command: ['git', 'push origin HEAD:refs/heads/theirs_x && gh pr create --base main --title t --body b'].join(' ') });
    assert.equal(other.row?.state, 'refused', `${classifier}: a push that needs a card and a PR are two`);
    config.gate.ownBranches = [];
    const said = await hook(`s-chain-${classifier}`, 'Bash', { command: ['git commit -m "explain the git', 'push origin main step" && git', 'push origin HEAD:topic-x'].join(' ') });
    assert.equal(said.row?.state, 'pending', `${classifier}: a write named in a commit message is not counted`);
  }
  setClassifier('adapters');
  db.prepare("UPDATE actions SET state = 'expired' WHERE state = 'pending'").run();
  // A declared land job: held from the proposal, approved, reported done by the session.
  addTask('M-982', 's-unseen');
  gate.addProposal({ session: 's-unseen', task: 'M-982', actionClass: 'ci.land', target: 'o/r#77 (master)', content: 'Land job for #77', confidence: 0.9 });
  const [id] = gate.holdUnseen('s-unseen', 'M-982');
  assert.ok(id, 'the proposal became a card');
  assert.equal(gate.actionDone(id!, 'M-982', 'job 1').ok, false, 'not before the approval');
  assert.equal(gate.actionDone(id!, 'M-000', 'job 1').ok, false, 'not by another task');
  assert.equal((await gate.decide(id!, 'approve')).ok, true);
  assert.equal(gate.actionDone(id!, 'M-982', 'job 33742 completed').ok, true);
  assert.equal(gate.getAction(id!)?.state, 'executed'); assert.equal(gate.getAction(id!)?.result, 'job 33742 completed');
  // Left unreported for 31 minutes: stuck; a late report still settles it, and it leaves the waiting list.
  gate.addProposal({ session: 's-unseen', task: 'M-982', actionClass: 'ci.land', target: 'o/r#78 (master)', content: 'Land job for #78', confidence: 0.9 });
  db.prepare("UPDATE actions SET created_at = ? WHERE session = 's-unseen'").run(new Date(Date.now() - 60_000).toISOString());
  const [late] = gate.holdUnseen('s-unseen', 'M-982');
  assert.ok(late);
  await gate.decide(late!, 'approve');
  db.prepare('UPDATE actions SET decided_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 60_000).toISOString(), late);
  assert.equal(gate.recentActions().find((a) => a.id === late)?.stuck, true);
  assert.equal(gate.actionDone(late!, 'M-982', 'job 2').ok, true, 'a late report is taken');
  assert.equal(gate.getAction(late!)?.state, 'executed'); assert.equal(gate.getAction(late!)?.stuck, false);
  // The same step declared twice while the first card still waits: the first one leaves the list for the second.
  gate.addProposal({ session: 's-unseen', task: 'M-982', actionClass: 'ci.land', target: 'o/r#79 (master)', content: 'Land job for #79', confidence: 0.9 });
  db.prepare("UPDATE actions SET created_at = ? WHERE session = 's-unseen'").run(new Date(Date.now() - 60_000).toISOString());
  const [first] = gate.holdUnseen('s-unseen', 'M-982');
  db.prepare("UPDATE actions SET created_at = ? WHERE session = 's-unseen'").run(new Date(Date.now() - 60_000).toISOString());
  gate.addProposal({ session: 's-unseen', task: 'M-982', actionClass: 'ci.land', target: 'o/r#79 (master)', content: 'Land job for #79', confidence: 0.9 });
  const [again] = gate.holdUnseen('s-unseen', 'M-982');
  assert.ok(first && again && first !== again);
  assert.equal(gate.getAction(first!)?.state, 'superseded', 'the older card of the same step is replaced');
  assert.equal(gate.getAction(again!)?.state, 'pending');
  db.prepare("UPDATE actions SET state = 'expired' WHERE id = ?").run(again);
  // A call the gate sees is not reported this way.
  const seen = await hook('s-unseen', 'Bash', { command: 'gh pr comment 77 --body hi' });
  assert.equal(seen.row?.state, 'pending');
  const sid = (db.prepare("SELECT id FROM actions WHERE state = 'pending' ORDER BY n DESC LIMIT 1").get() as { id: string }).id;
  await gate.decide(sid, 'approve');
  assert.equal(gate.actionDone(sid, 'M-982', 'x').ok, false, 'only a step the gate cannot see');
  step('two writes in one command are refused; a declared step is reported done by its session, also late');
}

// 10. An approval lets through the approved call and no other; a body file inside $( ) is read.
{
  addTask('M-983', 's-same');
  const dir = mkdtempSync(join(tmpdir(), 'lazywhale-gate-body-'));
  const f = join(dir, 'c.md'); writeFileSync(f, 'the comment text');
  const { ghBody } = await import('../../src/adapters/github.ts');
  assert.equal(ghBody(`url=$(gh pr comment 5 --repo o/r --body-file ${f}); echo $url`), 'the comment text', 'the path ends at the bracket');
  assert.equal(ghBody(`url=\`gh pr comment 5 --repo o/r --body-file ${f}\``), 'the comment text');
  const last = () => db.prepare("SELECT id, state, payload, command FROM actions WHERE task = 'M-983' ORDER BY n DESC LIMIT 1").get() as { id: string; state: string; payload: string; command: string | null };
  for (const c of ['legacy', 'adapters'] as const) {
    setClassifier(c);
    const pr = c === 'legacy' ? 61 : 62;
    const cmd = `url=$(gh pr comment ${pr} --repo o/r --body-file ${f}); echo "url=$url"`;
    assert.equal((await hook('s-same', 'Bash', { command: cmd })).allowed, false);
    const a = last();
    assert.equal(a.payload, 'the comment text', `${c}: the card shows the text that goes out`); assert.equal(a.command, cmd);
    await gate.decide(a.id, 'approve');
    // The same text behind an added cd, or to another repo, is not the approved call.
    const moved = await hook('s-same', 'Bash', { command: `cd ${dir} && ${cmd}` });
    assert.equal(moved.allowed, false, `${c}: an added cd voids the approval`);
    assert.ok(moved.reason.includes(`not the one approved as ${a.id}`) && moved.reason.includes(cmd), 'the session is told why, with the approved command');
    assert.equal(gate.getAction(a.id)?.state, 'superseded');
    const b = last();
    await gate.decide(b.id, 'approve');
    assert.equal((await hook('s-same', 'Bash', { command: `cd ${dir} && ${cmd.replace('o/r', 'o/other')}` })).allowed, false, `${c}: another repo is another call`);
    const d = last();
    await gate.decide(d.id, 'approve');
    assert.equal((await hook('s-same', 'Bash', { command: `cd ${dir} && ${cmd.replace('o/r', 'o/other')}` })).allowed, true, `${c}: the approved call, as it is, goes through`);
    assert.equal(gate.getAction(d.id)?.state, 'executed');
  }
  step('an approval lets through only the approved command; a body file inside $( ) is on the card');
}

// 11. The task sessions' settings: they compact at the configured size.
const { readFileSync } = await import('node:fs');
const settings = JSON.parse(readFileSync(sessions.hooksFile, 'utf8')) as { autoCompactWindow?: number; env?: Record<string, string>; hooks: object };
// Claude Code compacts at the window minus 33k; the percentage a workspace may set (workspace repo: 70) is undone.
assert.equal(settings.autoCompactWindow, config.limits.autoCompactTokens + 33_000);
assert.equal(settings.env?.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, '100');
assert.ok(config.limits.autoCompactTokens >= 150_000, 'above where a compacted task session starts again');
assert.deepEqual(sessions.compactSettings(0), {}, "0 leaves Claude Code's own window");
step('task sessions compact at limits.autoCompactTokens');
// Messages between sessions arrive without a question; off, the key is left out, so the user's own Claude Code setting counts.
{
  const { setSettings } = await import('../../src/settings.ts');
  const inbound = () => { sessions.ensureHookFiles(); return (JSON.parse(readFileSync(sessions.hooksFile, 'utf8')) as { crossSessionInbound?: string }).crossSessionInbound; };
  assert.equal(inbound(), 'accept');
  setSettings({ sessionMessages: false });
  assert.ok(inbound() === undefined);
  setSettings({ sessionMessages: true });
  assert.equal(inbound(), 'accept');
  step('messages between sessions follow the switch');
}

// 12. Writes through `gh api` are told apart by their endpoint, wherever the method is written: approvals of three
//     PRs are three cards, not one card "changed" twice (two were lost that way: M-367, 11-20).
{
  const { ghApiPath } = await import('../../src/adapters/github.ts');
  assert.equal(ghApiPath('gh api -X POST repos/o/r/pulls/3565/reviews -f event=APPROVE'), 'repos/o/r/pulls/3565/reviews');
  assert.equal(ghApiPath('cd /x && gh api --method PATCH -H "Accept: x" repos/o/r/issues/7 -f state=closed'), 'repos/o/r/issues/7');
  assert.equal(ghApiPath('gh api repos/o/r/pulls'), 'repos/o/r/pulls');
  for (const c of ['legacy', 'adapters'] as const) {
    setClassifier(c);
    const task = c === 'legacy' ? 'M-984' : 'M-985';
    addTask(task, `s-api-${c}`);
    const cmd = (pr: number) => `cd /tmp && gh api -X POST repos/o/r/pulls/${pr}/reviews -f event=APPROVE -f commit_id=abc${pr}`;
    for (const pr of [3565, 3567, 3566]) assert.equal((await hook(`s-api-${c}`, 'Bash', { command: cmd(pr) })).allowed, false);
    const cards = db.prepare('SELECT class, target, state FROM actions WHERE task = ? ORDER BY n').all(task) as { class: string; target: string; state: string }[];
    assert.deepEqual(cards.map((x) => [x.class, x.target, x.state]), [['code.approve', '3565', 'pending'], ['code.approve', '3567', 'pending'], ['code.approve', '3566', 'pending']], `${c}: three PRs, three cards, each still waiting`);
    // Other API writes: each endpoint its own card.
    await hook(`s-api-${c}`, 'Bash', { command: 'gh api -X PATCH repos/o/r/issues/7 -f state=closed' });
    await hook(`s-api-${c}`, 'Bash', { command: 'gh api -X PATCH repos/o/r/issues/8 -f state=closed' });
    const api = db.prepare("SELECT target, state FROM actions WHERE task = ? AND class = 'code.api' ORDER BY n").all(task) as { target: string; state: string }[];
    assert.deepEqual(api.map((x) => [x.target, x.state]), [['repos/o/r/issues/7', 'pending'], ['repos/o/r/issues/8', 'pending']], `${c}: two endpoints, two cards`);
  }
  step('gh api writes are told apart by their endpoint; an API review is a review of that PR');
}

// 13. A review through the API is refused by the rule, through the hook, with the command to run instead.
{
  const { reviewFormReason } = await import('../../src/adapters/github.ts');
  gate.addRule('review-form', ({ shell }) => (shell ? reviewFormReason(shell) : null));
  setClassifier('adapters');
  addTask('M-986', 's-review-form');
  const h = await hook('s-review-form', 'Bash', { command: 'gh api -X POST repos/o/r/pulls/3565/reviews -f event=APPROVE -f commit_id=abc' });
  assert.equal(h.allowed, false);
  assert.equal(h.row?.state, 'refused');
  assert.match(h.reason, /gh pr review 3565 -R o\/r --approve/);
  const ok = await hook('s-review-form', 'Bash', { command: 'gh pr review 3565 -R o/r --approve --body-file /tmp/b.md' });
  assert.equal(ok.row?.state, 'pending', 'gh pr review is held as a card, as before');
  step('a review through the API is refused; gh pr review waits as a card');
}

{
  // 8. Two repositories, one line: two cards (M-247 lost its fix PR cards to the e2e-tests ones as "the content changed").
  setClassifier('adapters');
  addTask('M-987', 's-two-repos');
  const line = 'REL.202610C.External';
  const open = (repo: string, body: string) => `gh pr create -R acme/${repo} --head ${line}.BUG-1 --base ${line} --title "t" --body "${body}"`;
  const row = (id: string) => db.prepare('SELECT target, summary, state, why FROM actions WHERE id = ?').get(id) as { target: string; summary: string; state: string; why: string | null };
  const last = () => (db.prepare("SELECT id FROM actions WHERE session = 's-two-repos' ORDER BY n DESC LIMIT 1").get() as { id: string }).id;
  // Both proposals first, the e2e-tests one last (the newest proposal used to win for any call on the line).
  gate.addProposal({ session: 's-two-repos', task: 'M-987', actionClass: 'code.open', target: `admin-ui → ${line}`, content: 'fix PR', confidence: 0.9, why: 'the fix' });
  gate.addProposal({ session: 's-two-repos', task: 'M-987', actionClass: 'code.open', target: `e2e-tests → ${line}`, content: 'E2E PR', confidence: 0.9, why: 'the E2E' });
  const fix = await hook('s-two-repos', 'Bash', { command: open('admin-ui', 'fix') });
  assert.equal(fix.allowed, false); assert.equal(fix.row?.state, 'pending');
  const fixId = last();
  const e2e = await hook('s-two-repos', 'Bash', { command: open('e2e-tests', 'e2e') });
  assert.equal(e2e.allowed, false); assert.equal(e2e.row?.state, 'pending');
  const e2eId = last();
  assert.notEqual(fixId, e2eId);
  assert.equal(row(fixId).state, 'pending', 'the fix PR card is not replaced by the e2e-tests PR card of the same line');
  assert.equal(row(fixId).target, `acme/admin-ui:${line}`);
  assert.equal(row(e2eId).target, `acme/e2e-tests:${line}`);
  assert.equal(row(fixId).summary, `Open PR admin-ui → ${line}`);
  assert.equal(gate.getAction(e2eId)?.targetUrl, `https://github.com/acme/e2e-tests/compare/${line}...${line}.BUG-1`, 'a new PR links to its compare page, not to a PR numbered after the line');
  assert.equal(row(fixId).why, 'the fix', 'the admin-ui call gets the admin-ui proposal');
  assert.equal(row(e2eId).why, 'the E2E', 'the e2e-tests call gets the e2e-tests proposal');
  assert.equal(gate.sameTarget(`acme/e2e-tests:${line}`, `acme/admin-ui:${line}`), false);
  assert.equal(gate.sameTarget(line, `acme/admin-ui:${line}`), true, 'a proposal naming only the line still matches');
  // The same repository with a changed body still replaces its own card.
  await hook('s-two-repos', 'Bash', { command: open('admin-ui', 'fix, reworded') });
  const fix2 = last();
  assert.equal(row(fixId).state, 'superseded');
  assert.equal(row(fix2).state, 'pending');
  assert.equal(row(e2eId).state, 'pending', 'the other repository\'s card stays');
  // Approved: that call goes through; the other repository's call still waits.
  assert.equal((await gate.decide(fix2, 'approve')).ok, true);
  const run = await hook('s-two-repos', 'Bash', { command: open('admin-ui', 'fix, reworded') });
  assert.equal(run.allowed, true, 'the approved fix PR goes out');
  const still = await hook('s-two-repos', 'Bash', { command: open('e2e-tests', 'e2e') });
  assert.equal(still.allowed, false, 'the e2e-tests PR still waits for its own approval');
  assert.equal(row(e2eId).state, 'pending');
  step('new PRs from two repositories onto one line are two cards, each with its own proposal');
}

// 9. A long call is kept whole: approved, the same 60,000-character Confluence body goes through on the resend (a card
//    once kept only its first 20,000 characters, so a long call never matched its own approval), and a body that
//    differs only after character 20,000 is still held.
{
  addTask('M-971', 's-long');
  const body = Array.from({ length: 6000 }, (_, i) => `<p>row ${i}</p>`).join('').padEnd(60_000, 'x');
  const call = { cloudId: 'acme.atlassian.net', pageId: '4242', title: 'Eng team update', contentFormat: 'html', body };
  const first = await hook('s-long', 'mcp__claude_ai_Atlassian__updateConfluencePage', call);
  assert.equal(first.allowed, false); assert.equal(first.row?.state, 'pending');
  const id = (db.prepare("SELECT id FROM actions WHERE session = 's-long' AND state = 'pending' ORDER BY n DESC LIMIT 1").get() as { id: string }).id;
  const kept = db.prepare('SELECT length(payload) AS p, length(call_payload) AS c FROM actions WHERE id = ?').get(id) as { p: number; c: number };
  assert.ok(kept.p >= 60_000 && kept.c >= 60_000, `the card keeps the whole call (${kept.p}, ${kept.c})`);
  assert.equal((await gate.decide(id, 'approve')).ok, true);
  const changed = await hook('s-long', 'mcp__claude_ai_Atlassian__updateConfluencePage', { ...call, body: body.slice(0, 50_000) + 'CHANGED' + body.slice(50_007) });
  assert.equal(changed.allowed, false, 'a body changed after character 20,000 is not the approved one');
  db.prepare("UPDATE actions SET state = 'superseded' WHERE session = 's-long' AND state = 'pending'").run();
  db.prepare("UPDATE actions SET state = 'approved' WHERE id = ?").run(id);
  const run = await hook('s-long', 'mcp__claude_ai_Atlassian__updateConfluencePage', call);
  assert.equal(run.allowed, true, 'the approved long call goes through');
  step('a 60,000-character call is kept whole and goes through once approved');
}

await app.close();
console.log('gate: all passed');
process.exit(0);
