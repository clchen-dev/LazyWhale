/*
 * UI styles (app/server/src/themes.ts) with the repo's built-in themes/ and a throwaway folder for "yours":
 * 1. LazyWhale comes with one style, the default; the names of the ones before it move to it, once. Its tokens are
 *    exactly the values in app/web/src/styles.css (the page's own CSS is the fallback); the two dark blocks of styles.css
 *    match, and every token is read somewhere.
 * 2. The stylesheet: tokens for light and dark under :root[data-mode], then each theme.css in extends order.
 * 3. Your own style: listed as yours, extends the built-in one, inherits its terminal; one with the built-in id replaces it.
 * 4. A broken style (bad JSON, token, value, color, schema, an unknown base, a loop) is listed with its problem, is not
 *    used, and the page falls back to LazyWhale's.
 * 5. The terminal used to default to LazyWhale dark: that old default moves to "follow the UI style"; a later choice stays.
 * 6. The stamp in the page's link changes when a style file changes.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {"signals":{"notify":false}}> npx tsx app/server/test/system/themes.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { kv } = await import('../../src/db.ts');
// 5. Stored by an older LazyWhale: the terminal on the old default, no uiTheme yet.
kv.set('settings', { lang: 'en', termTheme: 'moss' });
const { config } = await import('../../src/config.ts');
const { getSettings, setSettings } = await import('../../src/settings.ts');
const th = await import('../../src/themes.ts');
assert.equal(getSettings().termTheme, 'ui', 'the old default moves to the UI style');
assert.equal(getSettings().uiTheme, 'lazywhale', "LazyWhale's look by default");

const mine = mkdtempSync(join(tmpdir(), 'lazywhale-themes-'));
config.ui.themesDir = mine;

// 1.
let v = th.list();
assert.deepEqual(v.themes.map((t) => [t.id, t.name, t.source, t.extends, t.problem]), [['lazywhale', 'LazyWhale', 'built-in', null, null]]);
assert.equal(v.current, 'lazywhale');
const css = readFileSync(resolve(import.meta.dirname, '../../../web/src/styles.css'), 'utf8');
const block = (sel: string) => { const i = css.indexOf(sel); return Object.fromEntries([...css.slice(i, css.indexOf('}', i)).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]!.trim()])); };
const own = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../themes/lazywhale/theme.json'), 'utf8'));
assert.deepEqual({ ...own.tokens.all, ...own.tokens.light }, block(':root {'), "its light tokens are styles.css :root");
assert.deepEqual(own.tokens.dark, block(':root[data-theme="dark"] {'), "its dark tokens are styles.css's dark block");
assert.deepEqual(block(':root:not([data-theme="light"]) {'), block(':root[data-theme="dark"] {'), "styles.css's two dark blocks are the same");
// Every token it defines is read by a rule (styles.css, a theme.css) or the page's code: none is left over.
const web = resolve(import.meta.dirname, '../../../web/src');
const readers = [css, readFileSync(resolve(import.meta.dirname, '../../../themes/lazywhale/theme.css'), 'utf8'),
  ...readdirSync(web, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(join(web, f), 'utf8'))].join('\n');
const unused = Object.keys({ ...own.tokens.all, ...own.tokens.light, ...own.tokens.dark }).filter((t) => !readers.includes(`var(${t})`) && !readers.includes(`'${t}'`));
assert.deepEqual(unused, [], 'every token is used');
assert.equal(v.themes[0]!.preview.light['--bg'], '#ffffff');
assert.equal(v.themes[0]!.preview.dark['--r-card'], '12px', 'a style shows its own shape in the preview');
assert.equal(v.themes[0]!.terminal.light.background, '#ffffff', 'a light terminal in light mode');

// 2.
const ownCss = th.css('lazywhale');
assert.match(ownCss, /:root\[data-mode="light"\] \{[^}]*--r-card: 0\.75rem;/);
assert.match(ownCss, /:root\[data-mode="light"\] \{[^}]*--term: #ffffff;/);
assert.match(ownCss, /:root\[data-mode="dark"\] \{[^}]*--term: #1e1e1e;/);
assert.match(ownCss, /lazywhale\/theme\.css[\s\S]*\.trow\.active/);
assert.match(ownCss, /\(lazywhale\)/);

// 3.
const put = (id: string, json: unknown, cssText?: string) => {
  mkdirSync(join(mine, id), { recursive: true });
  writeFileSync(join(mine, id, 'theme.json'), typeof json === 'string' ? json : JSON.stringify(json));
  if (cssText) writeFileSync(join(mine, id, 'theme.css'), cssText);
};
const ok = (id: string, extra: object = {}) => ({ schema: 'lazywhale.ui-theme', version: 1, id, name: id.toUpperCase(), ...extra });
put('ocean', ok('ocean', { extends: 'lazywhale', description: 'Blue', tokens: { light: { '--work': '#0369a1' }, dark: { '--work': '#7dd3fc' } } }), '.trow { outline: 0; }\n');
v = th.list();
const ocean = v.themes.find((t) => t.id === 'ocean')!;
assert.deepEqual([ocean.source, ocean.name, ocean.problem, ocean.preview.light['--work'], ocean.preview.light['--r-card']], ['yours', 'OCEAN', null, '#0369a1', '12px']);
assert.equal(ocean.terminal.dark.background, '#1e1e1e', "the base's terminal");
put('deep', ok('deep', { extends: 'ocean', tokens: { dark: { '--bg': '#000011' } } }), '.trow { opacity: 1; }\n');
assert.match(th.css('deep'), /:root\[data-mode="dark"\] \{[^}]*--bg: #000011;[^}]*--work: #7dd3fc;/, 'colors come through extends');
assert.match(th.css('deep'), /\(lazywhale → ocean → deep\)/);
assert.equal(v.themes.at(-1)!.id, 'ocean', 'yours after the built-in ones');
setSettings({ uiTheme: 'ocean' });
assert.equal(th.current(), 'ocean');
const oceanCss = th.css();
assert.ok(oceanCss.indexOf('lazywhale/theme.css') < oceanCss.indexOf('ocean/theme.css'), 'theme.css in extends order');
assert.match(oceanCss, /\(lazywhale → ocean\)/);
put('lazywhale', ok('lazywhale', { name: 'My Whale' }));
assert.deepEqual(th.list().themes.filter((t) => t.id === 'lazywhale').map((t) => [t.source, t.name]), [['yours', 'My Whale']], 'yours replaces the built-in one');
rmSync(join(mine, 'lazywhale'), { recursive: true });

// 4.
put('nojson', '{ broken');
put('badtoken', ok('badtoken', { tokens: { all: { color: 'red' } } }));
put('badvalue', ok('badvalue', { tokens: { all: { '--bg': 'red; } body { display: none' } } }));
put('badcolor', ok('badcolor', { terminal: { light: { background: 'url(x)' } } }));
put('badkey', ok('badkey', { terminal: { dark: { wallpaper: '#000' } } }));
put('badschema', { schema: 'x', version: 1 });
put('orphan', ok('orphan', { extends: 'nowhere' }));
put('loopa', ok('loopa', { extends: 'loopb' }));
put('loopb', ok('loopb', { extends: 'loopa' }));
put('BadName', ok('x'));
const problems = Object.fromEntries(th.list().themes.filter((t) => t.problem).map((t) => [t.id, t.problem]));
assert.match(problems.nojson!, /JSON/);
assert.match(problems.badtoken!, /not a CSS custom property/);
assert.match(problems.badvalue!, /not a plain CSS value/);
assert.match(problems.badcolor!, /not a color/);
assert.match(problems.badkey!, /not a terminal color/);
assert.match(problems.badschema!, /schema must be/);
assert.match(problems.orphan!, /extends "nowhere", which is not a style here/);
assert.match(problems.loopa!, /loops back/);
assert.ok(!('BadName' in problems) && !th.list().themes.some((t) => t.id === 'BadName'), 'a folder name that is not an id is ignored');
setSettings({ uiTheme: 'badvalue' });
assert.equal(th.current(), 'lazywhale', "a broken choice falls back to LazyWhale's");
assert.match(th.css('badvalue'), /cannot be used/);
assert.ok(!th.css().includes('body { display: none'), 'nothing of a broken style reaches the page');

// 5. A choice made after UI styles exist stays.
setSettings({ termTheme: 'lazywhale' });
assert.equal(getSettings().termTheme, 'lazywhale');

// 6.
const before = th.stamp();
const later = new Date(Date.now() + 5000);
utimesSync(join(mine, 'ocean', 'theme.css'), later, later);
assert.notEqual(th.stamp(), before);

// 7. The styles before this one are gone: whoever is on one moves to LazyWhale's, once; a style of your own may take the name later.
const moved = (uiTheme: string, first: boolean) => {
  const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', `
    const { kv } = await import('./src/db.ts');
    kv.set('settings', { uiTheme: '${uiTheme}' }); ${first ? "kv.set('settings:one-look', false);" : ''}
    console.log('look=' + (await import('./src/settings.ts')).getSettings().uiTheme); process.exit(0);`], { cwd: resolve(import.meta.dirname, '../..'), encoding: 'utf8' });
  return /look=(\S+)/.exec(out)?.[1];
};
for (const old of ['linear', 'classic', 'moss', 'whale', 'mac']) assert.equal(moved(old, true), 'lazywhale', old);
assert.equal(moved('ocean', true), 'ocean', 'your own style stays');
assert.equal(moved('mac', false), 'mac', 'only once');

console.log('themes: all passed');
process.exit(0);
