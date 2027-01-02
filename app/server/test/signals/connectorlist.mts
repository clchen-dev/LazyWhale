/*
 * The connector interface (docs/CONNECTORS.md step 2), on a throwaway data folder, with plugins written here; no network.
 * 1. What a manifest says about a connector is checked before any of the plugin's code runs.
 * 2. LazyWhale's own list: the apps, their parts, categories and intervals, as the plugins declare them.
 * 3. Two plugins, one app; the same part twice; an app LazyWhale has never heard of is on the page, can be watched and
 *    its interval and switch can be set, with no line about it in the server.
 * 4. "Wait" and "sign in again" arrive whole from the plugin's process.
 * 5. The hub: a wait is kept and is no failure; a lost sign-in stops the looks and is said once; both over a restart.
 * 6. A test that goes through starts a stopped one again.
 * 7. What GitHub, Slack and Jira really answer becomes one of the two (fetch is a stand-in).
 *
 *   npm test -- connectorlist
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WatchHealth } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-list-'));
writeFileSync(join(tmp, 'made-up'), 'made up');
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ me: { email: 'ann@example.com' }, voice: { enabled: false }, signals: { notify: false, slackTokenFile: join(tmp, 'made-up'), jiraTokenFile: join(tmp, 'made-up'), jiraSite: 'x.example', cadence: { chatter: { workMax: 50 } } }, plugins: { voice: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
const step = (s: string) => console.log(`ok  ${s}`);
const { discover } = await import('@lazywhale/plugin-host');
const { appProblem, RateLimited, SignInNeeded } = await import('@lazywhale/plugin-sdk');

const T = (s: string) => ({ en: s, zh: `${s}（中）` });
let made = 0;
/** One plugin in a folder of its own, with these connectors. */
function plugin(id: string, connectors: unknown[], more: { config?: string[]; permissions?: string[] } = {}, code = 'export default { activate() {} };', root = join(tmp, `r${made++}`)) {
  const d = join(root, id.split('.')[1]!);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name: id, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.6' }, lazywhale: { id, displayName: T(id), description: T(id), activationEvents: ['onStartup'], permissions: more.permissions ?? ['connectors.provide'], config: more.config, contributes: { connectors } } }));
  writeFileSync(join(d, 'index.ts'), code);
  return root;
}
const found = (root: string) => discover([{ dir: root, builtIn: false }]);

// ----- 1 -----
const problem = (c: unknown, more = {}) => found(plugin('test.one', [c], more))[0]!.problem;
const part = { id: 'a', title: 'A', watch: {} };
for (const [c, why] of [
  [{ id: 'a' }, /a title is needed/], [{ id: 'a', title: 'A', category: 'games' }, /unknown category/], [{ id: 'a', title: 'A', signIn: ['password'] }, /signIn must be/],
  [{ id: 'a', title: 'A', signIn: [] }, /signIn must be/], [{ id: 'a', title: 'A', parts: [] }, /parts must be/], [{ id: 'a', title: 'A', parts: [{ id: 'b' }] }, /part b: a title/],
  [{ id: 'a', title: 'A', parts: [part, part] }, /twice/], [{ id: 'a', title: 'A', parts: [{ ...part, watch: { every: [30, 5] } }] }, /watch\.every/],
  [{ id: 'a', title: 'A', parts: [{ ...part, watch: { every: [0, 5] } }] }, /watch\.every/], [{ id: 'a', title: 'A', parts: [{ ...part, watch: { often: true } }] }, /watch\.often is not known/],
  [{ id: 'a', title: 'A', parts: [{ ...part, watch: { deadline: 5 } }] }, /watch\.deadline/], [{ id: 'a', title: 'A', parts: [{ ...part, shownAs: 'z' }] }, /shownAs/],
  [{ id: 'a', title: 'A', parts: [{ ...part, needs: 'signals.slackChannels' }] }, /needs must be/], [{ id: 'a', title: 'A', form: { example: 'x', code: T('c'), url: 'http://x.y', steps: [] } }, /https url/],
  [{ id: 'a', title: 'A', setup: [{ key: 'me.email', title: T('Mail'), example: 'a@b.c', pattern: '.+' }] }, /setup: each key must be/],
] as [unknown, RegExp][]) assert.match(problem(c) ?? 'no problem', why, JSON.stringify(c));
assert.match(problem({ id: 'a', title: 'A' }, { permissions: [] }) ?? '', /connectors\.provide/);
for (const c of [{ id: 'a', title: 'A' }, { id: 'a', title: T('A'), category: 'design', signIn: ['oauth'], parts: [part, { id: 'b', title: 'B', shownAs: 'a' }] }, { id: 'a', parts: [part] }]) assert.equal(problem(c), null);
assert.equal(problem({ id: 'a', title: 'A', parts: [{ ...part, needs: 'signals.slackChannels' }] }, { config: ['signals.slackChannels'] }), null);
const ask = (o = {}) => problem({ id: 'a', title: 'A', setup: [{ key: 'me.email', title: T('Mail'), steps: [T('look')], example: 'a@b.c', pattern: '.+@.+', ...o }] }, { config: ['me.email'] });
assert.equal(ask(), null);
for (const o of [{ pattern: '(' }, { pattern: 'x' }, { example: undefined }]) assert.match(ask(o) ?? '', /a pattern that takes it/);
for (const o of [{ title: 'Mail' }, { steps: ['look'] }]) assert.match(ask(o) ?? '', /a title is needed/);
step('1. a manifest that does not hold is refused, with why');

