// needs: {"config":{"signals":{"notify":false,"slack":false}}}
/*
 * The Connectors page's rows and tests (app/server/src/plugins/watchers/connections.ts), with a stand-in for GitHub and the
 * connector check; no network.
 * 1. A row's state: working, never looked, retrying, down, signed out, not watched, its plugin off.
 * 2. One sign-in is one row for all it brings (Slack's two looks, Jira and Confluence), as fresh as the older one; a problem of either shows.
 * 3. A test asks the app, keeps the account for the row, and says why when it fails; one through Claude asks the connector check.
 * 4. The configuration file only says what is watched at the start; the switch wins, and neither changes whether an app is connected.
 *
 *   npm test -- apps
 */
import assert from 'node:assert/strict';
import type { ConnectorHealth, WatchHealth } from '@ws/shared';

const { rowOf, listConnections, testConnection } = await import('../../src/plugins/watchers/connections.ts');
const { appOf } = await import('../../src/core/connectorList.ts');
let gh = { name: 'octo-test', stderr: '' };
const asked: string[][] = [];
const by: Parameters<typeof testConnection>[1] = {
  whoami: async () => { if (gh.stderr) throw new Error(gh.stderr); return gh.name; },
  check: async (ids?: string[]) => { asked.push([...ids!]); return { gmail: conn('missing') }; },
} as never;
const step = (s: string) => console.log(`ok  ${s}`);

const h = (source: WatchHealth['source'], o: Partial<WatchHealth> = {}): WatchHealth => ({ source, label: source, state: 'ok', running: false, lastLookAt: null, lastOkAt: '2026-12-31T08:00:00.000Z', nextAt: null, everyMs: 60_000, failures: 0, error: null, fresh: 0, ...o });
const conn = (state: ConnectorHealth['state']): ConnectorHealth => ({ id: 'slack', label: 'Slack', state, server: null, text: `connector ${state}`, fixUrl: 'https://claude.ai/settings/connectors', fixCommand: 'claude mcp login x', checkedAt: '' });
const app = { id: 'slack', name: 'Slack', category: 'chat' as const };
const part = (id: 'slack' | 'channels' | 'github' | 'jira' | 'confluence', o = {}) => ({ id, title: id, reads: ['a'], on: true, watched: true, ...o });
const on: Parameters<typeof rowOf>[3] = { parts: [part('slack'), part('channels')], account: null };
const row = (health: WatchHealth[], o: Partial<typeof on> = {}) => rowOf(app, 'claude', health, { ...on, ...o });

assert.equal(row([h('slack')]).state, 'ok');
assert.equal(row([h('slack')]).text, null);
assert.equal(row([h('slack', { state: 'starting', lastOkAt: null })]).state, 'starting');
const again = row([h('slack', { state: 'retrying', error: 'timeout' })]);
assert.deepEqual([again.state, again.detail], ['retrying', 'timeout']);
const down = row([h('slack', { state: 'down', error: 'no route' })]);
assert.deepEqual([down.state, down.detail], ['bad', 'no route']);
const out = row([h('slack', { state: 'down', error: 'x' })], { conn: conn('auth') });
assert.deepEqual([out.signedOut, down.signedOut, again.signedOut], [true, false, false], 'only a missing sign-in is said as one');
assert.deepEqual([out.state, out.detail, out.fixCommand], ['bad', 'connector auth', 'claude mcp login x']);
const noGh = rowOf({ ...app, id: 'github' }, 'cli', [h('github', { state: 'retrying', error: 'gh search prs: To get started with GitHub CLI, please run:  gh auth login' })], { ...on, parts: [part('github')] });
assert.deepEqual([noGh.state, noGh.fixCommand], ['bad', 'gh auth login'], 'signed out is said at the first failed look');
const noProgram = rowOf({ ...app, id: 'github' }, 'cli', [h('github', { state: 'down', problem: 'sign-in', error: 'gh search prs: spawn gh ENOENT' })], { ...on, parts: [part('github')] });
assert.deepEqual([noProgram.state, noProgram.signedOut, noProgram.fixUrl, noProgram.fixCommand], ['setup', false, 'https://cli.github.com', 'gh auth login'], 'no gh on this Mac: how to get it, not "signed out"');
const asks = (value: string | null, o = {}) => row([h('slack', { state: 'off', lastOkAt: null })], { conn: conn('ok'), setup: [{ key: 'me.slackUserId', title: 'Member ID', steps: [], example: 'U1', value }], ...o });
assert.deepEqual([asks(null).state, asks('U0ME').state], ['setup', 'ok']);
assert.match(asks(null).text!, /Member ID/);
assert.equal(asks(null, { parts: [part('slack', { watched: false })] }).state, 'ok', 'nobody watches it: it is connected, and tasks can use it');
assert.deepEqual([asks(null, { conn: conn('missing') }).state, asks(null, { conn: conn('auth') }).state], ['none', 'bad'], 'connecting it comes first');
assert.equal(row([h('slack', { error: 'replies were not read' })]).state, 'ok', 'a note does not make it broken');
assert.equal(row([h('slack', { error: 'replies were not read' })]).text, 'replies were not read');
// Not watched: the connector check, the last test or the last look say whether it can be reached.
const idle = [h('slack', { state: 'off', lastOkAt: null }), h('channels', { state: 'off', lastOkAt: null })];
assert.deepEqual([row(idle).state, row(idle, { conn: conn('ok') }).state, row(idle, { account: 'me' }).state], ['starting', 'ok', 'ok']);
assert.equal(row([h('slack', { state: 'off' })]).state, 'ok', 'it was read before');
assert.equal(row([h('slack', { state: 'off' })]).lastOkAt, '2026-12-31T08:00:00.000Z', 'and says when');
const notYet = row(idle, { conn: conn('missing') });
assert.deepEqual([notYet.state, notYet.fixUrl], ['none', 'https://claude.ai/settings/connectors'], 'nobody asks for it and it is not there: not connected, with the way to it');
assert.equal(row([h('slack')], { conn: conn('missing') }).state, 'bad', 'watched and not there is trouble');
const failed = rowOf(app, 'token', idle, { ...on, account: 'me', failed: 'invalid_auth' });
assert.deepEqual([failed.state, failed.detail], ['bad', 'invalid_auth']);
assert.equal(rowOf(app, 'token', [h('slack')], { ...on, failed: 'invalid_auth' }).state, 'ok', 'a look that works counts more than an old test');
const noPlugin = row([], { parts: [part('slack', { on: false }), part('channels', { on: false })] });
assert.ok(noPlugin.state === 'off' && /[Pp]lugin|插件/.test(noPlugin.text!), 'its plugin is off: it says so');
assert.equal(row([h('slack')], { conn: conn('ok') }).fixUrl, null, 'nothing to fix while it works');
step('the state of a row, and what it says');

