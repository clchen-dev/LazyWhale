import { mkdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { AgentQuestion } from '@lazywhale/plugin-sdk';
import { config } from '../config.ts';
import { tr } from '../i18n.ts';
import { claudeJson } from '../uploads.ts';
import { firstJson } from '../signals/claudeJson.ts';
import { agentAsk, CLAUDE, claudeLacks, claudeNeeds } from './executors.ts';
import { API, choices, chosen, executorNow, hasQuota, nameOf, ranOut } from './inUse.ts';
import { callerOf, claudeProblem, recordAsk } from './llmLog.ts';
import { sessionModel } from './sessionModel.ts';
import { withLlmSlot, type LlmPriority } from './llmSlots.ts';
import { ApiProblem, apiOf, askApi, taskApis } from './modelApis.ts';
import { logger } from './log.ts';

const log = logger('askAi');

/*
 * One question to a model, answered at once and without any tool (docs/MODEL-ACCESS.md "One question"): the main chat,
 * and all of LazyWhale's own work in the background. It goes to what is in use on Settings → Models, whichever that is:
 * Claude Code, the agent of a plugin (Executor.ask), or a model API, called straight from here. None of them is needed
 * for anything: where the one in use is not set up, the question goes to another one that is, and only when there is
 * none at all does it fail.
 */

/** How much the answer is worth: `chat` and `judge` are read by the user, `quick` is sorting and naming. */
export type Worth = 'chat' | 'judge' | 'quick';
export interface Ask {
  prompt: string;
  /** JSON Schema of the answer (an object). Without it the answer is text. */
  schema?: object;
  images?: string[];
  worth: Worth;
  /** A model of Claude Code's, where the caller has one of its own; the others use the one they are set to. */
  model?: string;
  timeoutMs: number;
  /** Where Claude Code runs. */
  cwd?: string;
  llm?: LlmPriority;
  /** Who asks, for the record of calls; the calling module when left out. */
  who?: string;
  signal?: AbortSignal;
}

/** This one cannot be asked until the user sets something up: another one is. */
class NotSetUp extends Error {}
/** Its account has nothing left for now. */
class Empty extends Error {}

const MODEL: Record<Worth, () => string> = { chat: () => config.chatModel, judge: () => config.judgeModel, quick: () => config.dispatchModel };
const EFFORT: Record<Worth, AgentQuestion['effort']> = { chat: 'medium', judge: 'high', quick: 'low' };

// ---------- the three ways ----------

async function byClaude(q: Ask, who: string): Promise<unknown> {
  const needs = await claudeNeeds();
  if (needs) throw new NotSetUp(claudeLacks(needs));
  const cwd = q.cwd ?? join(config.dataDir, 'dispatch');
  mkdirSync(cwd, { recursive: true });
  // A prompt that starts with a dash would be read as a flag.
  const prompt = q.prompt.startsWith('-') ? `\n${q.prompt}` : q.prompt;
  // sh.ts run() gives the slot, records the call and holds background calls back while the login or the limit is a problem.
  const { r, out } = await claudeJson(['--model', q.model ?? MODEL[q.worth](), '--tools', '', '--strict-mcp-config', '--no-session-persistence', ...(q.schema ? ['--json-schema', JSON.stringify(q.schema)] : [])],
    prompt, q.images ?? [], { cwd, timeoutMs: q.timeoutMs, llm: q.llm, who, signal: q.signal });
  const said = (typeof out?.result === 'string' && out.result.trim()) || (r.stderr || r.stdout).trim();
  if (!out || out.is_error || r.code !== 0) {
    if (claudeProblem(said)?.kind === 'login' || said === tr('llmLog.theClaudeLoginRan') || said === tr('llmLog.thePrimaryClaudeAccounts')) throw new NotSetUp(r.stderr.trim() || said);
    throw new Error(said.slice(0, 300) || tr('askAi.noAnswer'));
  }
  if (!q.schema) return out.result ?? '';
  const a = out.structured_output ?? jsonIn(out.result ?? '');
  if (!a || typeof a !== 'object') throw new Error(said ? tr('askAi.said', { said: said.slice(0, 200) }) : tr('askAi.noAnswer'));
  return a;
}

/** One of the others, with the slot and the record that run() gives Claude Code. */
function counted<T extends { model: string | null; tokens: { input: number; cached: number; output: number } | null }>(q: Ask, who: string, from: string, f: () => Promise<T>): Promise<T> {
  const stop = (q.llm ?? 'background') === 'background' ? held.get(from) : undefined;
  if (stop && Date.now() < stop.until) return Promise.reject(new Empty(stop.text));
  return withLlmSlot(q.llm ?? 'background', async () => {
    const t0 = Date.now();
    try {
      const a = await f();
      held.delete(from);
      hasQuota(from);
      recordAsk({ who, model: a.model ?? from, ms: Date.now() - t0, tokens: a.tokens, error: null });
      return a;
    } catch (e) {
      if (!q.signal?.aborted && !(e instanceof NotSetUp)) recordAsk({ who, model: from, ms: Date.now() - t0, tokens: null, error: e instanceof Empty ? 'limit' : (e as Error).message });
      if (e instanceof Empty) held.set(from, { until: Date.now() + HOLD_MS, text: e.message });
      throw e;
    }
  }, q.signal);
}
/** With nothing left, work in the background is not tried again for a while. */
const held = new Map<string, { until: number; text: string }>(), HOLD_MS = 10 * 60_000;
export const clearAskHolds = () => held.clear();

async function byAgent(id: string, q: Ask, who: string, prompt: string): Promise<string> {
  const { model } = sessionModel(id);
  const a = await counted(q, who, id, async () => {
    const r = await agentAsk(id, { prompt, ...(q.schema ? { schema: q.schema as AgentQuestion['schema'] } : {}), images: q.images ?? [], effort: EFFORT[q.worth], timeoutMs: q.timeoutMs, ...(model ? { model } : {}) }, q.signal).catch((e: Error) => {
      if (q.signal?.aborted) throw e;
      throw new NotSetUp(e.message);
    });
    if (!r) throw new NotSetUp(tr('askAi.cannotAnswer', { id }));
    if (r.ok) return r;
    throw r.why === 'setup' ? new NotSetUp(r.problem) : r.why === 'limit' ? new Empty(r.problem) : new Error(r.problem);
  });
  return a.text;
}

const MEDIA: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
async function byApi(id: string, q: Ask, who: string, prompt: string): Promise<string> {
  const images = (q.images ?? []).flatMap((f) => { const type = MEDIA[extname(f).toLowerCase()]; return type ? [{ type, data: readFileSync(f).toString('base64') }] : []; });
  const a = await counted(q, who, API + id, async () => {
    const one = (pics: typeof images) => askApi(id, { prompt, schema: q.schema, images: pics, timeoutMs: q.timeoutMs, signal: q.signal });
    try {
      // Not every model sees: the words alone are better than no answer.
      return await one(images).catch((e) => { if (!images.length || (e instanceof ApiProblem && (e.empty || e.field === 'key' || e.field === 'url'))) throw e; return one([]); });
    } catch (e) {
      if (e instanceof ApiProblem && e.empty) throw new Empty(e.message);
      if (e instanceof ApiProblem && e.field === 'key') throw new NotSetUp(e.message);
      throw e;
    }
  });
  return a.text;
}

// ---------- the answer ----------

type Schema = { [k: string]: unknown };
const own = (v: unknown): Schema => (v && typeof v === 'object' && !Array.isArray(v) ? v as Schema : {});
const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
/** What in `v` is not as the schema says, in words for the model; null when all is. Only what LazyWhale's schemas use. */
export function misfit(v: unknown, s: Schema, at = 'the answer'): string | null {
  const types = s.type === undefined ? [] : Array.isArray(s.type) ? s.type as string[] : [s.type as string], is = typeOf(v);
  if (types.length && !types.includes(is) && !(types.includes('integer') && Number.isInteger(v))) return `${at} must be ${types.join(' or ')}, not ${is}`;
  if (Array.isArray(s.enum) && !s.enum.includes(v)) return `${at} must be one of ${JSON.stringify(s.enum)}`;
  if (is === 'array') for (const [i, x] of (v as unknown[]).entries()) { const m = misfit(x, own(s.items), `${at}[${i}]`); if (m) return m; }
  if (is === 'object') {
    const o = v as Schema, props = own(s.properties);
    for (const k of Array.isArray(s.required) ? s.required as string[] : []) if (!(k in o)) return `${at} has no "${k}"`;
    for (const [k, x] of Object.entries(o)) if (k in props) { const m = misfit(x, own(props[k]), `${at}.${k}`); if (m) return m; }
  }
  return null;
}
/** The JSON in what a model said: bare, in a code block, or with a sentence around it. */
export function jsonIn(text: string): unknown {
  const t = text.trim();
  try { return JSON.parse(t); } catch { /* below */ }
  const i = t.search(/[{[]/);
  if (i < 0) return undefined;
  try { return JSON.parse(firstJson(t.slice(i))); } catch { return undefined; }
}

async function byOther(id: string, q: Ask, who: string): Promise<unknown> {
  const say = (prompt: string) => (id.startsWith(API) ? byApi(id.slice(API.length), q, who, prompt) : byAgent(id, q, who, prompt));
  const text = await say(q.prompt);
  if (!q.schema) return text.trim();
  const got = jsonIn(text), bad = got === undefined ? 'it is not JSON' : misfit(got, q.schema as Schema);
  if (!bad) return got;
  // Once more, told what was wrong: models differ in how well they keep to a form.
  const again = jsonIn(await say(`${q.prompt}\n\nYour last answer could not be used: ${bad}. Answer again, exactly in the form asked for.`));
  const still = again === undefined ? 'it is not JSON' : misfit(again, q.schema as Schema);
  if (still) throw new Error(tr('askAi.notInForm'));
  return again;
}

/** What answers such a question now, for the record of what wrote something. */
export const answersWith = (w: Worth): string => { const id = chosen(); return id === CLAUDE ? MODEL[w]() : id.startsWith(API) ? apiOf(id.slice(API.length))?.model ?? id : nameOf({ executor: id }); };

const ask = (id: string, q: Ask, who: string) => (id === CLAUDE ? byClaude(q, who) : byOther(id, q, who));

/** The answer: an object of the schema's shape, or text. Throws in words for the user. */
export async function askAi<T = string>(q: Ask): Promise<T> {
  const who = q.who ?? callerOf(new Error().stack), first = chosen();
  let why: Error;
  try { return await ask(first, q, who) as T; } catch (e) {
    if (e instanceof Empty) void ranOut(first.startsWith(API) ? executorNow() : first).catch((x) => log.warn('no quota left:', x));
    if (!(e instanceof NotSetUp) || q.signal?.aborted) throw e;
    why = e;
  }
  // One on free models is not among them: what is asked may be private, and the user did not choose it.
  // An API answers by itself: that OpenCode, which does tasks with it, is missing does not matter here.
  const others = [...(await choices()).filter((c) => !c.problem && !c.free).map((c) => c.id), ...taskApis().map((a) => API + a.id)].filter((id, i, all) => id !== first && all.indexOf(id) === i);
  for (const id of others) {
    try { return await ask(id, q, who) as T; } catch (e) { if (!(e instanceof NotSetUp) || q.signal?.aborted) throw e; }
  }
  // One that was set up once says what it lacks now; with nothing ever chosen there is nothing to say it of.
  throw first === CLAUDE && await claudeNeeds() ? new Error(tr('askAi.nothingConnected')) : why;
}
