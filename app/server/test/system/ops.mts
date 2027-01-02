/*
 * The operating base (docs/PLUGINS.md), on a throwaway
 * data folder; no model, no network, no server:
 * 1. Watch-only mode lets through only programs that read: the allow-list, case by case.
 * 2. The settings check finds wrong kinds, values outside their set, unknown keys (with the closest real name) and
 *    paths that do not exist, and accepts the example settings file.
 * 3. A plugin that needs another plugin, or a setting, does not start without it; the tools and cards of a plugin
 *    that is not running are reported as off; in watch-only mode only plugins marked for it start.
 * 4. The doctor report adds it up.
 * 5. Large files are read without blocking: lines, head, tail.
 *
 *   D=$(mktemp -d); echo '{"signals":{"notify":false}}' > $D/c.json
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-ops LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/system/ops.mts
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { observeRefusal, observeAllows } = await import('../../src/core/observe.ts');
const { checkConfig } = await import('../../src/core/configSchema.ts');
const plugins = await import('../../src/core/plugins.ts');
const { fileLines, fileHead, fileTail } = await import('../../src/core/fileLines.ts');

// ---------- 1. watch only ----------
assert.equal(config.observe, false);
assert.equal(observeRefusal('git', ['push']), null, 'outside watch-only mode nothing is refused');
const ok = (cmd: string, args: string[]) => assert.equal(observeRefusal(cmd, args, true), null, `${cmd} ${args.join(' ')} only reads`);
const no = (cmd: string, args: string[]) => assert.ok(observeRefusal(cmd, args, true), `${cmd} ${args.join(' ')} could change something`);
ok('git', ['status', '--porcelain']);
ok('git', ['-C', '/x', 'log', '--oneline', '-3']);
ok('git', ['-c', 'core.fsmonitor=false', 'rev-parse', 'HEAD']);
ok('git', ['branch', '--show-current']);
ok('git', ['worktree', 'list', '--porcelain']);
ok('git', ['config', '--get', 'user.email']);
no('git', ['push', 'origin', 'x']);
no('git', ['-C', '/x', 'fetch', '--quiet', 'origin']);
no('git', ['worktree', 'add', '-B', 'lazywhale/M-1', '/x']);
no('git', ['reset', '--hard', 'HEAD~1']);
no('git', ['config', 'user.email', 'a@b.c']);
no('git', ['branch', '-D', 'x']);
ok('gh', ['api', 'user', '--jq', '.login']);
ok('gh', ['pr', 'view', '12', '--json', 'state']);
ok('gh', ['api', 'graphql', '-f', 'query=query { viewer { login } }']);
no('gh', ['api', 'graphql', '-f', 'query=mutation { addComment(input: {}) { clientMutationId } }']);
no('gh', ['api', 'repos/a/b/issues/1/comments', '-f', 'body=hi']);
no('gh', ['api', '-X', 'DELETE', 'repos/a/b/git/refs/heads/x']);
no('gh', ['pr', 'review', '12', '--approve']);
no('gh', ['pr', 'merge', '12']);
ok(config.claude, ['-p', '--model', 'haiku', '--tools', '', '--strict-mcp-config', 'say hi']);
ok(config.claude, ['-p', '--tools', 'ToolSearch', '--allowedTools', 'mcp__claude_ai_Slack__slack_search_public,mcp__claude_ai_Slack__slack_read_thread', 'x']);
ok(config.claude, ['mcp', 'get', 'claude.ai Slack']);
no(config.claude, ['-p', '--tools', 'ToolSearch', '--allowedTools', 'mcp__claude_ai_Slack__slack_send_message', 'x']);
no(config.claude, ['-p', '--tools', 'Bash', 'x']);
no(config.claude, ['--session-id', 'abc', 'do the work']);
ok('tmux', ['-V']);
no('tmux', ['-L', 'lazywhale', 'kill-server']);
ok('ps', ['-axo', 'pid=,command=']);
ok('vm_stat', []);
ok('security', ['find-generic-password', '-s', 'x', '-w']);
no('security', ['add-generic-password', '-s', 'x', '-w', 'y']);
no('npm', ['install']);
no('kill', ['-TERM', '1']);
no('osascript', ['-e', 'display notification "x"']);
no('/bin/zsh', ['scripts/update.sh']);
assert.ok(observeAllows('GET') && observeAllows('HEAD'));
assert.ok(!observeAllows('POST') && !observeAllows('DELETE') && !observeAllows('PUT'));

// ---------- 2. the settings check ----------
assert.deepEqual(checkConfig({}), []);
assert.deepEqual(checkConfig(undefined), []);
const example = JSON.parse(readFileSync(join(config.root, 'app/lazywhale.config.example.json'), 'utf8')) as Record<string, unknown>;
assert.deepEqual(checkConfig(example, { paths: false }).filter((p) => p.level === 'error'), [], 'the example settings have no error');
assert.deepEqual(checkConfig(example, { paths: false }).filter((p) => /not a setting/.test(p.text)).map((p) => p.key), [], 'every key of the example is known');
const found = checkConfig({
  me: { name: 'A', slackUserID: 'U1' },
  limits: { runningSessions: '6', memoryBrakePct: 85, retention: { eventsDays: 30 } },
  gate: { mode: 'auto', ownBranches: 'robin/*' },
  signals: { jiraVia: 'api', cadence: { slack: { workMin: 1 }, teams: { workMin: 1 } } },
  workspace: { repo: '/nonexistent/lazywhale-test-repo' },
  pets: { anything: { goes: true } },
  whatever: 1,
});
const has = (key: string, re: RegExp, level?: string) => assert.ok(found.some((p) => p.key === key && re.test(p.text) && (!level || p.level === level)), `${key}: ${JSON.stringify(found.filter((p) => p.key === key))}`);
has('me.slackUserID', /not a setting.*did you mean me\.slackUserId/, 'warn');
has('limits.runningSessions', /should be a number, but is "6"/, 'error');
has('gate.mode', /one of "shadow", "live"/, 'error');
has('gate.ownBranches', /should be a list/, 'error');
has('signals.cadence.teams', /not a setting/, 'warn');
has('workspace.repo', /does not exist/, 'warn');
has('whatever', /not a setting/, 'warn');
assert.ok(!found.some((p) => p.key.startsWith('pets')), 'a plugin section that is not typed yet is left alone');
assert.ok(!found.some((p) => p.key === 'limits.memoryBrakePct' || p.key === 'signals.jiraVia'), 'right values raise nothing');
assert.equal(checkConfig([1, 2])[0]!.level, 'error');

// ---------- 3. plugins: needs, tools, cards ----------
const text = (s: string) => ({ en: s, zh: s });
let started: string[] = [];
const mk = (id: string, extra: Partial<import('../../src/core/plugins.ts').Plugin> = {}): import('../../src/core/plugins.ts').Plugin => ({ id, name: text(id), description: text(id), start: () => { started.push(id); }, ...extra });
config.plugins['off-one'] = false;
await plugins.startPlugins([
  mk('base'),
  mk('off-one', { tools: ['off_tool'], cards: ['offcard'] }),
  mk('needs-base', { requires: ['base'], tools: ['fine_tool'], cards: ['finecard'] }),
  mk('needs-off', { requires: ['off-one'], tools: ['lost_tool'], cards: ['lostcard'] }),
  mk('not-set-up', { missing: () => 'jira.site is missing', tools: ['jira_tool'] }),
]);
assert.deepEqual(started, ['base', 'needs-base']);
const state = Object.fromEntries(plugins.pluginList().map((p) => [p.id, p]));
assert.equal(state['needs-off']!.state, 'off');
assert.match(state['needs-off']!.error!, /needs the off-one plugin/);
assert.match(state['not-set-up']!.error!, /not set up: jira\.site is missing/);
assert.deepEqual(plugins.toolsOff().sort(), ['jira_tool', 'lost_tool', 'off_tool']);
assert.equal(plugins.cardKindOff('offcard'), true);
assert.equal(plugins.cardKindOff('lostcard'), true);
assert.equal(plugins.cardKindOff('finecard'), false);
assert.equal(plugins.cardKindOff('action'), false, 'a core card kind is never off');
await plugins.stopPlugins();

// Watch only: only the plugins that say they are safe.
started = [];
(config as { observe: boolean }).observe = true;
await plugins.startPlugins([mk('reader', { observes: true }), mk('writer')]);
assert.deepEqual(started, ['reader']);
assert.match(plugins.pluginList().find((p) => p.id === 'writer')!.error!, /watch-only/);
await plugins.stopPlugins();
(config as { observe: boolean }).observe = false;

// ---------- 4. doctor ----------
await plugins.startPlugins([mk('base'), mk('broken', { start: () => { throw new Error('boom'); } })]);
const { runDoctor } = await import('../../src/core/doctor.ts');
const rep = await runDoctor();
assert.equal(rep.observe, false);
assert.ok(rep.checks.some((c) => /tmux/.test(c.text) && c.level === 'ok'), 'tmux is found');
assert.ok(rep.checks.some((c) => /Claude Code is here but does not start/.test(c.text) && c.level === 'warn'), 'a Claude Code that does not start is said, not one that is missing');
assert.equal(rep.plugins.find((p) => p.id === 'broken')!.state, 'failed');
assert.equal(rep.plugins.find((p) => p.id === 'broken')!.why, 'boom');
assert.ok(rep.bad >= 1, 'a failed plugin counts as a problem');
await plugins.stopPlugins();

// ---------- 5. large files ----------
const f = join(process.env.LAZYWHALE_DATA!, 'big.jsonl');
writeFileSync(f, Array.from({ length: 5000 }, (_, i) => `{"n":${i}}`).join('\n') + '\n');
let n = 0;
for await (const line of fileLines(f)) { if (line) n++; }
assert.equal(n, 5000);
assert.equal((await fileHead(f, 9)), '{"n":0}\n{');
const tail = await fileTail(f, 30);
assert.ok(tail.endsWith('{"n":4999}\n') && tail.startsWith('{"n":'), 'the tail starts at a whole line');
assert.equal(await fileHead(join(process.env.LAZYWHALE_DATA!, 'nope'), 10), '');

console.log('ops: ok');
process.exit(0);
