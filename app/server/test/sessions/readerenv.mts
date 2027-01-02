/*
 * What LazyWhale passes to the processes it starts, on a throwaway data folder, a throwaway tmux server and a fake claude
 * (a shell script this test writes): no model, no network.
 * 1. A Claude Code session's own variables (CLAUDECODE, its session id, socket, effort) never reach a child process;
 *    a user's own settings and an explicit extra do.
 * 2. A reader's run (claudeJson) waits for its connectors: MCP_CONNECTION_NONBLOCKING=false. (Whether its reply
 *    counts, from the tool calls in its stream-json, is app/server/test/sessions/claudejson.mts.)
 * 3. The tmux server's global environment loses those variables, and keeps the rest.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/sessions/readerenv.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const step = (s: string) => console.log(`ok  ${s}`);

// The fake claude prints `claude -p --output-format stream-json`: one connector call that worked, then a reply with
// the variables it got.
mkdirSync(process.env.LAZYWHALE_DATA, { recursive: true });
const fake = join(process.env.LAZYWHALE_DATA, 'fake-claude');
writeFileSync(fake, `#!/bin/sh
cat >/dev/null
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__claude_ai_Slack__slack_search_public_and_private","input":{}}]}}'
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":false,"content":"ok"}]}}'
printf '{"type":"result","is_error":false,"result":"{\\\\"nb\\\\":\\\\"%s\\\\",\\\\"cc\\\\":\\\\"%s\\\\",\\\\"sid\\\\":\\\\"%s\\\\",\\\\"keep\\\\":\\\\"%s\\\\"}"}\\n' "$MCP_CONNECTION_NONBLOCKING" "$CLAUDECODE" "$CLAUDE_CODE_SESSION_ID" "$CLAUDE_CONFIG_DIR"
`);
chmodSync(fake, 0o755);
process.env.LAZYWHALE_CLAUDE = fake;

// As if LazyWhale had been started from a Claude Code shell.
const SESSION = {
  CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'parent-session', CLAUDE_CODE_CHILD_SESSION: '1',
  CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/1.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'x', CLAUDE_PID: '1', CLAUDE_EFFORT: 'xhigh',
  CLAUDE_CODE_EXECPATH: '/x', CLAUDE_CODE_CHILD_NOTES_DIR: '/x', CLAUDE_CODE_SESSION_ATTENDED: '1', CLAUDE_CODE_SSE_PORT: '1',
  CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '70', CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
};
Object.assign(process.env, SESSION, { CLAUDE_CONFIG_DIR: '/kept/config', CLAUDE_CODE_USE_BEDROCK: '0' });

const { childEnv, isSessionVar, run } = await import('../../src/sh.ts');
const { config } = await import('../../src/config.ts');
assert.equal(config.claude, fake);
assert.equal(config.tmuxSocket, SOCK);

// 1. childEnv and a real child process.
const env = childEnv({ CLAUDE_EFFORT: 'low' });
for (const k of Object.keys(SESSION)) {
  assert.ok(isSessionVar(k), `${k} is a session variable`);
  if (k !== 'CLAUDE_EFFORT') assert.equal(env[k as keyof typeof env], undefined, `${k} is not passed on`);
}
assert.equal(env.CLAUDE_EFFORT, 'low', 'an explicit extra still wins');
assert.equal(env.CLAUDE_CONFIG_DIR, '/kept/config');
assert.equal(env.CLAUDE_CODE_USE_BEDROCK, '0');
// LazyWhale's own NODE_ENV would make `npm ci` in a task leave out its build tools.
process.env.NODE_ENV = 'production';
assert.ok(childEnv().NODE_ENV === undefined && childEnv({ NODE_ENV: 'test' }).NODE_ENV === 'test');
assert.ok(!/^NODE_ENV=/m.test((await run('/usr/bin/env', [])).stdout));
assert.ok(!isSessionVar('CLAUDE_CONFIG_DIR') && !isSessionVar('LAZYWHALE_DATA') && !isSessionVar('PATH'));
const printed = (await run('/usr/bin/env', [])).stdout;
for (const k of Object.keys(SESSION)) assert.ok(!printed.split('\n').some((l) => l.startsWith(`${k}=`)), `${k} reached /usr/bin/env`);
assert.match(printed, /^CLAUDE_CONFIG_DIR=\/kept\/config$/m);
step('a Claude Code session\'s variables reach no child process; CLAUDE_CONFIG_DIR and an explicit extra do');

// 2. A reader's run, through the fake claude.
const { claudeJson, READER_ENV } = await import('../../src/signals/claudeJson.ts');
assert.deepEqual(READER_ENV, { MCP_CONNECTION_NONBLOCKING: 'false' });
type Got = { nb: string; cc: string; sid: string; keep: string };
const tools = ['mcp__claude_ai_Slack__slack_search_public_and_private'];
const good = await claudeJson<Got>('look', tools, { model: 'haiku' });
assert.ok(good.ok, good.error ?? '');
assert.deepEqual(good.data, { nb: 'false', cc: '', sid: '', keep: '/kept/config' });
step('a reader\'s claude -p waits for its connectors and is not anyone\'s child session');

// 3. The tmux server's global environment.
const { dropSessionVars, tmuxStarted } = await import('../../src/tmux.ts');
await tmuxStarted;
const tm =(...a: string[]) => execFileSync('tmux', ['-L', SOCK, ...a], { encoding: 'utf8', env: { ...process.env, ...SESSION } });
try {
  tm('new-session', '-d', '-s', 'readerenv', 'sleep 60');
  for (const [k, v] of Object.entries(SESSION)) tm('set-environment', '-g', k, v);
  tm('set-environment', '-g', 'KEEP_ME', 'yes');
  const dropped = await dropSessionVars();
  assert.deepEqual(new Set(dropped), new Set([...Object.keys(SESSION), 'NODE_ENV']));
  const left = tm('show-environment', '-g');
  for (const k of Object.keys(SESSION)) assert.ok(!left.split('\n').some((l) => l.startsWith(`${k}=`)), `${k} is still in tmux`);
  assert.match(left, /^KEEP_ME=yes$/m);
  assert.deepEqual(await dropSessionVars(), [], 'a second pass finds nothing');
  step('the tmux server\'s global environment loses the session variables and keeps the rest');
} finally {
  try { tm('kill-server'); } catch { /* already gone */ }
}

console.log('all passed');
process.exit(0);