// ----- 2 -----
const list = await import('../../src/core/connectorList.ts');
assert.deepEqual(list.apps().map((a) => [a.id, a.category, a.signIn.join(), a.parts.map((p) => p.id).join()]), [
  ['github', 'code', 'cli', 'github'], ['slack', 'chat', 'claude,token', 'slack,channels'], ['atlassian', 'work', 'claude,token', 'jira,confluence'],
  ['gmail', 'mail', 'claude', 'gmail'], ['mygmail', 'mail', 'code', 'mygmail'], ['qqmail', 'mail', 'code', 'qqmail'],
]);
const cad = (id: string) => { const c = list.cadenceOf(id); return [c.workMin, c.workMax, c.offMin, c.offMax, c.deadlineSec]; };
assert.deepEqual(Object.fromEntries(list.watchIds().map((id) => [id, cad(id)])), {
  slack: [2, 10, 5, 30, 300], channels: [1, 1, 1, 1, 90], gmail: [5, 30, 15, 60, 300], mygmail: [5, 15, 10, 30, 120], qqmail: [5, 15, 10, 30, 120],
  jira: [10, 30, 30, 60, 300], confluence: [30, 60, 60, 60, 300], github: [5, 30, 15, 60, 120],
}, 'the intervals are what they were before the plugins declared them');
assert.deepEqual([list.sourceTitle('jira').en, list.sourceTitle('slack').en, list.sourceTitle('channels').en, list.sourceTitle('qqmail').zh, list.sourceOf('channels')], ['Jira', 'Slack', 'Slack', 'QQ 邮箱', 'slack']);
step("2. LazyWhale's own apps come from their plugins");

