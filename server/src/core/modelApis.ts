import { randomBytes } from 'node:crypto';
import type { ApiBalance, ApiDraft, ApiFormat, ApiModels, ModelApi, ModelApis } from '@ws/shared';
import { config } from '../config.ts';
import { kv, now } from '../db.ts';
import { L } from '../i18n.ts';
import { forPage, PROVIDERS, providerOf } from './apiProviders.ts';
import { pricesAt, recordUse, spend, type Tokens } from './apiUse.ts';
import { keychain, ownFetch, redactor } from './keychain.ts';

/*
 * Model APIs the user adds on Settings → Models: a known provider with a key only, or any
 * address that speaks one of three formats. One is kept only after a test went through: the key is good, the model
 * answers, and whether it calls a tool, which a task needs. The key goes to the Keychain and only ever to the API's own
 * address; nothing here gives it to an agent.
 */

const KEPT = 'models.apis', MAX = 40, WAIT_MS = 60_000, MAX_ANSWER = 8_000_000;
interface Kept { id: string; name: string; provider: string; site: string | null; format: ApiFormat; base: string; model: string; hasKey: boolean; tools: boolean; error: string | null; detail: string | null; checkedAt: string | null }
const all = (): Kept[] => kv.get<Kept[]>(KEPT) ?? [];
const get = (id: string): Kept => { const s = all().find((x) => x.id === id); if (!s) throw new Error(L('没有找到这个 API。', 'There is no such API.')); return s; };
/** Changes one in place; read and written without a pause between, so two changes never lose each other. */
function change(id: string, f: (s: Kept) => void) { const list = all(), s = list.find((x) => x.id === id); if (!s) return; f(s); kv.set(KEPT, list); }
const account = (id: string) => `model-api:${id}`;

/** `field`: the box of the form it is about. */
export class ApiProblem extends Error { constructor(m: string, readonly field: 'url' | 'key' | 'model' | null = null, readonly detail: string | null = null) { super(m); } }

// ---------- one call ----------

type Def = Pick<Kept, 'provider' | 'format' | 'base'>;
interface Answer { status: number; json: Record<string, unknown> | null; text: string }
const PATHS: Record<ApiFormat, { models: string; ask: string }> = {
  chat: { models: '/models', ask: '/chat/completions' }, responses: { models: '/models', ask: '/responses' }, messages: { models: '/v1/models?limit=1000', ask: '/v1/messages' },
};

async function send(d: Def, key: string | null, path: string, body?: unknown): Promise<Answer> {
  if (config.observe) throw new ApiProblem(L('只读模式下不连接 API。', 'No API is called in watch-only mode.'));
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'LazyWhale' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (d.format === 'messages') headers['anthropic-version'] = '2023-06-01';
  if (key) {
    if (d.format === 'messages') headers['x-api-key'] = key;
    // Some services that speak Anthropic's format want the key the usual way.
    if (d.format !== 'messages' || d.provider === 'custom') headers.authorization = `Bearer ${key}`;
  }
  const url = new URL(d.base + path);
  try {
    const r = await ownFetch(url.origin)(url, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(WAIT_MS) });
    let text = '';
    const read = new TextDecoder();
    for await (const part of r.body ?? []) { text += read.decode(part as Uint8Array, { stream: true }); if (text.length > MAX_ANSWER) throw new Error(L('返回的内容太长。', 'Its answer is too long.')); }
    let json: Answer['json'] = null;
    try { const j = JSON.parse(text) as unknown; if (j && typeof j === 'object' && !Array.isArray(j)) json = j as Record<string, unknown>; } catch { /* not JSON */ }
    return { status: r.status, json, text };
  } catch (e) {
    const m = String((e as Error)?.message ?? e), why = String(((e as Error)?.cause as { code?: string } | undefined)?.code ?? '') + ((e as Error)?.name ?? '');
    const local = providerOf(d.provider)?.local;
    if (/Timeout|Abort/i.test(why)) throw new ApiProblem(L('60 秒内没有回应。', 'No answer within 60 s.'), null);
    if (/ENOTFOUND|EAI_AGAIN/.test(why)) throw new ApiProblem(L(`找不到这个地址：${url.host}。`, `This address does not exist: ${url.host}.`), 'url');
    if (/ECONNREFUSED/.test(why)) throw new ApiProblem(local ? L(`${providerOf(d.provider)!.title.zh} 没有在这台 Mac 上运行，请先启动它。`, `${providerOf(d.provider)!.title.en} is not running on this Mac. Start it first.`) : L(`${url.host} 上没有服务在运行。`, `Nothing is running at ${url.host}.`), 'url');
    if (/CERT|SSL/i.test(why)) throw new ApiProblem(L('它的安全证书有问题。', 'Its security certificate is not valid.'), 'url');
    throw new ApiProblem(L('连接失败，原因见下方。', 'It did not connect; the reason is below.'), 'url', redactor(key ? [key] : [])(m));
  }
}

