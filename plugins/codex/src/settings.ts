import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SessionSpec } from '@lazywhale/plugin-sdk';
import { obj, type Obj } from './rpc.ts';

/*
 * How a task's Codex is confined: its own sandbox without network, a question before every step, and none of its ways
 * out that ask nobody. Given on the command line, which wins over every settings file, and read back before the first
 * message: if one of them does not hold, the session does not start.
 */

/** The versions the gate tests (plugins/codex/test/codex.mts) passed with. The protocol is experimental and may change in any. */
export const TESTED = ['0.180.0'];

/**
 * Off: what acts outside the sandbox or on its own, and what loads tools and code LazyWhale did not choose. Among them
 * statsig_gates (since 0.180.0): with it OpenAI can switch what Codex does from its servers, so a tested version would
 * not stay as it was tested. Not here: realtime_conversation, which since 0.171.0 nobody can turn off; only the program
 * connected to Codex can start one, and that is this plugin, which never does.
 */
export const OFF = [
  'apps', 'auth_elicitation', 'browser_annotation_api', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'computer_use', 'daemon_auto_start',
  'exec_permission_approvals', 'external_agent_memory_import', 'goals', 'guardian_approval', 'hooks', 'image_generation', 'in_app_browser', 'in_app_local_automation', 'memories', 'multi_agent', 'multi_agent_v2',
  'plugin_sharing', 'plugins', 'remote_control', 'remote_plugin', 'request_permissions_tool', 'shell_snapshot', 'skill_mcp_dependency_install', 'skill_search', 'statsig_gates', 'tool_suggest', 'workspace_dependencies',
];

const s = (v: string) => JSON.stringify(v);
const git = (cwd: string, ...a: string[]) => new Promise<string>((r) => { execFile('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', ...a], (e, out) => r(e ? '' : out.trim())); });
/** The folders whose own `.codex` settings Codex would read for a session in `cwd`. */
async function projects(cwd: string): Promise<string[]> {
  const [top, common] = await Promise.all([git(cwd, '--show-toplevel'), git(cwd, '--git-common-dir')]);
  const all = [cwd, top, common && dirname(common)].filter(Boolean);
  return [...new Set(all.flatMap((p) => { try { return [p, realpathSync(p)]; } catch { return [p]; } }))];
}

export async function settings(x: SessionSpec): Promise<string[]> {
  const env = Object.entries(x.mcp.env).map(([k, v]) => `${s(k)}=${s(v)}`).join(',');
  return [
    // A repo's own .codex folder could widen the sandbox, allow commands or start servers: not read.
    `projects={${(await projects(x.cwd)).map((p) => `${s(p)}={trust_level="untrusted"}`).join(',')}}`,
    'sandbox_mode="workspace-write"', 'sandbox_workspace_write={network_access=false,writable_roots=[]}', 'approvals_reviewer="user"',
    // It runs at OpenAI, where the gate does not see what is searched for.
    'web_search="disabled"',
    `mcp_servers={${s(x.mcp.name)}={command=${s(x.mcp.command)},args=[${x.mcp.args.map(s).join(',')}],env={${env}},required=true}}`,
    'agents.enabled=false', 'analytics.enabled=false', 'feedback.enabled=false', 'check_for_update_on_startup=false',
    ...OFF.map((f) => `features.${f}=false`),
  ];
}

/** For Codex's own screen (terminal.ts): it starts nothing beside showing the conversation, and asks no question before it does. */
export const screenSettings = (home: string): string[] => [
  `projects={${s(home)}={trust_level="untrusted"}}`, 'tui.resume_cwd="session"', 'tui.show_tooltips=false', 'mcp_servers={}',
  'analytics.enabled=false', 'feedback.enabled=false', 'check_for_update_on_startup=false', ...OFF.map((f) => `features.${f}=false`),
];

/** What of it does not hold, from what Codex says it uses (config/read, experimentalFeature/list); null when all does. */
export function loose(x: SessionSpec, read: Obj, features: unknown): string | null {
  const c = obj(read.config), servers = Object.keys(obj(c.mcp_servers)), sand = obj(c.sandbox_workspace_write);
  if (c.sandbox_mode !== 'workspace-write' || sand.network_access !== false || (Array.isArray(sand.writable_roots) && sand.writable_roots.length)) return 'the sandbox';
  if (c.web_search !== 'disabled') return 'web search';
  if (servers.length !== 1 || servers[0] !== x.mcp.name || obj(obj(c.mcp_servers)[x.mcp.name]).command !== x.mcp.command) return `the MCP servers (${servers.join(', ')})`;
  if (obj(c.agents).enabled !== false) return 'sub-agents';
  if (!Array.isArray(read.layers)) return 'the settings files';
  if (read.layers.map(obj).some((l) => obj(l.name).type === 'project' && !l.disabledReason)) return "the project's own settings";
  if (!Array.isArray(features) || !features.length) return 'the list of features';
  const on = features.map(obj).filter((f) => f.enabled && OFF.includes(String(f.name))).map((f) => f.name);
  return on.length ? `features that are on (${on.join(', ')})` : null;
}
/** The same for a conversation, from what thread/start or thread/resume answers. */
export function looseThread(t: Obj): string | null {
  const b = obj(t.sandbox);
  if (t.approvalPolicy !== 'untrusted') return 'asking before every step';
  if (t.approvalsReviewer !== 'user') return 'who is asked';
  return b.type !== 'workspaceWrite' || b.networkAccess !== false || (Array.isArray(b.writableRoots) && b.writableRoots.length) ? 'the sandbox' : null;
}
