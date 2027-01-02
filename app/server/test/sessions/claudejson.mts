// needs: {"claude":"fake"}
/*
 * A background reader's reply counts only when the run really read through a connector tool. A stand-in `claude`
 * prints Claude Code's stream-json for each case; no model, no network.
 * 1. A reply with no tool call at all (the connector was not connected) is refused, even when it is valid JSON with
 *    made-up tickets: that is what happened on 11-19 (INC-2001 / INC-2002, people who do not exist).
 * 2. ToolSearch alone does not count, nor a connector call that came back with an error.
 * 3. One successful connector call: the reply is used.
 * 4. A run given no tools (a summary) needs no read.
 * 5. readStream counts the calls and the reads, and finds the result.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=<temp>/fake-claude npx tsx app/server/test/sessions/claudejson.mts
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const FAKE = process.env.LAZYWHALE_CLAUDE;
if (!FAKE || FAKE.includes('.local/bin') || existsSync(FAKE) && !FAKE.includes('fake')) throw new Error('run with LAZYWHALE_CLAUDE set to a stand-in path (its name contains "fake")');

const { claudeJson, readStream } = await import('../../src/signals/claudeJson.ts');

const line = (o: unknown) => JSON.stringify(o);
const init = line({ type: 'system', subtype: 'init', tools: ['ToolSearch'], mcp_servers: [] });
const result = (text: string) => line({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.001 });
const use = (id: string, name: string) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
const back = (id: string, isError = false) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: isError ? 'not connected' : 'ok' }] } });
const invented = '{"assigned": [{"key": "INC-2001", "summary": "Fix null pointer in rule evaluation for empty payloads", "reporter": "Ana Cruz"}], "comments": []}';

/** Makes the stand-in print these lines, whatever it is asked. */
const fake = (lines: string[]) => {
  writeFileSync(FAKE, `#!/bin/bash\ncat <<'EOF'\n${lines.join('\n')}\nEOF\n`);
  chmodSync(FAKE, 0o755);
};
const JIRA = ['mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql', 'mcp__claude_ai_Atlassian__getJiraIssue'];
const ask = () => claudeJson<{ assigned: unknown[] }>('look', JIRA, { model: 'haiku' });

// 1. No tool call: refused, though the JSON is fine.
fake([init, result(invented)]);
let r = await ask();
assert.equal(r.ok, false);
assert.equal(r.data, null);
assert.match(r.error!, /never ran \(not connected\)/);

// 2. ToolSearch only, then a connector call that failed: still refused.
fake([init, use('t1', 'ToolSearch'), back('t1'), result(invented)]);
r = await ask();
assert.equal(r.ok, false);
assert.match(r.error!, /not connected/);
fake([init, use('t1', 'ToolSearch'), back('t1'), use('t2', JIRA[0]!), back('t2', true), result(invented)]);
r = await ask();
assert.equal(r.ok, false);
assert.match(r.error!, /1 call\(s\), none succeeded/);

// 3. One successful read: used, with the cost.
fake([init, use('t1', 'ToolSearch'), back('t1'), use('t2', JIRA[0]!), back('t2'), result('```json\n{"assigned": []}\n```')]);
r = await ask();
assert.equal(r.ok, true, r.error ?? '');
assert.deepEqual(r.data, { assigned: [] });
assert.equal(r.costUsd, 0.001);

// 4. No tools given (a summary): no read needed.
fake([init, result('{"summary": "s"}')]);
const s = await claudeJson<{ summary: string }>('sum', [], { model: 'haiku' });
assert.equal(s.ok, true, s.error ?? '');
assert.equal(s.data!.summary, 's');

// An error result is still an error, with its text.
fake([init, line({ type: 'result', is_error: true, result: 'usage limit' })]);
r = await ask();
assert.equal(r.ok, false);
assert.match(r.error!, /usage limit/);

// 5. readStream on its own.
const st = readStream([init, 'not json', use('a', 'ToolSearch'), back('a'), use('b', JIRA[1]!), back('b'), use('c', JIRA[0]!), back('c', true), result('{}')].join('\n'));
assert.equal(st.calls, 2);
assert.equal(st.reads, 1);
assert.equal(st.result?.result, '{}');
assert.equal(readStream('').result, null);

console.log('claudejson: ok');
process.exit(0);
