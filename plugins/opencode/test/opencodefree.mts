/*
 * OpenCode's real free models, without an account: the main chat's question and a task in its sandbox, each answered by the
 * real server, and the newer list of models. It only says so where there is no OpenCode of the tested version, or no network
 * was asked for. What it sends is made up.
 *   LAZYWHALE_TEST_ONLINE=1 npm test -- opencodefree
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^lazywhale(-dev)?$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const real = [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin'].map((d) => join(d, 'opencode')).find(existsSync);
if (!process.env.LAZYWHALE_TEST_ONLINE || !real || process.platform !== 'darwin') { console.log('skipped: it needs LAZYWHALE_TEST_ONLINE=1, a Mac and OpenCode'); process.exit(0); }

const began = Date.now(), step = (s: string) => console.log(`ok  ${s} (${Math.round((Date.now() - began) / 1000)} s)`);
async function until<T>(what: string, f: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) { const v = await f(); if (v) return v as NonNullable<T>; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 100)); }
}
const { config } = await import('../../../app/server/src/config.ts');
const root = realpathSync(mkdtempSync(join(homedir(), '.lw-free-test-'))), repo = join(root, 'ws');
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
mkdirSync(repo); execFileSync('git', ['init', '-q', '--bare', '-b', 'master', join(root, 'origin.git')]); git(repo, 'init', '-q', '-b', 'master');
writeFileSync(join(repo, 'a.txt'), 'one\n'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'one'); git(repo, 'remote', 'add', 'origin', join(root, 'origin.git')); git(repo, 'push', '-q', 'origin', 'master');
Object.assign(config.workspace, { repo, base: 'origin/master', taskRoot: join(root, 'tasks') });
const { db } = await import('../../../app/server/src/db.ts');
const sessions = await import('../../../app/server/src/sessions.ts');
const tasks = await import('../../../app/server/src/tasks.ts');
const x = await import('../../../app/server/src/core/executors.ts');
const ext = await import('../../../app/server/src/core/extensions.ts');
const inUse = await import('../../../app/server/src/core/inUse.ts');
const { askAi, clearAskHolds } = await import('../../../app/server/src/core/askAi.ts');
const { saveModel } = await import('../../../app/server/src/core/sessionModel.ts');
const { childPath } = await import('../../../app/server/src/sh.ts');
await (await import('../../../app/server/src/core/plugins.ts')).startPlugins((await import('../../../app/server/src/plugins/index.ts')).BUILT_IN);
await (await import('../../../app/server/src/core/modelPort.ts')).startModelPort();
ext.loadExtensions({ log: () => undefined, roots: [{ dir: join(config.root, 'plugins'), builtIn: true }], tune: { group: (id) => id, processEnv: { PATH: childPath, HOME: homedir(), TMPDIR: tmpdir() } } });
const web = Fastify();
(await import('../../../app/server/src/core/webGuard.ts')).installWebGuard(web, () => ({ allowedHosts: config.allowedHosts, observe: false }));
await web.register((await import('../../../app/server/src/mcpRoutes.ts')).mcpRoutes);
config.port = Number(new URL(await web.listen({ port: 0, host: '127.0.0.1' })).port);
const GO = 'opencode-go', FREE = 'opencode/deepseek-v4.1-flash-free';
try {
  ext.startExtensions();
  await until('the plugin', () => ext.extensionStatus().find((p) => p.id === 'lazywhale.opencode')?.state === 'running');
  const c = await x.agentCheck(GO);
  if (c.need) { console.log(`skipped: ${c.problem}`); process.exitCode = 0; } else {
    assert.deepEqual([c.ok, c.free, c.who], [true, true, undefined]);
    console.log('   models:', c.modelOptions!.map((o) => `${o.name}${o.standard ? ' (standard)' : ''}${o.note ? ' *' : ''}`).join(', '));
    assert.equal(c.modelOptions!.find((o) => o.standard)?.model, FREE);
    step('1. ready without an account');
    await inUse.use(GO, true);
    const sum = () => askAi({ prompt: 'What is 17 + 25? Answer with the number only.', worth: 'chat', timeoutMs: 60_000 });
    // The usual one may have nothing left for today: then another one that does not learn from what it is sent.
    const a = await sum().catch((e: Error) => {
      const other = c.modelOptions!.find((o) => !o.standard && !o.note);
      if (!other) throw e;
      console.log(`   ${e.message}\n   now with ${other.name}`);
      saveModel(GO, undefined, c.modelOptions!, { model: other.model, effort: '' }); clearAskHolds(); // as the page's route does
      return sum();
    });
    assert.match(String(a), /42/); step('2. a question is answered');
    const j = await askAi({ prompt: 'Name the capital of France.', worth: 'quick', timeoutMs: 60_000, schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } });
    assert.equal((j as { city: string }).city, 'Paris'); step('3. and one with a form to fill in');
    const t = await tasks.createBlankTask(GO);
    const s = await until('its session', () => sessions.sessionsForTask(t.id).find((w) => w.role === 'worker' && w.target), 60_000);
    const said = () => x.messagesOf(s.id).filter((m) => m.role === 'assistant').length, had = said();
    await sessions.sendMessage(s.id, 'Run this command in your shell, once: printf heron > bird.txt\nThen say done. Nothing else is needed.', { notify: false });
    await until('the file', () => existsSync(join(s.cwd, 'bird.txt')), 90_000);
    assert.equal(readFileSync(join(s.cwd, 'bird.txt'), 'utf8'), 'heron');
    await until('an answer', () => said() > had, 60_000); step('4. a task works in its sandbox');
    await tasks.teardown(t.id, { force: true });
    await until('the newer list', async () => { const now = await x.agentCheck(GO); return now.ok && now.modelOptions!.length !== c.modelOptions!.length ? now : null; }, 40_000)
      .then((n) => console.log('   models now:', n.modelOptions!.map((o) => o.name).join(', ')), () => console.log('   models now: as before'));
    console.log('opencode, free models: all passed');
  }
} catch (e) {
  console.log('talk:', JSON.stringify(db.prepare('SELECT role, text FROM session_messages ORDER BY at DESC LIMIT 5').all()).slice(0, 1500));
  throw e;
} finally {
  await ext.stopExtensions(); await web.close();
  try { execFileSync('tmux', ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* none */ }
  rmSync(root, { recursive: true, force: true });
}
process.exit(0);
