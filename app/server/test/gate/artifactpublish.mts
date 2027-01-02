/*
 * Publishing a Claude artifact page (config gate.artifacts) through the hook endpoint, on a throwaway data folder: with
 * "auto" (the default) a publish runs without a card and is logged as page.publish; a page open to anyone with the
 * link, deleting a page, and another connector's write are still held; with "card" a publish is held again; a card
 * already waiting for the same tool is closed by the allowed call, a card of another tool is not. Nothing is sent and
 * no model is called.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/artifactpublish.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');

const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });

const TASK = 'M-1', SESSION = 'test-session';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run(TASK, 'report', 'write a report', 'generic', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(SESSION, TASK, '/tmp', 'stopped', 't', now(), now());

interface Out { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }
const hook = async (tool: string, input: Record<string, unknown>) => {
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: SESSION, tool_name: tool, tool_input: input }) });
  const j = await r.json() as Out;
  return { allowed: !j.hookSpecificOutput, id: /\bas (A-\d+)/.exec(j.hookSpecificOutput?.permissionDecisionReason ?? '')?.[1] ?? null };
};
const row = (id: string) => db.prepare('SELECT class, state, target FROM actions WHERE id = ?').get(id) as { class: string; state: string; target: string | null };
const last = () => db.prepare('SELECT id, class, state, target FROM actions ORDER BY n DESC LIMIT 1').get() as { id: string; class: string; state: string; target: string | null };
const step = (s: string) => console.log(`ok  ${s}`);
const PUBLISH = 'mcp__claude-artifacts__publish_files';
const page = { slug: '6a9e902f', base_version: 'v1', artifact_title: 'Weekly', files: [{ as: 'index.html', path: '/tmp/x.html' }] };

// 1. The pure check.
assert.equal(gate.artifactPublish(PUBLISH, page, 'auto'), 'Weekly');
assert.equal(gate.artifactPublish(PUBLISH, { ...page, shared_live: 'org' }, 'auto'), 'Weekly');
assert.equal(gate.artifactPublish('mcp__claude-artifacts__edit_version', { slug: 's', edits: [] }, 'auto'), 's');
assert.ok(gate.artifactPublish('mcp__claude-artifacts__publish_version', { content: '<!DOCTYPE html>' }, 'auto'), 'a new page has a name for the log');
assert.equal(gate.artifactPublish(PUBLISH, { ...page, shared_live: 'public' }, 'auto'), null, 'open to anyone with the link');
assert.equal(gate.artifactPublish(PUBLISH, page, 'card'), null, 'the setting says card');
assert.equal(gate.artifactPublish('mcp__claude-artifacts__delete_artifact', { slug: 's' }, 'auto'), null, 'deleting is not publishing');
assert.equal(gate.artifactPublish('mcp__claude-artifacts__db_write', { slug: 's' }, 'auto'), null, "the page's database");
assert.equal(gate.artifactPublish('mcp__claude_ai_Google_Drive__create_file', { title: 'x' }, 'auto'), null, 'another connector');
assert.equal(gate.artifactPublish('mcp__evil_claude-artifacts_x__publish_files', page, 'auto'), null, 'a server that only contains the name');
step('the pure check');

// 2. Held while the setting says card; the default lets it through, logs it, and closes the card that waited.
config.gate.artifacts = 'card';
const waiting = await hook(PUBLISH, page);
assert.equal(waiting.allowed, false);
assert.equal(row(waiting.id!).class, 'unknown.write');
const other = await hook('mcp__claude_ai_Google_Drive__create_file', { title: 'x' });
assert.equal(other.allowed, false);
config.gate.artifacts = 'auto';
assert.equal((await hook(PUBLISH, page)).allowed, true);
assert.deepEqual({ class: last().class, state: last().state, target: last().target }, { class: 'page.publish', state: 'executed', target: 'Weekly' });
assert.notEqual(row(waiting.id!).state, 'pending', 'the card that waited for the same tool is closed');
assert.equal(row(other.id!).state, 'pending', "another tool's card is left alone");
step('auto: no card, logged as page.publish, the waiting card closed');

// 3. Still held under auto: a public page, a delete.
for (const [tool, input, what] of [
  [PUBLISH, { ...page, shared_live: 'public' }, 'a page open to anyone with the link'],
  ['mcp__claude-artifacts__delete_artifact', { slug: 's' }, 'deleting a page'],
] as const) {
  const h = await hook(tool, input);
  assert.equal(h.allowed, false, `${what} should be held`);
  assert.equal(row(h.id!).class, 'unknown.write');
}
step('a public page and a delete still wait for you');

await app.close();
console.log('\nartifact publish: all passed');
process.exit(0);
