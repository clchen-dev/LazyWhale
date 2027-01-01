import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ConnectorHealth } from '@ws/shared';
import { L } from '../i18n.ts';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { run } from '../sh.ts';
import { primaryId, profileVars } from '../core/accountUsage.ts';

/*
 * Which claude.ai connectors are set up in the user's Claude Code. Slack (without a Slack token), Gmail, and Jira and
 * Confluence (without an Atlassian token) are read through them, one `claude -p` look at a time; a look through a
 * connector that is not there fails after a minute of model time and says little. So LazyWhale checks first, with
 * `claude mcp get "<server>"`: no model call, about 1.6 s each (measured 11-18 on Claude Code 2.1.328; `claude mcp
 * list` takes about 7 s because it connects to every server). The checks run side by side, at start and every
 * signals.connectorCheckHours (24), and again before a look while a connector is missing, at most every RECHECK_MS.
 *
 * Output of `claude mcp get`:
 *   claude.ai Gmail:\n  Scope: claude.ai config\n  Status: ✔ Connected            (exit 0)
 *   ... Status: ! Needs authentication | ✘ Failed to connect — … | ⏸ Pending approval
 *   No MCP server named "claude.ai Gmail". Configured servers: …                  (exit 1)
 */

export type ConnectorId = 'slack' | 'gmail' | 'atlassian';

interface Spec { id: ConnectorId; label: string; servers: string[] }
/** The servers each connector may be known by; the first that is connected counts. */
export const CONNECTORS: Spec[] = [
  { id: 'slack', label: 'Slack', servers: ['claude.ai Slack'] },
  { id: 'gmail', label: 'Gmail', servers: ['claude.ai Gmail'] },
  // Jira and Confluence: the claude.ai connector, or one added by hand with `claude mcp add atlassian …`.
  { id: 'atlassian', label: 'Atlassian', servers: ['claude.ai Atlassian', 'atlassian'] },
];

/** Where a claude.ai connector is added or signed in to. Claude Code picks it up at its next start. */
export const CONNECTOR_SETTINGS_URL = 'https://claude.ai/settings/connectors';
const KV = 'signals.connectors';
export const RECHECK_MS = 10 * 60_000;

/** One server's state from `claude mcp get` output and exit code. */
export function parseGet(code: number, out: string): { state: ConnectorHealth['state']; detail: string } {
  const text = out.trim();
  if (/No MCP server named/i.test(text)) return { state: 'missing', detail: '' };
  const status = /Status:\s*(.+)/i.exec(text)?.[1]?.trim() ?? '';
  if (/Connected/i.test(status) && !/Failed/i.test(status)) return { state: 'ok', detail: status };
  if (/auth/i.test(status)) return { state: 'auth', detail: status };
  if (/Failed/i.test(status)) return { state: 'failed', detail: status.replace(/^✘\s*/, '').slice(0, 200) };
  if (/Pending|disabled/i.test(status)) return { state: 'auth', detail: status };
  return { state: 'unknown', detail: (status || text || `claude mcp get exited ${code}`).slice(0, 200) };
}

/** The rank of a state, best first: a connector counts as its best server. */
const RANK: ConnectorHealth['state'][] = ['ok', 'failed', 'auth', 'unknown', 'missing'];

/** What a command in your terminal needs to reach the primary account when that is not this Mac's own login. */
const loginAs = () => { const v = profileVars(primaryId()); return v ? `${Object.entries(v).map(([k, d]) => `${k}='${d}'`).join(' ')} ` : ''; };

