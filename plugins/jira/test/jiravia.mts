// needs: {"env":{"LAZYWHALE_PACE":"0.1"}}
/*
 * Jira with or without an API token (app/server/src/signals/jira.ts, jiraClaude.ts, plugins/jira), with a stand-in `claude` script in
 * place of Claude Code's Atlassian connector; nothing reaches Jira:
 * 1. Which way: 'auto' uses the token when there is one, else the connector; 'api' and 'claude' force it.
 * 2. Signals through the connector: one call, then nothing for jiraClaudeEveryMin (skip); assignments and comments
 *    become the same signals as from REST; your own comment marks the ticket handled; a comment that neither
 *    mentions you nor is on your ticket, or matches jiraIgnore, is left out.
 * 3. Ticket facts through the connector: one call for all keys, kept 10 minutes; asking for more (the description)
 *    reads again; priorities come from the same facts.
 * 4. A failed connector call is an error that names the connector.
 * 5. A look the watch hub stopped starts no connector run.
 * 6. An assignment counts once: its id is the ticket plus when it was assigned (newest assignee change, else created),
 *    so a later update in an overlapping window is not a second assignment.
 * 7. With 'auto', a token file that is there but cannot be read falls back to the connector and says why (once).
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx plugins/jira/test/jiravia.mts   (writes its own LAZYWHALE_CONFIG and stand-in claude)
 */
import { texts, type LanguageFile } from '@lazywhale/language';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-jiravia-'));
const log = join(tmp, 'calls.log');
const failFlag = join(tmp, 'fail');
// The stand-in answers like `claude -p --output-format stream-json`: one connector read (claudeJson needs a real read),
// then a result string holding the JSON the prompt asks for.
writeFileSync(join(tmp, 'claude'), `#!/bin/bash
prompt="$2"
echo "CALL $(echo "$prompt" | grep -oE 'Two Jira searches|Read these Jira tickets: [A-Z0-9, -]+|vocabulary' | head -1)" >> '${log}'
[ -e '${failFlag}' ] && { echo '{"type":"result","is_error":true,"result":"connector not connected"}'; exit 0; }
case "$prompt" in
  *"Two Jira searches"*) body='{"assigned":[{"key":"INC-9","summary":"Login fails","status":"Open","priority":"P1","reporter":"Ana","updated":"2026-11-18T10:00:00.000-0800"}],"comments":[{"key":"APP-1","summary":"Cache","mineTicket":false,"id":"101","author":"Bo","authorId":"bo-1","created":"2099-01-01T00:00:00.000Z","text":"@you please look","mentionsMe":true},{"key":"APP-2","summary":"Mine","mineTicket":true,"id":"102","author":"Cy","authorId":"cy-1","created":"2099-01-01T00:00:00.000Z","text":"INC-1 is released by deploy","mentionsMe":false},{"key":"APP-3","summary":"Other","mineTicket":false,"id":"103","author":"Di","authorId":"di-1","created":"2099-01-01T00:00:00.000Z","text":"fyi","mentionsMe":false},{"key":"APP-4","summary":"Me","mineTicket":true,"id":"104","author":"Me","authorId":"me-1","created":"2099-01-01T00:00:00.000Z","text":"done","mentionsMe":false}]}' ;;
  *"Read these Jira tickets"*) body='{"issues":[{"key":"INC-7","summary":"Tenant cache","status":"In Progress","statusCategory":"indeterminate","priority":"P1.5","assignee":"Me","type":"Bug","text":"The settings tab shows the wrong tenant."},{"key":"APP-8","summary":"Feature","status":"Done","statusCategory":"done","priority":"P2","assignee":null,"type":"Story","myLastCommentAt":"2099-01-01T00:00:00.000Z"}]}' ;;
  *) body='{}' ;;
esac
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql","input":{}}]}}'
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":false,"content":"ok"}]}}'
python3 -c 'import json,sys; print(json.dumps({"type": "result", "result": sys.argv[1], "is_error": False}))' "$body"
`, { mode: 0o755 });
const writeConfig = (via: string) => writeFileSync(join(tmp, 'config.json'), JSON.stringify({
  me: { email: 'me@example.com', jiraAccountId: 'me-1' },
  signals: { jiraSite: 'example.atlassian.net', notify: false, jiraVia: via, jiraTokenFile: join(tmp, 'jira-token'), jiraKeychain: 'lazywhale-test-no-such-item', jiraClaudeEveryMin: 10 },
}));
writeConfig('auto');
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
process.env.LAZYWHALE_CLAUDE = join(tmp, 'claude');

