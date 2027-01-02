import { db, now } from '../db.ts';
import { tr } from '../i18n.ts';
import { MAC, idOfDir, primaryId } from './accountUsage.ts';

/*
 * Every one-shot model call LazyWhale makes (`claude -p`, through sh.ts run): who made it, with which model, how long it
 * took, what it used and what it cost. These runs keep no transcript (--no-session-persistence), so without this
 * nothing says where the tokens of the watchers, digests, briefs and summaries go. Kept RETAIN_DAYS days; the Machine
 * page sums them by caller (GET /api/llm/usage).
 *
 * It also recognises the two failures that are not the call's own: the login ran out, and the usage limit is
 * reached. Both come back as a plain sentence instead of the CLI's raw text, and while one stands background calls
 * are not started at all (each would fail the same way and, for the limit, eat into what is left when it resets).
 */

const RETAIN_DAYS = 14;
db.exec(`
  CREATE TABLE IF NOT EXISTS llm_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, who TEXT NOT NULL, model TEXT NOT NULL, ms INTEGER NOT NULL, ok INTEGER NOT NULL,
    cost_usd REAL, input INTEGER, cache_write INTEGER, cache_read INTEGER, output INTEGER, error TEXT
  );
  CREATE INDEX IF NOT EXISTS llm_calls_at ON llm_calls (at);
`);

export interface ClaudeProblem { kind: 'limit' | 'login'; text: string }
/** The login ran out, or the usage limit is reached, read from what the CLI printed; null for anything else. */
export function claudeProblem(text: string): ClaudeProblem | null {
  if (/hit your (weekly|session|usage|5-hour)?\s*limit|usage limit reached|rate limit.*(reached|exceeded)/i.test(text)) {
    const until = /resets?\s+(?:at\s+)?([^\n.·|]{3,40})/i.exec(text)?.[1]?.trim();
    return { kind: 'limit', text: tr('llmLog.claudesUsageLimitIs', { until, hasUntil: !!until }) };
  }
  if (/failed to authenticate|login (has )?(expired|reached its time limit)|reached its time limit|please run \/login|not logged in|invalid api key|oauth token (has )?expired/i.test(text)) {
    if (primaryId() !== MAC) return { kind: 'login', text: tr('llmLog.thePrimaryClaudeAccounts') };
    return { kind: 'login', text: tr('llmLog.theClaudeLoginRan') };
  }
  return null;
}

/** While a problem stands: background calls are not started until this time. A good call clears it. */
let held: { until: number; problem: ClaudeProblem } | null = null;
const HOLD_MS = { limit: 10 * 60_000, login: 3 * 60_000 };
export const llmHeld = (at = Date.now()): ClaudeProblem | null => (held && at < held.until ? held.problem : null);
export const clearLlmHold = () => { held = null; };

interface Usage { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number }
interface Env { total_cost_usd?: number; usage?: Usage; is_error?: boolean; result?: unknown }
/** The result object of a run: the whole output with --output-format json, the last "result" line with stream-json. */
function envelope(stdout: string): Env | null {
  const t = stdout.trim();
  if (!t.startsWith('{')) return null;
  try { const j = JSON.parse(t) as Env; if (j && typeof j === 'object') return j; } catch { /* stream-json: one object a line */ }
  for (const line of t.split('\n').reverse()) {
    if (!line.includes('"type":"result"')) continue;
    try { return JSON.parse(line) as Env; } catch { /* a cut line */ }
  }
  return null;
}

