import { randomBytes } from 'node:crypto';
import type { ApiBalance, ApiDraft, ApiFormat, ApiModels, ModelApi, ModelApis } from '@ws/shared';
import { config } from '../config.ts';
import { kv, now } from '../db.ts';
import { tr, pick } from '../i18n.ts';
import { forPage, PROVIDERS, providerOf } from './apiProviders.ts';
import { pricesAt, recordUse, sizeOf, spend, type Tokens } from './apiUse.ts';
import { keychain, ownFetch, redactor } from './keychain.ts';

/*
 * Model APIs the user adds on Settings → Models (docs/MODEL-ACCESS.md "填 API"): a known provider with a key only, or any
 * address that speaks one of three formats. One is kept only after a test went through: the key is good, the model
 * answers, and whether it calls a tool, which a task needs. The key goes to the Keychain and only ever to the API's own
 * address; nothing here gives it to an agent.
 */

const KEPT = 'models.apis', MAX = 40, WAIT_MS = 60_000, MAX_ANSWER = 8_000_000;
export interface Kept { id: string; name: string; provider: string; site: string | null; format: ApiFormat; base: string; model: string; hasKey: boolean; tools: boolean; error: string | null; detail: string | null; checkedAt: string | null }
const all = (): Kept[] => kv.get<Kept[]>(KEPT) ?? [];
const get = (id: string): Kept => { const s = all().find((x) => x.id === id); if (!s) throw new Error(tr('modelApis.thereIsNoSuch')); return s; };
/** Changes one in place; read and written without a pause between, so two changes never lose each other. */
function change(id: string, f: (s: Kept) => void) { const list = all(), s = list.find((x) => x.id === id); if (!s) return; f(s); kv.set(KEPT, list); }
const account = (id: string) => `model-api:${id}`;

/** `field`: the box of the form it is about. */
export class ApiProblem extends Error { /** The account has no money or quota left. */ empty = false; constructor(m: string, readonly field: 'url' | 'key' | 'model' | null = null, readonly detail: string | null = null) { super(m); } }

// ---------- one call ----------

type Def = Pick<Kept, 'provider' | 'format' | 'base'>;
export interface Answer { status: number; json: Record<string, unknown> | null; text: string }
const PATHS: Record<ApiFormat, { models: string; ask: string }> = {
  chat: { models: '/models', ask: '/chat/completions' }, responses: { models: '/models', ask: '/responses' }, messages: { models: '/v1/models?limit=1000', ask: '/v1/messages' },
};

/** What the key goes in, by format. */
export function keyHeaders(d: Pick<Kept, 'provider' | 'format'>, key: string | null): Record<string, string> {
  return {
    ...(d.format === 'messages' ? { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) } : {}),
    // Some services that speak Anthropic's format want the key the usual way.
    ...(key && (d.format !== 'messages' || d.provider === 'custom') ? { authorization: `Bearer ${key}` } : {}),
  };
}
async function send(d: Def, key: string | null, path: string, body?: unknown, wait = WAIT_MS, stop?: AbortSignal): Promise<Answer> {
  if (config.observe) throw new ApiProblem(tr('modelApis.noApiIsCalled'));
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'LazyWhale' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  Object.assign(headers, keyHeaders(d, key));
  const url = new URL(d.base + path);
  try {
    const r = await ownFetch(url.origin)(url, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), signal: stop ? AbortSignal.any([stop, AbortSignal.timeout(wait)]) : AbortSignal.timeout(wait) });
    let text = '';
    const read = new TextDecoder();
    for await (const part of r.body ?? []) { text += read.decode(part as Uint8Array, { stream: true }); if (text.length > MAX_ANSWER) throw new Error(tr('modelApis.itsAnswerIsToo')); }
    let json: Answer['json'] = null;
    try { const j = JSON.parse(text) as unknown; if (j && typeof j === 'object' && !Array.isArray(j)) json = j as Record<string, unknown>; } catch { /* not JSON */ }
    return { status: r.status, json, text };
  } catch (e) {
    const m = String((e as Error)?.message ?? e), why = String(((e as Error)?.cause as { code?: string } | undefined)?.code ?? '') + ((e as Error)?.name ?? '');
    const local = providerOf(d.provider)?.local;
    if (/Timeout|Abort/i.test(why)) throw new ApiProblem(wait === WAIT_MS ? tr('common.noAnswerWithin60') : tr('askAi.noAnswer'), null);
    if (/ENOTFOUND|EAI_AGAIN/.test(why)) throw new ApiProblem(tr('modelApis.thisAddressDoesNot', { host: url.host }), 'url');
    if (/ECONNREFUSED/.test(why)) throw new ApiProblem(local ? tr('modelApis.isNotRunningOn', { title: pick(providerOf(d.provider)!.title) }) : tr('modelApis.nothingIsRunningAt', { host: url.host }), 'url');
    if (/CERT|SSL/i.test(why)) throw new ApiProblem(tr('common.itsSecurityCertificateIs'), 'url');
    throw new ApiProblem(tr('common.itDidNotConnect'), 'url', redactor(key ? [key] : [])(m));
  }
}

