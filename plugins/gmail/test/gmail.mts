/*
 * Gmail as a message source and the connector check, on a throwaway data folder; nothing reaches Gmail, Slack or
 * claude.ai, and no model is called:
 * 1. The gate, through the hook endpoint: sending, replying, forwarding (mail.send), drafts (mail.draft), labels, trash
 *    and a Gmail tool it does not know (mail.modify) are held with their ceilings; searching, reading threads, listing
 *    drafts and downloading an attachment are allowed.
 * 2. The reader's rules (plugins/gmail toMessages): mail from a person with the user in To is "mail", in Cc "cc", a
 *    new message in a thread he wrote in "reply"; notifications, Jira/GitHub mail, promotions, automated Updates mail,
 *    mail older than the last look and made-up ids are left out; his own mail marks the thread as his and answered.
 * 3. Through the watchers: the first look is the baseline; a later one stores new mail once, ranked and bucketed, one
 *    conversation per thread; his reply in the thread marks it handled. A look whose list is full (MAX_MESSAGES) may
 *    have left newer mail out, so the cursor moves only to the newest message listed.
 * 4. The connector check (signals/connectors.ts) with a stand-in `claude mcp get`: connected, missing, needs a login,
 *    the Atlassian connector found under its second name; a look through a missing connector fails at once with what
 *    to do and starts no model run; a watcher's health carries its connector, and none for a source read by token.
 *    Two checks of one connector at the same time share one `claude mcp get`.
 *
 * It writes its own config and stand-in claude into a temp folder (so any LAZYWHALE_CONFIG / LAZYWHALE_CLAUDE given is replaced):
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-gmail npx tsx plugins/gmail/test/gmail.mts
 */
import { texts, type LanguageFile } from '@lazywhale/language';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const dir = mkdtempSync(join(tmpdir(), 'lazywhale-gmail-'));
const ME = 'me@example.com';
writeFileSync(join(dir, 'config.json'), JSON.stringify({
  me: { name: 'Me Tester', email: ME, slackUserId: 'U0ME' },
  signals: { notify: false, threadSummary: false, context: false, jiraVia: 'claude', slackVia: 'claude' },
  inbox: { enabled: false },
}));
// The stand-in claude: `mcp get <name>` answers from a table; `-p` (a model run) is recorded and finds no mail.
const log = join(dir, 'calls.log');
writeFileSync(join(dir, 'claude'), `#!/bin/sh
echo "$@" >> "${log}"
if [ "$1" = "mcp" ] && [ "$2" = "get" ]; then
  case "$3" in
    "claude.ai Slack") printf '%s:\\n  Scope: claude.ai config\\n  Status: ✔ Connected\\n' "$3"; exit 0;;
    "claude.ai Gmail") if [ -f "${dir}/gmail-on" ]; then printf '%s:\\n  Scope: claude.ai config\\n  Status: ✔ Connected\\n' "$3"; exit 0; fi
      echo "No MCP server named \\"$3\\". Configured servers: claude.ai Slack" >&2; exit 1;;
    "claude.ai Atlassian") printf '%s:\\n  Scope: claude.ai config\\n  Status: ! Needs authentication\\n' "$3"; exit 0;;
    "atlassian") printf '%s:\\n  Scope: User config\\n  Status: ✔ Connected\\n' "$3"; exit 0;;
  esac
  echo "No MCP server named \\"$3\\"." >&2; exit 1
fi
# Like claude -p --output-format stream-json: one connector read, then the result (claudeJson needs a real read).
if [ "$1" = "-p" ]; then
  echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__claude_ai_Gmail__search_threads","input":{}}]}}'
  echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":false,"content":"[]"}]}}'
  echo '{"type":"result","is_error":false,"result":"{\\"messages\\":[],\\"sent\\":[]}"}'; exit 0
fi
exit 1
`);
chmodSync(join(dir, 'claude'), 0o755);
process.env.LAZYWHALE_CONFIG = join(dir, 'config.json');
process.env.LAZYWHALE_CLAUDE = join(dir, 'claude');

