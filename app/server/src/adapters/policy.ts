import type { ActionAdapter } from '../core/classify.ts';
import { deletesRoot } from '../core/rmGuard.ts';

/**
 * LazyWhale's hard rules for shell commands, asked before every adapter: never delete the root or home folder (the reason is in
 * core/actions.ts). Commands the user forbids are their own list (core/neverRun.ts).
 */
export const policy: ActionAdapter = {
  id: 'policy',
  classify(c) {
    if (c.kind !== 'shell') return null;
    if (deletesRoot(c.command, c.cwd)) return { cls: 'shell.rmroot', target: null, summary: '', payload: '', adapter: null };
    return null;
  },
  fixtures: [
    { tool: 'Bash', input: { command: 'rm -rf ~/' }, expect: 'shell.rmroot' },
    { tool: 'Bash', input: { command: 'rm -rf ./build' }, expect: 'allow' },
  ],
};
