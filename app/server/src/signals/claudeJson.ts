import { mkdirSync } from 'node:fs';
import { pause } from '../core/pace.ts';
import { join } from 'node:path';
import { config } from '../config.ts';
import { run } from '../sh.ts';
import { looksLikeWrite } from '../core/classify.ts';
import type { LlmPriority } from '../core/llmSlots.ts';

export interface ClaudeJsonResult<T> { ok: boolean; data: T | null; error: string | null; costUsd: number | null; ms: number }

/**
 * One short headless Claude Code turn (the user's own CLI login) that may use only the given read-only connector
 * tools, and the JSON it is told to reply with. Used for the readers that go through Claude Code's connectors (Slack
 * without a token, Gmail, Jira and Confluence without a token, the dictionary build).
 *
 * These runs read text written by other people (an email, a Slack message, a ticket), so they are locked down: the
 * user's own Claude Code settings are not loaded (`--setting-sources project`: their allow rules would otherwise
 * pre-approve shell commands and connector writes, and no LazyWhale hook watches these runs), the only built-in tool is
 * ToolSearch (to load the connector tools), and in dontAsk mode only the tools named here may run.
 */
export async function claudeJson<T>(prompt: string, allowedTools: string[], opts: { model: string; retries?: number; timeoutMs?: number; signal?: AbortSignal; /** Who asks, for the record of model calls. */ who?: string; /** About to wait in line for a model slot. */ onWait?: () => void; /** Got the slot. */ onStart?: () => void; /** 'user' when someone waits on the answer (core/llmSlots.ts). */ llm?: LlmPriority; /** claude --effort; less thinking makes a long answer arrive sooner. */ effort?: 'low' | 'medium' | 'high'; /** The Claude account it runs as, with the connectors of that one; the primary when left out. */ account?: string }): Promise<ClaudeJsonResult<T>> {
  let r = await once<T>(prompt, allowedTools, opts);
  // claude.ai connectors connect in the background; a run that started too early is retried.
  // A stopped look (the watch hub's deadline) is not retried.
  for (let i = 0; i < (opts.retries ?? 0) && !r.ok && !opts.signal?.aborted; i++) {
    await pause(20_000);
    if (opts.signal?.aborted) break;
    r = await once<T>(prompt, allowedTools, opts);
  }
  return r;
}

/** The flags that keep a reader's run to the read tools it names (see claudeJson). */
export function lockdown(allowedTools: string[]): string[] {
  // A configured tool list (signals.gmailTools, jiraTools) never lets a write through: a name that sounds like one is dropped.
  const allowed = [...new Set([...allowedTools.filter((t) => !looksLikeWrite(t.split('__').pop() ?? t, t)), ...(allowedTools.length ? ['ToolSearch'] : [])])];
  // With no tools at all, no MCP server either: without ToolSearch, Claude Code puts every MCP tool's full definition
  // into the prompt (123k tokens for a two-sentence summary, measured 11-20; 9k with --strict-mcp-config). A run that
  // reads a connector keeps them: --strict-mcp-config would drop the claude.ai connectors too.
  return ['--setting-sources', 'project', '--tools', allowed.length ? 'ToolSearch' : '', ...(allowed.length ? ['--allowedTools', allowed.join(',')] : ['--strict-mcp-config'])];
}

/**
 * A reader's run connects its claude.ai connectors before the model's first turn. Under the lockdown
 * (`--setting-sources project`) Claude Code connects them in the background instead, and with ToolSearch as the only
 * built-in tool the model then starts with no tool at all: it wrote the tool call out as text, and every Slack and
 * Gmail look failed (Claude Code 2.1.330, 2026-11-23). The read check in once() refuses such a reply; this setting
 * makes the connectors be there for the first turn.
 */
export const READER_ENV = { MCP_CONNECTION_NONBLOCKING: 'false' };

