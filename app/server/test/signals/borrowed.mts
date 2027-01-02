/*
 * The apps the agents' accounts are connected to (core/borrowed.ts), with Claude Code's answer and another agent played.
 * 1. `claude mcp list` is read: names and states only, no address, no command, not LazyWhale's own server.
 * 2. Each account has its own list; one that is signed out has none; an agent without a list says so.
 * 3. Asked again only when it is old, the account changed, or the user asks; a failed look keeps what was known.
 *
 *   npm test -- borrowed
 */
import assert from 'node:assert/strict';

const { kv, db } = await import('../../src/db.ts');
const { outsideAccounts } = await import('../../src/core/accounts.ts');
const { setExecutors } = await import('../../src/core/executors.ts');
const { parseList, readBorrowed, borrowed } = await import('../../src/core/borrowed.ts');

const LIST = `Checking MCP server health…

claude.ai Gmail: https://gmail.example/mcp - ✔ Connected
claude.ai Slack: https://slack.example/mcp - ! Needs authentication
claude.ai Asana: https://asana.example/mcp - ✘ Failed to connect — HTTP 410: {"type":"error"}
claude.ai Atlassian: https://a.example/mcp - ⊘ Disabled for this project (re-enable via /mcp)
mine: npx -y thing --key SECRET-9 - really - ✔ Connected
lazywhale: node mcp.js - ✔ Connected
`;
assert.deepEqual(parseList(LIST), [
  { id: 'claude.ai Gmail', name: 'Gmail', state: 'ok' }, { id: 'claude.ai Slack', name: 'Slack', state: 'signIn' },
  { id: 'claude.ai Asana', name: 'Asana', state: 'failed' }, { id: 'claude.ai Atlassian', name: 'Atlassian', state: 'off' },
  { id: 'mine', name: 'mine', state: 'ok', own: true },
]);
assert.deepEqual(parseList('No MCP servers configured. Use `claude mcp add` to add a server.\n'), []);
console.log('ok  1. what Claude Code lists');

const acc = (id: string, email: string, signedIn = true) => ({ id, email, org: null, plan: 'max', signedIn, expiresAt: null });
const accounts = (two = true, ...more: object[]) => kv.set('claude.accounts', { mac: acc('mac', 'sam@example.com'), added: [acc('0a1b2c3d', 'kim@example.com', two), ...more] });
accounts();
let says: Record<string, string | null> = { mac: LIST, '0a1b2c3d': 'claude.ai Notion: https://n.example - ✔ Connected\n' };
const asked: string[] = [];
outsideAccounts.apps = async (id) => { asked.push(id); return says[id] ?? null; };
let codex: () => unknown = () => [{ id: 'c1', name: 'Outlook', state: 'ok' }];
setExecutors({
  list: () => [{ id: 'codex', title: 'Codex', plugin: 'p' }, { id: 'opencode', title: 'OpenCode', plugin: 'q' }],
  call: (async (e: { id: string }, method: string) => (method === 'check' ? { ok: true, who: 'ann@example.com' } : (asked.push(e.id), e.id === 'codex' ? codex() : null))) as never,
});
const names = () => borrowed().agents.map((g) => [g.id, g.lists, g.accounts.map((a) => [a.who, a.apps.filter((x) => x.state === 'ok').map((x) => x.name), a.problem !== null])]);
assert.equal(borrowed().agents[0]!.accounts[0]!.at, null);
const first = readBorrowed();
assert.equal(borrowed().looking, true);
await first;
assert.equal(borrowed().looking, false);
assert.deepEqual(names(), [
  ['claude', true, [['sam@example.com', ['Gmail', 'mine'], false], ['kim@example.com', ['Notion'], false]]],
  ['codex', true, [['ann@example.com', ['Outlook'], false]]], ['opencode', false, []],
]);
assert.ok(!JSON.stringify(db.prepare('SELECT * FROM kv').all()).includes('SECRET-9'), 'no command line is kept');
console.log('ok  2. each account has its own');

asked.length = 0;
await readBorrowed(); assert.deepEqual(asked, []);
says = { mac: null, '0a1b2c3d': '' }; codex = () => { throw new Error('no answer'); };
accounts(false);
await readBorrowed(); assert.deepEqual(asked, [], 'a signed-out account is not asked');
assert.deepEqual(names()[0], ['claude', true, [['sam@example.com', ['Gmail', 'mine'], false], ['kim@example.com', [], true]]]);
await readBorrowed(true);
assert.deepEqual(asked.sort(), ['codex', 'mac', 'opencode']);
assert.deepEqual(names()[0], ['claude', true, [['sam@example.com', ['Gmail', 'mine'], true], ['kim@example.com', [], true]]]);
assert.deepEqual(names()[1], ['codex', true, [['ann@example.com', ['Outlook'], true]]]);
asked.length = 0; says['0a1b2c3d'] = 'claude.ai Box: https://b.example - ✔ Connected\n';
accounts(true); await readBorrowed();
assert.deepEqual(asked, ['0a1b2c3d'], 'signed in again: asked at once');
kv.set('claude.accounts', { mac: acc('mac', 'sam@example.com'), added: [] }); await readBorrowed();
assert.equal(Object.keys(kv.get<object>('borrowed.apps')!).length, 2, 'a removed account is forgotten');
console.log('ok  3. asked again when it has to be');
process.exit(0);