const { config } = await import('../../../app/server/src/config.ts');
const { kv } = await import('../../../app/server/src/db.ts');
const jira = await import('../../../app/server/src/signals/jira.ts');
const jc = await import('../../../app/server/src/signals/jiraClaude.ts');
const plugin = await import('../src/index.ts');
const { pluginCtx } = await import('../../../app/server/test/lib/pluginctx.ts');
const { lookAt, setAppConnectors } = await import('../../../app/server/src/core/appConnectors.ts');
const { getApp } = await import('../../../app/server/src/core/appReads.ts');
setAppConnectors({ plugin: () => ({ id: 'lazywhale.jira', on: true }), call: (_p, _id, a, signal) => plugin.look(pluginCtx('jira'), (a as { state: never }).state, signal) });
const poll = (ctx?: Parameters<typeof lookAt>[1]) => lookAt('jira', ctx);
const calls = () => { try { return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };

// 1.
assert.equal(config.signals.jiraVia, 'auto');
assert.equal(await jira.via(), 'claude', 'no token: the connector');
writeFileSync(join(tmp, 'jira-token'), 'abc\n', { mode: 0o600 });
assert.equal(await jira.via(), 'claude', 'decided for 10 minutes');
jira.forgetVia();
assert.equal(await jira.via(), 'api', 'a token: REST');
config.signals.jiraVia = 'claude';
assert.equal(await jira.via(), 'claude', 'forced');
config.signals.jiraVia = 'api';
assert.equal(await jira.via(), 'api');
config.signals.jiraVia = 'claude';

// 2.
const first = await poll();
assert.equal(first.baseline, true, 'the first poll is the baseline');
assert.equal(calls().length, 1);
assert.deepEqual(first.signals.map((s) => [s.id, s.kind]), [['jira:assigned:INC-9:2026-11-18T10:00', 'assigned'], ['jira:comment:APP-1:101', 'mention']],
  'an assignment and a mention; the deploy note is ignored, a comment on another ticket is left out, your own is handled');
assert.equal(first.signals[0]!.url, 'https://example.atlassian.net/browse/INC-9');
assert.equal(first.signals[0]!.text, 'P1 · Open');
assert.equal(first.signals[1]!.url, 'https://example.atlassian.net/browse/APP-1?focusedCommentId=101');
assert.deepEqual(first.handled?.map((h) => h.key), ['APP-4']);
assert.equal(kv.get('connector.jira') ?? null, null, 'nothing kept until the look is stored');
first.commit?.();
const again = await poll();
assert.equal(again.skip, true, 'not again within 10 minutes');
assert.equal(calls().length, 1);
kv.set('connector.jira', { ...kv.get<object>('connector.jira'), claudeAt: new Date(Date.now() - 11 * 60_000).toISOString() });
const later = await poll();
assert.equal(later.skip, undefined);
assert.equal(later.baseline, false);
later.commit?.();
assert.equal(calls().length, 2);

// 3.
const facts = await jira.ticketFacts(['INC-7', 'APP-8', 'not-a-key']);
assert.equal(calls().at(-1), 'CALL Read these Jira tickets: INC-7, APP-8', 'one call for both keys; a non-key is never sent');
assert.deepEqual([facts.get('INC-7')?.summary, facts.get('INC-7')?.priority, facts.get('APP-8')?.statusCategory, facts.has('not-a-key')], ['Tenant cache', 'P1.5', 'done', false]);
await jira.ticketFacts(['INC-7']);
assert.equal(calls().length, 3, 'kept 10 minutes');
const withText = await jira.ticketFacts(['INC-7'], { text: true });
assert.equal(calls().length, 4, 'asking for the description reads again');
assert.equal(withText.get('INC-7')?.text, 'The settings tab shows the wrong tenant.');
jc._forget();
const pri = await jira.priorities(['INC-7', 'APP-8']);
assert.deepEqual([...pri].map(([k, v]) => [k, v.name, v.rank]), [['INC-7', 'P1.5', 2.5], ['APP-8', 'P2', 3]]);
const mine = await jira.ticketFacts(['APP-8'], { myComments: true });
assert.equal(mine.get('APP-8')?.myLastCommentAt, '2099-01-01T00:00:00.000Z');

// 4.
jc._forget();
writeFileSync(failFlag, '');
await assert.rejects(() => jira.ticketFacts(['INC-7']), /Atlassian connector: reading INC-7 failed: connector not connected/);
rmSync(failFlag);

// 5.
kv.set('connector.jira', { ...kv.get<object>('connector.jira'), claudeAt: new Date(Date.now() - 11 * 60_000).toISOString() });
const before5 = calls().length;
await assert.rejects(() => poll({ signal: AbortSignal.abort(), attempt: 0 }), /Atlassian connector/);
assert.equal(calls().length, before5, 'a stopped look starts no connector run');

// 6.
const w = { tr: texts([JSON.parse(readFileSync(new URL('../languages/en.json', import.meta.url), 'utf8')) as LanguageFile]), site: 'x' };
const base6 = { key: 'INC-9', summary: 's', priority: null, status: null, reporter: null };
const a1 = plugin.assignedMessage(w, { ...base6, updated: '2026-11-18T10:00:00.000-0800', assignedAt: '2026-11-18T09:59:00.000-0800' });
const a2 = plugin.assignedMessage(w, { ...base6, updated: '2026-11-18T10:01:30.000-0800', assignedAt: '2026-11-18T09:59:00.000-0800' });
assert.equal(a1.id, a2.id, 'a comment after the assignment does not make a second one');
assert.equal(plugin.assignedMessage(w, { ...base6, updated: '2026-11-18T10:00:00.000-0800' }).id, 'jira:assigned:INC-9:2026-11-18T10:00', 'without the time it was assigned, the last update');
assert.equal(plugin.assignedAt({ fields: { created: '2026-11-01T08:00:00.000+0000' }, changelog: { histories: [
  { created: '2026-11-18T09:00:00.000-0800', items: [{ fieldId: 'assignee' }] },
  { created: '2026-11-18T09:30:00.000-0800', items: [{ fieldId: 'status' }] },
  { created: '2026-11-17T09:00:00.000-0800', items: [{ field: 'assignee' }] },
] } }), '2026-11-18T09:00:00.000-0800', 'the newest assignee change');
assert.equal(plugin.assignedAt({ fields: { created: '2026-11-01T08:00:00.000+0000' } }), '2026-11-01T08:00:00.000+0000', 'created assigned: its creation');

// The place kept before the reader became a plugin is taken over: not a baseline, and the 10 minutes still count.
const kept = kv.get('connector.jira');
kv.set('connector.jira', null); kv.set('signals.jira.cursor', new Date().toISOString()); kv.set('signals.jira.claudeAt', new Date().toISOString());
assert.equal((await poll()).skip, true);
kv.set('connector.jira', kept);
// Only the reads on the list, whatever the path is made to look like.
config.signals.jiraVia = 'api';
const no = new AbortController().signal;
for (const [id, path, body] of [['jira', '/rest/api/3/issue/INC-1', undefined], ['jira', '/rest/api/3/issue/INC-1/comment', { body: 'hi' }], ['jira', '/rest/api/3/search/jql/../../issue', {}], ['jira', '//evil.example/rest/api/3/myself', undefined],
  ['jira', '/\\evil.example/rest/api/3/myself', undefined], ['jira', 'https://evil.example/rest/api/3/myself', undefined], ['jira', '/wiki/rest/api/content/search', undefined], ['confluence', '/rest/api/3/myself', undefined], ['confluence', '/wiki/rest/api/content/search', {}]] as const) {
  await assert.rejects(getApp(id, path, body, no), /not a read that a plugin may make/, `${id} ${path}`);
}
await assert.rejects(getApp('gmail', '/x', undefined, no), /only read through Claude/);

// REST: the same messages, with the user's own comment as handled.
const real = globalThis.fetch, sent: string[] = [];
globalThis.fetch = (async (url: string, o: { method: string; body?: string }) => {
  sent.push(`${o.method} ${new URL(url).pathname}`);
  const jql = o.body ? (JSON.parse(o.body) as { jql: string }).jql : '';
  const at = new Date().toISOString(), text = (t: string, id?: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [...(id ? [{ type: 'mention', attrs: { id, text: '@Me' } }] : []), { type: 'text', text: t }] }] });
  const comments = [{ id: '1', created: at, author: { accountId: 'bo', displayName: 'Bo' }, body: text(' look', 'me-1') }, { id: '2', created: at, author: { accountId: 'me-1' }, body: text('done') }, { id: '3', created: at, author: { accountId: 'bo' }, body: text('not for you') }];
  return Response.json(url.includes('/comment?') ? { comments } : { issues: jql.startsWith('assignee = ') ? [{ key: 'INC-3', fields: { summary: 'New', updated: at, created: at, priority: { name: 'P1' }, status: { name: 'Open' } } }] : [{ key: 'APP-2', fields: { summary: 'Cache', assignee: null, comment: { comments: [], total: 3 } } }] });
}) as never;
const rest = await poll();
globalThis.fetch = real;
assert.deepEqual(rest.signals.map((s) => [s.kind, s.sourceKey, s.text]), [['assigned', 'jira:INC-3', 'P1 · Open'], ['mention', 'jira:APP-2', '@Me look']]);
assert.deepEqual(rest.handled?.map((h) => h.key), ['APP-2']);
assert.deepEqual(sent, ['POST /rest/api/3/search/jql', 'POST /rest/api/3/search/jql', 'GET /rest/api/3/issue/APP-2/comment']);

