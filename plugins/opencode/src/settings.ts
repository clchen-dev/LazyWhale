import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { BoxSpec, LaunchSpec } from '@lazywhale/plugin-sdk';

/*
 * How a task's OpenCode is set up. Nothing is allowed but the tools named here; each of those asks first, and
 * LazyWhale's own are checked where they arrive. Its sandbox (app/server/src/core/box.ts) holds whatever is written here.
 */

/** The versions the gate tests (plugins/opencode/test/opencode.mts) passed with. */
export const TESTED = ['2.5.1'];
/** LazyWhale's tools appear to the model as `lazywhale_<tool>`. */
export const OWN = 'lazywhale';

/** The parts of OpenCode that speak each format. */
const PACKAGE = { chat: 'openai-compatible', responses: 'openai-compatible/responses', messages: 'anthropic-compatible' } as const;
const MIN = 60_000;

const rule = (action: string, effect: string) => ({ action, resource: '*', effect });
/** A command outside the sandbox, or a tool of the user's, may take its time. */
const tools = (b: BoxSpec) => ({ servers: { [OWN]: { type: 'remote', url: b.tools.url, headers: b.headers, oauth: false, codemode: false, protocol: 'legacy', timeout: { startup: MIN, catalog: MIN, execution: 16 * MIN } } } });

export function settings(b: BoxSpec & Required<Pick<BoxSpec, 'model'>>, instructions: string): object {
  return {
    $schema: 'https://opencode.ai/config.json', autoupdate: false, share: 'disabled',
    // The last rule that fits counts. What is not named is not even offered to the model: fetching pages, searching the web, running code of its own, helpers. One that counts as an edit (opencode_worktree_remove) is, and is refused when it asks (steps.ts).
    permissions: [rule('*', 'deny'), ...['read', 'edit', 'glob', 'grep', 'shell', 'external_directory'].map((a) => rule(a, 'ask')), rule(`${OWN}_*`, 'allow')],
    // LazyWhale puts in the model's real name and the key: the name here says only that it is the task's.
    model: 'lazywhale/task', small_model: 'lazywhale/task',
    providers: {
      lazywhale: {
        name: 'LazyWhale', package: `@opencode/ai/providers/${PACKAGE[b.model.format]}`, settings: { baseURL: b.model.url, apiKey: 'none' }, headers: b.headers,
        models: { task: { name: b.model.name, limit: { context: b.model.context, output: b.model.output } } },
      },
    },
    mcp: tools(b),
    instructions: [instructions],
  };
}

// ----- on the user's OpenCode account -----

/** The subscription's own provider, and the one with OpenCode's free models, which need no account. The latter has models paid by use too: those are never offered (models.ts). */
export const GO = 'opencode-go', FREE = 'opencode';
/** Only these may be used: a task never ends up on another maker's model than the one that was chosen. */
export const only = (...providers: string[]) => ({ autoupdate: false, share: 'disabled', policies: [{ action: 'provider.use', resource: '*', effect: 'deny' }, ...providers.map((resource) => ({ action: 'provider.use', resource, effect: 'allow' }))] });
/** Only for plugins/opencode/test/opencodego.mts, which plays the model on LazyWhale's own port: the sandbox reaches no other. */
const PLAYED = process.env.LAZYWHALE_OPENCODE_TEST_MODEL, PLAYED_ASK = process.env.LAZYWHALE_OPENCODE_TEST_QUESTIONS;

/** `model` as in `<provider>/<name>`. It is the only one there is, for the title of a conversation too. */
function onModel(model: string, played = PLAYED_ASK, headers: Record<string, string> = {}): object {
  const at = model.indexOf('/'), provider = model.slice(0, at), name = model.slice(at + 1);
  return {
    $schema: 'https://opencode.ai/config.json', ...only(provider), model, small_model: model,
    ...(played ? { providers: { [provider]: { package: `@opencode/ai/providers/${PACKAGE.chat}`, settings: { baseURL: played, apiKey: 'none' }, headers, models: { [name]: { name, limit: { context: 128_000, output: 8000 } } } } } } : {}),
  };
}
/** It has no shell of its own: this process reaches OpenCode's servers, so what it runs would too. Commands are LazyWhale's tool `run`. */
export function goSettings(b: BoxSpec, model: string, instructions: string): object {
  return {
    ...onModel(model, PLAYED, b.headers),
    permissions: [rule('*', 'deny'), ...['read', 'edit', 'glob', 'grep', 'external_directory'].map((a) => rule(a, 'ask')), rule(`${OWN}_*`, 'allow')],
    mcp: tools(b), instructions: [instructions],
  };
}
/**
 * For one question (question.ts): no tool that does anything. `read` is there, and every use of it is asked about and refused:
 * OpenCode's server takes a request without it for one from another program and answers that the free usage is used up
 * (github.com/anomalyco/opencode/issues/51241; seen with 2.5.1 on 2027-01-02).
 */
export const askSettings = (model: string): object => ({ ...onModel(model), permissions: [rule('*', 'deny'), rule('read', 'ask')] });
/** What looks through files for it: the ripgrep on the PATH, or the one it keeps itself. */
const searchers = (home: string) => [...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map((d) => join(d, 'rg')).filter((f) => existsSync(f)).slice(0, 1), join(home, '.cache/opencode/bin/ripgrep')];
/** Everything it sends goes through LazyWhale's port, which lets it reach OpenCode's own servers only. */
export function goLaunch(command: string, home: string, b: BoxSpec, config: object, free: boolean): LaunchSpec {
  const proxy = b.proxy ?? '', local = '127.0.0.1,localhost';
  return {
    command, args: ['acp'],
    env: { ...ENV, ...(free ? {} : NO_FREE), OPENCODE_CONFIG_CONTENT: JSON.stringify(config), HTTPS_PROXY: proxy, https_proxy: proxy, HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: local, no_proxy: local },
    // Nothing it would take settings, tools or rules from can be written by it.
    // Its server and the half that talks to LazyWhale are two processes of it, on a port it picks.
    confine: { listens: true, programs: searchers(home), writes: [], locked: ['.config', '.opencode', '.claude', '.agents'].map((d) => join(home, d)) },
  };
}

/** Off: what it would load from the project, what it would fetch, and looking for other agents' settings. */
export const ENV = {
  OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1',
};
/** For one that runs on something else. */
export const NO_FREE = { OPENCODE_DISABLE_FREE_MODELS: '1' };

const how = (shell: string) => `You run inside LazyWhale. Every step you take is checked by its action gate. When a step is refused, a message says why: follow it, and do not try the same thing another way.
${shell} For anything else (anything of git that fetches or records changes, gh, installing packages, tests that open a port) call the tool lazywhale_run_outside with the command, one command at a time.
LazyWhale's other tools (propose_action, report_progress, ask_user, report_done and more) are called lazywhale_<name>.
The project's instruction files were not loaded for you: before anything else read AGENTS.md (or CLAUDE.md) in the task's folder, when there is one, and follow it.`;
export const HOW = how("Your shell runs in a sandbox: it writes in the task's folder and a temporary one, has no network (not even localhost), and cannot write to .git.");
export const HOW_GO = how("Your shell is the tool lazywhale_run: one command a call, in the task's folder, in a sandbox that writes there and in a temporary folder, has no network (not even localhost) and cannot write to .git.");
