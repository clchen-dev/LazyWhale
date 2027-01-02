/*
 * Settings → Message watcher (app/server/src/plugins/watchers/watches.ts, settings.ts, hub.ts): no network, no model call.
 * 1. Settings stored before the watched Slack channels had their own switch: they follow Slack's.
 * 2. What a page may set: known items and intervals only; 0 is automatic again.
 * 3. The cadence: a picked interval holds at any hour and however quiet it is; automatic is as it was.
 * 4. The items: each part of an app on its own line, no mailbox nobody connected, never faster than the app allows.
 * 5. A picked interval, and a switch, work on the running hub at once; one that is failing keeps its backoff.
 * 6. Connectors nobody watches are checked when the page is opened, and not again right after.
 *
 *   npm test -- watches
 */
import assert from 'node:assert/strict';
import type { AppConnection, WatchHealth } from '@ws/shared';

const { kv } = await import('../../src/db.ts');
kv.set('settings', { channels: { slack: true, gmail: false } });
const { getSettings, setSettings } = await import('../../src/settings.ts');
const { cadenceOf, watchIds } = await import('../../src/core/connectorList.ts');
const step = (s: string) => console.log(`ok  ${s}`);

assert.deepEqual([getSettings().channels.channels, getSettings().watching, getSettings().watchEvery], [true, true, {}]);
setSettings({ channels: { channels: false } });
assert.deepEqual([getSettings().channels.slack, getSettings().channels.channels], [true, false], 'each has its own from now on');
step('settings from before');

setSettings({ watchEvery: { slack: 15, jira: 7, nope: 5, gmail: '5' } as never });
assert.deepEqual(getSettings().watchEvery, { slack: 15 }, 'only intervals on offer, only items it knows');
setSettings({ watchEvery: { jira: 60 } });
assert.deepEqual(getSettings().watchEvery, { slack: 15, jira: 60 }, 'one at a time leaves the others');
setSettings({ watchEvery: { slack: 0 } });
assert.deepEqual(getSettings().watchEvery, { jira: 60 });
step('what a page may set');

const w = await import('../../src/plugins/watchers/watchers.ts');
const { config } = await import('../../src/config.ts');
const day = new Date(2026, 11, 30, 11), night = new Date(2026, 11, 30, 23);
for (const at of [day, night]) for (const quiet of [0, 9]) for (const seen of [true, false]) assert.equal(w.cadenceMs('jira', at, quiet, seen), 60 * 60_000);
const c = cadenceOf('slack');
assert.deepEqual(w.cadenceRangeMs('slack', night), { min: c.offMin * 60_000, max: c.offMax * 60_000 }, 'automatic is as it was');
step('the cadence');