// ----- 3 -----
const root = plugin('test.chat', [{ id: 'chatter', title: T('Chatter'), category: 'chat', signIn: ['token'], parts: [{ id: 'chatter', title: T('Messages'), reads: [T('What is sent to you')], watch: { every: [3, 9], atLeast: 7 } }] }], {}, `
import { definePlugin, RateLimited, SignInNeeded } from '@lazywhale/plugin-sdk';
import { readFileSync } from 'node:fs';
export default definePlugin({ activate(ctx) {
  const mode = () => readFileSync(${JSON.stringify(join(tmp, 'mode'))}, 'utf8');
  const say = () => { if (mode() === 'wait') throw new RateLimited('Chatter: slow down', 240); if (mode() === 'out') throw new SignInNeeded('Chatter: who are you?'); };
  ctx.connectors.provide('chatter', { test: async () => { say(); return { account: 'ann' }; }, look: async () => { say(); return { messages: [], state: { n: 1 } }; } });
} });`);
plugin('test.notes', [{ id: 'chatter', parts: [{ id: 'notes', title: T('Notes'), reads: [] }] }, { id: 'quiet', title: 'Quiet', signIn: ['cli'], parts: [{ id: 'quiet', title: 'Quiet', watch: {} }] }], {}, `import { definePlugin } from '@lazywhale/plugin-sdk';
export default definePlugin({ activate(ctx) { for (const id of ['notes', 'quiet']) ctx.connectors.provide(id, { test: async () => ({ account: 'ann' }), look: async () => ({ messages: [], state: {} }) }); } });`, root);
plugin('test.thief', [{ id: 'chatter', title: 'Mine' }], {}, undefined, root);
writeFileSync(join(tmp, 'mode'), 'ok');
const x = await import('../../src/core/extensions.ts');
const { connectorOn, lookAt } = await import('../../src/core/appConnectors.ts');
const { getSettings, setSettings } = await import('../../src/settings.ts');
const w = await import('../../src/plugins/watchers/watchers.ts');
const c = await import('../../src/plugins/watchers/connections.ts');
const { itemsOf } = await import('../../src/plugins/watchers/watches.ts');
const { WatchHub } = await import('../../src/plugins/watchers/hub.ts');
setSettings({ lang: 'en' });
x.loadExtensions({ log: () => undefined, roots: [{ dir: root, builtIn: false }] });
x.startExtensions();
try {
  assert.match(x.extensionStatus().find((p) => p.id === 'test.thief')?.error ?? '', /chatter/, 'an app belongs to the first that declares it');
  assert.deepEqual(list.apps().map((a) => [a.id, a.parts.map((p) => p.id).join()]), [['chatter', 'chatter,notes'], ['quiet', 'quiet']]);
  assert.ok(connectorOn('chatter'));
  assert.deepEqual([getSettings().channels.chatter, w.watched('chatter')], [true, true]);
  setSettings({ channels: { chatter: false, nope: true }, watchEvery: { chatter: 15, nope: 5 } });
  assert.deepEqual([getSettings().channels.chatter, getSettings().channels.nope, getSettings().watchEvery], [false, undefined, { chatter: 15 }], 'only what there is to watch has a switch');
  setSettings({ channels: { chatter: true }, watchEvery: { chatter: 0 } });
  const rows = (await c.listConnections([])).filter((r) => r.id === 'chatter');
  assert.deepEqual(rows.map((r) => [r.id, r.name, r.category, r.via.kind, r.state, r.parts.map((p) => [p.id, p.named, p.watched])]), [['chatter', 'Chatter', 'chat', 'token', 'starting', [['chatter', true, true], ['notes', true, false]]]]);
  const items = itemsOf(rows, []);
  assert.deepEqual(items.map((i) => [i.id, i.title, i.costs, i.choices[0], i.reads]), [['chatter', 'Messages', false, 15, ['What is sent to you']]], 'only what can be watched, never faster than the app allows');
  assert.deepEqual(cad('chatter'), [7, 50, 15, 60, 120], "never below the app's limit; the user's own number over the plugin's, and LazyWhale's for the rest");
  step('3. an app nobody wrote a line about in the server');

  // ----- 4 -----
  const mode = (m: string) => writeFileSync(join(tmp, 'mode'), m);
  const look = () => lookAt('chatter').then(() => null, (e: Error) => [e.message, appProblem(e)]);
  assert.equal(await look(), null);
  mode('wait'); assert.deepEqual(await look(), ['Chatter: slow down', { kind: 'rate-limit', ms: 240_000 }]);
  mode('out'); assert.deepEqual(await look(), ['Chatter: who are you?', { kind: 'sign-in' }]);
  assert.deepEqual([appProblem(new Error('x')), appProblem(null), appProblem(new RateLimited('x', NaN)), appProblem(new RateLimited('x', 1e9))], [null, null, { kind: 'rate-limit', ms: 60_000 }, { kind: 'rate-limit', ms: 86_400_000 }]);
  step('4. both answers arrive whole');

  // ----- 5 -----
  let clock = Date.parse('2026-12-31T18:00:00Z'), answer: Error | null = null, looks = 0;
  const downs: string[] = [], ups: string[] = [];
  let saved: WatchHealth[] = [];
  const hubOf = (restore: WatchHealth[] = []) => new WatchHub<number>({
    now: () => clock, accept: () => ({ fresh: 0 }) as never, onHealth: (all) => { saved = all; }, onDown: (h) => downs.push(h.source), onRecovered: (h) => ups.push(h.source), restore: Object.fromEntries(restore.map((h) => [h.source, h])),
  }).add({ id: 'chatter', label: 'Chatter', enabled: () => true, everyMs: () => 60_000, deadlineMs: 60_000, look: async () => { looks++; if (answer) throw answer; return 0; } });
  const go = async (h: InstanceType<typeof WatchHub<number>>, ms = 0) => { clock += ms; h.tick(); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); return saved[0]!; };
  let hub = hubOf();
  assert.equal((await go(hub)).state, 'ok');
  answer = new RateLimited('slow down', 240);
  let h = await go(hub, 60_000);
  assert.deepEqual([h.state, h.problem, h.failures, h.nextAt], ['retrying', 'rate-limit', 0, new Date(clock + 240_000).toISOString()]);
  await hub.checkNow(); hub.retime('chatter');
  await go(hub, 239_000);
  assert.equal(looks, 2, 'neither Check now nor a new interval goes before the app said');
  hub = hubOf(saved);
  await go(hub, 500);
  assert.equal(looks, 2, 'nor a restart');
  answer = null;
  h = await go(hub, 500);
  assert.deepEqual([looks, h.state, h.problem, downs, ups], [3, 'ok', null, [], []], 'and nothing was reported');

  answer = new SignInNeeded('who are you?');
  h = await go(hub, 60_000);
  assert.deepEqual([h.state, h.problem, h.nextAt, downs], ['down', 'sign-in', null, ['chatter']], 'down at the first refusal');
  await go(hub, 86_400_000);
  assert.equal(looks, 4, 'it is not asked again by itself');
  hub = hubOf(saved);
  h = await go(hub);
  assert.deepEqual([looks, h.state, downs], [5, 'down', ['chatter']], 'once after a restart, and not reported again');
  answer = null;
  await hub.checkNow('chatter');
  assert.deepEqual([looks, saved[0]!.state, saved[0]!.problem, ups], [6, 'ok', null, ['chatter']]);
  step('5. a wait is kept, a lost sign-in stops the looks');

  // ----- 6 -----
  mode('out');
  w.startSignals();
  await w.checkNow('chatter');
  const row = async () => (await c.listConnections(w.watchHealth()))[0]!;
  assert.deepEqual([(await row()).state, (await row()).signedOut, (await row()).text], ['bad', true, 'Not signed in, or the login ran out']);
  assert.deepEqual([(await c.testConnection('chatter')).ok, w.watchHealth()[0]!.problem], [false, 'sign-in']);
  mode('ok');
  assert.deepEqual(await c.testConnection('chatter'), { ok: true, text: 'Connected as ann', account: 'ann' });
  for (let i = 0; i < 100 && w.watchHealth()[0]!.state !== 'ok'; i++) await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([(await row()).state, (await row()).account, (await row()).text], ['ok', 'ann', null]);
  step('6. the test starts a stopped one again');

  // ----- 7 -----
  const { ghError } = await import('../../../../plugins/github/src/index.ts');
  const { slackApi } = await import('../../src/signals/slackApi.ts');
  const { api: jira } = await import('../../src/signals/jira.ts');
  const real = globalThis.fetch;
  const answers = (status: number, body: object, after?: string) => { globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers: after ? { 'retry-after': after } : {} }); };
  const of = async (f: () => Promise<unknown>) => appProblem(await f().then(() => 'went through', (e) => e));
  try {
    assert.deepEqual(['gh api: To get started with GitHub CLI, please run: gh auth login', 'gh api: HTTP 401: Bad credentials', 'gh search: HTTP 403: API rate limit exceeded', 'gh api: HTTP 502', 'gh api: spawn gh ENOENT'].map((t) => appProblem(ghError(t))?.kind ?? null), ['sign-in', 'sign-in', 'rate-limit', null, 'sign-in']);
    answers(429, {}, '90'); assert.deepEqual([await of(() => slackApi('search.messages', {})), await of(() => jira('/x'))], [{ kind: 'rate-limit', ms: 90_000 }, { kind: 'rate-limit', ms: 90_000 }]);
    answers(200, { ok: false, error: 'token_revoked' }); assert.deepEqual(await of(() => slackApi('auth.test', {})), { kind: 'sign-in' });
    answers(200, { ok: false, error: 'channel_not_found' }); assert.equal(await of(() => slackApi('conversations.info', {})), null, 'any other refusal is an ordinary failure');
    answers(401, {}); assert.deepEqual(await of(() => jira('/x')), { kind: 'sign-in' });
    answers(403, {}); assert.equal(await of(() => jira('/x')), null, 'one thing you may not see is no lost sign-in');
  } finally { globalThis.fetch = real; }
  step('7. what the real apps answer');
} finally {
  await x.stopExtensions();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