/** What a refusal means, in words; the service's own words go under it. */
function problem(a: Answer, d: Def, key: string | null, model?: string): ApiProblem {
  const said = redactor(key ? [key] : []);
  const e = a.json?.error as { message?: unknown } | string | undefined;
  const own = typeof e === 'string' ? e : typeof e?.message === 'string' ? e.message : typeof a.json?.message === 'string' ? a.json.message : /<html|<!doctype/i.test(a.text) ? '' : a.text;
  const detail = said(own.replace(/\s+/g, ' ').trim()).slice(0, 600) || null, low = own.toLowerCase();
  const p = (m: string, f: ApiProblem['field'] = null) => new ApiProblem(m, f, detail);
  if (a.status === 402 || /insufficient.{0,20}(balance|quota|credit)|exceeded your current quota|credit balance is too low|余额不足|欠费/.test(low)) return p(L('这个账号的余额或额度已用完。', 'This account has no balance or quota left.'));
  if (a.status === 401 || /(invalid|incorrect|wrong|not valid).{0,20}(api[ _-]?key|x-api-key)|api[ _-]?key.{0,20}(invalid|incorrect|not valid)/.test(low)) {
    return p(key ? providerOf(d.provider)?.sites.length === 2 ? L('密钥不正确，或属于另一个地区。', 'The key is not right, or it belongs to the other region.') : L('密钥不正确，或已经失效。', 'The key is not right, or no longer valid.') : L('需要提供密钥。', 'It wants a key.'), 'key');
  }
  if (model && /model/.test(low) && /not.?found|not exist|unknown|invalid|not supported|no access|unavailable/.test(low)) return p(L(`${model} 不可用：没有这个模型，或这个密钥无权使用。`, `${model} cannot be used: there is no such model, or this key may not use it.`), 'model');
  if (model && /tool|function/.test(low) && a.status === 400) return p(L(`${model} 不支持调用工具，无法执行任务。`, `${model} cannot call tools, so it cannot run tasks.`), 'model');
  if (a.status === 403) return p(L('请求被拒绝：这个密钥没有权限，或你所在的地区不受支持。', 'It refused: this key is not allowed, or the service is not offered where you are.'), 'key');
  if (a.status === 404 || a.status === 405) return p(L('这个地址提供的不是这种格式的 API，请检查地址和格式。', 'This address does not speak this format. Check the address and the format.'), 'url');
  if (a.status === 429) return p(L('请求过于频繁，请稍后再试。', 'It says there are too many calls now. Try again later.'));
  if (a.status >= 500) return p(L('服务商出现故障，请稍后再试。', 'The service itself has a problem. Try again later.'));
  return p(L(`请求未被接受（${a.status}）。`, `It did not accept the request (${a.status}).`));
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

const pricesOf = (s: Pick<Kept, 'provider' | 'site'>) => providerOf(s.provider)?.prices?.[s.site ?? ''];
/** One short request that costs next to nothing, on the first address that speaks the format. */
async function trial(s: Kept, key: string | null): Promise<{ base: string; tools: boolean }> {
  let last: ApiProblem | null = null;
  // One test is one call in the usage, also when a second address had to be tried.
  const note = (ok: boolean, json: Answer['json']) => recordUse({ api: s.id, name: s.name, model: s.model, ok, ...usageOf(s.format, json), prices: pricesOf(s), free: providerOf(s.provider)?.local });
  for (const base of bases(s)) {
    const a = await send({ ...s, base }, key, PATHS[s.format].ask, ask(s.format, s.model)), r = answered(s.format, a.json);
    if (a.status === 200 && r.ok) { note(true, a.json); return { base, tools: r.tools }; }
    last = a.status === 200 ? new ApiProblem(L('有回应，但不是这种格式，请换一种格式再试。', 'It answers, but not in this format. Try another format.'), 'url', redactor(key ? [key] : [])(a.text).slice(0, 300)) : problem(a, s, key, s.model);
    if (last.field !== 'url') break;
  }
  note(false, null);
  throw last!;
}

// ---------- what the page asks for ----------

const isPrivate = (h: string) => /^(localhost|.+\.local|127\.[\d.]+|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+|\[::1\]|\[f[cd][0-9a-f:]+\])$/i.test(h);
/** The address as typed, or copied whole from a page of examples, down to what every call starts with. */
export function cleanBase(text: string, format: ApiFormat): string {
  let u: URL;
  const t = text.trim();
  try { u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(t) ? t : `https://${t}`); } catch { throw new ApiProblem(L('这不是有效的网址。', 'This is not an address.'), 'url'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ApiProblem(L('地址需要以 https:// 开头。', 'The address must start with https://.'), 'url');
  if (u.username || u.password || u.search || u.hash) throw new ApiProblem(L('地址中不要包含密钥、问号或 #。密钥请填在下方。', 'Leave keys, "?" and "#" out of the address. The key has its own box.'), 'url');
  if (u.protocol === 'http:' && !isPrivate(u.hostname)) throw new ApiProblem(L('这个地址没有加密，密钥可能泄露。请使用 https:// 地址。', 'This address is not encrypted, so the key could be seen. Use one that starts with https://.'), 'url');
  let path = u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|completions|responses|messages|models)$/, '');
  if (format === 'messages') path = path.replace(/\/v1$/, '');
  return u.origin + path;
}
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
function checkKey(v: unknown): string | null {
  const key = typeof v === 'string' ? v.trim() : '';
  if (!key) return null;
  if (!/^[\x21-\x7e]{1,1800}$/.test(key)) throw new ApiProblem(L('密钥只能包含英文、数字和符号，中间没有空格。请检查是否多粘贴了内容。', 'A key is plain letters, digits and signs without spaces. Check that nothing else was pasted along.'), 'key');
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
  if (!p || !site) throw new ApiProblem(L('请选择服务商。', 'Choose a provider.'));
  if (!p.local && !key) throw new ApiProblem(L('请填写密钥。', 'Fill in the key.'), 'key');
  return { key, s: { ...rest, name: clean(d.name, 60) || L(p.title.zh, p.title.en), provider: p.id, site: site.id, format: p.format, base: site.base } };
}

