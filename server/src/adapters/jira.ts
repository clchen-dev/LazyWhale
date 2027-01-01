import { L } from '../i18n.ts';
import type { ActionAdapter } from '../core/classify.ts';

/** Jira through its REST API from the shell (the twg helper): a write is held. */
export const jira: ActionAdapter = {
  id: 'jira',
  classify(c) {
    if (c.kind !== 'shell' || !/\btwg\b/.test(c.command) || !/-X\s*(POST|PUT|PATCH|DELETE)/i.test(c.command)) return null;
    return { cls: 'ticket.api', target: /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(c.command)?.[1] ?? null, summary: L('Jira API 写入操作（twg）', 'Jira API write (twg)'), payload: c.command };
  },
  fixtures: [
    { tool: 'Bash', input: { command: 'twg -X POST /rest/api/3/issue/INC-1/comment -d @c.json' }, expect: 'ticket.api' },
    { tool: 'Bash', input: { command: 'twg /rest/api/3/issue/INC-1' }, expect: 'allow' },
  ],
};
