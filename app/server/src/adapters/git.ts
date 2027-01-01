import type { ActionAdapter } from '../core/classify.ts';

/** git pushes: held (a push to your own branch is let through by the gate, see gate.ts ownBranchPush); force is its own class. */
export const git: ActionAdapter = {
  id: 'git',
  classify(c) {
    if (c.kind !== 'shell') return null;
    // `git -C <dir> push` and `git -c k=v push` are pushes too: they went out unheld before (M-14, M-15, M-54).
    const m = /\bgit\s+(?:(?:-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)|--[\w-]+=\S+|--no-pager)\s+)*push\b([^\n;&|]*)/.exec(c.command);
    if (!m) return null;
    const force = /(--force|-f\b|--force-with-lease|\s\+\S)/.test(m[1]!);
    const ref = m[1]!.trim().split(/\s+/).filter((x) => !x.startsWith('-')).slice(-1)[0] ?? null;
    return { cls: force ? 'code.push.force' : 'code.push', target: ref, summary: `${force ? 'force push' : 'push'} ${ref ?? ''}`, payload: c.command };
  },
  fixtures: [
    { tool: 'Bash', input: { command: ['git', 'push origin HEAD:feature-x'].join(' ') }, expect: 'code.push' },
    { tool: 'Bash', input: { command: ['git -C /tmp/repo', 'push origin main'].join(' ') }, expect: 'code.push' },
    { tool: 'Bash', input: { command: ['git', 'push --force-with-lease origin feature-x'].join(' ') }, expect: 'code.push.force' },
    { tool: 'Bash', input: { command: 'git status && git log -1' }, expect: 'allow' },
  ],
};