const two = row([h('slack', { lastOkAt: '2026-12-31T09:00:00.000Z' }), h('channels'), h('gmail', { state: 'down' })]);
assert.deepEqual([two.state, two.lastOkAt, two.parts.map((p) => p.id)], ['ok', '2026-12-31T08:00:00.000Z', ['slack', 'channels']]);
assert.equal(row([h('slack'), h('channels', { state: 'down', error: 'rate limited' })]).detail, 'rate limited');
const suite = rowOf({ ...app, id: 'atlassian' }, 'token', [h('jira'), h('confluence', { state: 'down', error: 'no route' })], { ...on, parts: [part('jira'), part('confluence')] });
assert.deepEqual([suite.state, suite.detail], ['bad', 'no route']);
assert.equal(row([], { parts: [part('slack', { on: false }), part('channels')] }).state, 'starting', 'one of its plugins is on: not off');
step('one sign-in, one row, for all it brings');

assert.ok(appOf('atlassian') && !appOf('jira') && !appOf('nope') && !appOf('constructor'));
// The apps' plugins are on from here.
const { setAppConnectors } = await import('../../src/core/appConnectors.ts');
setAppConnectors({ plugin: (id) => ({ id: `lazywhale.${id}`, on: true }), call: async () => null });
assert.deepEqual(await testConnection('github', by).then((r) => [r.ok, r.account]), [true, 'octo-test']);
const list = await listConnections([h('github')]);
assert.deepEqual(list.map((c) => c.id), ['github', 'slack', 'atlassian', 'gmail', 'mygmail', 'qqmail']);
assert.deepEqual(list.find((c) => c.id === 'atlassian')!.parts.map((p) => p.id), ['jira', 'confluence']);
assert.equal(list[0]!.account, 'octo-test');
gh = { name: '', stderr: 'not logged in to any hosts' };
const bad = await testConnection('github', by);
assert.ok(!bad.ok && /gh auth login/.test(bad.text));
const github = async () => (await listConnections([])).find((c) => c.id === 'github')!;
assert.deepEqual([(await github()).state, (await github()).fixCommand], ['bad', 'gh auth login'], 'the failed test is kept for the row');
gh = { name: 'octo-test', stderr: '' };
await testConnection('github', by);
assert.equal((await github()).state, 'ok', 'and forgotten once it answers');
// The config file only says what is watched at the start: its switch wins, both ways.
const { getSettings, setSettings } = await import('../../src/settings.ts');
const slackNow = async () => { const c = (await listConnections([])).find((x) => x.id === 'slack')!; return [c.state, c.parts[0]!.watched]; };
assert.equal(getSettings().channels.slack, false, 'the config file turned it off');
assert.equal(getSettings().channels.github, true);
const was = await slackNow();
assert.equal(was[1], false, 'and the page can turn it on');
setSettings({ channels: { slack: true } });
assert.deepEqual(await slackNow(), ['setup', true], 'watched, and the member ID is not known: it asks for it');
const { keepFilled } = await import('../../src/settings.ts');
keepFilled({ 'me.slackUserId': 'U0ME' });
assert.deepEqual(await slackNow(), [was[0], true], 'watched or not, its connection is the same');
setSettings({ watching: false });
assert.deepEqual(await slackNow(), [was[0], false], 'the whole watcher off: nothing is watched');
setSettings({ watching: true });
step('the switch wins over the config file');
const viaClaude = await testConnection('gmail', by);
assert.deepEqual([viaClaude.ok, viaClaude.text, asked.at(-1)], [false, 'connector missing', ['gmail']]);
step('a test asks the app, keeps the account, and gives the reason');
process.exit(0);