const { config } = await import('../../../app/server/src/config.ts');
assert.equal(config.me.email, ME);
const { db, kv, now } = await import('../../../app/server/src/db.ts');
const sessions = await import('../../../app/server/src/sessions.ts');
const gmail = await import('../src/index.ts');
const { pluginCtx } = await import('../../../app/server/test/lib/pluginctx.ts');
const { lookAt, setAppConnectors } = await import('../../../app/server/src/core/appConnectors.ts');
const conn = await import('../../../app/server/src/signals/connectors.ts');
const sig = await import('../../../app/server/src/plugins/watchers/watchers.ts');
const { bucketOf } = await import('../../../app/server/src/plugins/watchers/rank.ts');
const step = (s: string) => console.log(`ok  ${s}`);

// 1. The gate.
const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });
const TASK = 'M-1', SESSION = 'test-session';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run(TASK, 'mail', 'mail', 'generic', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(SESSION, TASK, '/tmp', 'stopped', 't', now(), now());
interface Out { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }
const hook = async (tool: string, input: Record<string, unknown>) => {
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: SESSION, tool_name: tool, tool_input: input }) });
  const j = await r.json() as Out;
  return { allowed: !j.hookSpecificOutput, id: /\bas (A-\d+)/.exec(j.hookSpecificOutput?.permissionDecisionReason ?? '')?.[1] ?? null };
};
const G = 'mcp__claude_ai_Gmail__';
for (const [tool, input] of [
  ['search_threads', { query: 'in:inbox newer_than:2d' }], ['get_thread', { threadId: '1a167421200bb1b7' }], ['get_message', { messageId: '1a1eb11a5b3e206e' }],
  ['list_drafts', {}], ['get_draft', { draftId: 'r123' }], ['list_labels', {}], ['download_gmail_attachment', { messageId: '1a1eb11a5b3e206e', attachmentId: 'x' }],
] as const) {
  const h = await hook(G + tool, input);
  assert.equal(h.allowed, true, `${tool} reads and runs without a card`);
}
step('gate: Gmail searches, thread and message reads, draft and label lists, attachment downloads run without a card');

const actionRow = (id: string) => db.prepare('SELECT class, target, ceiling, payload FROM actions WHERE id = ?').get(id) as { class: string; target: string | null; ceiling: string; payload: string };
for (const [tool, input, cls, ceiling, target] of [
  ['send_message', { to: ['alice@example.com'], subject: 'Release plan', body: 'Here is the plan.' }, 'mail.send', 'L1', 'alice@example.com'],
  ['reply', { messageId: '1a1ed00a209ada68', body: 'Thanks, will do.' }, 'mail.send', 'L1', '1a1ed00a209ada68'],
  ['forward', { messageId: '1a1ed00a209ada68', to: ['bob@example.com'], forwardText: 'FYI' }, 'mail.send', 'L1', 'bob@example.com'],
  ['send_message', { draftId: 'r-77' }, 'mail.send', 'L1', 'r-77'],
  ['create_draft', { to: ['alice@example.com'], subject: 'Draft', body: 'x' }, 'mail.draft', 'L2', 'alice@example.com'],
  ['delete_draft', { draftId: 'r-78' }, 'mail.draft', 'L2', 'r-78'],
  ['trash_thread', { threadId: '1a167421200bb1b7' }, 'mail.modify', 'L2', '1a167421200bb1b7'],
  ['label_message', { messageId: '1a1ed00a209ada68', labelIds: ['STARRED'] }, 'mail.modify', 'L2', '1a1ed00a209ada68'],
  ['mark_thread_spam', { threadId: '1a167421200bb1b7' }, 'mail.modify', 'L2', '1a167421200bb1b7'],
  ['some_new_tool', { threadId: '1a167421200bb1b7' }, 'mail.modify', 'L2', '1a167421200bb1b7'],
] as const) {
  const h = await hook(G + tool, input);
  assert.equal(h.allowed, false, `${tool} is held`);
  assert.ok(h.id, `${tool}: held with an action id`);
  const a = actionRow(h.id!);
  assert.deepEqual([a.class, a.ceiling, a.target], [cls, ceiling, target], `${tool}: class, ceiling, target`);
}
assert.match(actionRow((await hook(G + 'send_message', { to: ['carol@example.com'], subject: 'Hi Carol', body: 'The body.' })).id!).payload, /Subject: Hi Carol\nTo: carol@example.com\nThe body\./, 'the card shows subject, recipients and body');
// A Gmail server added by hand counts the same.
const byHand = await hook('mcp__gmail__send_email', { to: 'dave@example.com', body: 'x' });
assert.equal(actionRow(byHand.id!).class, 'mail.send', 'a hand-added Gmail server is held too');
step('gate: send, reply, forward (mail.send L1), drafts (mail.draft L2), labels, trash, spam and unknown Gmail tools (mail.modify L2) are held');
await app.close();

