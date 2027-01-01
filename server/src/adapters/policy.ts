import type { ActionAdapter } from '../core/classify.ts';

/**
 * LazyWhale's hard rules for shell commands, asked before every adapter: no cluster commands, and never delete the root or
 * home folder. Both are refused outright (their reasons are in core/actions.ts).
 */
const CLUSTER = new RegExp(`\\b${'kube'}ctl\\b`);
export const policy: ActionAdapter = {
  id: 'policy',
  classify(c) {
    if (c.kind !== 'shell') return null;
    if (CLUSTER.test(c.command)) return { cls: 'infra.cluster', target: null, summary: '', payload: '', adapter: null };
    if (/\brm\s+-[a-z]*r[a-z]*f?\s+(\/|~\/?)(\s|$)/.test(c.command)) return { cls: 'shell.rmroot', target: null, summary: '', payload: '', adapter: null };
    return null;
  },
  fixtures: [
    { tool: 'Bash', input: { command: `${'kube'}ctl get pods` }, expect: 'infra.cluster' },
    { tool: 'Bash', input: { command: 'rm -rf ~/' }, expect: 'shell.rmroot' },
    { tool: 'Bash', input: { command: 'rm -rf ./build' }, expect: 'allow' },
  ],
};
