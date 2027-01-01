import { L } from '../i18n.ts';
import { deployWords, isDeployHost, isRetry } from '../core/deployHost.ts';
import type { ActionAdapter } from '../core/classify.ts';

const writes = (cmd: string) => /\bcurl\b/.test(cmd) && /(-X\s*(POST|PUT|PATCH|DELETE)|--data|\s-d\s)/i.test(cmd);
const hostOf = (cmd: string) => /https?:\/\/([^/\s'"]+)/.exec(cmd)?.[1] ?? '';

/** A CI or deploy service driven with curl (start or retry a job). Driven in a browser it is held by the session's proposal. */
export const dapp: ActionAdapter = {
  id: 'dapp',
  classify(c) {
    if (c.kind !== 'shell' || !writes(c.command)) return null;
    const host = hostOf(c.command);
    if (!isDeployHost(host)) return null;
    return { cls: isRetry(c.command) ? 'ci.retry' : 'ci.land', target: host, summary: deployWords(host), payload: c.command };
  },
  fixtures: [
    { tool: 'Bash', input: { command: 'curl -X POST https://dapp.example.com/api/job -d @job.json' }, expect: 'ci.land' },
    { tool: 'Bash', input: { command: 'curl -X POST https://dapp.example.com/api/job/42/retry' }, expect: 'ci.retry' },
  ],
};

/**
 * A write with curl to a web service LazyWhale knows (Atlassian, Slack, GitHub, Google) is held. A Loki read (query,
 * query_range, labels, series) is not a write, even with -G --data-urlencode; the user asked for these to run without a
 * card (M-40, A-203). Every URL must be a loki host; pushing or deleting log lines is not let through here.
 */
export const http: ActionAdapter = {
  id: 'http',
  classify(c) {
    if (c.kind !== 'shell' || !writes(c.command)) return null;
    const cmd = c.command;
    const hosts = [...cmd.matchAll(/https?:\/\/([^/\s'"]+)/g)].map((x) => x[1]!);
    if (hosts.length && hosts.every((h) => /^loki[\w-]*\./i.test(h))
      && !/\/(loki\/api\/v1|api\/prom)\/(push|delete)\b|\/compactor\/|-X\s*(PUT|PATCH|DELETE)\b/i.test(cmd)) return 'allow';
    const host = hostOf(cmd);
    if (/atlassian|slack|github|google/i.test(host)) return { cls: 'api.write', target: host, summary: L(`API 写入操作 ${host}`, `API write ${host}`), payload: cmd };
    return null;
  },
  fixtures: [
    { tool: 'Bash', input: { command: 'curl -X POST https://slack.com/api/chat.postMessage -d text=x' }, expect: 'api.write' },
    { tool: 'Bash', input: { command: "curl -G https://loki-prod.example.com/loki/api/v1/query_range --data-urlencode 'query={app=\"fp\"}'" }, expect: 'allow' },
  ],
};