/** What a refusal means, in words; the service's own words go under it. */
export function problem(a: Answer, d: Def, key: string | null, model?: string): ApiProblem {
  const said = redactor(key ? [key] : []);
  const e = a.json?.error as { message?: unknown; code?: unknown; type?: unknown } | string | undefined;
  const own = typeof e === 'string' ? e : typeof e?.message === 'string' ? e.message : typeof a.json?.message === 'string' ? a.json.message : /<html|<!doctype/i.test(a.text) ? '' : a.text;
  const detail = said(own.replace(/\s+/g, ' ').trim()).slice(0, 600) || null;
  // Some say it only in the code (model_not_found, expired_api_key), so that is read too.
  const low = [own, ...(typeof e === 'object' ? [e?.code, e?.type] : [a.json?.code])].filter((x) => typeof x === 'string').join(' ').toLowerCase().replaceAll('_', ' ');
  const p = (m: string, f: ApiProblem['field'] = null) => new ApiProblem(m, f, detail);
  if (a.status === 402 || /insufficient.{0,20}(balance|quota|credit)|exceeded your current quota|credit balance is too low|余额不足|欠费/.test(low)) return Object.assign(p(tr('modelApis.thisAccountHasNo')), { empty: true });
  // A key that was right once: making a new one helps, typing it again does not.
  if (key && /\b(key|token|credentials?)\b.{0,40}(expired|revoked|disabled|deactivated)|(expired|revoked|disabled|deactivated).{0,20}\b(key|token|credentials?)\b|(密钥|令牌).{0,12}(过期|失效|禁用|停用)/.test(low)) return p(tr('modelApis.theKeyHasEnded'), 'key');
  if (a.status === 401 || /(invalid|incorrect|wrong|not valid).{0,20}(api[ _-]?key|x-api-key)|api[ _-]?key.{0,20}(invalid|incorrect|not valid)/.test(low)) {
    return p(key ? providerOf(d.provider)?.sites.length === 2 ? tr('modelApis.theKeyIsNot') : tr('modelApis.theKeyIsNotRight') : tr('modelApis.itWantsAKey'), 'key');
  }
  // Tools before the model: "this model does not support tools" names both.
  const no = /unsupported|(not|n't)( be| currently)? (support|available|allow|accept|enabled)|no endpoints? found|cannot|不支持/;
  if (model && a.status >= 400 && a.status < 500 && a.status !== 429 && /\btools?\b|function.?call|工具|函数调用/.test(low) && no.test(low)) return p(tr('modelApis.cannotCallToolsSo', { model }), 'model');
  if (model && /model|模型/.test(low) && (no.test(low) || /not.?found|not exist|unknown|invalid|no access|unavailable|deprecated|retired|decommissioned|不存在|无权/.test(low))) return p(tr('modelApis.cannotBeUsedThere', { model }), 'model');
  if (model && /\btools?\b|function/.test(low) && a.status === 400) return p(tr('modelApis.cannotCallToolsSo', { model }), 'model');
  if (a.status === 403) return p(tr('modelApis.itRefusedThisKey'), 'key');
  if (a.status === 404 || a.status === 405) return p(tr('modelApis.thisAddressDoesNotSpeak'), 'url');
  if (a.status === 429) return p(tr('modelApis.itSaysThereAre'));
  if (a.status >= 500) return p(tr('modelApis.theServiceItselfHas'));
  return p(tr('modelApis.itDidNotAccept', { status: a.status }));
}

// ---------- the test ----------

/** Models that do not chat. The user can still type any name. */
const NOT_CHAT = /embed|tts|whisper|dall-?e|moderation|transcri|image|realtime|audio|rerank|sora|veo-|imagen|lyria|-asr|speech|video/i;
/** The model list; null when it has none. Also finds the address when "/v1" was left out. */
async function look(d: Def, key: string | null): Promise<{ base: string; models: string[] | null }> {
  const check = providerOf(d.provider)?.keyCheck;
  if (check) { const a = await send(d, key, check); if (a.status !== 200) throw problem(a, d, key); }
  for (const base of bases(d)) {
    const a = await send({ ...d, base }, key, PATHS[d.format].models);
    if (a.status !== 200) { const p = problem(a, d, key); if (p.field === 'key' || a.status === 402) throw p; }
    const list = a.status === 200 ? a.json?.data : null;
    if (Array.isArray(list)) {
      const ids = list.flatMap((m: { id?: unknown }) => (typeof m?.id === 'string' ? [m.id.replace(/^models\//, '')] : []));
      return { base, models: ids.filter((m) => !NOT_CHAT.test(m)).sort((x, y) => x.localeCompare(y)) };
    }
  }
  return { base: d.base, models: null };
}
const bases = (d: Def) => (d.provider === 'custom' && d.format !== 'messages' && !/\/v\d\w*(\/|$)/.test(new URL(d.base).pathname) ? [d.base, `${d.base}/v1`] : [d.base]);

const PROMPT = 'This is a connection test. Call the tool lazywhale_check with word set to "ok". Say nothing else.';
const TOOL = { name: 'lazywhale_check', description: 'Tells LazyWhale that this model can call tools.' }, INPUT = { type: 'object', properties: { word: { type: 'string' } }, required: ['word'], additionalProperties: false };
const ask = (format: ApiFormat, model: string): unknown => format === 'chat' ? { model, messages: [{ role: 'user', content: PROMPT }], tools: [{ type: 'function', function: { ...TOOL, parameters: INPUT } }] }
  : format === 'responses' ? { model, input: PROMPT, store: false, tools: [{ type: 'function', ...TOOL, parameters: INPUT }] }
    : { model, max_tokens: 1024, messages: [{ role: 'user', content: PROMPT }], tools: [{ ...TOOL, input_schema: INPUT }] };

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const obj = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
/** The tokens an answer says it used, and the cost if it names one; the same for the three formats. */
export function usageOf(format: ApiFormat, json: Record<string, unknown> | null): { tokens: Tokens | null; said: number | null } {
  if (!json?.usage || typeof json.usage !== 'object') return { tokens: null, said: null };
  const u = obj(json.usage);
  // OpenRouter names US dollars, xAI "ticks" of a ten-thousand-millionth of one.
  const said = typeof u.cost === 'number' ? u.cost : typeof u.cost_in_usd_ticks === 'number' ? u.cost_in_usd_ticks / 1e10 : null;
  if (format === 'messages') return { tokens: { input: num(u.input_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), output: num(u.output_tokens) }, said };
  const [whole, more, output] = format === 'chat' ? [num(u.prompt_tokens), obj(u.prompt_tokens_details), num(u.completion_tokens)] : [num(u.input_tokens), obj(u.input_tokens_details), num(u.output_tokens)];
  const cacheRead = num(more.cached_tokens), cacheWrite = num(more.cache_write_tokens);
  return { tokens: { input: Math.max(0, whole - cacheRead - cacheWrite), cacheRead, cacheWrite, output }, said };
}
/** Did it answer in this format, and did it call the tool? */
function answered(format: ApiFormat, j: Record<string, unknown> | null): { ok: boolean; tools: boolean } {
  const list = format === 'chat' ? j?.choices : format === 'responses' ? j?.output : j?.content;
  if (!Array.isArray(list)) return { ok: false, tools: false };
  const calls = format === 'chat' ? list.flatMap((c) => { const t = obj(obj(c).message).tool_calls; return Array.isArray(t) ? t.map((x) => obj(obj(x).function).name) : []; })
    : list.filter((x) => obj(x).type === (format === 'responses' ? 'function_call' : 'tool_use')).map((x) => obj(x).name);
  return { ok: true, tools: calls.includes(TOOL.name) };
}

export const pricesOf = (s: Pick<Kept, 'provider' | 'site'>) => providerOf(s.provider)?.prices?.[s.site ?? ''];
/** One short request that costs next to nothing, on the first address that speaks the format. */
async function trial(s: Kept, key: string | null): Promise<{ base: string; tools: boolean }> {
  let last: ApiProblem | null = null;
  // One test is one call in the usage, also when a second address had to be tried.
  const note = (ok: boolean, json: Answer['json']) => recordUse({ api: s.id, name: s.name, model: s.model, ok, ...usageOf(s.format, json), prices: pricesOf(s), free: providerOf(s.provider)?.local });
  for (const base of bases(s)) {
    const a = await send({ ...s, base }, key, PATHS[s.format].ask, ask(s.format, s.model)), r = answered(s.format, a.json);
    if (a.status === 200 && r.ok) { note(true, a.json); return { base, tools: r.tools }; }
    last = a.status === 200 ? new ApiProblem(tr('modelApis.itAnswersButNot'), 'url', redactor(key ? [key] : [])(a.text).slice(0, 300)) : problem(a, s, key, s.model);
    if (last.field !== 'url') break;
  }
  note(false, null);
  throw last!;
}

// ---------- one question (askAi.ts) ----------

export interface ApiQuestion { prompt: string; schema?: object; images: { type: string; data: string }[]; timeoutMs: number; signal?: AbortSignal }
/** With a schema the answer comes as the input of this tool: every model here calls tools, and not every one takes a schema for its text. It is not forced to, since some that think first refuse that; what it then says as text is read too. */
const REPLY = { name: 'answer', description: 'Gives the answer. Call it exactly once.' };
export function apiQuestion(format: ApiFormat, model: string, q: ApiQuestion, output: number): unknown {
  const text = q.schema ? `${q.prompt}\n\nGive the answer by calling the tool "answer" once. Say nothing else.` : q.prompt;
  const pics = q.images, url = (i: typeof pics[number]) => `data:${i.type};base64,${i.data}`;
  if (format === 'chat') return {
    model, messages: [{ role: 'user', content: pics.length ? [{ type: 'text', text }, ...pics.map((i) => ({ type: 'image_url', image_url: { url: url(i) } }))] : text }],
    ...(q.schema ? { tools: [{ type: 'function', function: { ...REPLY, parameters: q.schema } }] } : {}),
  };
  if (format === 'responses') return {
    model, store: false, input: pics.length ? [{ role: 'user', content: [{ type: 'input_text', text }, ...pics.map((i) => ({ type: 'input_image', image_url: url(i) }))] }] : text,
    ...(q.schema ? { tools: [{ type: 'function', ...REPLY, parameters: q.schema, strict: false }] } : {}),
  };
  return {
    model, max_tokens: output, messages: [{ role: 'user', content: [...pics.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: i.data } })), { type: 'text', text }] }],
    ...(q.schema ? { tools: [{ ...REPLY, input_schema: q.schema }] } : {}),
  };
}
/** What it answered: the input of the tool, else its text. */
export function apiAnswer(format: ApiFormat, j: Record<string, unknown> | null): string | null {
  const list = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []), str = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' ? JSON.stringify(v) : '');
  if (format === 'chat') {
    const m = obj(list(j?.choices)[0]?.message);
    const c = list(m.tool_calls).find((x) => obj(x.function).name === REPLY.name);
    return (c && str(obj(c.function).arguments)) || (Array.isArray(m.content) ? list(m.content).map((x) => str(x.text)).join('') : str(m.content)) || null;
  }
  const items = list(format === 'responses' ? j?.output : j?.content);
  const c = items.find((x) => x.name === REPLY.name && (x.type === 'function_call' || x.type === 'tool_use'));
  if (c) return str(format === 'responses' ? c.arguments : c.input) || null;
  return (format === 'responses' ? items.filter((x) => x.type === 'message').flatMap((x) => list(x.content)) : items).map((x) => (typeof x.text === 'string' ? x.text : '')).join('') || null;
}
/** One question to the API's own model. Throws an ApiProblem, in words for the user. */
export async function askApi(id: string, q: ApiQuestion): Promise<{ text: string; model: string; tokens: { input: number; cached: number; output: number } | null }> {
  const s = get(id), key = await keyOf(s);
  const note = (ok: boolean, json: Answer['json']) => recordUse({ api: s.id, name: s.name, model: s.model, ok, ...usageOf(s.format, json), prices: pricesOf(s), free: providerOf(s.provider)?.local });
  const a = await send(s, key, PATHS[s.format].ask, apiQuestion(s.format, s.model, q, apiSize(s).output), q.timeoutMs, q.signal).catch((e) => { note(false, null); throw e; });
  const text = a.status === 200 ? apiAnswer(s.format, a.json) : null;
  note(a.status === 200, a.json);
  if (a.status !== 200) throw problem(a, s, key, s.model);
  if (!text) throw new ApiProblem(tr('askAi.noAnswer'), null, redactor(key ? [key] : [])(a.text).slice(0, 300));
  const { tokens: t } = usageOf(s.format, a.json);
  return { text, model: s.model, tokens: t && { input: t.input + t.cacheWrite, cached: t.cacheRead, output: t.output } };
}

