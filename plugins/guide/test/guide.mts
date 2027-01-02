// needs: {"config":{"signals":{"notify":false},"update":{"enabled":false}},"claude":"fake"}
/*
 * The setup guide (core/guide.ts, core/agentInstall.ts) on a home folder of its own, with a stand-in `claude`, agents
 * of test plugins and downloads that are played here; no network, no browser, nothing of this Mac's own agents:
 * 1. It is built in and on. It shows by itself only on a LazyWhale nobody has used, until it is finished or left, and
 *    not while its plugin is off.
 * 2. What a manifest may say on how to get an agent: https, the size, the sum and a file inside, or the plugin is not taken.
 * 3. An agent comes in: how far it is, the sum checked, unpacked, used through one link that a failed or stopped try
 *    leaves alone; a second press starts nothing; a newer version takes its place.
 * 4. What goes wrong is said in plain words: no connection, an error of the server, another file, too much of it.
 * 5. Claude Code: not there, its own installer run, a page instead of the installer, signed out, signed in; its first
 *    questions are marked as answered, and a file that is there keeps what it has.
 * 6. Each state of a plugin's agent, and its sign-in: its page opened only for who sits at this Mac.
 *
 *   npm test -- guide
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import type { AgentInstall } from '@lazywhale/plugin-sdk';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const FAKE = process.env.LAZYWHALE_CLAUDE;
if (!FAKE || !/claude/.test(FAKE) || FAKE.includes('.local/bin')) throw new Error('run with LAZYWHALE_CLAUDE set to a stand-in path whose name contains "claude"');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'lazywhale-guide-')));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
// Before anything is loaded: what Claude Code keeps in the home folder is this test's own.
process.env.HOME = join(root, 'home'); mkdirSync(process.env.HOME);

const step = (s: string) => console.log(`ok  ${s}`);
async function until<T>(what: string, f: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) { const v = await f(); if (v) return v as NonNullable<T>; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 30)); }
}
const sum = (b: Buffer, kind = 'sha512') => `${kind}-${createHash(kind).update(b).digest('base64')}`;

// ---------- two test agents ----------
const FLAGS = join(root, 'flags.json'), flags = (o: object) => writeFileSync(FLAGS, JSON.stringify(o));
flags({});
const pkg = (url: string, b: Buffer, file: string, kind?: string) => ({ url, bytes: b.length, integrity: sum(b, kind), file });
function packed(kind: 'tgz' | 'zip', file: string, body: Buffer): Buffer {
  const d = mkdtempSync(join(root, 'pack-'));
  mkdirSync(join(d, file, '..'), { recursive: true }); writeFileSync(join(d, file), body);
  execFileSync('/usr/bin/tar', [kind === 'zip' ? '-acf' : '-czf', join(d, `o.${kind}`), file], { cwd: d });
  return readFileSync(join(d, `o.${kind}`));
}
const prog = (v: string) => Buffer.from(`#!/bin/bash\necho ${v}\n`);
const ONE = packed('tgz', 'package/bin/pal.br', brotliCompressSync(prog('1.0.0'))), TWO = packed('zip', 'pal', prog('2.0.0'));
const install = (version: string, b: Buffer, file: string, url: string, kind?: string): AgentInstall => ({ version, command: 'get pal', arm64: pkg(url, b, file, kind), x64: pkg(url, b, file, kind) });
const first = install('1.0.0', ONE, 'package/bin/pal.br', 'https://pal.example/1.tgz'), second = install('2.0.0', TWO, 'pal', 'https://pal.example/2.zip', 'sha256');
function plugin(name: string, executor: object, code: string, second?: object) {
  const d = join(root, 'p', name); mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.11' }, lazywhale: { id: `test.${name}`, displayName: { en: name, zh: name }, description: { en: 'x', zh: 'x' }, activationEvents: ['onStartup'], permissions: ['executors.provide'], contributes: { executors: [executor, ...(second ? [second] : [])] } } }));
  writeFileSync(join(d, 'index.ts'), `import { definePlugin } from '@lazywhale/plugin-sdk';\nimport fs from 'node:fs';\nimport { join } from 'node:path';\nexport default definePlugin({ async activate(ctx) {\n  const flags = () => JSON.parse(fs.readFileSync(${JSON.stringify(FLAGS)}, 'utf8')), no = async () => { throw new Error('nothing here'); };\n${code}\n} });\n`);
}
plugin('pal', { id: 'pal', title: 'Pal', install: first }, `
  let at: any = { state: 'idle', url: null, error: null };
  ctx.executors.provide('pal', { launchSpec: no, open: no, send: no, interrupt: no, close: no,
    check: async () => flags().broken ? { ok: false, problem: 'It broke' } : !fs.existsSync(join(ctx.dataDir, 'bin/pal')) ? { ok: false, need: 'install', problem: 'No Pal' } : flags().old ? { ok: false, need: 'version', version: '0.1.0', problem: 'Old' } : flags().in ? { ok: true, version: '1.0.0' } : { ok: false, need: 'signIn', version: '1.0.0', problem: 'Signed out' },
    signIn: async (_h: any, act: string) => { if (act === 'start') at = flags().refuse ? { state: 'failed', url: null, error: 'Refused' } : { state: 'open', url: 'https://pal.example/in', error: null }; if (act === 'cancel') at = { state: 'idle', url: null, error: null }; return at; } } as any);
  ctx.executors.provide('paltoo', { launchSpec: no, open: no, send: no, interrupt: no, close: no, check: async () => fs.existsSync(join(ctx.dataDir, 'bin/pal')) ? { ok: true, version: '1.0.0' } : { ok: false, need: 'install', problem: 'No Pal' } } as any);`, { id: 'paltoo', title: 'Pal, another way', install: first });
// One that has neither a way to be fetched nor a sign-in of its own here.
plugin('bare', { id: 'bare', title: 'Bare' }, `
  ctx.executors.provide('bare', { launchSpec: no, open: no, send: no, interrupt: no, close: no, check: async () => flags().bare ?? { ok: false, need: 'install', problem: 'No Bare' } } as any);`);

const { config } = await import('../../../app/server/src/config.ts');
const { db, kv, now } = await import('../../../app/server/src/db.ts');
const ext = await import('../../../app/server/src/core/extensions.ts');
const G = await import('../../../app/server/src/core/guide.ts');
const X = await import('../../../app/server/src/core/executors.ts');
const I = await import('../../../app/server/src/core/agentInstall.ts');
const A = await import('../../../app/server/src/core/accounts.ts');
const { openers } = await import('../../../app/server/src/pages.ts');
const { getSettings, savePluginOn, setSettings } = await import('../../../app/server/src/settings.ts');
const { discover } = await import('../../../app/packages/plugin-host/src/manifest.ts');
await (await import('../../../app/server/src/core/plugins.ts')).startPlugins((await import('../../../app/server/src/plugins/index.ts')).BUILT_IN);
// The real agents would look at this Mac, so they stay off.
const on = (o: Record<string, boolean>) => { for (const [id, is] of Object.entries(o)) savePluginOn(id, is); };
on({ 'lazywhale.codex': false, 'lazywhale.opencode': false, 'lazywhale.grok': false, 'test.pal': true, 'test.bare': true });
ext.loadExtensions({ log: () => undefined, roots: [{ dir: join(config.root, 'plugins'), builtIn: true }, { dir: join(root, 'p'), builtIn: false }], tune: { group: (id) => id } });
ext.startExtensions();
const running = (id: string) => ext.extensionStatus().find((p) => p.id === id)?.state === 'running';
await until('the test plugins', () => running('test.pal') && running('test.bare'));
const agent = async (id: string) => (await G.guideState()).agents.find((a) => a.id === id)!;

// ---------- 1. when it shows by itself ----------
assert.equal(G.firstRun(), true, 'a new LazyWhale');
await ext.setPluginOn('lazywhale.guide', false);
assert.equal(G.firstRun(), false, 'off, it does not show');
await ext.setPluginOn('lazywhale.guide', true); await until('the guide again', () => G.firstRun());
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-1', 1, 'a', 'a', 'quick', 'sleeping', ?, ?)").run(now(), now());
assert.equal(G.firstRun(), false, 'one that is used is not new');
db.exec("DELETE FROM tasks WHERE id = 'M-1'"); assert.equal(G.firstRun(), true);
await G.guideDone(); assert.equal(G.firstRun(), false, 'once is enough'); assert.ok(kv.get('guide.seen'));
// From the start, with what is there kept: as on a new one until it is finished.
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-1', 1, 'a', 'a', 'quick', 'sleeping', ?, ?)").run(now(), now());
G.guideAgain(); assert.equal(G.firstRun(), true); assert.equal(await G.guideFirst(), true);
await G.guideDone(); assert.equal(G.firstRun(), false); assert.ok(db.prepare("SELECT 1 FROM tasks WHERE id = 'M-1'").get(), 'the tasks stay');
// A used one where nothing can do any work shows it too; left like that, it comes back only after something could.
{
  const was = config.claude, real = A.outsideAccounts.status; let who: { signedIn: boolean } = { signedIn: true };
  A.outsideAccounts.status = (async () => who) as never;
  config.claude = process.execPath; kv.set('guide.left', null);
  assert.deepEqual([await X.claudeNeeds(), await G.guideFirst()], [null, false]);
  config.claude = '/nowhere/claude'; assert.deepEqual([await X.claudeNeeds(), await G.guideFirst()], ['install', true]);
  await G.guideDone(); assert.equal(await G.guideFirst(), false, 'left like that');
  config.claude = process.execPath; assert.equal(await G.guideFirst(), false); config.claude = '/nowhere/claude'; assert.equal(await G.guideFirst(), true, 'gone again');
  config.claude = process.execPath; who = { signedIn: false }; assert.deepEqual([await X.claudeNeeds(), await G.guideFirst()], ['signIn', true]);
  who = { signedIn: true }; flags({ in: true }); await ext.setPluginOn('test.pal', true);
  config.claude = was; A.outsideAccounts.status = real; flags({}); kv.set('guide.left', null); db.exec("DELETE FROM tasks WHERE id = 'M-1'");
}
step('1. it shows by itself on a new LazyWhale, once, when asked to start over, and when nothing can work');

// ---------- 2. the manifest ----------
{
  const problemOf = (i: unknown) => {
    const dir = mkdtempSync(join(root, 'm-')), d = join(dir, 'x'); mkdirSync(d);
    writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.11' }, lazywhale: { id: 'test.x', displayName: { en: 'x', zh: 'x' }, description: { en: 'x', zh: 'x' }, permissions: ['executors.provide'], contributes: { executors: [{ id: 'x', title: 'X', install: i }] } } }));
    writeFileSync(join(d, 'index.ts'), '');
    return discover([{ dir, builtIn: false }])[0]?.problem ?? null;
  };
  const but = (o: object) => ({ ...first, arm64: { ...first.arm64, ...o } });
  assert.equal(problemOf(first), null); assert.equal(problemOf(second), null);
  for (const [why, bad] of Object.entries({
    http: but({ url: 'http://pal.example/1.tgz' }), 'no archive': but({ url: 'https://pal.example/1.sh' }), 'no size': but({ bytes: 0 }), 'no sum': but({ integrity: '' }), 'a weak sum': but({ integrity: 'md5-abc' }),
    outside: but({ file: '../../pal' }), absolute: but({ file: '/bin/pal' }), 'a version that is a path': { ...first, version: '../1' }, 'one kind of Mac only': { ...first, x64: undefined }, 'no command': { ...first, command: '' },
  })) assert.ok(problemOf(bad), why);
  step('2. a manifest names what is fetched in full, or is not taken');
}

// ---------- 3 and 4. an agent comes in ----------
{
  const dir = ext.agentPlugins().find((a) => a.id === 'pal')!.dir, bin = join(dir, 'bin/pal');
  let asked = 0, go: (() => void) | null = null;
  const answer = (b: Buffer, o: { hold?: boolean; status?: number } = {}) => { I.outsideInstall.get = async (_u, signal) => {
    asked++;
    const half = b.length >> 1;
    return new Response(new ReadableStream({ async start(c) {
      c.enqueue(new Uint8Array(b.subarray(0, half)));
      if (o.hold) await new Promise<void>((r) => { go = r; signal.addEventListener('abort', () => { c.error(new Error('stopped')); r(); }, { once: true }); });
      if (!signal.aborted) { c.enqueue(new Uint8Array(b.subarray(half))); c.close(); }
    } }), { status: o.status ?? 200 });
  }; };
  const over = (id: string) => until('the install to end', () => { const j = I.installing(id); return !j || j.error ? { error: j?.error ?? null } : null; });
  const left = () => existsSync(join(dir, 'program')) ? readdirSync(join(dir, 'program')).sort() : [];
  const runs = () => execFileSync(bin, { encoding: 'utf8' }).trim();

  assert.deepEqual(((a) => [a.state, a.tested, a.bytes, a.command, a.work])(await agent('pal')), ['install', '1.0.0', ONE.length, 'get pal', null]);
  answer(ONE, { hold: true });
  G.guideInstall('pal'); G.guideInstall('pal');
  const w = await until('how far it is', async () => { const x = (await G.guideWork()).pal; return x?.percent ? x : null; });
  assert.ok(w.doing === 'install' && w.percent! > 20 && w.percent! < 80, JSON.stringify(w)); assert.equal(asked, 1, 'a second press starts nothing');
  await G.guideCancel('pal'); assert.equal((await G.guideWork()).pal, null);
  await until('nothing of it to be left', () => !left().length); assert.ok(!existsSync(bin), 'stopped: nothing is there');
  go = null; answer(ONE, { hold: true }); G.guideInstall('pal'); (await until('it to wait', () => go) as () => void)();
  assert.equal((await over('pal')).error, null); assert.equal(runs(), '1.0.0', 'unpacked, from a packed file'); assert.deepEqual(left(), ['1.0.0']);
  assert.match(readlinkSync(bin), /^\.\.\//, 'a link inside its own folder');
  // Two agents that are one program: pressed on either, it is the one install, and both show it.
  rmSync(bin); rmSync(join(dir, 'program'), { recursive: true }); go = null; asked = 0; answer(ONE, { hold: true });
  G.guideInstall('paltoo'); await until('it to wait', () => go); G.guideInstall('pal');
  const both = await G.guideWork(); assert.ok(both.pal?.doing === 'install' && both.paltoo?.doing === 'install', JSON.stringify(both)); assert.equal(asked, 1, 'fetched once');
  await G.guideCancel('pal'); assert.equal((await G.guideWork()).paltoo, null, 'stopped for both'); await until('nothing of it to be left', () => !left().length);
  go = null; answer(ONE, { hold: true }); G.guideInstall('paltoo'); (await until('it to wait', () => go) as () => void)(); assert.equal((await over('pal')).error, null);
  assert.equal(runs(), '1.0.0'); assert.equal((await agent('paltoo')).state, 'ready');

  // What goes wrong, with one that works there already.
  const fails = async (i: AgentInstall, want: RegExp) => { I.installAgent('pal', i, dir, () => undefined); const { error } = await over('pal'); assert.match(error ?? 'nothing', want); assert.equal(runs(), '1.0.0', 'the one before still works'); assert.deepEqual(left(), ['1.0.0']); };
  answer(Buffer.concat([TWO.subarray(0, TWO.length - 1), Buffer.from('x')])); await fails(second, /not the expected file/);
  assert.match((await agent('pal')).work!.error!, /not the expected file/, 'the page shows it'); await G.guideCancel('pal'); assert.equal((await agent('pal')).work, null, 'and it can be put away');
  answer(Buffer.concat([TWO, Buffer.alloc(5000)])); await fails(second, /not the expected file/);
  answer(TWO, { status: 503 }); await fails(second, /503/);
  I.outsideInstall.get = async () => { throw new TypeError('fetch failed'); }; await fails(second, /internet connection/);
  const junk = Buffer.from('not an archive at all'); answer(junk); await fails(install('2.0.0', junk, 'pal', 'https://pal.example/2.zip'), /could not be unpacked/);
  answer(TWO); await fails(install('2.0.0', TWO, 'other', 'https://pal.example/2.zip'), /not the expected file/);
  answer(TWO); I.installAgent('pal', second, dir, () => undefined); assert.equal((await over('pal')).error, null); assert.equal(runs(), '2.0.0', 'the newer one is used');
  step('3. an agent comes in whole or not at all, and a newer one takes its place');
  step('4. what goes wrong is said, and the one before still works');
}

// ---------- 5. Claude Code ----------
{
  const json = join(process.env.HOME!, '.claude.json'), IN = join(root, 'in'), how = () => readFileSync(join(root, 'how'), 'utf8').trim();
  const CLAUDE = `#!/bin/bash
case "$*" in
  --version) [ -e '${root}/dead' ] && { echo "bad image" >&2; exit 1; }; echo "2.1.358 (Claude Code)";;
  "auth status"*) [ -e '${IN}' ] && echo '{"loggedIn":true,"email":"sam@example.com"}' || echo '{"loggedIn":false}';;
  "auth login"*) echo "\${BROWSER:-opens}" > '${root}/how'; echo "https://claude.ai/oauth/authorize?x=1"; read -r code; [ "$code" = good-code ] && touch '${IN}';;
esac
`;
  const text = (s: string) => { I.outsideInstall.get = async () => new Response(s); };
  const over = () => until('the installer', () => { const j = I.installing('claude'); return !j || j.error ? { error: j?.error ?? null } : null; });
  const page = () => until('the page to sign in on', async () => { const x = (await agent('claude')).work; return x?.url ? x : null; });
  rmSync(FAKE, { force: true });
  const a = await agent('claude');
  assert.deepEqual([a.state, a.plugin, a.canSignIn], ['install', null, true]); assert.match(a.command!, /^curl -fsSL https:\/\/claude\.ai\/install\.sh/);
  text('<html>not available in your region</html>'); G.guideInstall('claude'); assert.match((await over()).error!, /may not be offered in this country/);
  // Sent on to somewhere else: not run. To another address of theirs: run.
  let ran = 0; I.outsideInstall.claude = () => { ran++; return spawn('/bin/bash', ['-c', 'echo stop >&2; exit 3']); };
  const from = (url: string) => { I.outsideInstall.get = async () => Object.defineProperty(new Response('#!/bin/bash\n'), 'url', { value: url }); };
  for (const url of ['https://example.com/bootstrap.sh', 'http://claude.ai/install.sh', 'https://claude.ai.example.com/x', 'https://notclaude.ai/x']) { from(url); G.guideInstall('claude'); assert.match((await over()).error!, /own address/, url); }
  assert.equal(ran, 0);
  from('https://downloads.claude.ai/claude-code-releases/bootstrap.sh'); G.guideInstall('claude'); assert.match((await over()).error!, /stop/); assert.equal(ran, 1);
  I.outsideInstall.claude = (s) => { const p = spawn('/bin/bash', ['-s'], { stdio: ['pipe', 'pipe', 'pipe'], detached: true }); p.stdin.end(s); return p; };
  text('#!/bin/bash\necho "no room on the disk" >&2; exit 3\n'); G.guideInstall('claude'); assert.match((await over()).error!, /no room on the disk/);
  text(`#!/bin/bash\ncat > '${FAKE}' <<'X'\n${CLAUDE}X\nchmod +x '${FAKE}'\n`); G.guideInstall('claude'); assert.equal((await over()).error, null);
  assert.deepEqual(((x) => [x.state, x.version])(await agent('claude')), ['signIn', '2.1.358']);

  // Away from this Mac no browser opens here; at it, Claude Code opens it itself.
  await G.guideSignIn('claude', false); await page(); assert.equal(how(), 'true');
  await G.guideCancel('claude'); assert.equal((await agent('claude')).work, null);
  await G.guideSignIn('claude', true); const at = await page();
  assert.deepEqual([at.doing, at.url], ['signIn', 'https://claude.ai/oauth/authorize?x=1']); assert.equal(how(), 'opens');
  assert.ok(!existsSync(json), 'signed out, its own first start is not touched');
  A.enterCode('good-code');
  const r = await until('signed in', async () => { const x = await agent('claude'); return x.state === 'ready' && !x.work ? x : null; });
  assert.equal(r.who, 'sam@example.com');
  assert.deepEqual(JSON.parse(readFileSync(json, 'utf8')), { hasCompletedOnboarding: true });
  for (const had of ['{"theme":"dark","hasCompletedOnboarding":false}', 'not json', '[]']) { writeFileSync(json, had); G.pastFirstStart(json); assert.equal(readFileSync(json, 'utf8'), had, 'left as it is'); }
  writeFileSync(json, '{"theme":"dark"}'); G.pastFirstStart(json); assert.deepEqual(JSON.parse(readFileSync(json, 'utf8')), { theme: 'dark', hasCompletedOnboarding: true });
  writeFileSync(join(root, 'dead'), ''); assert.match((await agent('claude')).problem!, /does not start: bad image/); rmSync(join(root, 'dead'));
  step('5. Claude Code: fetched, signed in, and past its own first questions');
}

// ---------- 6. the agents of plugins ----------
{
  const opened: string[] = []; openers.browse = async (u) => { opened.push(u); };
  // What an agent said is kept for half a minute when it was well.
  const is = (id: string, o: object, state: string) => { flags(o); return until(`${id}: ${state}`, async () => { const a = await agent(id); return a.state === state ? a : null; }, 40_000); };
  assert.equal((await is('pal', {}, 'signIn')).canSignIn, true);
  await G.guideSignIn('pal', false); assert.deepEqual(opened, [], 'from a phone nothing opens here'); assert.equal((await agent('pal')).work?.url, 'https://pal.example/in');
  await G.guideSignIn('pal', true); assert.deepEqual(opened, ['https://pal.example/in']);
  await G.guideCancel('pal'); assert.equal((await agent('pal')).work, null);
  flags({ refuse: true }); await G.guideSignIn('pal', true); assert.equal((await agent('pal')).work?.error, 'Refused'); await G.guideCancel('pal');
  const old = await is('pal', { old: true }, 'version'); assert.deepEqual([old.version, old.tested], ['0.1.0', '1.0.0']);
  assert.equal((await is('pal', { broken: true }, 'problem')).problem, 'It broke');
  await is('bare', {}, 'none'); assert.throws(() => G.guideInstall('bare'), /cannot be installed/);
  assert.equal((await is('bare', { bare: { ok: false, need: 'signIn', problem: 'x' } }, 'signIn')).canSignIn, false, 'one that is signed in elsewhere has no button');
  assert.deepEqual(((a) => [a.version, a.problem])(await is('pal', { in: true }, 'ready')), ['1.0.0', null]);
  await ext.setPluginOn('test.pal', false); assert.equal((await agent('pal')).state, 'off');
  assert.throws(() => G.guideInstall('nobody'), /No agent nobody/); await assert.rejects(G.guideSignIn('nobody', true), /No agent nobody/);
  step('6. each agent says what it needs, and its sign-in opens only where the user sits');
}
console.log('all passed');
process.exit(0);