// 2. The reader's rules.
const t = (iso: string) => Date.parse(iso);
// The reader forgets threads quiet for a week, counted from now: the test's "now" is fixed next to its mail, so it
// does not start failing a week after these dates (it did, on 11-25).
const NOW = t('2026-11-18T12:00:00Z');
const msg = (o: Partial<import('../src/index.ts').RawMail> & { id: string }): import('../src/index.ts').RawMail => ({
  threadId: 'aaaa0000aaaa0001', from: 'alice@example.com', fromName: 'Alice', to: [ME], cc: [], subject: 'Question', date: '2026-11-18T10:00:00Z', labels: ['INBOX', 'CATEGORY_PERSONAL'], text: 'Can you check?', url: null, ...o,
});
const raw: import('../src/index.ts').Raw = {
  messages: [
    msg({ id: 'b0000000000000a1' }),
    msg({ id: 'b0000000000000a2', threadId: 'aaaa0000aaaa0002', from: 'Bob <BOB@example.com>', fromName: 'Bob (via Google Docs)', to: ['team@example.com'], cc: [ME.toUpperCase()], subject: 'Plan' }),
    msg({ id: 'b0000000000000a3', threadId: 'aaaa0000aaaa0003', from: 'carol@example.com', fromName: 'Carol', to: ['team@example.com'], subject: 'Re: my thread' }),
    msg({ id: 'b0000000000000a4', from: 'jira@acme.atlassian.net', fromName: 'Someone (Jira)' }),
    msg({ id: 'b0000000000000a5', from: 'notifications@github.com' }),
    msg({ id: 'b0000000000000a6', from: 'no-reply@vendor.example' }),
    msg({ id: 'b0000000000000a7', labels: ['INBOX', 'CATEGORY_PROMOTIONS'] }),
    msg({ id: 'b0000000000000a8', from: 'hr-system@example.com', labels: ['INBOX', 'CATEGORY_UPDATES'] }),
    msg({ id: 'b0000000000000a9', date: '2026-11-17T08:00:00Z' }),
    msg({ id: 'not-an-id' }),
    msg({ id: 'b0000000000000b1', from: 'team-list@example.com', to: ['all@example.com'] }),
    msg({ id: 'b0000000000000b2', threadId: 'aaaa0000aaaa0003', from: ME, to: ['team@example.com'], date: '2026-11-18T09:00:00Z' }),
    msg({ id: 'b0000000000000b3', threadId: 'aaaa0000aaaa0003', from: 'dave@example.com', fromName: 'Dave', to: ['team@example.com'], labels: ['INBOX', 'CATEGORY_UPDATES'], date: '2026-11-18T11:00:00Z' }),
  ],
  sent: [{ threadId: 'aaaa0000aaaa0004', id: 'c0000000000000c1', internalDate: String(t('2026-11-18T08:00:00Z')) }],
};
const got = gmail.toMessages(raw, { tr: texts([JSON.parse(readFileSync(new URL('../languages/en.json', import.meta.url), 'utf8')) as LanguageFile]), ignore: config.signals.gmailIgnoreFrom, me: ME, now: NOW, threads: {}, since: t('2026-11-18T00:00:00Z') });
const byId = Object.fromEntries(got.messages.map((s) => [s.id, s]));
assert.deepEqual(Object.keys(byId).sort(), ['gmail:b0000000000000a1', 'gmail:b0000000000000a2', 'gmail:b0000000000000a3', 'gmail:b0000000000000b3'], 'only mail from people that is addressed to him or in his thread');
assert.equal(byId['gmail:b0000000000000a1']!.kind, 'mail');
assert.equal(byId['gmail:b0000000000000a1']!.title, 'Alice emailed you: Question');
assert.equal(byId['gmail:b0000000000000a1']!.sourceKey, 'gmail:aaaa0000aaaa0001', 'a thread is one conversation');
assert.match(byId['gmail:b0000000000000a1']!.url!, /^https:\/\/mail\.google\.com\/.*aaaa0000aaaa0001/);
assert.equal(byId['gmail:b0000000000000a2']!.kind, 'cc', 'Cc (any case) is cc');
assert.equal(byId['gmail:b0000000000000a2']!.author, 'Bob', 'the "(via …)" part of a name is dropped');
assert.equal(byId['gmail:b0000000000000a3']!.kind, 'reply', 'a new message in a thread he wrote in is a reply');
assert.equal(byId['gmail:b0000000000000b3']!.kind, 'reply', 'Updates mail counts in his own thread');
assert.deepEqual(Object.keys(got.threads).sort(), ['aaaa0000aaaa0003', 'aaaa0000aaaa0004'], 'his threads: the one he wrote in and his sent mail');
assert.ok(got.handled.some((h) => h.kind === 'gmail' && h.thread === 'aaaa0000aaaa0003'), 'his own message answers his thread');
assert.equal(bucketOf({ kind: 'mail', state: 'note' }), 'you');
assert.equal(bucketOf({ kind: 'cc', state: 'note' }), 'check');
step('reader: To is mail, Cc is cc, his threads give replies; notifications, Jira/GitHub, no-reply, promotions, Updates, old mail and made-up ids are left out');

