/*
 * How much Claude Code asks (app/server/src/settings.ts permissionLevel, sessions.ts), on a throwaway data folder;
 * no session and no model is started, nothing is sent:
 * 1. A new install asks; one used before keeps working without; the config file counts until a level is chosen on the page.
 * 2. How a session is started in either way: asking, in the normal mode whatever the project says.
 * 3. "Don't ask again" covers what the card shows, for this session only, and never a mode that asks about nothing.
 * 4. The gate is there either way: what goes out is held, an approved call goes out once and is not asked about twice, a
 *    changed one is held again, and with LazyWhale gone the hook blocks the call.
 *
 *   npm test -- askfirst
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { db, kv, now } = await import('../../src/db.ts');
const { permissionLevel, rereadSettings, setSettings } = await import('../../src/settings.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');
const step = (s: string) => console.log(`ok  ${s}`);

// 1.
assert.equal(permissionLevel(), 'ask', 'a new install asks');
const again = (stored: object | null) => { kv.set('settings', stored); kv.set('settings:ask-first', null); rereadSettings(); };
again({ lang: 'en' });
assert.equal(permissionLevel(), 'all', 'used before: as it was');
again(null);
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-1', 1, 'T', 'g', 'general', 'running', ?, ?)").run(now(), now());
rereadSettings(); kv.set('settings:ask-first', null);
assert.equal(permissionLevel(), 'all', 'used before, with no switch ever touched');
config.skipPermissions = false; assert.equal(permissionLevel(), 'ask', 'the config file counts while nothing is chosen');
config.skipPermissions = true; assert.equal(permissionLevel(), 'all');
config.skipPermissions = false; setSettings({ permission: 'nonsense' as never }); assert.equal(permissionLevel(), 'ask', 'only a level there is');
setSettings({ permission: 'all' }); rereadSettings(); assert.equal(permissionLevel(), 'all', 'chosen on the page goes before the file');
config.skipPermissions = true; setSettings({ permission: 'ask' }); assert.equal(permissionLevel(), 'ask');
config.skipPermissions = undefined;
step('a new install asks, an older one keeps what it had, what is chosen on the page goes first');

// 2.
const line = () => sessions.baseArgs();
assert.match(line(), /^--permission-mode default --allowedTools mcp__lazywhale --model /);
assert.doesNotMatch(line(), /skip/);
setSettings({ permission: 'risky' }); assert.match(line(), /^--permission-mode default /, 'the middle one asks LazyWhale');
setSettings({ permission: 'all' }); assert.match(line(), /^--dangerously-skip-permissions --model /); setSettings({ permission: 'ask' });
step('how a session starts');

// 3.
const S = '11111111-1111-4111-8111-111111111111', cwd = join(config.dataDir, 'work'); mkdirSync(cwd, { recursive: true });
db.prepare(`INSERT INTO sessions (id, task, role, cwd, target, state, title, transcript, last_text, created_at, updated_at) VALUES (?, 'M-1', 'worker', ?, NULL, 'working', 'M-1', NULL, '', ?, ?)`).run(S, cwd, now(), now());
const offered = [
  { type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'npm run lint:*' }], destination: 'localSettings' },
  { type: 'setMode', mode: 'bypassPermissions', destination: 'userSettings' },
];
const ask = async (suggestions: unknown, pick: string) => {
  const out = sessions.onHook('PermissionRequest', { session_id: S, cwd, tool_name: 'Bash', tool_input: { command: 'npm run lint' }, permission_suggestions: suggestions });
  await new Promise((r) => setTimeout(r, 20));
  const card = sessions.sessionQueue().find((q) => q.kind === 'permission' && q.task === 'M-1')!;
  await sessions.resolveSessionItem(card.id, pick);
  return { card, d: (await out as { hookSpecificOutput: { decision: { behavior: string; updatedPermissions?: object[] } } }).hookSpecificOutput.decision };
};
const a = await ask(offered, 'allow-session');
assert.deepEqual(a.card.options!.map((o) => o.id), ['allow', 'allow-session', 'deny']);
assert.match(a.card.body!, /Bash: npm run lint:\*/, 'what it covers is on the card');
assert.deepEqual(a.d, { behavior: 'allow', updatedPermissions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'npm run lint:*' }], destination: 'session' }] });
assert.deepEqual((await ask(offered, 'allow')).d, { behavior: 'allow' }, 'a plain Allow is for this once');
const none = await ask([offered[1]], 'allow-session');
assert.deepEqual(none.card.options!.map((o) => o.id), ['allow', 'deny']); assert.equal(none.d.behavior, 'deny', 'an option the card does not have allows nothing');
step('"don\'t ask again" is for this session, and says what it covers');