async function once<T>(prompt: string, allowedTools: string[], { model, timeoutMs = 300_000, signal, onWait, onStart, llm, effort, who, account }: Parameters<typeof claudeJson>[2]): Promise<ClaudeJsonResult<T>> {
  const cwd = join(config.dataDir, 'sync');
  mkdirSync(cwd, { recursive: true });
  let t0 = Date.now();
  onWait?.();
  // stream-json shows each tool call and its result, so the reply can be checked against what was really read.
  const r = await run(config.claude, [
    '-p', prompt, '--model', model, ...(effort ? ['--effort', effort] : []), '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk', ...lockdown(allowedTools), '--no-session-persistence',
  ], { cwd, timeoutMs, input: '', signal, llm, who, account, env: READER_ENV, onStart: () => { t0 = Date.now(); onStart?.(); } });
  const ms = Date.now() - t0;
  if (r.code !== 0 && !r.stdout.trim()) return { ok: false, data: null, error: (r.stderr || 'claude exited ' + r.code).slice(0, 400), costUsd: null, ms };
  try {
    const st = readStream(r.stdout);
    const env = st.result;
    if (!env) return { ok: false, data: null, error: 'No result from claude: ' + (r.stderr || r.stdout).slice(-200), costUsd: null, ms };
    const costUsd = env.total_cost_usd ?? null;
    if (env.is_error) return { ok: false, data: null, error: String(env.result).slice(0, 400), costUsd, ms };
    // A reader that was given connector tools must have read through one of them. Without a single successful call
    // (the connector was not connected), the model has nothing to report, and a reply would be made up: on 11-19 a
    // Jira look with no Atlassian tools loaded returned two invented assignments and a comment by people who do not
    // exist, and LazyWhale opened tasks for them.
    if (needsRead(allowedTools) && !st.reads) {
      return { ok: false, data: null, error: `The connector's tools never ran (${st.calls ? `${st.calls} call(s), none succeeded` : 'not connected'}), so the reply is not used: ${String(env.result ?? '').slice(0, 160)}`, costUsd, ms };
    }
    const text = String(env.result ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    const start = Math.min(...['[', '{'].map((c) => text.indexOf(c)).filter((i) => i >= 0));
    if (!Number.isFinite(start)) return { ok: false, data: null, error: 'No JSON in reply: ' + text.slice(0, 200), costUsd, ms };
    return { ok: true, data: JSON.parse(firstJson(text.slice(start))) as T, error: null, costUsd, ms };
  } catch (e) {
    return { ok: false, data: null, error: 'Unparseable reply: ' + String(e).slice(0, 200), costUsd: null, ms };
  }
}

/** Whether a run was given a tool that reads something (anything but ToolSearch, which only loads tools). */
const needsRead = (allowedTools: string[]) => allowedTools.some((t) => t !== 'ToolSearch');

/**
 * Claude Code's stream-json output: the final result, and the tool calls of the run. `reads` counts the calls to a
 * tool other than ToolSearch that came back without an error.
 */
export function readStream(stdout: string): { result: { result?: string; is_error?: boolean; total_cost_usd?: number } | null; calls: number; reads: number } {
  let result: { result?: string; is_error?: boolean; total_cost_usd?: number } | null = null;
  const pending = new Map<string, string>();
  let calls = 0, reads = 0;
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let e: { type?: string; message?: { content?: unknown }; result?: string; is_error?: boolean; total_cost_usd?: number };
    try { e = JSON.parse(line); } catch { continue; }
    const content = Array.isArray(e.message?.content) ? e.message!.content as { type?: string; id?: string; name?: string; tool_use_id?: string; is_error?: boolean }[] : [];
    if (e.type === 'assistant') {
      for (const c of content) if (c.type === 'tool_use' && c.id && c.name && c.name !== 'ToolSearch') { pending.set(c.id, c.name); calls++; }
    } else if (e.type === 'user') {
      for (const c of content) if (c.type === 'tool_result' && c.tool_use_id && pending.has(c.tool_use_id) && !c.is_error) reads++;
    } else if (e.type === 'result') result = e;
  }
  return { result, calls, reads };
}

/**
 * The first complete JSON value at the start of `s`. The model sometimes adds a sentence or a second value after
 * the JSON it was asked for ("Unexpected non-whitespace character after JSON"); everything after the closing
 * bracket is dropped. Strings are skipped so brackets inside them do not count.
 */
export function firstJson(s: string): string {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { if (--depth === 0) return s.slice(0, i + 1); }
  }
  return s;
}
