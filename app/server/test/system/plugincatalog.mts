/*
 * The search for plugins on GitHub (app/server/src/core/pluginCatalog.ts), with a stand-in for GitHub that serves this
 * folder's own plugins; nothing leaves this Mac.
 * 1. Every plugin here is found with its name, tags, kind, version, permissions and the address at that commit; only
 *    manifests and languages are fetched, never code.
 * 2. Words are searched in every language, in tags and kinds; all of them must be there.
 * 3. Asked again at once: no request. Later, the same commit: one request, the files are not fetched again.
 * 4. No network, a limit, a wrong answer, a cut list: the last list stays, with the reason; a failure is not asked
 *    again at once unless the user says so. A new start reads the kept list.
 * 5. A package.json that is no plugin or is broken is left out; one for a newer LazyWhale is shown as not fitting.
 * 6. No plugins on the branch: an empty list, no error.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<{}> npx tsx app/server/test/system/plugincatalog.mts
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const { config } = await import('../../src/config.ts');
assert.ok(process.env.LAZYWHALE_DATA && !config.dataDir.endsWith('/state/lazywhale'), 'a throwaway data folder');
const { catalogForTest, pluginCatalog, REPO } = await import('../../src/core/pluginCatalog.ts');
const { matches } = await import('../../../web/src/lib/pluginMatch.ts');
const { PERMISSIONS } = await import('@lazywhale/plugin-sdk');

const dir = [resolve(import.meta.dirname, '../../../plugins'), resolve(import.meta.dirname, '../../../../plugins')].find((d) => { try { return statSync(join(d, 'jira/package.json')).isFile(); } catch { return false; } })!;
const files = new Map<string, string>();
for (const p of readdirSync(dir, { recursive: true, encoding: 'utf8' })) if (!p.includes('node_modules') && statSync(join(dir, p)).isFile()) files.set(`plugins/${p}`, '');
const body = (p: string) => files.get(p) || readFileSync(join(dir, p.slice('plugins/'.length)), 'utf8');

let sha = 'a'.repeat(40), mode: 'ok' | 'offline' | 'limit' | 'html' | 'cut' = 'ok', asked: string[] = [];
const github = async (url: string): Promise<Response> => {
  asked.push(url);
  if (mode === 'offline') throw new TypeError('fetch failed');
  if (mode === 'limit') return new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
  if (mode === 'html') return new Response('<html>');
  if (url.endsWith('/commits/main')) return Response.json({ sha, commit: { committer: { date: '2027-01-01T00:00:00Z' } } });
  if (url.includes('/git/trees/')) return Response.json({ truncated: mode === 'cut', tree: [...files.keys()].map((path) => ({ path, type: 'blob', size: 100 })) });
  const path = url.split(`/${sha}/`)[1]!;
  return files.has(path) ? new Response(body(path)) : new Response('', { status: 404 });
};
const later = (ms: number) => { const now = Date.now; Date.now = () => now() + ms; return () => { Date.now = now; }; };
catalogForTest(github);

// 1
let c = await pluginCatalog();
assert.equal(c.problem, null); assert.equal(c.commit, sha); assert.equal(c.repo, REPO);
assert.equal(c.plugins.length, readdirSync(dir).filter((d) => files.has(`plugins/${d}/package.json`)).length);
assert.ok(c.plugins.length >= 15);
for (const p of c.plugins) {
  assert.ok(p.name.en && p.name.zh && p.description.en && p.description.zh, `${p.id}: both languages`);
  assert.ok(p.tags.length, `${p.id}: has tags ("keywords" in its package.json)`); assert.ok(p.fits, `${p.id} fits`);
  for (const x of p.permissions) assert.ok(x in PERMISSIONS, `${p.id}: ${x}`);
  assert.match(p.url, new RegExp(`^https://github\\.com/${REPO}/tree/${sha}/plugins/[a-z-]+$`));
}
assert.ok(asked.every((u) => /\/commits\/main$|\/git\/trees\/|\/plugins\/[a-z-]+\/(package|languages\/[a-z-]+)\.json$/.test(u)), 'only manifests and languages');
const by = (id: string) => c.plugins.find((p) => p.id.endsWith(`.${id}`))!;
assert.ok(by('codex').kinds.includes('agent') && by('jira').kinds.includes('connector'));

// 2
const find = (w: string, kinds: string[] = []) => c.plugins.filter((p) => matches(p, w, kinds)).map((p) => p.id.split('.')[1]);
assert.deepEqual(find('atlassian tickets'), ['jira']); assert.ok(find('ATLASSIAN').includes('confluence'));
assert.deepEqual(find('atlassian nothing-like-it'), []); assert.equal(find('  ').length, c.plugins.length);
assert.ok(find(by('voice').name.zh!).includes('voice'), 'found by its Chinese name'); assert.equal(find('编程', ['编程 Agent']).length, c.plugins.length);

// 3
asked = []; await pluginCatalog(); assert.deepEqual(asked, []);
let back = later(11 * 60_000); await pluginCatalog(); assert.equal(asked.length, 1); back();

// 4
for (const [m, problem] of [['offline', 'offline'], ['limit', 'limit'], ['html', 'answer']] as const) {
  catalogForTest(github); mode = m; asked = []; back = later(30 * 60_000);
  const r = await pluginCatalog();
  assert.equal(r.problem, problem); assert.equal(r.commit, sha); assert.equal(r.plugins.length, c.plugins.length); assert.ok(r.at);
  const n = asked.length; assert.equal((await pluginCatalog()).problem, problem); assert.equal(asked.length, n, 'not asked again at once');
  await pluginCatalog(true); assert.ok(asked.length > n, 'asked when the user says so');
  mode = 'ok'; assert.equal((await pluginCatalog(true)).problem, null); back();
}
const old = sha; sha = 'b'.repeat(40); mode = 'cut'; back = later(60 * 60_000);
let r = await pluginCatalog(true); assert.equal(r.problem, 'answer'); assert.equal(r.commit, old, 'part of a list is not shown'); mode = 'ok';

// 5
files.set('plugins/broken/package.json', '{'); files.set('plugins/other/package.json', '{"name":"x"}'); files.set('plugins/Odd Name/package.json', '{}');
const later5 = { name: 'x', version: '9.0.0', keywords: ['new', 7, '<b>'], engines: { lazywhale: '^99.0.0' }, lazywhale: { id: 'some.later', displayName: { en: 'Later' }, description: { en: 'Later' }, permissions: ['not.known', 5], contributes: { connectors: 'no list' } } };
files.set('plugins/later/package.json', JSON.stringify(later5));
c = await pluginCatalog(true); assert.equal(c.commit, sha); assert.equal(c.problem, null);
assert.ok(!c.plugins.some((p) => /broken|other/.test(p.id)));
assert.deepEqual([by('later').fits, by('later').tags, by('later').permissions, by('later').kinds], [false, ['new'], ['not.known'], []]);

// 6, and a kept file that cannot be read
files.clear(); files.set('README.md', 'x'); sha = 'c'.repeat(40);
writeFileSync(join(config.dataDir, 'plugin-catalog.json'), 'broken'); catalogForTest(github);
r = await pluginCatalog(); assert.equal(r.problem, null); assert.deepEqual(r.plugins, []); assert.equal(r.commit, sha);
writeFileSync(join(config.dataDir, 'plugin-catalog.json'), 'broken'); catalogForTest(github); mode = 'offline';
r = await pluginCatalog(); assert.deepEqual([r.problem, r.commit, r.plugins.length], ['offline', null, 0]);
back();
console.log('ok plugincatalog');
process.exit(0);
