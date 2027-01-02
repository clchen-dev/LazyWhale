/*
 * What the user pastes to add a tool (app/server/src/core/toolPaste.ts): only read, nothing started, nothing asked of the
 * network.
 * 1. A link, a command, "claude mcp add …" and the JSON other apps use all come out as drafts, with a name.
 * 2. A key never stays in the address or the arguments: it becomes a key of its own; a stand-in value is left empty.
 * 3. What only a shell can do, a plain http link and a login in a link are refused.
 *
 *   npx tsx app/server/test/sessions/toolpaste.mts
 */
import assert from 'node:assert/strict';
import { keysInCommand } from '@ws/shared';
import { readPaste, words } from '../../src/core/toolPaste.ts';
const step = (s: string) => console.log(`ok  ${s}`);
const one = (t: string) => { const l = readPaste(t); assert.equal(l.length, 1); return l[0]!; };

assert.deepEqual(one(' https://mcp.linear.app/mcp '), { name: 'linear', kind: 'http', url: 'https://mcp.linear.app/mcp', keys: [] });
assert.equal(one('http://localhost:3000/mcp').name, 'localhost');
assert.deepEqual(one('npx -y @modelcontextprotocol/server-filesystem "/tmp/a b"'), { name: 'filesystem', kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/a b'], keys: [] });
assert.deepEqual(one('$ GITHUB_ORG=acme uvx mcp-server-git').keys, [{ where: 'env', name: 'GITHUB_ORG', value: 'acme' }]);
step('a link and a command');

let d = one('claude mcp add --transport http notion https://mcp.notion.com/mcp --header "Authorization: Bearer abc123"');
assert.deepEqual([d.name, d.kind, d.url, d.keys], ['notion', 'http', 'https://mcp.notion.com/mcp', [{ where: 'header', name: 'Authorization', value: 'Bearer abc123' }]]);
d = one('claude mcp add -e AIRTABLE_ID=YOUR_ID airtable -- npx -y airtable-mcp-server');
assert.deepEqual([d.name, d.command, d.args, d.keys], ['airtable', 'npx', ['-y', 'airtable-mcp-server'], [{ where: 'env', name: 'AIRTABLE_ID' }]]);
step('"claude mcp add"');

const two = readPaste('```json\n{"mcpServers": {"a": {"command": "node", "args": ["a.js"], "env": {"X_ID": "<your id>"}}, "b": {"url": "https://b.example.com/mcp", "headers": {"X-Id": "7"}},}}\n```');
assert.deepEqual(two.map((x) => [x.name, x.kind]), [['a', 'stdio'], ['b', 'http']]);
assert.deepEqual(two[0]!.keys, [{ where: 'env', name: 'X_ID' }]);
assert.deepEqual(two[1]!.keys, [{ where: 'header', name: 'X-Id', value: '7' }]);
assert.equal(one('"c": {"command": "c-mcp"}').name, 'c');
assert.throws(() => readPaste('{"mcpServers": {'));
assert.throws(() => readPaste('{"hello": 1}'));
step('JSON, with several tools, half a configuration, or none');

d = one('https://mcp.example.com/mcp?api_key=k%2F123&team=7');
assert.equal(d.url, 'https://mcp.example.com/mcp?api_key=${API_KEY}&team=7');
assert.deepEqual(d.keys, [{ where: 'env', name: 'API_KEY', value: 'k/123' }]);
d = one('npx mcp-remote https://x.example/mcp --header "Authorization: Bearer abc123" -e API_TOKEN=t789');
assert.ok(!JSON.stringify(d.args).includes('abc123') && !JSON.stringify(d.args).includes('t789'), 'a key in a header or an -e argument is lifted out');
assert.deepEqual(d.keys.map((k) => k.value).sort(), ['abc123', 't789']);
d = one('npx thing --api-key k123 --token=t456 --name me');
assert.deepEqual(d.args, ['thing', '--api-key', '${API_KEY}', '--token=${TOKEN}', '--name', 'me']);
assert.deepEqual(d.keys.map((k) => k.value), ['k123', 't456']);
assert.deepEqual(one('npx thing --api-key YOUR_API_KEY').keys, [{ where: 'env', name: 'API_KEY' }]);
assert.deepEqual(one('npx thing --db ${DB_URL}').keys, [{ where: 'env', name: 'DB_URL' }]);
assert.deepEqual(keysInCommand(one('npx thing --api-key k123 --token=t456')), ['API_KEY', 'TOKEN'], 'the page says that other accounts can read these');
assert.deepEqual(keysInCommand(one('API_KEY=k123 npx thing')), []); assert.deepEqual(keysInCommand(one('https://mcp.example.com/mcp?api_key=k123')), []);
step('a key leaves the address and the arguments');

for (const bad of ['npx a | sh', 'npx a && rm b', 'npx $(whoami)', 'npx a > f', 'npx "a', 'npx a\nnpx b', '', 'http://example.com/mcp', 'https://me:pw@example.com/mcp', 'npx a ${input:key}']) assert.throws(() => readPaste(bad), undefined, bad);
assert.deepEqual(words("a 'b c' \"d\\\"e\" f\\ g ''"), ['a', 'b c', 'd"e', 'f g', '']);
step('what needs a shell, plain http and a login in the link are refused');