// 3. Through the watchers: baseline, then new mail, then his reply.
const look = (messages: import('../src/index.ts').RawMail[], sent: import('../src/index.ts').RawSent[] = []) => ({ messages, sent });
// The plugin's own code in this process, read through the same core as its process is; `given`: what the read answers, instead of a Claude run.
let given: object | undefined;
const real0 = pluginCtx('gmail');
const ctx = { ...real0, apps: { ...real0.apps, ask: async (id: string, prompt: string, signal?: AbortSignal) => given ?? await real0.apps.ask(id, prompt, signal) } } as import('@lazywhale/plugin-sdk').PluginContext;
setAppConnectors({ plugin: (id) => (id === 'gmail' ? { id: 'lazywhale.gmail', on: true } : null), call: (_p, _id, a, signal) => gmail.look(ctx, (a as { state: never }).state, signal) });
const poll = (g?: object) => { given = g; return lookAt('gmail'); };
const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
assert.equal(sig.ingest('gmail', await poll(look([msg({ id: 'd0000000000000d1', date: iso(120) })]))), 0, 'the first look is the baseline');
assert.equal((db.prepare('SELECT state FROM signals WHERE id = ?').get('gmail:d0000000000000d1') as { state: string }).state, 'seen');
const second = look([msg({ id: 'd0000000000000d1', date: iso(120) }), msg({ id: 'd0000000000000d2', threadId: 'aaaa0000aaaa0009', date: iso(1), subject: 'Urgent: prod is down', text: 'Can you look now?' })]);
assert.equal(sig.ingest('gmail', await poll(second)), 1, 'a new message counts once');
assert.equal(sig.ingest('gmail', await poll(second)), 0, 'and not again');
const row = sig.listSignals().find((s) => s.id === 'gmail:d0000000000000d2')!;
assert.deepEqual([row.source, row.kind, row.bucket, row.conversation], ['gmail', 'mail', 'you', 'gmail:aaaa0000aaaa0009']);
assert.equal(row.priority, 81, 'mail to you 66, plus 15 for urgent words');
sig.ingest('gmail', await poll(look([], [{ threadId: 'aaaa0000aaaa0009', id: 'e0000000000000e1', date: iso(0) }])));
assert.equal((db.prepare('SELECT state FROM signals WHERE id = ?').get('gmail:d0000000000000d2') as { state: string }).state, 'handled', 'his reply in the thread marks it handled');
step('watchers: baseline first, new mail stored once ranked as Needs you, one conversation per thread, his reply marks it handled');

