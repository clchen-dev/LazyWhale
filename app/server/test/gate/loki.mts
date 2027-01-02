/*
 * Loki reads through the hook endpoint, on a throwaway data folder: a `curl -G --data-urlencode` query to a loki host
 * runs without a card; a push or delete of log lines, a write to a deploy host, and a command that also reaches another host are
 * still held. No curl runs, nothing is sent and no model is called.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-loki LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/loki.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');

const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });

const TASK = 'M-1', SESSION = 'test-session';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run(TASK, 'loki', 'loki reads', 'generic', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(SESSION, TASK, '/tmp', 'stopped', 't', now(), now());

interface Out { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }
const hook = async (command: string) => {
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: SESSION, tool_name: 'Bash', tool_input: { command } }) });
  const j = await r.json() as Out;
  return { allowed: !j.hookSpecificOutput, id: /\bas (A-\d+)/.exec(j.hookSpecificOutput?.permissionDecisionReason ?? '')?.[1] ?? null };
};
const cls = (id: string) => (db.prepare('SELECT class FROM actions WHERE id = ?').get(id) as { class: string }).class;
const step = (s: string) => console.log(`ok  ${s}`);

// Allowed: the M-40 reads (A-200 count, A-203 lines), a label listing, and a plain-host form.
const L = 'L=https://loki-scalable.example.com; ';
for (const [cmd, what] of [
  [`${L}Q='sum by (cluster) (count_over_time({cluster=~"aws-west2-sandbox.*"} |~ "Security check failed" [1d]))'; curl -s -m 120 -H "X-Scope-OrgID: prod" -G "$L/loki/api/v1/query_range" --data-urlencode "query=$Q" --data-urlencode "step=86400"`, 'count query'],
  [`${L}curl -s -m 180 -H "X-Scope-OrgID: prod" -G "$L/loki/api/v1/query_range" --data-urlencode 'query={cluster="x"} |~ "y"' --data-urlencode "limit=500" | python3 -I -c 'print(1)'`, 'line query piped to python'],
  [`curl -s -H 'X-Scope-OrgID: nonprod' -G 'https://loki-scalable.example.com/loki/api/v1/label/cluster/values' --data-urlencode 'start=1'`, 'label values'],
  [`curl -s -G https://loki.example.com/loki/api/v1/series --data-urlencode 'match[]={app="web"}'`, 'series on a plain loki host'],
] as const) {
  const h = await hook(cmd);
  assert.equal(h.allowed, true, `${what} should run without a card`);
}
step('loki reads: count, lines, labels, series run without a card');

// Held: writes to Loki, writes to a deploy host, and a read chained with a write to another host.
for (const [cmd, what, want] of [
  ['curl -X POST https://loki-scalable.example.com/loki/api/v1/push -H "Content-Type: application/json" --data \'{"streams":[]}\'', 'loki push', 'api.write'],
  ['curl -X POST -G https://loki-scalable.example.com/loki/api/v1/delete --data-urlencode \'query={app="web"}\'', 'loki delete', 'api.write'],
  ['curl -X DELETE https://loki-scalable.example.com/loki/api/v1/query_range --data x', 'DELETE method', 'api.write'],
  ['curl -X POST https://deploy.example.com/api/job -d \'{"x":1}\'', 'deploy write', 'ci.land'],
  ['curl -G https://loki-scalable.example.com/loki/api/v1/query --data-urlencode q=1 && curl -X POST https://deploy.example.com/api/job -d x', 'loki read chained with a deploy write', 'ci.land'],
  ['curl -X POST https://hooks.slack.com/services/x --data \'{"text":"hi"}\'', 'slack write', 'api.write'],
] as const) {
  const h = await hook(cmd);
  assert.equal(h.allowed, false, `${what} should be held`);
  assert.ok(h.id, `${what}: held with an action id`);
  assert.equal(cls(h.id!), want, `${what}: class`);
}
step('held: loki push, loki delete, DELETE method, deploy write, read chained with a write, slack write');

await app.close();
console.log('loki: all ok');
process.exit(0);
