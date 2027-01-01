import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config, ME } from './config.ts';
import { run } from './sh.ts';
import { L, LANG } from './i18n.ts';

/*
 * Auto-review of permission prompts (page switch 自动审核权限, off by default).
 *
 * Sessions run with --dangerously-skip-permissions, yet Claude Code still asks for some commands (an `rm -rf` on a
 * variable path, a cd outside the project, …). Those become 权限 cards. With the switch on, LazyWhale has a model read the
 * request first: a request that only reads, or only changes files inside the task's own folders, is allowed on its
 * own and noted in the task's log; anything else stays a card for the user, with the model's reason on it.
 *
 * Two floors the model cannot lift: commands that reach outside this Mac or change shared state (push, gh writes,
 * curl writes, kubectl, ssh, database clients, kill, rm at / or ~) always go to the user, and a failed or unclear
 * review counts as "not safe". The action gate still runs before every tool call, so anything outward is held there
 * regardless.
 */

export interface PermitVerdict { safe: boolean; reason: string }

const NEVER: [RegExp, () => string][] = [
  [/\bgit\s+push\b/, () => 'git push'],
  [/\bgh\s+(pr|issue|release|repo|workflow|run)\s+(merge|review|comment|create|close|edit|delete|reopen|ready|rerun|cancel)\b/, () => L('gh 写入操作', 'a gh write')],
  [/\bgh\s+api\b[^|;&]*(-X\s*(POST|PUT|PATCH|DELETE)|--method\s+(POST|PUT|PATCH|DELETE)|\s-[fF]\s)/i, () => L('gh api 写入操作', 'a gh api write')],
  [/\bcurl\b[^|;&]*(-X\s*(POST|PUT|PATCH|DELETE)|--data\b|\s-d\s|\s-F\s|--upload-file)/i, () => L('curl 写请求', 'a curl write request')],
  [/\b(kubectl|helm|ssh|scp|sudo|terraform|aws|gcloud|az)\b/, () => L('远程或提权命令', 'a remote or privileged command')],
  [/\b(mysql|clickhouse-client|cqlsh|ysqlsh|psql|redis-cli)\b/, () => L('数据库客户端', 'a database client')],
  [/\b(kill|pkill|killall)\b/, () => L('结束进程', 'a command that ends processes')],
  [/\brm\s+(-\w+\s+)*(\/|~|\$HOME|\/Users\/[^/\s]+)\/?(\s|$|\*)/, () => L('删除根目录或个人目录', 'deleting the root or home folder')],
  [/\bgit\s+config\s+--global\b|\bsecurity\s+(find|delete|add)-/, () => L('全局配置或钥匙串', 'a change to global config or the Keychain')],
];

/** The hard floor: a reason if this request must go to the user whatever the model says. */
export function neverAuto(tool: string, command: string): string | null {
  if (tool !== 'Bash') return null;
  for (const [re, why] of NEVER) if (re.test(command)) return why();
  return null;
}

const schema = () => ({
  type: 'object',
  properties: {
    safe: { type: 'boolean', description: 'true only if the request is clearly safe by every rule' },
    reason: { type: 'string', description: `One short sentence in ${LANG()}: what the command does and why it is or is not safe.` },
  },
  required: ['safe', 'reason'],
});

export async function reviewPermit(p: { tool: string; command: string; cwd: string; task: string | null; title: string }): Promise<PermitVerdict> {
  const floor = neverAuto(p.tool, p.command);
  if (floor) return { safe: false, reason: L(`包含${floor}，按规则必须由你决定`, `This includes ${floor}. By rule that is always your call`) };
  const prompt = `A Claude Code session working for ${ME} asks permission for one tool call. Decide whether it can be allowed without asking ${ME}.

Session working folder: ${p.cwd}
Task: ${p.task ?? '-'} ${p.title}
Tool: ${p.tool}
Request:
<<<
${p.command.slice(0, 6000)}
>>>

Safe means ALL of these hold:
- It only reads, searches, builds, or runs tests locally; or it creates, changes or deletes files only inside the session's working folder, its git worktree, its scratchpad (/private/tmp/claude-*, /tmp), or build output folders.
- Nothing leaves this Mac: no push, no posting, no write calls to any web API, no messages.
- No production or remote systems, no databases, no ssh/kubectl.
- No change to global or shared state: ~/.claude, shell profiles, global git config, the Keychain, other worktrees or the main checkout, system folders.
- It does not stop processes it did not start, and does not read secrets to send them somewhere.
Work out what shell variables like $R or $(pwd) expand to from the command itself and the working folder. If any part is unclear, it is NOT safe.`;
  const cwd = join(config.dataDir, 'sync');
  mkdirSync(cwd, { recursive: true });
  try {
    const r = await run(config.claude, ['-p', '--model', config.judgeModel, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
      '--no-session-persistence', '--json-schema', JSON.stringify(schema()), prompt], { cwd, timeoutMs: 180_000, input: '', llm: 'user' });
    const out = JSON.parse(r.stdout) as { structured_output?: PermitVerdict };
    const v = out.structured_output;
    if (!v || typeof v.safe !== 'boolean') return { safe: false, reason: L('审核没有得出结论，交给你决定', 'The review gave no verdict, so it is your call') };
    return { safe: v.safe, reason: String(v.reason ?? '').slice(0, 300) };
  } catch (e) {
    return { safe: false, reason: L(`审核出错，交给你决定：${String((e as Error).message).slice(0, 100)}`, `The review failed, so it is your call: ${String((e as Error).message).slice(0, 100)}`) };
  }
}