// A full list: the next look starts at its newest message, not at the start of this look.
const full = Array.from({ length: gmail.MAX_MESSAGES }, (_, i) => msg({ id: `f00000000000${String(i).padStart(4, '0')}`, threadId: 'aaaa0000aaaa0010', date: iso(100 - i) }));
const newestListed = Date.parse(iso(100 - (gmail.MAX_MESSAGES - 1)));
sig.ingest('gmail', await poll(look(full)));
const held = Date.parse(kv.get<{ cursor: string }>('connector.gmail')!.cursor);
assert.ok(Math.abs(held - (newestListed + 15 * 60_000)) < 5000, 'a full list holds the cursor at its newest message (plus the overlap the next look takes off)');
assert.equal(gmail.nextCursor({ messages: full.slice(1) }, '2026-11-18T12:00:00.000Z'), '2026-11-18T12:00:00.000Z', 'a list that is not full moves the cursor to the look start');
step('watchers: a full list of new mail holds the cursor at its newest message, so mail left out is read next time');

// The place the reader inside the server left (until 2026-12) is taken over: nothing is a baseline again.
const place = kv.get('connector.gmail');
kv.set('connector.gmail', null); kv.set('signals.gmail.cursor', iso(5)); kv.set('signals.gmail.threads', { aaaa0000aaaa0011: Date.now() });
const over = await poll(look([msg({ id: 'd0000000000000d9', threadId: 'aaaa0000aaaa0011', to: ['team@example.com'], date: iso(1) })]));
assert.deepEqual([over.baseline, over.signals[0]!.kind], [false, 'reply']);
kv.set('connector.gmail', place);
step('watchers: the cursor and the threads from before the plugin go on');

// 4. The connector check.
assert.deepEqual(conn.parseGet(0, 'claude.ai Gmail:\n  Scope: claude.ai config\n  Status: ✔ Connected'), { state: 'ok', detail: '✔ Connected' });
assert.equal(conn.parseGet(1, 'No MCP server named "claude.ai Gmail". Configured servers: x').state, 'missing');
assert.equal(conn.parseGet(0, 'x:\n  Status: ! Needs authentication').state, 'auth');
assert.equal(conn.parseGet(0, 'x:\n  Status: ✘ Failed to connect — HTTP 410').state, 'failed');
assert.equal(conn.parseGet(127, '').state, 'unknown');
writeFileSync(log, '');
const t0 = Date.now();
const all = await conn.checkConnectors();
assert.ok(Date.now() - t0 < 10_000);
assert.equal(all.slack!.state, 'ok');
assert.equal(all.gmail!.state, 'missing');
assert.equal(all.gmail!.fixUrl, conn.CONNECTOR_SETTINGS_URL);
assert.match(all.gmail!.text, /claude\.ai Settings → Connectors/);
assert.deepEqual([all.atlassian!.state, all.atlassian!.server], ['ok', 'atlassian'], 'a connected server under the second name counts');
// (Other model runs, such as the brief of a held card above, may land in the log, also in the middle of a line; a Gmail look starts with its own prompt.)
const looked = () => readFileSync(log, 'utf8').split('\n').some((l) => l.startsWith('-p The Gmail connector'));
assert.ok((readFileSync(log, 'utf8').match(/mcp get /g) ?? []).length >= 4, 'one claude mcp get per server name');
assert.ok(!looked(), 'the check makes no model run');