// 7.
config.signals.jiraVia = 'auto';
// A key whose account is not in the configuration: Jira says whose it is, and a comment is not lost.
{
  const c = pluginCtx('jira');
  const calls: string[] = [];
  let who: object = { accountId: 'me-1' };
  const text = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
  const at = new Date().toISOString();
  const issue = { key: 'APP-9', fields: { summary: 'S', assignee: { accountId: 'me-1' }, comment: { total: 2, comments: [{ id: '1', author: { accountId: 'bo-1', displayName: 'Bo' }, created: at, body: text('please look') }, { id: '2', author: { accountId: 'me-1', displayName: 'Me' }, created: at, body: text('done') }] } } };
  const ctx = { ...c, config: { get: (k: string) => (k === 'me.jiraAccountId' ? '' : c.config.get(k)) }, apps: { via: async () => 'token', get: async (_id: string, path: string, body?: { jql?: string }) => {
    calls.push(path);
    if (path.endsWith('/myself')) return who;
    return { issues: body?.jql?.includes('text ~') ? [issue] : [] };
  } } } as never;
  const r = await plugin.look(ctx, null);
  assert.deepEqual(r.messages.map((m) => [m.kind, m.sourceKey, m.author]), [['comment', 'jira:APP-9', 'Bo']]);
  assert.equal(r.handled?.length, 1, 'your own is yours');
  who = {};
  await assert.rejects(() => plugin.look(ctx, null), /which account/);
}

rmSync(join(tmp, 'jira-token'));
mkdirSync(join(tmp, 'jira-token'));
const warned: string[] = [];
const warn = console.warn;
console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
jira.forgetVia();
assert.equal(await jira.via(), 'claude', 'an unreadable token file: the connector');
assert.match(jira.tokenProblem() ?? '', /jira-token: EISDIR/, 'with the reason');
jira.forgetVia();
await jira.via();
console.warn = warn;
assert.equal(warned.filter((w) => /EISDIR/.test(w)).length, 1, 'logged once, not on every decision');
rmSync(join(tmp, 'jira-token'), { recursive: true });
jira.forgetVia();
assert.equal(await jira.via(), 'claude');
assert.equal(jira.tokenProblem(), null, 'no token set up at all is not a problem');

rmSync(tmp, { recursive: true, force: true });
console.log('jiravia: all passed');
process.exit(0);
