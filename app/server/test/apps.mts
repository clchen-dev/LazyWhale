/*
 * The Connections page's rows and tests (app/server/src/plugins/watchers/connections.ts), with a stand-in for GitHub and the
 * connector check; no network.
 * 1. A row's state: working, never looked, retrying, down, signed out, paused, its plugin off.
 * 2. Slack is one row for its two looks, as fresh as the older one; a problem of either shows.
 * 3. A test asks the app, keeps the account for the row, and says why when it fails; one through Claude asks the connector check.
 * 4. The configuration file only says how each app starts; the switch wins.
 *
 *   bash scripts/test.sh apps
 */
import assert from 'node:assert/strict';
import type { ConnectorHealth, WatchHealth } from '@ws/shared';

const { rowOf, listConnections, testConnection, isApp } = await import('../src/plugins/watchers/connections.ts');
let gh = { name: 'octo-test', stderr: '' };
const asked: string[][] = [];
const by: Parameters<typeof testConnection>[1] = {
  whoami: async () => { if (gh.stderr) throw new Error(gh.stderr); return gh.name; },
  check: async (ids?: string[]) => { asked.push([...ids!]); return { gmail: conn('missing') }; },
} as never;
const step = (s: string) => console.log(`ok  ${s}`);

const h = (source: WatchHealth['source'], o: Partial<WatchHealth> = {}): WatchHealth => ({ source, label: source, state: 'ok', running: false, lastLookAt: null, lastOkAt: '2026-12-31T08:00:00.000Z', nextAt: null, everyMs: 60_000, failures: 0, error: null, fresh: 0, ...o });
const conn = (state: ConnectorHealth['state']): ConnectorHealth => ({ id: 'slack', label: 'Slack', state, server: null, text: `connector ${state}`, fixUrl: 'https://claude.ai/settings/connectors', fixCommand: 'claude mcp login x', checkedAt: '' });
const app = { id: 'slack' as const, name: 'Slack', reads: () => ['a'] };
const on = { on: true, account: null };
const row = (health: WatchHealth[], o = on) => rowOf(app, 'claude', health, o);

assert.equal(row([h('slack')]).state, 'ok');
assert.equal(row([h('slack')]).text, null);
assert.equal(row([h('slack', { state: 'starting', lastOkAt: null })]).state, 'starting');
const again = row([h('slack', { state: 'retrying', error: 'timeout' })]);
assert.deepEqual([again.state, again.detail], ['retrying', 'timeout']);
const down = row([h('slack', { state: 'down', error: 'no route' })]);
assert.deepEqual([down.state, down.detail], ['bad', 'no route']);
const out = row([h('slack', { state: 'down', error: 'x', connector: conn('auth') })]);
assert.deepEqual([out.state, out.detail, out.fixCommand], ['bad', 'connector auth', 'claude mcp login x']);
const noGh = rowOf({ ...app, id: 'github' }, 'gh', [h('github', { state: 'retrying', error: 'gh search prs: To get started with GitHub CLI, please run:  gh auth login' })], on);
assert.deepEqual([noGh.state, noGh.fixCommand], ['bad', 'gh auth login'], 'signed out is said at the first failed look');
assert.equal(row([h('slack', { error: 'replies were not read' })]).state, 'ok', 'a note does not make it broken');
assert.equal(row([h('slack', { error: 'replies were not read' })]).text, 'replies were not read');
assert.equal(row([h('slack', { state: 'off' })], { ...on, on: false }).state, 'paused');
assert.equal(row([h('slack', { state: 'off' })], { ...on, on: false }).lastOkAt, '2026-12-31T08:00:00.000Z', 'a paused one still says when it last read');
const noPlugin = row([], { ...on, pluginOff: true } as typeof on);
assert.ok(noPlugin.state === 'off' && /[Pp]lugin|插件/.test(noPlugin.text!), 'its plugin is off: it says so');
assert.equal(row([h('slack', { connector: conn('ok') })]).fixUrl, null, 'nothing to fix while it works');
step('the state of a row, and what it says');

const two = row([h('slack', { lastOkAt: '2026-12-31T09:00:00.000Z' }), h('channels'), h('gmail', { state: 'down' })]);
assert.deepEqual([two.state, two.lastOkAt, two.looks.map((l) => l.source)], ['ok', '2026-12-31T08:00:00.000Z', ['slack', 'channels']]);
assert.equal(row([h('slack'), h('channels', { state: 'down', error: 'rate limited' })]).detail, 'rate limited');
step('Slack: one row for both looks');

assert.ok(isApp('jira') && !isApp('nope') && !isApp('constructor'));
assert.deepEqual(await testConnection('github', by).then((r) => [r.ok, r.account]), [true, 'octo-test']);
const list = await listConnections([h('github')]);
assert.deepEqual(list.map((c) => c.id), ['github', 'slack', 'gmail', 'mygmail', 'qqmail', 'jira', 'confluence']);
assert.equal(list[0]!.account, 'octo-test');
gh = { name: '', stderr: 'not logged in to any hosts' };
const bad = await testConnection('github', by);
assert.ok(!bad.ok && /gh auth login/.test(bad.text));
// The config file only says how each app starts: its switch wins, both ways.
const { getSettings, setSettings } = await import('../src/settings.ts');
const { setAppConnectors } = await import('../src/core/appConnectors.ts');
setAppConnectors({ plugin: (id) => ({ id: `lazywhale.${id}`, on: true }), call: async () => null });
const slackNow = async () => (await listConnections([])).find((c) => c.id === 'slack')!.state;
assert.equal(getSettings().channels.slack, false, 'the config file turned it off');
assert.equal(getSettings().channels.github, true);
assert.equal(await slackNow(), 'paused', 'and the page can turn it on');
setSettings({ channels: { slack: true } });
assert.notEqual(await slackNow(), 'paused');
step('the switch wins over the config file');
const viaClaude = await testConnection('gmail', by);
assert.deepEqual([viaClaude.ok, viaClaude.text, asked.at(-1)], [false, 'connector missing', ['gmail']]);
step('a test asks the app, keeps the account, and gives the reason');
process.exit(0);