/** The module that made the call, from the stack: the first file of LazyWhale's own that is not the plumbing. */
export function callerOf(stack: string | undefined): string {
  for (const line of (stack ?? '').split('\n').slice(1)) {
    const m = /\/server\/src\/((?:[\w-]+\/)*[\w-]+)\.ts/.exec(line);
    if (m && !/^(sh|core\/llmLog|core\/llmSlots|core\/askAi|signals\/claudeJson|uploads)$/.test(m[1]!)) return m[1]!.replace(/^plugins\//, '');
  }
  return 'unknown';
}

let since = 0;
/** One finished call. Returns the login or limit problem it ran into, if it did. */
export function recordCall(c: { who: string; args: string[]; ms: number; code: number; stdout: string; stderr: string; dir?: string }): ClaudeProblem | null {
  const env = envelope(c.stdout);
  const failed = c.code !== 0 || !!env?.is_error;
  const said = failed ? `${c.stderr.slice(-600)}\n${typeof env?.result === 'string' ? env.result.slice(0, 600) : c.stdout.slice(-600)}` : '';
  const problem = failed ? claudeProblem(said) : null;
  // Another account (an app of it is watched, or it was the primary when the call began): says nothing about the one LazyWhale uses, so it neither holds nor lets go.
  if (idOfDir(c.dir) !== primaryId()) { if (problem) problem.text = tr(problem.kind === 'login' ? 'llmLog.thisAccountsLogin' : 'llmLog.thisAccountsLimit'); }
  else if (problem) held = { until: Date.now() + HOLD_MS[problem.kind], problem };
  else if (!failed) held = null;
  const u = env?.usage ?? {};
  const model = c.args[c.args.indexOf('--model') + 1] ?? '?';
  try {
    db.prepare('INSERT INTO llm_calls (at, who, model, ms, ok, cost_usd, input, cache_write, cache_read, output, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(now(), c.who, c.args.includes('--model') ? model : '?', Math.round(c.ms), failed ? 0 : 1, env?.total_cost_usd ?? null, u.input_tokens ?? null, u.cache_creation_input_tokens ?? null, u.cache_read_input_tokens ?? null, u.output_tokens ?? null,
        failed ? (problem?.kind ?? said.replace(/\s+/g, ' ').trim().slice(0, 160)) : null);
    if (++since >= 200) { since = 0; db.prepare('DELETE FROM llm_calls WHERE at < ?').run(new Date(Date.now() - RETAIN_DAYS * 864e5).toISOString()); }
  } catch { /* the record is never worth failing a call for */ }
  return problem;
}

/** One finished call to something other than Claude Code (askAi.ts). What it cost is not known here: an API's own use is counted in apiUse.ts. */
export function recordAsk(c: { who: string; model: string; ms: number; tokens: { input: number; cached: number; output: number } | null; error: string | null }): void {
  try {
    db.prepare('INSERT INTO llm_calls (at, who, model, ms, ok, cost_usd, input, cache_write, cache_read, output, error) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?)')
      .run(now(), c.who, c.model, Math.round(c.ms), c.error === null ? 1 : 0, c.tokens?.input ?? null, c.tokens?.cached ?? null, c.tokens?.output ?? null, c.error?.replace(/\s+/g, ' ').slice(0, 160) ?? null);
  } catch { /* the record is never worth failing a call for */ }
}

export interface LlmUsageRow { who: string; model: string; calls: number; failed: number; costUsd: number; input: number; cacheWrite: number; cacheRead: number; output: number; avgMs: number }
/** The calls of the last `hours`, summed by caller and model, the most expensive first. */
export function llmUsage(hours = 24): { hours: number; rows: LlmUsageRow[]; held: ClaudeProblem | null } {
  const rows = db.prepare(`SELECT who, model, COUNT(*) AS calls, SUM(1 - ok) AS failed, COALESCE(SUM(cost_usd), 0) AS costUsd, COALESCE(SUM(input), 0) AS input,
    COALESCE(SUM(cache_write), 0) AS cacheWrite, COALESCE(SUM(cache_read), 0) AS cacheRead, COALESCE(SUM(output), 0) AS output, ROUND(AVG(ms)) AS avgMs
    FROM llm_calls WHERE at > ? GROUP BY who, model ORDER BY costUsd DESC, calls DESC`).all(new Date(Date.now() - hours * 3600_000).toISOString()) as LlmUsageRow[];
  return { hours, rows, held: llmHeld() };
}