// The levels: what is answered at once, what makes a card, and what happens to cards that wait when the level changes.
const cards = () => sessions.sessionQueue().filter((q) => q.kind === 'permission' && q.task === 'M-1');
type Out = { hookSpecificOutput?: { decision: { behavior: string; message?: string } } };
const req = (tool_name: string, tool_input: object) => sessions.onHook('PermissionRequest', { session_id: S, cwd, tool_name, tool_input }) as Promise<Out>;
const soon = () => new Promise((r) => setTimeout(r, 20));
const allowed = async (p: Promise<Out>) => (await Promise.race([p, soon().then(() => null)]))?.hookSpecificOutput?.decision.behavior === 'allow';
const away = '/Users/Shared/lw-not-there/notes.txt';
const build = req('Bash', { command: 'npm run build' }), remove = req('Bash', { command: `rm ${away}` }), question = req('AskUserQuestion', { questions: [{ question: 'Which?' }] });
await soon(); assert.equal(cards().length, 3, 'each step asks');
setSettings({ permission: 'risky' }); assert.equal(sessions.levelChanged(), 1);
assert.ok(await allowed(build), 'the build goes on without a click'); assert.equal(cards().length, 2);
assert.ok(await allowed(req('Edit', { file_path: join(cwd, 'a.ts') })) && await allowed(req('Bash', { command: 'npx tsc --noEmit' })) === false, 'a program npx would have to download asks');
assert.match(cards().at(-1)!.body!, /downloads or installs/, 'and the card says why');
setSettings({ permission: 'all' }); assert.equal(sessions.levelChanged(), 2); assert.ok(await allowed(remove));
assert.deepEqual(cards().map((c) => !!c.meta?.questions), [true], 'a question is yours in every level');
assert.ok(await allowed(req('Bash', { command: 'brew install jq' })));
assert.ok(!await allowed(req('ExitPlanMode', { plan: 'x' })) && !await allowed(req('Bash', { command: 'rm -rf "$(pick)"' })), 'a plan, and a delete nobody can read');
setSettings({ permission: 'ask' }); assert.equal(sessions.levelChanged(), 0);
for (const c of cards()) await sessions.resolveSessionItem(c.id, 'deny');
await question;
step('the three levels, also for cards that already wait');

// 4. A connector that is played: nothing is sent.
const send = (text: string) => sessions.onHook('PreToolUse', { session_id: S, cwd, tool_name: 'mcp__claude_ai_Slack__slack_send_message', tool_input: { channel_id: 'C0000000001', message: text } }) as Promise<{ hookSpecificOutput?: { permissionDecision: string } }>;
const said = async (text: string) => (await send(text)).hookSpecificOutput?.permissionDecision;
const waiting = () => db.prepare("SELECT id FROM actions WHERE state = 'pending' ORDER BY n DESC LIMIT 1").get() as { id: string };
for (const permission of ['ask', 'risky', 'all'] as const) {
  setSettings({ permission });
  const t = `text ${permission}`;
  assert.equal(await said(t), 'deny', 'held');
  await gate.decide(waiting().id, 'approve');
  assert.equal(await said(`${t}, changed`), 'deny', 'a changed text needs its own approval');
  assert.equal(await said(t), 'deny', 'and the approval of the first is gone with it');
  await gate.decide(waiting().id, 'approve');
  assert.equal(await said(t), permission === 'all' ? undefined : 'allow', 'approved as it is: it goes out, not asked about a second time');
  assert.equal(await said(t), 'deny', 'once');
}
setSettings({ permission: 'ask' });
assert.deepEqual(await sessions.onHook('PreToolUse', { session_id: S, cwd, tool_name: 'Bash', tool_input: { command: 'npm run lint' } }), {}, 'an ordinary command: the gate says nothing, so Claude Code asks');
step('the gate holds, compares and lets through the same in every level');

sessions.ensureHookFiles();
const hook = join(config.dataDir, 'gate-hook.sh'); assert.ok(existsSync(hook));
const gone = spawnSync('/bin/sh', [hook], { input: JSON.stringify({ session_id: S, tool_name: 'Bash', tool_input: { command: 'ls' } }), encoding: 'utf8' });
assert.equal(gone.status, 2, 'with nothing listening the call is blocked'); assert.match(gone.stderr, /not reachable/);
step('with LazyWhale gone, nothing goes through');
process.exit(0);
