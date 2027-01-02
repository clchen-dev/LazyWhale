import type { AgentAnswer, AgentQuestion } from '@lazywhale/plugin-sdk';
import { obj, type Obj, type Rpc } from './rpc.ts';
import { OFF } from './settings.ts';

/*
 * One question to Codex's model alone (Executor.ask): LazyWhale's chat, summaries and sorting, when Codex is in use. The
 * text may hold what strangers wrote, so the model gets no tool: each feature that brings one is off, the sandbox only
 * reads, every request is refused, and a question whose model starts a step all the same is ended at once.
 */

/** Off besides what a task's Codex has off. Codex does not start with a name it does not know: test/only.mts runs the real one. */
const TOOLS = [
  'shell_tool', 'unified_exec', 'code_mode', 'code_mode_only', 'code_mode_host', 'view_image', 'sleep_tool', 'js_repl', 'apply_patch_freeform', 'standalone_web_search', 'search_tool',
  'default_mode_request_user_input', 'collaboration_modes', 'artifact', 'deferred_executor', 'token_budget', 'current_time_reminder',
];
/** What the model is told comes as an empty list of tools; `update_plan` and the like only talk to this program. */
export const askSettings = (): string[] => [
  'sandbox_mode="read-only"', 'web_search="disabled"', 'mcp_servers={}', 'project_doc_max_bytes=0',
  'agents.enabled=false', 'analytics.enabled=false', 'feedback.enabled=false', 'check_for_update_on_startup=false',
  ...[...OFF, ...TOOLS].map((f) => `features.${f}=false`),
];

/** For reading which apps the account is connected to: the same, but with the feature that knows them. No conversation is started, so nothing can use one. */
export const appsSettings = (): string[] => askSettings().filter((x) => x !== 'features.apps=false');

const HOW = 'You answer one question for LazyWhale, a program on the user\'s computer. You have no tools and need none: everything you need is in the message. Answer at once with the answer itself, and nothing about how you got to it.';

type Schema = { [k: string]: unknown };
const KEEP = ['type', 'description', 'enum'];
/**
 * The schema as OpenAI takes it: every property required, so one that may be left out may be null instead (`without`
 * takes those out again). Null when it cannot be said that way, as with names that are not known before.
 */
export function strict(s: Schema): Schema | null {
  const out: Schema = Object.fromEntries(Object.entries(s).filter(([k]) => KEEP.includes(k)));
  if (s.const !== undefined) out.enum = [s.const];
  if (Array.isArray(s.anyOf)) { const all = s.anyOf.map((x) => strict(obj(x))); if (all.includes(null)) return null; return { ...out, anyOf: all }; }
  if (!s.type && !out.enum) return null;
  const is = (t: string) => s.type === t || (Array.isArray(s.type) && s.type.includes(t));
  if (is('array')) { const items = strict(obj(s.items)); if (!items) return null; out.items = items; }
  if (is('object')) {
    const props = Object.entries(obj(s.properties)), need = Array.isArray(s.required) ? s.required : [];
    if (!props.length || (s.additionalProperties && typeof s.additionalProperties === 'object')) return null;
    const made: Schema = {};
    for (const [k, v] of props) {
      const p = strict(obj(v));
      if (!p) return null;
      made[k] = need.includes(k) ? p : orNull(p);
    }
    Object.assign(out, { properties: made, required: props.map(([k]) => k), additionalProperties: false });
  }
  return out;
}
function orNull(p: Schema): Schema {
  if (Array.isArray(p.anyOf)) return { ...p, anyOf: [...p.anyOf, { type: 'null' }] };
  const types = Array.isArray(p.type) ? p.type : p.type ? [p.type] : [];
  if (types.includes('null')) return p;
  return { ...p, ...(types.length ? { type: [...types, 'null'] } : {}), ...(Array.isArray(p.enum) ? { enum: [...p.enum, null] } : {}) };
}
/** The answer without the nulls that only say "left out". */
export function without(v: unknown, s: Schema): unknown {
  if (Array.isArray(v)) return v.map((x) => without(x, obj(s.items)));
  if (!v || typeof v !== 'object') return v;
  const props = obj(s.properties), need = Array.isArray(s.required) ? s.required : [];
  return Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== null || need.includes(k)).map(([k, x]) => [k, without(x, obj(props[k]))]));
}

/** What starts a step, and so must never come. */
const TALK = ['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction'];
/** One question and its answer, on a Codex that `askSettings` started. `cwd`: an empty folder. */
export async function question(rpc: Rpc, heard: { told: (method: string, p: Obj) => void }, q: AgentQuestion, cwd: string, signal: AbortSignal): Promise<AgentAnswer> {
  const schema = q.schema ? strict(q.schema) : null;
  const text = q.schema && !schema ? `${q.prompt}\n\nAnswer with JSON only, of this JSON Schema:\n${JSON.stringify(q.schema)}` : q.prompt;
  let last = '', tokens: { input: number; cached: number; output: number } | null = null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const over = new Promise<Obj>((ok, no) => {
    heard.told = (method, p) => {
      const item = obj(p.item);
      if ((method === 'item/started' || method === 'item/completed') && !TALK.includes(String(item.type))) no(new Error(`Codex started a step (${String(item.type)}) where it must only answer`));
      else if (method === 'item/completed' && item.type === 'agentMessage') last = String(item.text ?? '');
      else if (method === 'thread/tokenUsage/updated') { const t = obj(obj(p.tokenUsage).total); tokens = { input: Math.max(0, num(t.inputTokens) - num(t.cachedInputTokens)), cached: num(t.cachedInputTokens), output: num(t.outputTokens) }; }
      else if (method === 'turn/completed') ok(obj(p.turn));
      else if (method === 'closed') no(new Error('Codex ended before it answered'));
    };
    signal.addEventListener('abort', () => no(new Error('stopped')), { once: true });
  });
  over.catch(() => undefined);
  const t = await rpc.request('thread/start', { approvalPolicy: 'untrusted', sandbox: 'read-only', cwd, ephemeral: true, developerInstructions: HOW }, 60_000);
  if (t.approvalPolicy !== 'untrusted' || obj(t.sandbox).type !== 'readOnly' || obj(t.sandbox).networkAccess === true) throw new Error('Codex does not keep to its sandbox');
  const model = typeof t.model === 'string' ? t.model : null;
  await rpc.request('turn/start', {
    threadId: String(obj(t.thread).id), effort: q.effort, ...(schema ? { outputSchema: schema } : {}),
    input: [{ type: 'text', text, text_elements: [] }, ...(q.images ?? []).map((path) => ({ type: 'localImage', path }))],
  }, 60_000);
  const turn = await over, e = obj(turn.error);
  if (turn.status !== 'completed') {
    const problem = [e.message, e.additionalDetails].filter(Boolean).join('\n') || 'Codex stopped with an error.', why = String(typeof e.codexErrorInfo === 'string' ? e.codexErrorInfo : '');
    return { ok: false, why: why === 'usageLimitExceeded' ? 'limit' : why === 'unauthorized' ? 'setup' : 'other', problem };
  }
  if (!last.trim()) return { ok: false, why: 'other', problem: 'Codex gave no answer.' };
  if (schema) try { last = JSON.stringify(without(JSON.parse(last), q.schema!)); } catch { /* not JSON: LazyWhale says so */ }
  return { ok: true, text: last, model, tokens };
}