const shown = (s: Kept): ModelApi => ({ ...s, today: spend(s.id, 'today'), month: spend(s.id, 'month') });
export const listApis = (): ModelApis => ({ providers: PROVIDERS.map(forPage), list: all().map(shown), pricesAt });

/** Without a model: checks the address and the key, and says which models there are. With one: tests it and keeps the API. */
export async function addApi(d: ApiDraft): Promise<ModelApi | ApiModels> {
  if (all().length >= MAX) throw new ApiProblem(L(`最多添加 ${MAX} 个 API。`, `At most ${MAX} APIs.`));
  const { s, key } = fromDraft(d);
  if (!s.model) return { models: (await look(s, key)).models };
  Object.assign(s, await trial(s, key), { checkedAt: now() });
  if (key) await keychain.set(account(s.id), key);
  const list = all(), names = new Set(list.map((x) => x.name)), name = s.name;
  for (let n = 2; names.has(s.name); n++) s.name = `${name} ${n}`;
  kv.set(KEPT, [...list, s]);
  return shown(s);
}

async function keyOf(s: Kept): Promise<string | null> {
  if (!s.hasKey) return null;
  const v = await keychain.get(account(s.id));
  if (v === null) throw new ApiProblem(L('钥匙串中没有它的密钥，请重新填写。', 'Its key is not in the Keychain. Fill it in again.'), 'key');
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
    if ((await keychain.get(account(id))) !== null) throw new Error(L('未能从钥匙串中删除它的密钥，所以没有移除。', 'Its key could not be deleted from the Keychain, so it was not removed.'));
  }
  kv.set(KEPT, all().filter((x) => x.id !== id));
}
