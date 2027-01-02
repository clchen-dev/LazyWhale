/*
 * What an app has to know about the user is filled in on the Connectors page (app/server/src/core/filledIn.ts), on a
 * throwaway data folder with a config file that says nothing about the user; no network, no model.
 * 1. Slack and Gmail say what they need; without it they are not looked at, and nothing counts as a failure.
 * 2. Only a usable value is kept: an ID, also out of a pasted profile link; not the example's placeholder.
 * 3. Kept, it wins over the config file, reaches the plugin while it runs, and the app is looked at.
 * 4. A plugin can ask only for what LazyWhale lets the page fill in, and cannot read the rest that was filled in.
 *
 *   npm test -- setup
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-setup-'));
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ me: {}, voice: { enabled: false }, signals: { notify: false }, plugins: { voice: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
const step = (s: string) => console.log(`ok  ${s}`);
const T = (s: string) => ({ en: s });

const list = await import('../../src/core/connectorList.ts');
const { fillIn, filledIn, needsSetup, setupOf } = await import('../../src/core/filledIn.ts');
const { getSettings, setSettings } = await import('../../src/settings.ts');
const w = await import('../../src/plugins/watchers/watchers.ts');
setSettings({ lang: 'en' });

// ----- 1 -----
const slack = list.appOf('slack')!, gmail = list.appOf('gmail')!;
assert.deepEqual(setupOf(slack).map((x) => [x.key, x.title, x.steps.length, x.value]), [['me.slackUserId', 'Slack member ID', 3, null]]);
assert.deepEqual(list.apps().filter((a) => needsSetup(a.id)).map((a) => a.id).sort(), ['gmail', 'slack']);
step('1. what is missing');

// ----- 2 -----
const id = 'me.slackUserId';
for (const v of ['', 'ann', 'U0000000', 'u0123abcdef', 'https://x.slack.com/archives/C0123ABCDEF', 5, 'U'.repeat(400)]) assert.throws(() => fillIn(slack, { [id]: v }), /Slack member ID.*U0123ABCDEF/, String(v));
assert.throws(() => fillIn(gmail, { 'me.email': 'ann' }), /Gmail address/);
fillIn(slack, { 'me.email': 'ann@example.com' });
setSettings({ filled: { [id]: 'U0EVIL' } } as never);
assert.deepEqual(getSettings().filled, {}, 'nothing of that was kept, nor by the general settings');
fillIn(slack, { [id]: ' https://x.slack.com/team/U0123ABCDEF ' });
assert.equal(filledIn(id), 'U0123ABCDEF');
fillIn(slack, { [id]: 'W0123ABCD' });
assert.deepEqual([filledIn(id), needsSetup('slack'), needsSetup('gmail')], ['W0123ABCD', false, true]);
step('2. only a usable value is kept');

// ----- 3, 4 -----
const plugin = (name: string, key: string, more: object, code: string) => {
  const d = join(tmp, 'p', name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name: `test.${name}`, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.10' }, lazywhale: { id: `test.${name}`, displayName: T(name), description: T(name), activationEvents: ['onStartup'], permissions: ['connectors.provide'], config: [key], ...more,
    contributes: { connectors: [{ id: name, title: name, setup: [{ key, title: T('Mail'), example: 'a@b.c', pattern: '[^ ]+@[^ ]+' }] }] } } }));
  writeFileSync(join(d, 'index.ts'), code);
};
plugin('asker', 'me.email', {}, `import { definePlugin } from '@lazywhale/plugin-sdk';
import { appendFileSync } from 'node:fs';
export default definePlugin({ activate(ctx) { ctx.connectors.provide('asker', { test: async () => ({ account: 'a' }), look: async () => { appendFileSync(${JSON.stringify(join(tmp, 'looks'))}, ctx.config.get('me.email') + '\\n'); return { messages: [], state: {} }; } }); } });`);
plugin('nosy', 'dataDir', {}, 'export default { activate() {} };');
plugin('peeker', 'me.email', { settings: ['filled'] }, 'export default { activate() {} };');
writeFileSync(join(tmp, 'looks'), '');
const x = await import('../../src/core/extensions.ts');
const { settingsChanged } = await import('../../src/core/contracts.ts');
const { listConnections } = await import('../../src/plugins/watchers/connections.ts');
const { readFileSync } = await import('node:fs');
x.loadExtensions({ log: () => undefined, roots: [{ dir: join(tmp, 'p'), builtIn: false }] });
x.startExtensions();
try {
  const error = (n: string) => x.extensionStatus().find((p) => p.id === `test.${n}`)?.error ?? '';
  assert.match(error('nosy'), /dataDir cannot be filled in/);
  assert.match(error('peeker'), /unknown setting filled/);
  step('4. a plugin asks only for what the page fills in');

  const row = async () => (await listConnections(w.watchHealth())).find((r) => r.id === 'asker')!;
  const looks = () => readFileSync(join(tmp, 'looks'), 'utf8').trim();
  w.startSignals();
  await w.checkNow('asker');
  assert.deepEqual([looks(), (await row()).state, w.watchHealth()[0]!.state, w.watchHealth()[0]!.failures], ['', 'setup', 'off', 0]);
  const before = getSettings();
  fillIn(list.appOf('asker')!, { 'me.email': 'ann@example.com' });
  settingsChanged(before, getSettings());
  await w.checkNow('asker');
  assert.deepEqual([looks(), (await row()).state, (await row()).setup[0]!.value], ['ann@example.com', 'ok', 'ann@example.com']);
  step('3. filled in, it is looked at with the new value');
} finally {
  await x.stopExtensions();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
