import type { BoxSpec } from '@lazywhale/plugin-sdk';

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

export function settings(b: BoxSpec & Required<Pick<BoxSpec, 'model'>>, instructions: string): object {
  const rule = (action: string, effect: string) => ({ action, resource: '*', effect });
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
    // A command outside the sandbox, or a tool of the user's, may take its time.
    mcp: { servers: { [OWN]: { type: 'remote', url: b.tools.url, headers: b.headers, oauth: false, codemode: false, protocol: 'legacy', timeout: { startup: MIN, catalog: MIN, execution: 16 * MIN } } } },
    instructions: [instructions],
  };
}

/** Off: what it would load from the project, what it would fetch, and looking for other agents' settings. */
export const ENV = {
  OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_FREE_MODELS: '1',
};

export const HOW = `You run inside LazyWhale. Every step you take is checked by its action gate. When a step is refused, a message says why: follow it, and do not try the same thing another way.
Your shell runs in a sandbox: it writes in the task's folder and a temporary one, has no network (not even localhost), and cannot write to .git. For anything else (anything of git that fetches or records changes, gh, installing packages, tests that open a port) call the tool lazywhale_run_outside with the command, one command at a time.
LazyWhale's other tools (propose_action, report_progress, ask_user, report_done and more) are called lazywhale_<name>.
The project's instruction files were not loaded for you: before anything else read AGENTS.md (or CLAUDE.md) in the task's folder, when there is one, and follow it.`;