const { itemsOf } = await import('../../src/plugins/watchers/watches.ts');
const row = (id: string, via: AppConnection['via']['kind'], parts: string[], o: Partial<AppConnection> = {}): AppConnection => ({ id, name: id, category: 'chat', state: 'ok', account: null, via: { kind: via, text: '' }, text: null, detail: null, fixUrl: null, fixCommand: null, lastOkAt: null, manageUrl: null, connect: null, parts: parts.map((p) => ({ id: p as never, title: p, reads: [p], named: parts.length > 1, on: true, watched: true })), ...o });
const box = { example: '', code: '', steps: [], url: '' };
const rows = [row('slack', 'claude', ['slack', 'channels']), row('mygmail', 'code', ['mygmail'], { state: 'none', connect: box }), row('qqmail', 'code', ['qqmail'], { connect: box }), row('atlassian', 'claude', ['jira', 'confluence'], { state: 'none' })];
const health = (source: WatchHealth['source'], o: Partial<WatchHealth> = {}): WatchHealth => ({ source, label: source, state: 'ok', running: false, lastLookAt: null, lastOkAt: null, nextAt: null, everyMs: 60_000, failures: 0, error: null, fresh: 0, ...o });
(config.signals as { jiraClaudeEveryMin: number }).jiraClaudeEveryMin = 20;
let items = itemsOf(rows, [health('slack', { state: 'retrying', error: 'timeout' }), health('qqmail', { error: 'a note' })], day);
const item = (id: string) => items.find((x) => x.id === id)!;
assert.deepEqual(items.map((x) => x.id), ['slack', 'channels', 'qqmail', 'jira', 'confluence'], 'a mailbox nobody connected is not listed; an app that is not added yet is');
assert.deepEqual([item('slack').error, item('qqmail').error], ['timeout', null], 'only a look that failed');
assert.deepEqual([item('jira').choices, item('jira').costs, item('jira').app, item('jira').appState], [[30, 60], true, 'atlassian', 'none']);
assert.deepEqual(['jira', 'confluence', 'qqmail'].map((id) => [item(id).app, item(id).appName, item(id).part]), [['atlassian', 'atlassian', 'jira'], ['atlassian', 'atlassian', 'confluence'], ['qqmail', 'qqmail', null]], 'each under its app, by its own name when the app has several');
assert.ok(item('jira').auto.min >= 20 && item('jira').auto.max >= item('jira').auto.min);
assert.deepEqual([item('qqmail').choices, item('qqmail').costs], [[5, 15, 30, 60], false]);
assert.deepEqual([item('jira').every, item('slack').every, item('channels').on], [60, 0, false]);
setSettings({ watchEvery: { jira: 5 } });
items = itemsOf(rows, [], day);
assert.equal(item('jira').every, 30, 'picked when it was read another way: what it comes to');
setSettings({ watchEvery: { jira: 0 } });
step('the items');

const { WatchHub } = await import('../../src/plugins/watchers/hub.ts');
let now = Date.parse('2026-12-30T10:00:00Z'), every = 30 * 60_000, fail = false, looks = 0;
const hub = new WatchHub<number>({ now: () => now, accept: () => ({ fresh: 0, active: false }) } as never);
hub.add({ id: 'jira', label: 'Jira', enabled: () => true, deadlineMs: 5000, firstMs: 0, everyMs: () => every, look: async () => { looks++; if (fail) throw new Error('no'); return 1; } });
await hub.checkNow('jira');
const next = () => Date.parse(hub.health()[0]!.nextAt!);
assert.equal(next(), now + 30 * 60_000);
now += 10 * 60_000; every = 15 * 60_000;
hub.retime('jira');
assert.equal(next(), now + 5 * 60_000, 'counted from its last look');
every = 5 * 60_000;
hub.retime('jira');
assert.equal(next(), now, 'overdue by the new interval: it looks now');
fail = true;
await hub.checkNow('jira').catch(() => undefined);
const wait = next();
every = 60_000;
hub.retime('jira');
assert.deepEqual([next(), looks], [wait, 2], 'failing: its backoff stays');
step('a change works on the running hub');

const { setAppConnectors } = await import('../../src/core/appConnectors.ts');
setAppConnectors({ plugin: (id) => ({ id: `lazywhale.${id}`, on: true }), call: async () => null });
const { checkUnwatched } = await import('../../src/plugins/watchers/connections.ts');
setSettings({ channels: Object.fromEntries(watchIds().map((x) => [x, x === 'slack'])) });
const asked: string[][] = [];
const check = async (ids?: string[]) => {
  asked.push(ids!);
  const at = new Date().toISOString();
  kv.set('signals.connectors', Object.fromEntries(ids!.map((id) => [id, { id, label: id, state: 'ok', server: null, text: '', fixUrl: null, fixCommand: null, checkedAt: at }])));
  return {};
};
await checkUnwatched(check as never);
assert.ok(asked[0]!.includes('gmail') && !asked[0]!.includes('slack'), 'the watchers check their own');
await checkUnwatched(check as never);
assert.equal(asked.length, 1, 'known since a moment ago');
step('connectors nobody watches');
process.exit(0);
