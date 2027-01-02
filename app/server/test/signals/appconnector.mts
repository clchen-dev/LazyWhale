/*
 * Apps read by a plugin (core/appConnectors.ts, plugins/github), on a throwaway data folder, with a stand-in for gh and
 * a connector plugin written here in a real plugin process; no network.
 * 1. GitHub's look: the first is a baseline; then new requests, gone ones and notifications; ids stay the same when a
 *    look is done again from the same place.
 * 2. Where the old reader had got to is taken over: nothing that was there before is brought again.
 * 3. The place moves only with the stored messages: a look whose result is not stored is done again from the old one.
 * 4. A plugin that throws, gives a broken message, or is off: the look fails with why, and the place stays.
 * 5. A look that is stopped is told so in the plugin.
 *
 *   npm test -- appconnector
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-appc-'));
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ voice: { enabled: false }, signals: { notify: false }, plugins: { voice: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
const step = (s: string) => console.log(`ok  ${s}`);

// ----- 1. GitHub's own look -----
const { look, default: plugin } = await import('../../../../plugins/github/src/index.ts');
assert.equal(typeof plugin.activate, 'function');
const pr = (n: number, title = `Fix ${n}`) => ({ number: n, title, url: `https://github.com/o/r/pull/${n}`, updatedAt: '2026-12-31T01:00:00Z', createdAt: '2026-12-30T01:00:00Z', author: { login: 'ann' }, repository: { nameWithOwner: 'o/r' } });
let prs = [pr(1)], notes: object[] = [];
const asked: string[] = [];
let said = 'please look, @mia', later: object[] = [];
const gh = async (args: string[]) => {
  asked.push(args.join(' '));
  if (args[0] === 'search') return JSON.stringify(prs);
  if (args[1]!.startsWith('/notifications')) return JSON.stringify(notes);
  if (args[1] === 'user') return JSON.stringify({ login: 'Mia' });
  if (args[1]!.includes('/comments?since=')) return JSON.stringify(later);
  return JSON.stringify({ body: said, user: { login: 'bob' }, html_url: 'https://github.com/o/r/pull/9#c1' });
};
const l = (_zh: string, en: string) => en;
const first = await look(l, null, undefined, gh);
assert.deepEqual([first.baseline, first.messages.length, first.openReviews!.length], [true, 1, 1]);
prs = [pr(2, '[ABC-7] Port'), pr(3, '[ABC-7] Port too')];
notes = [{ id: '55', reason: 'mention', updated_at: '2026-12-31T02:00:00Z', subject: { title: 'Nine', url: 'https://api.github.com/repos/o/r/pulls/9', latest_comment_url: 'https://api.github.com/x', type: 'PullRequest' }, repository: { full_name: 'o/r' } }, { id: '56', reason: 'subscribed', updated_at: 'x', subject: {}, repository: {} }];
const at = first.state as { notesFrom: string };
const second = await look(l, first.state as never, undefined, gh);
assert.deepEqual(second.messages.map((m) => [m.kind, m.sourceKey, m.author]), [['review_request', 'review:ABC-7', 'ann'], ['review_request', 'review:ABC-7', 'ann'], ['mention', 'gh:o/r#9', 'bob']]);
assert.deepEqual(second.handled, [{ kind: 'review-gone', url: 'https://github.com/o/r/pull/1' }]);
assert.ok(asked.some((a) => a.includes(`since=${encodeURIComponent(at.notesFrom)}`)), 'notifications from where the last look ended');
assert.deepEqual((await look(l, first.state as never, undefined, gh)).messages.map((m) => m.id), second.messages.map((m) => m.id), 'the same ids when done again');
assert.equal((await look(l, second.state as never, undefined, gh)).messages.filter((m) => m.kind === 'review_request').length, 0);
// GitHub keeps the reason "mention" on a thread: only a comment that names you is one.
const kinds = async () => (await look(l, first.state as never, undefined, gh)).messages.filter((m) => m.sourceKey === 'gh:o/r#9').map((m) => [m.kind, m.text]);
said = 'merged, thanks'; assert.deepEqual(await kinds(), [['pr_activity', 'merged, thanks']]);
said = 'for @mia-two and me@mia.example'; assert.equal((await kinds())[0]![0], 'pr_activity', 'another name');
later = [{ body: '@Mia can you check?', user: { login: 'cy' } }, { body: said, user: { login: 'bob' } }];
assert.deepEqual(await kinds(), [['mention', '@Mia can you check?']], 'named a comment earlier, since the last look');
step('1. GitHub: baseline, new, gone, the same ids again');

// ----- the rest, through a plugin process -----
const d = join(tmp, 'p', 'github');
mkdirSync(d, { recursive: true });
writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'g', version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.4' }, lazywhale: { id: 'test.g', displayName: { en: 'g', zh: 'g' }, description: { en: '', zh: '' }, permissions: ['connectors.provide', 'apps.read'], contributes: { connectors: [{ id: 'github', title: 'G' }] } } }));
writeFileSync(join(d, 'index.ts'), `import { definePlugin } from '@lazywhale/plugin-sdk';
import { appendFileSync, readFileSync } from 'node:fs';
export default definePlugin({ activate(ctx) {
  ctx.connectors.provide('github', {
    test: async () => ({ account: 'octo-test' }),
    look: async (state, signal) => {
      const mode = readFileSync(${JSON.stringify(join(tmp, 'mode'))}, 'utf8');
      appendFileSync(${JSON.stringify(join(tmp, 'log'))}, JSON.stringify(state) + '\\n');
      if (mode === 'throw') throw new Error('gh: no network');
      if (mode === 'other') await ctx.apps.ask('gmail', 'what is new?');
      if (mode === 'none') await ctx.apps.ask('github', 'what is new?');
      if (mode === 'wait') await new Promise((_, no) => signal.addEventListener('abort', () => { appendFileSync(${JSON.stringify(join(tmp, 'log'))}, '"stopped"\\n'); no(new Error('stopped')); }));
      const n = (state?.n ?? 0) + 1;
      const m = { id: 'gh:t:' + n, kind: mode === 'bad' ? 'gossip' : 'mention', title: 'T' + n, text: '', url: mode === 'link' ? 'javascript:alert(1)' : 'https://x.y/' + n, author: 'a', at: '2026-12-31T00:00:00Z', sourceKey: null };
      return { messages: [m], baseline: !state, state: { n }, openReviews: [] };
    },
  });
} });
`);
const mode = (m: string) => writeFileSync(join(tmp, 'mode'), m);
mode('ok');
const seen = async () => (await import('node:fs')).readFileSync(join(tmp, 'log'), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
const { db, kv } = await import('../../src/db.ts');
// The real GitHub plugin's old cursors, as the reader inside the server left them.
kv.set('signals.github.reviewSeen', ['u1']); kv.set('signals.github.reviewSeenAt', '2026-12-30T00:00:00Z'); kv.set('signals.github.notifCursor', '2026-12-30T00:00:01Z');
const x = await import('../../src/core/extensions.ts');
const { connectorOn, lookAt, whoAt } = await import('../../src/core/appConnectors.ts');
const { ingest } = await import('../../src/plugins/watchers/watchers.ts');
assert.equal(connectorOn('github'), false);
await assert.rejects(lookAt('github'), /plugin is off|插件关着/);
x.loadExtensions({ log: () => undefined, roots: [{ dir: join(tmp, 'p'), builtIn: false }] });
x.startExtensions();
try {
  // 2.
  assert.equal(connectorOn('github'), true);
  const a = await lookAt('github');
  assert.deepEqual((await seen()).at(-1), { seen: ['u1'], seenAt: '2026-12-30T00:00:00Z', notesFrom: '2026-12-30T00:00:01Z' });
  assert.equal(a.baseline, false);
  step('2. the old place is taken over');

  // 3.
  await lookAt('github');
  assert.ok('seen' in (await seen()).at(-1), 'nothing was stored: from the old place again');
  assert.equal(ingest('github', a), 1);
  assert.equal(ingest('github', a), 0, 'the same messages count once');
  const b = await lookAt('github');
  assert.deepEqual([(await seen()).at(-1), b.signals[0]!.id, b.signals[0]!.source], [{ n: 1 }, 'gh:t:2', 'github']);
  step('3. the place moves with the stored messages');

  // 4.
  const place = JSON.stringify(kv.get('connector.github'));
  mode('throw'); await assert.rejects(lookAt('github'), /no network/);
  mode('bad'); await assert.rejects(lookAt('github'), /known kind/);
  mode('other'); await assert.rejects(lookAt('github'), /gmail is not an app of test\.g/, 'a plugin reads no app but its own');
  mode('none'); await assert.rejects(lookAt('github'), /does not read github for a plugin/);
  mode('link'); assert.equal((await lookAt('github')).signals[0]!.url, null, 'only web links are kept');
  assert.equal(JSON.stringify(kv.get('connector.github')), place);
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM signals WHERE id LIKE 'gh:t:%'").get() as { c: number }).c, 1);
  assert.equal(await whoAt('github'), 'octo-test');
  await x.setPluginOn('test.g', false);
  assert.equal(connectorOn('github'), false);
  await assert.rejects(lookAt('github'), /plugin is off|插件关着/);
  await x.setPluginOn('test.g', true);
  step('4. a failed look changes nothing');

  // 5.
  mode('wait');
  const ac = new AbortController();
  const p = lookAt('github', { signal: ac.signal, attempt: 1 });
  p.catch(() => undefined);
  for (let i = 0; i < 50 && (await seen()).length < 11; i++) await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  await assert.rejects(p);
  for (let i = 0; i < 50 && (await seen()).at(-1) !== 'stopped'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await seen()).at(-1), 'stopped');
  step('5. a stopped look is stopped in the plugin too');
} finally { await x.stopExtensions(); rmSync(tmp, { recursive: true, force: true }); }
process.exit(0);