// ---------- what the page asks for ----------

const isPrivate = (h: string) => /^(localhost|.+\.local|127\.[\d.]+|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+|\[::1\]|\[f[cd][0-9a-f:]+\])$/i.test(h);
/** The address as typed, or copied whole from a page of examples, down to what every call starts with. */
export function cleanBase(text: string, format: ApiFormat): string {
  let u: URL;
  const t = text.trim();
  try { u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(t) ? t : `https://${t}`); } catch { throw new ApiProblem(tr('modelApis.thisIsNotAn'), 'url'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ApiProblem(tr('modelApis.theAddressMustStart'), 'url');
  if (u.username || u.password || u.search || u.hash) throw new ApiProblem(tr('modelApis.leaveKeysAndOut'), 'url');
  if (u.protocol === 'http:' && !isPrivate(u.hostname)) throw new ApiProblem(tr('modelApis.thisAddressIsNot'), 'url');
  let path = u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|completions|responses|messages|models)$/, '');
  if (format === 'messages') path = path.replace(/\/v1$/, '');
  return u.origin + path;
}
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
function checkKey(v: unknown): string | null {
  const key = typeof v === 'string' ? v.trim() : '';
  if (!key) return null;
  if (!/^[\x21-\x7e]{1,1800}$/.test(key)) throw new ApiProblem(tr('modelApis.aKeyIsPlain'), 'key');
  return key;
}
const FORMATS: ApiFormat[] = ['chat', 'responses', 'messages'];
/** The draft, checked, as it would be kept. Its test has yet to run. */
function fromDraft(d: ApiDraft): { s: Kept; key: string | null } {
  const key = checkKey(d?.key), model = clean(d?.model, 200);
  const rest = { id: randomBytes(5).toString('hex'), model, hasKey: key !== null, tools: false, error: null, detail: null, checkedAt: null };
  if (d?.provider === 'custom') {
    const format = FORMATS.find((f) => f === d.format) ?? 'chat', base = cleanBase(clean(d.url, 2000), format);
    return { key, s: { ...rest, name: clean(d.name, 60) || new URL(base).host, provider: 'custom', site: null, format, base } };
  }
  const p = providerOf(String(d?.provider)), site = p?.sites.find((x) => x.id === d.site) ?? p?.sites[0];
  if (!p || !site) throw new ApiProblem(tr('modelApis.chooseAProvider'));
  if (!p.local && !key) throw new ApiProblem(tr('modelApis.fillInTheKey'), 'key');
  return { key, s: { ...rest, name: clean(d.name, 60) || pick(p.title), provider: p.id, site: site.id, format: p.format, base: site.base } };
}

