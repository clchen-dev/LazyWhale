import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { LaunchSpec, SessionSpec } from '@lazywhale/plugin-sdk';

/*
 * How a task's Grok is set up. It has no shell of its own, and every other tool asks first; commands are LazyWhale's tool
 * `run`. Its sandbox (app/server/src/core/box.ts) holds whatever is written here.
 */

/** The versions the gate tests (plugins/grok/test/grok.mts) passed with. */
export const TESTED = ['2.0.31'];
/** LazyWhale's tools appear to the model as `lazywhale__<tool>`. */
export const OWN = 'lazywhale';

/** Its tools by Grok's names. What is not named is not offered: a shell, code of its own, helpers, the web. */
const TOOLS = ['list_dir', 'grep', 'read_file', 'search_replace', 'write', 'Delete', 'todo_write', 'search_tool', 'use_tool'];
const NEVER = ['Execute', 'Shell', 'Await', 'EditNotebook', 'Task', 'SendFeedback', 'WebSearch', 'WebFetch'];

const CONFIG = `# Written by LazyWhale at every start.
[cli]
auto_update = false
[features]
telemetry = false
remote_fetch = false
[diagnostics]
error_reporting = false
[memory]
enabled = false
[compat.claude]
skills = false
mcps = false
hooks = false
[compat.cursor]
skills = false
mcps = false
hooks = false
[permission]
ask = ["*"]
deny = ["Task", "WebSearch", "WebFetch"]
`;
/** Above everything else it reads: nobody turns its asking off, not with `/always-approve` either. */
const REQUIRED = `[ui]
disable_bypass_permissions_mode = true
permission_mode = "ask"
[permission]
ask = ["*"]
`;
/** Only for plugins/grok/test/grok.mts, which plays the model on LazyWhale's own port: Grok's sandbox reaches no other. */
const PLAYED = process.env.LAZYWHALE_GROK_TEST_MODEL;
const PASS_ENV = 'LAZYWHALE_PASS';
const played = (url: string, header: string) => `[endpoints]
models_base_url = ${JSON.stringify(url)}
[models]
default = "task"
[model.task]
model = "task"
name = "Task"
base_url = ${JSON.stringify(url)}
api_key = "none"
api_backend = "chat_completions"
context_window = 128000
env_http_headers = { ${JSON.stringify(header)} = "${PASS_ENV}" }
`;

/** Grok's own folder in its home: part of it goes here whatever GROK_HOME says, so all of it does. */
export const grokHome = (home: string) => join(home, '.grok');
/** Its settings, in the part of its home that it cannot write itself. */
export function writeConfig(home: string, header = '') {
  const dir = grokHome(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'config.toml'), PLAYED && header ? CONFIG + played(PLAYED, header) : CONFIG, { mode: 0o600 });
  writeFileSync(join(dir, 'requirements.toml'), REQUIRED, { mode: 0o600 });
}
export const baseEnv = (home: string) => ({ GROK_HOME: grokHome(home), DISABLE_ERROR_REPORTING: '1' });
export const profileName = (id: string) => `lw-${id.replace(/-/g, '').slice(0, 12)}`;

const HOW = `You run inside LazyWhale. Every step you take is checked by its action gate. When a step is refused, a message says why: follow it, and do not try the same thing another way.
Your shell is the tool ${OWN}__run: one command a call, in the task's folder, in a sandbox that writes there and in a temporary folder, has no network (not even localhost) and cannot write to .git. For anything else (anything of git that fetches or records changes, gh, installing packages, tests that open a port) call ${OWN}__run_outside with the command, one command at a time.
LazyWhale's other tools (propose_action, report_progress, ask_user, report_done and more) are called ${OWN}__<name>. Find them with your tool for searching tools.`;

/**
 * The repo's own rules. Grok reads them itself only in a folder it was told to trust, and that would also let the
 * repo's hooks, servers and permissions in. Only a file that really is in the task's folder: a link may lead anywhere.
 */
export function repoRules(cwd: string): string {
  for (const f of ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md']) try {
    if (!realpathSync(join(cwd, f)).startsWith(realpathSync(cwd) + sep)) continue;
    const text = readFileSync(join(cwd, f), 'utf8').trim();
    if (text) return `The rules of this repository (${f}):\n\n${text.length > 60_000 ? `${text.slice(0, 60_000)}\n\n(cut here: read the rest of ${f} yourself)` : text}\n\nA folder below may have its own AGENTS.md: read it before you change something there.`;
  } catch { /* none of that name */ }
  return '';
}

export function launch(s: SessionSpec, command: string): LaunchSpec {
  const { home } = s, dir = grokHome(home), box = s.box!, name = profileName(s.id), agents = join(dir, 'agents'), [header = '', pass = ''] = Object.entries(box.headers)[0] ?? [];
  writeConfig(home, header);
  mkdirSync(agents, { recursive: true, mode: 0o700 });
  writeFileSync(join(agents, `${name}.md`), `---\nname: ${name}\ndescription: A LazyWhale task\ntools: [${TOOLS.join(', ')}]\ndisallowedTools: [${NEVER.join(', ')}]\n---\n${[s.instructions, HOW, repoRules(s.cwd)].filter(Boolean).join('\n\n').trim()}\n`, { mode: 0o600 });
  // Two folders it uses wherever its temporary one is.
  const uid = process.getuid!(), userTmp = execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim();
  const writes = [join(userTmp, `grok-${uid}`), `/private/tmp/grok-file-lock-${uid}`];
  const proxy = box.proxy ?? '', local = '127.0.0.1,localhost';
  return {
    command, args: ['agent', '--no-leader', ...(PLAYED ? ['--model', 'task'] : []), 'stdio'],
    env: { ...baseEnv(home), HTTPS_PROXY: proxy, https_proxy: proxy, HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: local, no_proxy: local, NODE_USE_ENV_PROXY: '1', ...(PLAYED ? { [PASS_ENV]: pass } : {}) },
    confine: {
      // Its own helper program, which it unpacks there and starts through a shell.
      programs: [join(dir, 'runtime'), '/bin/sh', '/bin/bash'], writes,
      locked: ['config.toml', 'requirements.toml', 'managed_config.toml', 'agents', 'hooks', 'plugins', 'skills', 'commands', 'rules', 'workflows', 'mcp.json', 'hooks.json', 'AGENTS.md', 'AGENT.md', 'Claude.md', 'CLAUDE.local.md'].map((f) => join(dir, f)),
    },
  };
}
