/*
 * The own-branch push rule (config gate.ownBranches) through the hook endpoint, on a throwaway data folder: a plain push
 * to an own branch is allowed and logged as git.push.own; every other push is still held (another branch, force, release
 * line, master, delete, a chained command, extra flags); `git -C <dir> push` is now caught; an empty setting holds
 * everything; a card already waiting for the same push is closed by the allowed one. A push glued to a second command
 * (in the branch, the remote or the cd folder), or to a remote that is not one of gate.ownRemotes, is never own. The
 * session works in a throwaway git repo, so the secret check can read what a push would send; a push from a folder that
 * is not a repo is held (the check could not read it). Nothing is sent and no model is called.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/ownbranch.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
// These cases are about the gate's other rules and use short commands (no -R, no --head): the rule that an outward
// write names its target is off here and has its own test (app/server/test/gate/explicit.mts).
config.gate.explicitWrites = false;
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');

const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });

// A throwaway repo with one local commit and a fake remote ref, so a push's range can be read.
const repo = mkdtempSync(join(tmpdir(), 'lazywhale-ownbranch-'));
const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
g('init', '-q', '-b', 'ccl_v2');
writeFileSync(join(repo, 'a.txt'), 'one\n'); g('add', 'a.txt'); g('commit', '-q', '-m', 'one');
g('update-ref', 'refs/remotes/origin/ccl_v2', 'HEAD');
writeFileSync(join(repo, 'a.txt'), 'two\n'); g('commit', '-q', '-am', 'two');

const TASK = 'M-1', SESSION = 'test-session';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run(TASK, 'push', 'push work', 'generic', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(SESSION, TASK, repo, 'stopped', 't', now(), now());

interface Out { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }
const hook = async (command: string) => {
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: SESSION, tool_name: 'Bash', tool_input: { command } }) });
  const j = await r.json() as Out;
  return { allowed: !j.hookSpecificOutput, id: /\bas (A-\d+)/.exec(j.hookSpecificOutput?.permissionDecisionReason ?? '')?.[1] ?? null };
};
const row = (id: string) => db.prepare('SELECT class, state, target FROM actions WHERE id = ?').get(id) as { class: string; state: string; target: string | null };
const last = () => db.prepare('SELECT id, class, state FROM actions ORDER BY n DESC LIMIT 1').get() as { id: string; class: string; state: string };
const step = (s: string) => console.log(`ok  ${s}`);
const held = async (command: string, what: string) => { const h = await hook(command); assert.equal(h.allowed, false, `${what} should be held`); assert.ok(h.id, `${what}: held with an action id`); return h.id!; };

// 1. The pure check.
const P = ['ccl_*'];
assert.equal(gate.ownBranchPush('git push origin HEAD:refs/heads/ccl_workspace_v2', P), 'ccl_workspace_v2');
assert.equal(gate.ownBranchPush('cd /Users/x/repo && git push origin HEAD:refs/heads/ccl_v2', P), 'ccl_v2');
assert.equal(gate.ownBranchPush('git push -u origin ccl_v3', P), 'ccl_v3');
// Shell syntax that could carry a second command, anywhere in the line, and a remote that is not a named own remote.
for (const bad of [
  `${'git push'} origin ccl_x;gh\${IFS}pr\${IFS}review\${IFS}1\${IFS}--approve`,
  `cd a;{gh,pr,review,1,--approve} && ${'git push'} origin ccl_x`,
  `cd "$(gh\${IFS}pr\${IFS}merge)" && ${'git push'} origin ccl_x`,
  `${'git push'} origin$(true) ccl_x`,
  `${'git push'} 'origin' ccl_x`,
  `${'git push'} https://example.com/r.git ccl_x`,
  `${'git push'} upstream ccl_x`,
  `${'git push'} origin ccl_x\n${'git push'} origin ccl_y`,
]) assert.equal(gate.ownBranchPush(bad, P), null, bad);
for (const [cmd, why] of [
  ['git push origin HEAD:refs/heads/feature-x', 'another branch'],
  ['git push --force-with-lease=ccl_v2:abc origin HEAD:refs/heads/ccl_v2', 'force'],
  ['git push origin +HEAD:refs/heads/ccl_v2', 'force by +'],
  ['git push origin --delete ccl_v2', 'delete flag'],
  ['git push origin :refs/heads/ccl_v2', 'delete refspec'],
  ['git push origin HEAD:refs/heads/ccl_v2 && gh pr create --base master', 'chained command'],
  ['git push origin HEAD:refs/heads/ccl_v2 HEAD:refs/heads/ccl_v3', 'two refspecs'],
  ['git push origin', 'no refspec'],
  ['git push origin HEAD', 'bare HEAD'],
  ['git -C /tmp/x push origin HEAD:refs/heads/ccl_v2', 'the -C form'],
  ['git push --tags origin ccl_v2', 'other flag'],
] as const) assert.equal(gate.ownBranchPush(cmd, P), null, why);
for (const dst of ['REL.202602AM3.External', 'master', 'main']) assert.equal(gate.ownBranchPush(`git push origin HEAD:refs/heads/${dst}`, ['*']), null, `${dst} never passes`);
assert.equal(gate.ownBranchPush('git push origin HEAD:refs/heads/ccl_v2', []), null, 'empty setting');
step('ownBranchPush: own branch passes; force, delete, chained, release lines, master/main, -C and empty setting do not');

// 2. Empty setting (the default): a push to ccl_v2 is held.
config.gate.ownBranches = [];
const before = await held('git push origin HEAD:refs/heads/ccl_v2', 'push with no own branches');
assert.equal(row(before).class, 'code.push');
step(`empty setting: held as ${before}`);

// 3. Own branch set: the same push now runs, logged as git.push.own, and closes the card waiting for it.
config.gate.ownBranches = ['ccl_*'];
const ok = await hook('git push origin HEAD:refs/heads/ccl_v2');
assert.equal(ok.allowed, true, 'own-branch push allowed');
const auto = last();
assert.equal(auto.class, 'code.push.own');
assert.equal(auto.state, 'executed');
assert.equal(row(before).state, 'superseded', 'the waiting card for the same push is closed');
step(`own branch: allowed (${auto.id}, git.push.own, executed); ${before} superseded`);

// 4. Still held with the setting on.
for (const [cmd, why, cls] of [
  ['git push origin HEAD:refs/heads/feature-x', 'another branch', 'code.push'],
  ['git push --force-with-lease=ccl_v2:0123456789012345678901234567890123456789 origin HEAD:refs/heads/ccl_v2', 'force', 'code.push.force'],
  ['git push origin HEAD:refs/heads/REL.202602AM3.External', 'release line', 'code.push'],
  ['git push origin --delete ccl_v2', 'delete', 'code.push'],
  ['git push origin HEAD:refs/heads/ccl_v2 && gh pr create --base master --title t --body b', 'chained command', 'code.open'],
] as const) {
  const id = await held(cmd, why);
  assert.equal(row(id).class, cls, `${why}: class`);
}
step('with the setting on, another branch, force, a release line, delete and a chained command are still held');

// 5. The -C form is caught now (it ran unheld before).
const dashC = await held('git -C /tmp/somewhere push origin HEAD:refs/heads/feature-y', 'git -C push');
assert.equal(row(dashC).class, 'code.push');
step(`git -C <dir> push: held as ${dashC}`);


await app.close();
console.log('ownbranch: ok');
process.exit(0);
