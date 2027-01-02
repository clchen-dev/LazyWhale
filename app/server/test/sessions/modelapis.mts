/*
 * Model APIs the user adds (app/server/src/core/modelApis.ts, apiUse.ts), against a fake service on this Mac that speaks the
 * three formats; the Keychain is stood in for, nothing leaves the machine:
 * 1. A known provider with a key: the model list, then the test; kept with the key in the Keychain only.
 * 2. Each format is asked its own way, and its tokens and cost are read right; an unknown cost is never counted as 0.
 * 3. What is wrong is named: key, region, model, address, format, balance; the key is in no message. Nothing is kept then.
 * 4. Any address: "/chat/completions" cut off, "/v1" found, plain http only on this Mac or a private network.
 * 5. Another key or model is tried first and changes nothing when it fails; the key never follows a redirect elsewhere.
 * 6. Removed: the key goes too, the usage stays. A session's command does not reach these keys.
 *
 *   npm test -- modelapis
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { ApiDraft, ApiFormat, ApiModels, ModelApi, ModelApis } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { db } = await import('../../src/db.ts');
const { keychain } = await import('../../src/core/keychain.ts');
const { PROVIDERS } = await import('../../src/core/apiProviders.ts');
const M = await import('../../src/core/modelApis.ts');
const U = await import('../../src/core/apiUse.ts');
const { modelApiRoutes } = await import('../../src/modelApiRoutes.ts');
const { guardWhale } = await import('../../src/core/gateHarden.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const chain = new Map<string, string>();
keychain.get = async (a) => chain.get(a) ?? null;
keychain.set = async (a, v) => { chain.set(a, v); };
keychain.remove = async (a) => { chain.delete(a); };

// ---------- the fake service: /<name>/… , each name behaves its own way ----------
const KEY = ['fake', 'key', 'of', 'the', 'test'].join('-'), OTHER = ['another', 'fake', 'key'].join('-'), WRONG = ['wrong', 'key', '123'].join('-');
type Json = Record<string, unknown>;
let seen: { method: string; url: string; headers: IncomingHttpHeaders; body: Json | null }[] = [], elsewhere = 0, talksOnly = false;
const other = createServer((_q, r) => { elsewhere++; r.end('{}'); });
await new Promise<void>((d) => other.listen(0, '127.0.0.1', d));
const srv = createServer((q, r) => {
  let raw = '';
  q.on('data', (c) => { raw += c; }).on('end', () => {
    const body = raw ? JSON.parse(raw) as Json : null, url = q.url!;
    seen.push({ method: q.method!, url, headers: q.headers, body });
    const say = (code: number, j: unknown, type = 'application/json') => { r.writeHead(code, { 'content-type': type }); r.end(typeof j === 'string' ? j : JSON.stringify(j)); };
    const [, name, ...rest] = url.split('?')[0]!.split('/'), path = `/${rest.join('/')}`;
    const key = String(q.headers['x-api-key'] ?? q.headers.authorization ?? '').replace('Bearer ', '');
    if (name === 'moved') { r.writeHead(307, { location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/` }); return r.end(); }
    if (name === 'openrouter' && path === '/models') return say(200, { data: [{ id: 'some/model' }] });
    if (name === 'needv1' && !path.startsWith('/v1/')) return say(404, '<!doctype html><p>Not here</p>', 'text/html');
    if (name !== 'ollama' && key !== KEY && key !== OTHER) return say(name === 'gemini' ? 400 : 401, { error: { message: name === 'gemini' ? 'API key not valid. Please pass a valid API key.' : `Incorrect API key provided: ${key}` } });
    if (key === OTHER && body) return say(402, { error: { message: 'Insufficient Balance' } });
    if (path === '/key') return say(200, { data: { limit_remaining: 4.5 } });
    if (path.endsWith('/models')) return name === 'nolist' ? say(404, { error: 'no' }) : say(200, { data: ['b-model', 'text-embedding-3', 'a-model', 'models/g-model'].map((id) => ({ id })) });
    if (body?.model === 'nope') return say(404, { error: { message: 'The model `nope` does not exist' } });
    if (body?.model === 'mute') return say(400, { error: { message: 'mute does not support tools' } });
    if (name === 'odd') return say(200, { hello: key });
    const tool = 'lazywhale_check', args = '{"word":"ok"}';
    if (path.endsWith('/chat/completions')) return say(200, { choices: [{ message: talksOnly ? { content: 'ok' } : { tool_calls: [{ function: { name: tool, arguments: args } }] } }], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 }, ...(name === 'openrouter' ? { cost: 0.25 } : name === 'xai' ? { cost_in_usd_ticks: 5e9 } : {}) } });
    if (path.endsWith('/responses')) return say(200, { output: [{ type: 'reasoning' }, { type: 'function_call', name: tool, arguments: args }], usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 30, cache_write_tokens: 10 } } });
    if (path.endsWith('/v1/messages')) return say(200, { content: [{ type: 'text', text: '' }, { type: 'tool_use', name: tool, input: { word: 'ok' } }], usage: { input_tokens: 60, cache_read_input_tokens: 30, cache_creation_input_tokens: 10, output_tokens: 20 } });
    say(404, { error: 'no such path' });
  });
});
await new Promise<void>((d) => srv.listen(0, '127.0.0.1', d));
const HOST = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
for (const p of PROVIDERS) for (const s of p.sites) s.base = `${HOST}/${p.id}`;

const app = Fastify();
modelApiRoutes(app);
const at = (...p: string[]) => ['/api/model-apis', ...p].join('/');
const post = async (url: string, body: object = {}) => { const r = await app.inject({ method: 'POST', url, payload: body }); return { code: r.statusCode, body: r.json(), text: r.body }; };
const get = async <T,>(url: string) => (await app.inject({ url })).json() as T;
const add = async (d: ApiDraft) => { const r = await post(at(), { draft: d }); assert.equal(r.code, 200, r.text); return r.body as ModelApi; };
const one = (id: string) => M.listApis().list.find((x) => x.id === id)!;
const bad = async (d: ApiDraft, field: string | null, say: RegExp) => {
  const n = M.listApis().list.length, k = chain.size, r = await post(at(), { draft: d });
  assert.equal(r.code, 400, r.text); assert.equal(r.body.field, field, r.text); assert.match(r.body.error, say);
  assert.ok(![KEY, OTHER, WRONG].some((x) => r.text.includes(x)), `a key in the answer: ${r.text}`);
  assert.deepEqual([M.listApis().list.length, chain.size], [n, k]);
  return r.body as { detail: string | null };
};

// 1
const listed = await add({ provider: 'openai', key: ` ${KEY}\n` }) as unknown as ApiModels;
assert.deepEqual(listed.models, ['a-model', 'b-model', 'g-model']);
assert.equal(M.listApis().list.length, 0);
seen = [];
const oa = await add({ provider: 'openai', key: KEY, model: 'gpt-5.4' });
assert.deepEqual([oa.tools, oa.format, oa.hasKey, oa.name], [true, 'responses', true, 'OpenAI']);
assert.equal(seen.length, 1); assert.equal(seen[0]!.url, '/openai/responses'); assert.equal(seen[0]!.headers.authorization, `Bearer ${KEY}`);
assert.equal(seen[0]!.body!.store, false); assert.equal(seen[0]!.body!.max_output_tokens, undefined);
assert.equal(chain.get(`model-api:${oa.id}`), KEY);
const files = readdirSync(config.dataDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
assert.ok(files.length > 0); assert.ok(!files.some((f) => readFileSync(join(f.parentPath, f.name)).includes(KEY)), 'the key is in a file');
const page = await get<ModelApis>(at());
assert.ok(!JSON.stringify(page).includes(KEY)); assert.ok(page.providers.length >= 12); assert.match(page.pricesAt, /^\d{4}-\d\d-\d\d$/);
assert.equal((await add({ provider: 'openai', key: KEY, model: 'gpt-5.4' })).name, 'OpenAI 2');
step('a known provider: models listed, tested with one request, key only in the Keychain');

// 2
assert.deepEqual([oa.today.calls, oa.today.failed, oa.today.tokens, oa.today.unknown, oa.today.said], [1, 0, 120, 0, 0]);
assert.ok(oa.today.worked > 0); assert.equal(oa.today.worked, U.worked('openai', 'gpt-5.4', { input: 60, cacheRead: 30, cacheWrite: 10, output: 20 }));
seen = [];
const an = await add({ provider: 'anthropic', key: KEY, model: 'made-up-model' });
assert.equal(seen[0]!.url, '/anthropic/v1/messages'); assert.equal(seen[0]!.headers['x-api-key'], KEY); assert.equal(seen[0]!.headers.authorization, undefined);
assert.equal(seen[0]!.headers['anthropic-version'], '2023-06-01'); assert.equal(seen[0]!.body!.max_tokens, 1024);
assert.deepEqual([an.today.tokens, an.today.worked, an.today.unknown], [120, 0, 1]);
seen = [];
const or = await add({ provider: 'openrouter', key: KEY, model: 'some/model' });
assert.deepEqual([or.today.said, or.today.worked, or.today.unknown], [0.25, 0, 0]); assert.equal(seen[0]!.body!.max_tokens, undefined);
assert.equal((await add({ provider: 'xai', key: KEY, model: 'grok-x' })).today.said, 0.5);
const usage = (f: ApiFormat, u: object) => M.usageOf(f, { usage: u }).tokens;
assert.deepEqual(usage('chat', { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } }), { input: 60, cacheRead: 40, cacheWrite: 0, output: 20 });
assert.deepEqual(M.usageOf('chat', {}), { tokens: null, said: null });
U.recordUse({ api: 'x', name: 'x', model: 'm', ok: true, tokens: null }); U.recordUse({ api: 'x', name: 'x', model: 'm', ok: false, tokens: null });
assert.deepEqual({ ...U.spend('x', 'month') }, { calls: 2, failed: 1, tokens: 0, said: 0, worked: 0, unknown: 1 });
U.recordUse({ api: 'x', name: 'x', model: 'm', ok: true, tokens: null }, new Date(2020, 0, 5));
assert.equal(U.spend('x', 'month').calls, 2); assert.equal(U.spend('x', 'month', new Date(2020, 0, 31)).calls, 1); assert.equal(U.spend('x', 'today', new Date(2020, 0, 31)).calls, 0);
const ol = await add({ provider: 'ollama', model: 'llama' });
assert.deepEqual([ol.hasKey, ol.today.unknown, ol.today.worked], [false, 0, 0]);
assert.deepEqual((await get<{ balance: unknown }>(at(or.id, 'balance'))).balance, [{ amount: 4.5, currency: 'USD' }]);
assert.equal((await get<{ balance: unknown }>(at(oa.id, 'balance'))).balance, null);
step('three formats: asked right, tokens and cost read right, unknown stays unknown');

// 3
await bad({ provider: 'openai', key: WRONG }, 'key', /not right|不对/);
await bad({ provider: 'openrouter', key: WRONG }, 'key', /not right|不对/);
await bad({ provider: 'gemini', key: WRONG }, 'key', /not right|不对/);
await bad({ provider: 'kimi', site: 'intl', key: WRONG }, 'key', /other region|另一个地区/);
await bad({ provider: 'openai', key: '' }, 'key', /key/i);
await bad({ provider: 'openai', key: 'two words' }, 'key', /spaces|空格/);
await bad({ provider: 'openai', key: KEY, model: 'nope' }, 'model', /nope/);
await bad({ provider: 'deepseek', key: KEY, model: 'mute' }, 'model', /tools|工具/);
assert.match((await bad({ provider: 'deepseek', key: OTHER, model: 'm' }, null, /balance|余额/)).detail!, /Insufficient/);
await bad({ provider: 'custom', url: `${HOST}/odd/v1`, key: KEY, model: 'm' }, 'url', /format|格式/);
await bad({ provider: 'custom', url: `${HOST}/any/v1`, key: WRONG, model: 'm' }, 'key', /key/);
await bad({ provider: 'custom', url: 'http://127.0.0.1:1/v1', model: 'm' }, 'url', /running|运行|connect|连上/);
talksOnly = true;
assert.equal((await add({ provider: 'deepseek', key: KEY, model: 'm' })).tools, false);
talksOnly = false;
step('what is wrong is named, without the key, and nothing is kept');

// 3b. The same three troubles in the words services use for them: the model, its tools, a key that has ended.
const means = (status: number, error: unknown) => { const j = { error }, p = M.problem({ status, json: j, text: JSON.stringify(j) }, { provider: 'openai', format: 'chat', base: HOST } as Parameters<typeof M.problem>[1], KEY, 'some-model'); return `${p.field}:${/tools|工具/.test(p.message) ? 'tools' : /expired|过期/.test(p.message) ? 'ended' : p.field}`; };
for (const [want, status, error] of [
  ['model:model', 400, { message: "The 'some-model' model is not supported when using this account.", type: 'invalid_request_error' }],
  ['model:model', 400, { message: 'Unsupported value.', code: 'unsupported_model' }],
  ['model:model', 404, { message: 'Not here', code: 'model_not_found' }],
  ['model:model', 400, { message: 'some-model has been deprecated, use another model' }],
  ['model:model', 400, { message: '模型不存在' }],
  ['model:tools', 404, { message: 'No endpoints found that support tool use' }],
  ['model:tools', 400, { message: 'This model does not support function calling' }],
  ['model:tools', 422, { message: 'Tools are not supported for this model' }],
  ['key:ended', 401, { message: 'API key expired' }],
  ['key:ended', 403, { message: 'Your API key has been disabled' }],
  ['key:ended', 400, { message: 'Denied', code: 'expired_api_key' }],
  ['key:ended', 400, { message: 'This free token is expired' }],
  ['key:key', 401, { message: 'Invalid API key' }],
] as const) assert.equal(means(status, error), want, JSON.stringify(error));
assert.equal(means(400, { message: 'temperature must be at most 2' }), 'null:null', 'anything else keeps the service\'s own words');
step('a model, its tools and an ended key are told apart');

// 4
const base = (u: string, f: ApiFormat = 'chat') => M.cleanBase(u, f);
assert.equal(base('api.example.com/v1/chat/completions/'), 'https://api.example.com/v1');
assert.equal(base('https://api.example.com/anthropic/v1/messages', 'messages'), 'https://api.example.com/anthropic');
assert.equal(base('http://192.168.1.5:8000/v1'), 'http://192.168.1.5:8000/v1');
for (const u of ['http://api.example.com/v1', 'ftp://x.com', 'https://a:b@x.com', 'https://x.com/v1?key=1', 'http://127.0.0.1.evil.com', '']) assert.throws(() => base(u), M.ApiProblem, u);
const v1 = await add({ provider: 'custom', name: 'Mine', url: `${HOST}/needv1`, key: KEY, model: 'm' });
assert.deepEqual([v1.base, v1.name, v1.today.calls, v1.today.failed, v1.today.unknown], [`${HOST}/needv1/v1`, 'Mine', 1, 0, 1]);
assert.deepEqual((await get<ApiModels>(at(v1.id, 'models'))).models, ['a-model', 'b-model', 'g-model']);
assert.equal((await add({ provider: 'custom', url: `${HOST}/nolist/v1`, key: KEY }) as unknown as ApiModels).models, null);
assert.equal((await add({ provider: 'custom', url: `${HOST}/mm`, format: 'messages', key: KEY, model: 'm' })).tools, true);
step('any address: cleaned, /v1 found, plain http only nearby');

// 5
assert.equal((await post(at(oa.id), { key: WRONG })).code, 400);
assert.equal(chain.get(`model-api:${oa.id}`), KEY); assert.equal(one(oa.id).error, null);
assert.equal((await post(at(oa.id), { model: 'nope' })).code, 400); assert.equal(one(oa.id).model, 'gpt-5.4');
assert.equal((await post(at(oa.id), { model: 'gpt-5.4-mini', name: 'Work' })).body.model, 'gpt-5.4-mini'); assert.equal(one(oa.id).name, 'Work');
chain.set(`model-api:${oa.id}`, WRONG);
const t1 = await post(at(oa.id, 'test'));
assert.match(t1.body.error, /key/); assert.ok(!t1.text.includes(WRONG));
chain.set(`model-api:${oa.id}`, KEY);
assert.equal((await post(at(oa.id, 'test'))).body.error, null);
await bad({ provider: 'custom', url: `${HOST}/moved/v1`, key: KEY, model: 'm' }, 'url', /./);
assert.equal(elsewhere, 0, 'the key followed a redirect');
step('a change is tried first; the key does not follow a redirect');

// 6
assert.equal((await post(at(an.id, 'remove'))).code, 200);
assert.equal(chain.has(`model-api:${an.id}`), false); assert.equal(one(an.id), undefined);
assert.equal((db.prepare('SELECT SUM(calls) AS n FROM api_use WHERE api = ?').get(an.id) as { n: number }).n, 1);
assert.equal((await post(at('none', 'remove'))).code, 400);
assert.ok(guardWhale('Bash', { command: `security find-generic-password -s ${['lazywhale', 'tools'].join('-')} -a model-api:1 -w` }), 'a session could read the keys');
step('removed with its key, the usage stays; sessions are kept out');

await app.close(); srv.close(); other.close();
process.exit(0);