const shown = (s: Kept): ModelApi => ({ ...s, today: spend(s.id, 'today'), month: spend(s.id, 'month') });
export const listApis = (): ModelApis => ({ providers: PROVIDERS.map(forPage), list: all().map(shown), pricesAt });

/** Without a model: checks the address and the key, and says which models there are. With one: tests it and keeps the API. */
export async function addApi(d: ApiDraft): Promise<ModelApi | ApiModels> {
  if (all().length >= MAX) throw new ApiProblem(tr('modelApis.atMostApis', { max: MAX }));
  const { s, key } = fromDraft(d);
  if (!s.model) return { models: (await look(s, key)).models };
  Object.assign(s, await trial(s, key), { checkedAt: now() });
  if (key) await keychain.set(account(s.id), key);
  const list = all(), names = new Set(list.map((x) => x.name)), name = s.name;
  for (let n = 2; names.has(s.name); n++) s.name = `${name} ${n}`;
  kv.set(KEPT, [...list, s]);
  return shown(s);
}

export async function keyOf(s: Kept): Promise<string | null> {
  if (!s.hasKey) return null;
  const v = await keychain.get(account(s.id));
  if (v === null) throw new ApiProblem(tr('modelApis.itsKeyIsNot'), 'key');
  return v;
}
export async function testApi(id: string): Promise<ModelApi> {
  const s = get(id);
  try {
    const r = await trial(s, await keyOf(s));
    change(id, (x) => Object.assign(x, r, { error: null, detail: null, checkedAt: now() }));
  } catch (e) {
    change(id, (x) => Object.assign(x, { error: (e as Error).message, detail: e instanceof ApiProblem ? e.detail : null, checkedAt: now() }));
  }
  return shown(get(id));
}
/** Another key, model or name. A key or a model is tried first; when that fails, nothing changes. */
export async function setApi(id: string, c: { key?: string; model?: string; name?: string }): Promise<ModelApi> {
  const s = { ...get(id) };
  const key = checkKey(c.key), model = clean(c.model, 200), name = clean(c.name, 60);
  if (key || model) {
    if (model) s.model = model;
    const r = await trial(s, key ?? await keyOf(s));
    if (key) await keychain.set(account(id), key);
    change(id, (x) => Object.assign(x, r, { model: s.model, hasKey: x.hasKey || key !== null, error: null, detail: null, checkedAt: now() }));
  }
  if (name) change(id, (x) => { x.name = name; });
  return shown(get(id));
}
export async function modelsOf(id: string): Promise<ApiModels> { const s = get(id); return { models: (await look(s, await keyOf(s))).models }; }
export async function balanceOf(id: string): Promise<ApiBalance[] | null> {
  const s = get(id), b = providerOf(s.provider)?.balance;
  if (!b) return null;
  const a = await send(s, await keyOf(s), b.path);
  if (a.status !== 200 || !a.json) return null;
  const list = b.read(a.json as never, s.site ?? '').filter((x) => Number.isFinite(x.amount) && /^[A-Z]{3}$/.test(x.currency));
  return list.length ? list : null;
}
export async function removeApi(id: string): Promise<void> {
  const s = get(id);
  if (s.hasKey) {
    await keychain.remove(account(id));
    if ((await keychain.get(account(id))) !== null) throw new Error(tr('modelApis.itsKeyCouldNot'));
  }
  kv.set(KEPT, all().filter((x) => x.id !== id));
}

// ---------- for a task ----------

const CHOSEN = 'models.taskApi';
/** The ones a task can run on: those whose model calls tools. */
export const taskApis = (): Kept[] => all().filter((s) => s.tools);
/** The API tasks run on: the one that was chosen, else the first whose model calls tools. */
export function taskApi(): Kept | null {
  const list = taskApis(), id = kv.get<string>(CHOSEN);
  return list.find((s) => s.id === id) ?? list[0] ?? null;
}
export function setTaskApi(id: string): void {
  if (!get(id).tools) throw new Error(tr('modelApis.itsModelCannotCall'));
  kv.set(CHOSEN, id);
}
export const apiOf = (id: string): Kept | null => all().find((s) => s.id === id) ?? null;
/** How much fits in the model's context and in one answer. Where nobody says: small enough for nearly all. */
export function apiSize(s: Kept): { context: number; output: number } {
  const [context, output] = sizeOf(pricesOf(s), s.model) ?? [128_000, 16_000];
  return { context, output: Math.min(output, 32_000, Math.floor(context / 2)) };
}