/** What one connector's servers say, as one result with a plain sentence and the fix. */
export function judge(spec: Spec, found: { server: string; state: ConnectorHealth['state']; detail: string }[], at = new Date().toISOString()): ConnectorHealth {
  const best = [...found].sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state))[0];
  const state = best?.state ?? 'unknown';
  const server = best && best.state !== 'missing' ? best.server : null;
  const name = spec.servers[0]!;
  const text = state === 'ok' ? L(`${spec.label} 连接器：已连接（${server}）`, `${spec.label} connector is connected (${server})`)
    : state === 'missing' ? L(`Claude Code 中没有 ${spec.label} 连接器：请在 claude.ai 的 Connectors 设置中添加并登录，然后重启 LazyWhale 或等待下一次检查`, `No ${spec.label} connector in Claude Code: add it in claude.ai Settings → Connectors and sign in, then restart LazyWhale or wait for the next check`)
      : state === 'auth' ? L(`${spec.label} 连接器需要登录（${best!.detail}）：请在终端运行下面的命令，或在 claude.ai 的 Connectors 设置中重新连接`, `The ${spec.label} connector needs a login (${best!.detail}): run the command below in a terminal, or reconnect it in claude.ai Settings → Connectors`)
        : state === 'failed' ? L(`${spec.label} 连接器无法连接：${best!.detail}`, `The ${spec.label} connector did not connect: ${best!.detail}`)
          : L(`无法获取 ${spec.label} 连接器的状态：${best?.detail ?? '?'}`, `Could not check the ${spec.label} connector: ${best?.detail ?? '?'}`);
  return {
    id: spec.id, label: spec.label, state, server, text,
    fixUrl: state === 'ok' || state === 'unknown' ? null : CONNECTOR_SETTINGS_URL,
    fixCommand: state === 'auth' || state === 'failed' ? `${loginAs()}claude mcp login "${server ?? name}"` : null,
    checkedAt: at,
  };
}

/** A check under way per connector: a second asker (another look, the Check now button) waits for it instead of starting its own. */
const inFlight = new Map<string, Promise<ConnectorHealth>>();

function checkOne(spec: Spec): Promise<ConnectorHealth> {
  const key = `${spec.id} ${primaryId()}`; // a check still under way is of the primary before
  const running = inFlight.get(key);
  if (running) return running;
  // The same folder as the looks (claudeJson), so project-scoped servers count the same way.
  const cwd = join(config.dataDir, 'sync');
  mkdirSync(cwd, { recursive: true });
  const p = Promise.all(spec.servers.map(async (server) => {
    const r = await run(config.claude, ['mcp', 'get', server], { cwd, timeoutMs: 30_000, input: '' });
    return { server, ...parseGet(r.code, `${r.stdout}\n${r.stderr}`) };
  })).then((found) => judge(spec, found)).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/** Checks the given connectors (all by default) now; keeps and returns the results. A check never throws. */
export async function checkConnectors(ids: ConnectorId[] = CONNECTORS.map((c) => c.id)): Promise<Record<string, ConnectorHealth>> {
  const results = await Promise.all(CONNECTORS.filter((c) => ids.includes(c.id)).map(checkOne));
  const all = { ...(kv.get<Record<string, ConnectorHealth>>(KV) ?? {}), ...Object.fromEntries(results.map((c) => [c.id, c])) };
  kv.set(KV, all);
  return all;
}

/** The last check of each connector (none before the first check). */
export const connectorHealth = (): Record<string, ConnectorHealth> => kv.get<Record<string, ConnectorHealth>>(KV) ?? {};

/** A connector that is surely not usable: not added, or waiting for a login. A failed or unknown check does not block. */
export const blocks = (c: ConnectorHealth | null | undefined) => !!c && (c.state === 'missing' || c.state === 'auth');

/**
 * Before a look through a connector: throws, without starting a model run, when the last check found it missing or
 * signed out. While it is, the check runs again at most every RECHECK_MS, so a connector added later is noticed soon.
 */
export async function requireConnector(id: ConnectorId): Promise<void> {
  let c: ConnectorHealth | undefined = connectorHealth()[id];
  if (!blocks(c)) return;
  if (Date.now() - Date.parse(c!.checkedAt) >= RECHECK_MS) c = (await checkConnectors([id]))[id];
  if (blocks(c)) throw new Error(c!.text);
}
