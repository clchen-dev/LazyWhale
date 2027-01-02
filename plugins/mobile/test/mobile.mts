/*
 * The phone's own page (plugins/mobile, app/server/src/core/device.ts), on a throwaway data folder:
 * 1. Which browsers are a phone; an iPad, an Android tablet and a computer are not.
 * 2. The full page chosen on a phone is kept; ?view=phone shows the phone's page anywhere.
 * 3. A manifest may offer the phone page and no other.
 * 3b. On the home screen it has the name in the set language.
 * 4. It is on when LazyWhale is new; off, a phone gets the full page; on again, without a restart.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx plugins/mobile/test/mobile.mts
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discover } from '../../../app/packages/plugin-host/src/manifest.ts';
import { isPhone, wantsPhonePage } from '../../../app/server/src/core/device.ts';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const step = (s: string) => console.log(`ok  ${s}`);
const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0 Mobile/15E148 Safari/604.1',
  pixel: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 12_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.0 Mobile/15E148 Safari/604.1',
  ipadNow: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  firefoxTablet: 'Mozilla/5.0 (Android 15; Tablet; rv:150.0) Gecko/150.0 Firefox/150.0',
};

// 1.
for (const k of ['iphone', 'iphoneChrome', 'pixel'] as const) assert.equal(isPhone({ 'user-agent': UA[k] }), true, k);
for (const k of ['androidTablet', 'ipad', 'ipadNow', 'mac', 'firefoxTablet'] as const) assert.equal(isPhone({ 'user-agent': UA[k] }), false, k);
assert.equal(isPhone({ 'user-agent': UA.mac, 'sec-ch-ua-mobile': '?1' }), true, 'Chrome says so itself');
assert.equal(isPhone({ 'user-agent': UA.pixel, 'sec-ch-ua-mobile': '?0' }), false, 'the desktop site was asked for');
assert.equal(isPhone({}), false);
step('1. phones are told from tablets and computers');

// What someone new starts with (the user, 2027-01-01); the autopilot's own default is in autoRules.ts.
const off = discover([{ dir: new URL('../..', import.meta.url).pathname, builtIn: true }]).filter((p) => p.manifest?.enabledByDefault === false).map((p) => p.manifest!.id);
for (const id of ['pets', 'tailscale']) assert.ok(off.includes(`lazywhale.${id}`), `${id} starts off`);
for (const id of ['cron', 'history', 'voice', 'mobile']) assert.ok(!off.includes(`lazywhale.${id}`), `${id} starts on`);
assert.match(readFileSync(new URL('../../../app/server/src/autoRules.ts', import.meta.url), 'utf8'), /id: AUTOPILOT,[^\n]*defaultOn: false/, 'the autopilot starts off');
step('1b. pets, remote access and the autopilot start off, the rest on');

// 2.
const phone = { 'user-agent': UA.iphone };
assert.equal(wantsPhonePage(phone), true);
assert.equal(wantsPhonePage({ ...phone, cookie: 'a=1; lazywhale_view=desktop; b=2' }), false);
assert.equal(wantsPhonePage({ ...phone, cookie: 'lazywhale_view=desktop' }), false);
assert.equal(wantsPhonePage({ ...phone, cookie: 'my_lazywhale_view=desktop' }), true, 'another cookie');
assert.equal(wantsPhonePage({ 'user-agent': UA.mac }, '/?view=phone'), true);
assert.equal(wantsPhonePage({ 'user-agent': UA.mac }, '/waiting?x=1&view=phone'), true);
assert.equal(wantsPhonePage({ 'user-agent': UA.mac }, '/?view=phones'), false);
step('2. the full page chosen on a phone is kept, and ?view=phone shows the page on a computer');

// 3.
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-mobile-'));
const problemOf = (pages: unknown) => {
  const dir = join(tmp, 'p', 'one');
  mkdirSync(join(dir, 'languages'), { recursive: true });
  writeFileSync(join(dir, 'index.js'), 'export default { activate() {} };');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'one', version: '1.0.0', main: 'index.js', engines: { lazywhale: '^0.1.9' }, lazywhale: { id: 'test.one', displayName: { en: 'One' }, description: { en: 'One.' }, contributes: { pages } } }));
  return discover([{ dir: join(tmp, 'p'), builtIn: false }])[0]?.problem ?? null;
};
assert.equal(problemOf(['phone']), null);
assert.match(problemOf(['desktop']) ?? '', /contributes\.pages/);
assert.match(problemOf('phone') ?? '', /contributes\.pages/);
step('3. a plugin may offer the phone page, and no other');

// 3b.
{
  const { namedPhonePage, namedManifest } = await import('../../../app/server/src/core/phoneApp.ts'), { setSettings } = await import('../../../app/server/src/settings.ts');
  const web = (f: string) => readFileSync(new URL(`../../../app/web/${f}`, import.meta.url), 'utf8');
  for (const [lang, name] of [['zh', '懒鲸'], ['en', 'LazyWhale']] as const) {
    setSettings({ langChoice: lang });
    const html = namedPhonePage(web('phone.html')), m = namedManifest(web('public/phone.webmanifest')) as Record<string, unknown>;
    assert.ok(html.includes(`<meta name="apple-mobile-web-app-title" content="${name}" />`) && html.includes(`href="/phone.webmanifest?l=${lang}"`), lang);
    assert.deepEqual([m.name, m.short_name, m.display], [name, name, 'standalone']);
  }
}
step('3b. on the home screen it is called LazyWhale or 懒鲸, as the language says');

// 4.
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ signals: { notify: false }, voice: { enabled: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
const x = await import('../../../app/server/src/core/extensions.ts');
const ID = 'lazywhale.mobile';
const logs: string[] = [];
async function until(what: string, f: () => boolean, ms = 10_000) {
  for (const end = Date.now() + ms; !f();) { if (Date.now() > end) throw new Error(`timed out: ${what}\n${logs.join('\n')}`); await new Promise((r) => setTimeout(r, 50)); }
}
x.loadExtensions({ log: (l, t) => { logs.push(`${l} ${t}`); } });
x.startExtensions();
try {
  assert.equal(x.pageOn('phone'), true);
  assert.equal(x.extensionStatus().find((s) => s.id === ID)?.state, 'idle', 'nothing of it runs');
  await x.setPluginOn(ID, false);
  await until('off', () => !x.pageOn('phone'));
  await x.setPluginOn(ID, true);
  await until('on again', () => x.pageOn('phone'));
  step('4. on at first; its switch decides which page a phone gets');
} finally { await x.stopExtensions(); rmSync(tmp, { recursive: true, force: true }); }
console.log('all passed');
process.exit(0);
