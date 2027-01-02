import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.ts';

/*
 * What tools one connected app has on a Claude account, and which of them only read: the app says so itself, tool by
 * tool (MCP annotations). Asked over the same stream-json protocol as the SDK's mcpServerStatus(), without a prompt, so
 * no model runs. The app is connected again first: until then Claude Code may repeat an old "needs sign-in" (2.1.358).
 */

export interface ServerTool { name: string; readOnly: boolean }
interface Answer { request_id?: string; subtype?: string; response?: { mcpServers?: { name?: unknown; status?: unknown; tools?: { name?: unknown; annotations?: { readOnly?: unknown } }[] }[] } }

const TIMEOUT_MS = 90_000;
const FLAGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project', '--tools', '', '--no-session-persistence'];

/** Null: the app did not connect, or Claude Code gave no answer. */
export function listTools(env: NodeJS.ProcessEnv, server: string, signal?: AbortSignal): Promise<ServerTool[] | null> {
  if (config.observe) return Promise.resolve(null);
  return new Promise((done) => {
    const cwd = join(config.dataDir, 'sync');
    mkdirSync(cwd, { recursive: true });
    const p = spawn(config.claude, FLAGS, { cwd, env: { ...env, MCP_CONNECTION_NONBLOCKING: 'false' }, stdio: ['pipe', 'pipe', 'ignore'], timeout: TIMEOUT_MS, signal });
    const waiting = new Map<string, (a: Answer) => void>();
    let buf = '';
    const end = (tools: ServerTool[] | null) => { done(tools); p.kill(); };
    const ask = (id: string, request: object) => new Promise<Answer>((got) => { waiting.set(id, got); p.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: id, request })}\n`); });
    p.stdin.on('error', () => undefined);
    p.on('error', () => done(null)); p.on('close', () => done(null));
    p.stdout.on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          const m = JSON.parse(line) as { type?: string; response?: Answer };
          if (m.type === 'control_response' && m.response?.request_id) waiting.get(m.response.request_id)?.(m.response);
        } catch { /* not a message of the protocol */ }
      }
    });
    void (async () => {
      await ask('start', { subtype: 'initialize' });
      await ask('connect', { subtype: 'mcp_reconnect', serverName: server });
      const s = (await ask('status', { subtype: 'mcp_status' })).response?.mcpServers?.find((x) => x.name === server);
      end(s?.status === 'connected' && Array.isArray(s.tools) ? s.tools.flatMap((t) => (typeof t.name === 'string' ? [{ name: t.name, readOnly: t.annotations?.readOnly === true }] : [])) : null);
    })().catch(() => end(null));
  });
}
