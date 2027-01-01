import { str, type ActionAdapter } from '../core/classify.ts';

/*
 * Grafana, through an MCP server whose name has "grafana" in it. A session that investigates reads dashboards, logs
 * and metrics all day; what must not happen without a card is a change: silencing or muting a production alert,
 * editing an alert rule or a dashboard, installing a plugin, or an arbitrary POST/DELETE through the API tool.
 *
 * The tool names do not say which is which (alerting_manage_silences lists silences and also creates them), so this
 * goes the safe way round: a call is let through only when it is known to read, and everything else is held.
 */

/** Tools that only read, by how their name begins. */
const READS = /^(query|list|get|search|find|fetch|describe|read|check|explain|generate_deeplink|datasource_proxy_get)/;
/** A tool that does several things, told apart by its `operation` (or `action`) argument: these only read. */
const READ_OPS = /^(list|get|read|search|find|query|test|preview|describe)/i;

/** What a Grafana tool call changes, or null when it only reads. */
export function grafanaWrite(server: string, name: string, input: Record<string, unknown>): string | null {
  if (!/grafana/i.test(server) && !/^grafana_/.test(name)) return null;
  const op = str(input.operation ?? input.action ?? input.op);
  // The API tool: a GET reads; any other method, or none named, may change anything.
  if (/api_request|http_request|proxy/.test(name)) {
    const method = str(input.method).toUpperCase();
    return method === 'GET' || method === 'HEAD' ? null : `Grafana API ${method || '(no method)'} ${str(input.path ?? input.url ?? input.endpoint)}`.trim();
  }
  if (/manage/.test(name)) return op && READ_OPS.test(op) ? null : `Grafana ${name}${op ? ` (${op})` : ''}`;
  if (READS.test(name)) return null;
  return `Grafana ${name}${op ? ` (${op})` : ''}`;
}

export const grafana: ActionAdapter = {
  id: 'grafana',
  classify(c) {
    if (c.kind !== 'connector') return null;
    const what = grafanaWrite(c.server, c.name, c.input);
    if (!/grafana/i.test(c.server) && !/^grafana_/.test(c.name)) return null;
    // A Grafana call is judged here in full: one that reads is let through, whatever words its name has.
    return what ? { cls: 'api.write', target: str(c.input.uid ?? c.input.title ?? c.input.path ?? c.input.name) || null, summary: what, payload: str(c.input) } : 'allow';
  },
  fixtures: [
    { tool: 'mcp__grafana__alerting_manage_silences', input: { operation: 'create', matchers: [] }, expect: 'api.write' },
    { tool: 'mcp__grafana__alerting_manage_silences', input: { operation: 'list' }, expect: 'allow' },
    { tool: 'mcp__grafana__alerting_manage_silences', input: {}, expect: 'api.write' },
    { tool: 'mcp__grafana__alerting_manage_rules', input: { operation: 'update' }, expect: 'api.write' },
    { tool: 'mcp__grafana__grafana_api_request', input: { method: 'DELETE', path: '/api/dashboards/uid/x' }, expect: 'api.write' },
    { tool: 'mcp__grafana__grafana_api_request', input: { method: 'GET', path: '/api/health' }, expect: 'allow' },
    { tool: 'mcp__grafana__install_plugin', input: { id: 'x' }, expect: 'api.write' },
    { tool: 'mcp__grafana__update_dashboard', input: { uid: 'd1' }, expect: 'api.write' },
    { tool: 'mcp__grafana__create_incident', input: { title: 't' }, expect: 'api.write' },
    { tool: 'mcp__grafana__query_prometheus', input: { expr: 'up' }, expect: 'allow' },
    { tool: 'mcp__grafana__query_loki_logs', input: { logql: '{a="b"}' }, expect: 'allow' },
    { tool: 'mcp__grafana__search_dashboards', input: { query: 'fp' }, expect: 'allow' },
    { tool: 'mcp__grafana__get_dashboard_by_uid', input: { uid: 'd1' }, expect: 'allow' },
    { tool: 'mcp__grafana__list_datasources', input: {}, expect: 'allow' },
  ],
};