writeFileSync(log, '');
await assert.rejects(poll(), /No Gmail connector/, 'a look through a missing connector fails at once, saying what to do');
assert.ok(!looked(), 'and starts no model run');
// The connector is added later: the next look past RECHECK_MS checks again and goes on to the (stand-in) model run.
writeFileSync(join(dir, 'gmail-on'), '');
kv.set('signals.connectors', { ...conn.connectorHealth(), gmail: { ...conn.connectorHealth().gmail!, checkedAt: new Date(Date.now() - conn.RECHECK_MS - 1000).toISOString() } });
const back = await poll();
assert.deepEqual(back.signals, [], 'with the connector back, the look runs (the stand-in finds nothing)');
assert.equal(conn.connectorHealth().gmail!.state, 'ok');
assert.ok(looked(), 'the model run was started');
step('connectors: claude mcp get read as connected / missing / needs login, the second Atlassian name counts, no model run; a missing one stops a look until it is back');

writeFileSync(log, '');
await Promise.all([conn.checkConnectors(['gmail']), conn.checkConnectors(['gmail']), conn.checkConnectors(['gmail', 'slack'])]);
assert.equal((readFileSync(log, 'utf8').match(/mcp get claude\.ai Gmail$/gm) ?? []).length, 1, 'checks at the same time share one claude mcp get');
step('connectors: checks of one connector at the same time share one run');

// Health carries the connector; a source read by token has none.
kv.set('signals.watch', ['slack', 'gmail', 'jira', 'github'].map((source) => ({ source, label: source, state: 'ok', running: false, lastLookAt: null, lastOkAt: null, nextAt: null, everyMs: 60_000, failures: 0, error: null, fresh: 0 })));
const res = await sig.checkConnectorsNow();
assert.deepEqual(Object.keys(res).sort(), ['confluence', 'gmail', 'jira', 'slack']);
const health = Object.fromEntries(sig.watchHealth().map((h) => [h.source, h.connector]));
assert.equal(health.slack?.id, 'slack');
assert.equal(health.gmail?.state, 'ok');
assert.equal(health.jira?.id, 'atlassian');
assert.equal(health.github, null, 'GitHub reads through gh, not a connector');
(config.signals as { slackVia: string }).slackVia = 'api';
await sig.checkConnectorsNow();
assert.equal(sig.watchHealth().find((h) => h.source === 'slack')!.connector, null, 'Slack read with a token needs no connector');
step('health: each watcher carries its connector; none for GitHub or for Slack read with a token');

// 5. The plugin itself, in its own process, with the stand-in claude.
const x = await import('../../../app/server/src/core/extensions.ts');
const { resolve } = await import('node:path');
setAppConnectors({ plugin: (id) => (id === 'gmail' ? { id: 'lazywhale.gmail', on: true } : null), call: (p, id, a, signal) => x.callPlugin(p, 'connector', id, a, undefined, signal) });
x.loadExtensions({ log: () => undefined, roots: [{ dir: resolve(import.meta.dirname, '../..'), builtIn: true }] });
x.startExtensions();
writeFileSync(log, '');
let waited = 0, started = 0;
const real = await lookAt('gmail', { signal: AbortSignal.timeout(60_000), attempt: 1, waiting: () => { waited++; }, started: () => { started++; } });
assert.deepEqual([real.baseline, real.signals], [false, []]);
assert.ok(looked(), 'its read is a run of the claude LazyWhale starts');
const flags = readFileSync(log, 'utf8');
assert.match(flags, /--setting-sources project --tools ToolSearch/, 'locked down');
assert.ok(!/send_message|create_draft|trash/.test(flags.slice(flags.indexOf('--allowedTools'))), 'with read tools only');
assert.deepEqual([waited, started], [1, 1], 'time in line for the model is reported to the hub');
await x.stopExtensions();
step('plugin: a look in its own process reads through the locked-down run, and says when it waits in line');

console.log('gmail: all ok');
process.exit(0);
