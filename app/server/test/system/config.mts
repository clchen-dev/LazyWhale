/*
 * The config home (app/server/src/config.ts, docs/CONFIG.md, scripts/config-migrate.mjs), each case in a fresh process
 * on throwaway folders (config.ts reads its files once, at import):
 * 1. A config home with lazywhale.json and plugins/<id>.json: the general file is lazywhale.json, a plugin file wins over the same
 *    section in lazywhale.json, the secrets folder is <home>/secrets.
 * 2. Without lazywhale.json: the older lazywhale.config.json (LAZYWHALE_CONFIG here) is read, plugin files are not (no LAZYWHALE_HOME).
 * 3. The migration splits an older file into lazywhale.json and plugin files (mode 600), copies the Jira token without
 *    printing it, refuses to overwrite, and its plugin list equals config.ts's.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/system/config.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-config-'));
const ROOT = resolve(import.meta.dirname, '../../../..');

/** config.ts in a child process with this environment: the fields asked for. */
function load(env: Record<string, string | undefined>): Record<string, unknown> {
  const code = `const { config } = await import(${JSON.stringify(join(ROOT, 'app/server/src/config.ts'))}), { cadenceOf } = await import(${JSON.stringify(join(ROOT, 'app/server/src/core/connectorList.ts'))});
console.log(JSON.stringify({ configFile: config.configFile, configHome: config.configHome, secretsDir: config.secretsDir, pluginFiles: config.pluginFiles, notify: config.signals.notify, slackMin: cadenceOf('slack').workMin, name: config.me.name, voiceKeep: config.voice.keep }));`;
  const clean = Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([k, v]) => v !== undefined && !(k in env && env[k] === undefined))) as Record<string, string>;
  for (const k of Object.keys(env)) if (env[k] === undefined) delete clean[k];
  return JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { cwd: join(ROOT, 'app'), env: clean, encoding: 'utf8' }).trim().split('\n').at(-1)!);
}

// 1.
const home = join(tmp, 'home');
mkdirSync(join(home, 'plugins'), { recursive: true });
writeFileSync(join(home, 'lazywhale.json'), JSON.stringify({ me: { name: 'Ana' }, signals: { notify: true, cadence: { slack: { workMin: 3 } } } }));
writeFileSync(join(home, 'plugins', 'signals.json'), JSON.stringify({ notify: false }));
let c = load({ LAZYWHALE_HOME: home, LAZYWHALE_CONFIG: undefined });
assert.equal(c.configFile, join(home, 'lazywhale.json'));
assert.equal(c.secretsDir, join(home, 'secrets'));
assert.equal(c.name, 'Ana');
assert.equal(c.notify, false, 'the plugin file wins');
assert.equal(c.slackMin, 2, 'the plugin file replaces the whole section, so its defaults apply');
assert.deepEqual(c.pluginFiles, { signals: join(home, 'plugins', 'signals.json') });

// 2.
const legacy = join(tmp, 'lazywhale.config.json');
writeFileSync(legacy, JSON.stringify({ me: { name: 'Bo' }, signals: { notify: true } }));
c = load({ LAZYWHALE_HOME: undefined, LAZYWHALE_CONFIG: legacy });
assert.equal(c.configFile, legacy);
assert.equal(c.name, 'Bo');
assert.equal(c.notify, true, 'no plugin files without LAZYWHALE_HOME');
assert.deepEqual(c.pluginFiles, {});

// 3.
const old = join(tmp, 'old.config.json');
writeFileSync(old, JSON.stringify({ me: { name: 'Cy' }, workspace: { repo: '/r' }, signals: { notify: false }, voice: { keep: 7 } }));
const data = join(tmp, 'data');
mkdirSync(data);
const TOKEN = ['not', 'a', 'real', 'token', String(Date.now())].join('-');
writeFileSync(join(data, 'jira-token'), TOKEN, { mode: 0o600 });
const target = join(tmp, 'newhome');
const out = execFileSync(process.execPath, [join(ROOT, 'scripts/config-migrate.mjs'), old], { env: { ...process.env, LAZYWHALE_HOME: target, LAZYWHALE_DATA: data }, encoding: 'utf8' });
assert.ok(!out.includes(TOKEN), 'the token is never printed');
assert.deepEqual(JSON.parse(readFileSync(join(target, 'lazywhale.json'), 'utf8')), { me: { name: 'Cy' }, workspace: { repo: '/r' } });
assert.deepEqual(JSON.parse(readFileSync(join(target, 'plugins', 'signals.json'), 'utf8')), { notify: false });
assert.deepEqual(JSON.parse(readFileSync(join(target, 'plugins', 'voice.json'), 'utf8')), { keep: 7 });
assert.equal(readFileSync(join(target, 'secrets', 'jira-token'), 'utf8'), TOKEN);
assert.equal(statSync(join(target, 'secrets', 'jira-token')).mode & 0o777, 0o600);
assert.equal(statSync(join(target, 'plugins', 'voice.json')).mode & 0o777, 0o600);
assert.equal(statSync(join(target, 'secrets')).mode & 0o777, 0o700);
assert.equal(readFileSync(join(data, 'jira-token'), 'utf8'), TOKEN, 'the old token file stays');
assert.throws(() => execFileSync(process.execPath, [join(ROOT, 'scripts/config-migrate.mjs'), old], { env: { ...process.env, LAZYWHALE_HOME: target }, stdio: 'pipe' }), /already there/);
c = load({ LAZYWHALE_HOME: target, LAZYWHALE_CONFIG: undefined, LAZYWHALE_DATA: data });
assert.equal(c.name, 'Cy', 'LazyWhale reads the migrated home');
assert.equal(c.voiceKeep, 7);
const { PLUGIN_SECTIONS: inScript } = await import(join(ROOT, 'scripts/config-migrate.mjs'));
const { PLUGIN_SECTIONS: inConfig } = await import('../../src/config.ts');
assert.deepEqual(inScript, [...inConfig], 'the migration and config.ts agree on the plugin sections');

console.log('config: all passed');
process.exit(0);
