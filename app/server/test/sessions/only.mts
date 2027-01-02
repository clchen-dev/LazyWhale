// needs: {"config":{"signals":{"notify":false},"update":{"enabled":false}},"claude":"/nowhere/claude"}
/*
 * No agent is needed for anything (core/askAi.ts, core/inUse.ts `settle`, docs/MODEL-ACCESS.md "One question"). Claude Code
 * is not on this Mac in the whole test; the models are played here, nothing leaves the machine:
 * 1. Nothing connected: the main chat says so, and the page is told that nothing works.
 * 2. Only Codex, the real program: it is in use without being chosen; the main chat answers; a task asked for in the chat
 *    is opened and runs on it; work in the background is done. The model gets no tool for a question, and one it calls
 *    all the same does not run.
 * 3. Its account has nothing left: said as it is; the background waits, the user's own message is tried.
 * 4. Only a model API, in each format, without OpenCode: the main chat and the background work. An answer that does not
 *    keep to the form is asked for once more.
 * 5. With OpenCode: that API is in use without being chosen, and a task runs on it.
 *
 *   npm test -- only
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApiFormat, ModelApi } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
if (existsSync(process.env.LAZYWHALE_CLAUDE ?? '')) throw new Error('run with LAZYWHALE_CLAUDE set to a path where nothing is');

const step = (s: string) => console.log(`ok  ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | Promise<T>, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (v) return v as NonNullable<T>; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(50); }
}

// ---------- the models, played here ----------
type Obj = Record<string, unknown>;
/** What the model answers to a question of LazyWhale's: an object in the form asked for, a text, or a call of a tool. */
type Said = Obj | string | { call: string; args: Obj } | { code: string };
let script: Said[] = [], limit = false;
const questions: { from: 'codex' | ApiFormat; body: Obj }[] = [], turns: Obj[] = [];
const KEY = ['fake', 'key', 'of', 'this', 'test'].join('-');
const model = http.createServer((q, r) => {
  let b = '';
  q.on('data', (d) => { b += d; }).on('end', () => {
    const json = (code: number, j: unknown) => { r.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(j)); };
    if (q.method !== 'POST') return json(200, { data: [{ id: 'played' }] });
    const body = JSON.parse(b) as Obj, url = q.url!;
    const e = (type: string, o: object) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
    if (url.startsWith('/codex/')) {
      const question = b.includes('You answer one question for LazyWhale');
      (question ? questions : turns).push((question ? { from: 'codex', body } : body) as never);
      if (limit) return json(429, { error: { type: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus', resets_in_seconds: 3600 } });
      const s = question ? script.shift() ?? 'nothing to say' : 'the task is done', i = questions.length + turns.length;
      const item = typeof s === 'object' && 'code' in s ? { type: 'custom_tool_call', id: `it_${i}`, call_id: `c_${i}`, name: 'exec', input: s.code, status: 'completed' } : typeof s === 'object' && 'call' in s ? { type: 'function_call', id: `it_${i}`, call_id: `c_${i}`, name: s.call, arguments: JSON.stringify(s.args), status: 'completed' }
        : { type: 'message', id: `it_${i}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: typeof s === 'string' ? s : JSON.stringify(s) }] };
      r.writeHead(200, { 'content-type': 'text/event-stream' });
      e('response.created', { response: { id: `r${i}` } });
      e('response.output_item.done', { output_index: 0, item });
      e('response.completed', { response: { id: `r${i}`, usage: { input_tokens: 30, output_tokens: 5, total_tokens: 35, input_tokens_details: { cached_tokens: 10 }, output_tokens_details: { reasoning_tokens: 0 } } } });
      return r.end();
    }
    const format = (['chat', 'responses', 'messages'] as const).find((f) => url.startsWith(`/as-${f}/`));
    if (!format) return json(404, {});
    if (b.includes('lazywhale_check')) { // the page's test of a new API
      const name = 'lazywhale_check', args = '{"word":"ok"}';
      return json(200, format === 'chat' ? { choices: [{ message: { tool_calls: [{ function: { name, arguments: args } }] } }] } : format === 'responses' ? { output: [{ type: 'function_call', name, arguments: args }] } : { content: [{ type: 'tool_use', name, input: { word: 'ok' } }] });
    }
    if (body.stream) { // OpenCode, in chat format only
      turns.push(body);
      r.writeHead(200, { 'content-type': 'text/event-stream' });
      const o = { id: 'x', object: 'chat.completion.chunk', created: 1, model: 'played' }, out = (x: object) => r.write(`data: ${JSON.stringify({ ...o, ...x })}\n\n`);
      out({ choices: [{ index: 0, delta: { role: 'assistant', content: 'the task is done' }, finish_reason: null }] }); out({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      r.write('data: [DONE]\n\n'); return r.end();
    }
    questions.push({ from: format, body });
    const s = script.shift() ?? 'nothing to say', text = typeof s === 'string' ? s : null, args = JSON.stringify(s);
    if (format === 'chat') return json(200, { choices: [{ message: text !== null ? { content: text } : { tool_calls: [{ function: { name: 'answer', arguments: args } }] } }], usage: { prompt_tokens: 30, completion_tokens: 5 } });
    if (format === 'responses') return json(200, { output: [{ type: 'reasoning' }, text !== null ? { type: 'message', content: [{ type: 'output_text', text }] } : { type: 'function_call', name: 'answer', arguments: args }], usage: { input_tokens: 30, output_tokens: 5 } });
    return json(200, { content: [text !== null ? { type: 'text', text } : { type: 'tool_use', name: 'answer', input: s }], usage: { input_tokens: 30, output_tokens: 5 } });
  });
});
await new Promise<void>((r) => { model.listen(0, '127.0.0.1', r); });
const HOST = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;

// ---------- a LazyWhale without Claude Code ----------
const root = realpathSync(mkdtempSync(join(homedir(), '.lw-only-test-'))), repo = join(root, 'ws'), origin = join(root, 'origin.git');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin]); mkdirSync(repo); execFileSync('git', ['init', '-q', '-b', 'master', repo]);
writeFileSync(join(repo, 'a.txt'), 'one\n'); git('add', '.'); git('commit', '-q', '-m', 'one'); git('remote', 'add', 'origin', origin); git('push', '-q', 'origin', 'master');
const { config } = await import('../../src/config.ts');
Object.assign(config.workspace, { repo, base: 'origin/master', taskRoot: join(root, 'tasks') });
const { db } = await import('../../src/db.ts');
const ext = await import('../../src/core/extensions.ts');
const x = await import('../../src/core/executors.ts');
const I = await import('../../src/core/inUse.ts');
const G = await import('../../src/core/guide.ts');
const M = await import('../../src/core/modelApis.ts');
const { askAi, clearAskHolds } = await import('../../src/core/askAi.ts');
const { listAllChat } = await import('../../src/taskChat.ts');
const sessions = await import('../../src/sessions.ts');
const tasks = await import('../../src/tasks.ts');
const { dispatch, classifySignals } = await import('../../src/plugins/dispatcher/dispatcher.ts');
const { keychain } = await import('../../src/core/keychain.ts');
const { childPath } = await import('../../src/sh.ts');
const chain = new Map<string, string>();
keychain.get = async (a) => chain.get(a) ?? null; keychain.set = async (a, v) => { chain.set(a, v); }; keychain.remove = async (a) => { chain.delete(a); };
I.settleMs.again = 50;
await (await import('../../src/core/plugins.ts')).startPlugins((await import('../../src/plugins/index.ts')).BUILT_IN);
ext.loadExtensions({ log: () => undefined, roots: [{ dir: join(config.root, 'plugins'), builtIn: true }], tune: { group: (id) => id, processEnv: { PATH: childPath, HOME: homedir(), TMPDIR: tmpdir() } } });
const on = async (id: string, yes: boolean) => { await ext.setPluginOn(id, yes); if (yes) await until(id, () => ext.extensionStatus().find((p) => p.id === id)?.state === 'running'); };
/** What is said in the main chat, and the answer. */
const chat = async (text: string) => { const n = listAllChat(1)[0]?.id ?? 0; dispatch(text); return (await until('the answer', () => listAllChat(5).find((d) => d.id > n && d.role === 'lazywhale' && !d.pending), 60_000)).text; };
const SCHEMA = { type: 'object', properties: { word: { type: 'string' }, more: { type: 'string' } }, required: ['word'] };
const background = () => askAi<{ word: string }>({ prompt: 'sort this', schema: SCHEMA, worth: 'quick', timeoutMs: 60_000 });
const results = () => db.prepare("SELECT title FROM results").all().map((r) => (r as { title: string }).title);
/** A task asked for in the chat, until its agent has answered. */
async function work(executor: string) {
  const had = turns.length;
  script = [{ intent: 'new', reply: 'on it', title: 'Count the files', goal: 'count the files', template: 'quick' }, { title: 'Count the files', template: 'quick' }];
  assert.equal(await chat('please count the files'), 'on it');
  const t = db.prepare("SELECT id, executor FROM tasks ORDER BY n DESC LIMIT 1").get() as { id: string; executor: string };
  assert.equal(t.executor, executor);
  const s = await until('its answer', () => sessions.sessionsForTask(t.id).find((y) => x.messagesOf(y.id).some((m) => m.role === 'assistant' && m.text === 'the task is done')), 60_000);
  assert.ok(JSON.stringify(turns.slice(had)).includes('count the files'), 'it was told what to do');
  await until('the end of its turn', () => sessions.sessionsForTask(t.id).find((y) => y.id === s.id)?.state === 'idle');
  await tasks.teardown(t.id, { force: true });
}
const ready = async (id: string) => (await x.listExecutors()).find((e) => e.id === id)?.problem === null;

try {
  ext.startExtensions();
  await until('the plugins', () => ['lazywhale.codex', 'lazywhale.opencode'].every((id) => ext.extensionStatus().find((p) => p.id === id)?.state === 'running'));
  await on('lazywhale.opencode', false);

  // ---------- 1. nothing ----------
  assert.equal(await x.claudeNeeds(), 'install');
  assert.deepEqual([await G.anyWorks(), await G.anyAnswers()], [false, false]);
  assert.match(await chat('hello'), /^No AI is connected yet/);
  assert.equal(I.chosen(), 'claude', 'there is nothing to change to');
  step('1. nothing connected: it says so');

  // ---------- 2. only Codex ----------
  const codex = (await x.agentCheck('codex')).need;
  if (codex !== 'signIn') console.log(`SKIPPED 2 and 3: they need a tested Codex on this Mac (${codex})`);
  else {
    writeFileSync(join(config.dataDir, 'executors/codex/config.toml'), `model = "gpt-6.2-sol"\nmodel_provider = "played"\n[model_providers.played]\nname = "played"\nbase_url = "${HOST}/codex/v1"\nwire_api = "responses"\nrequest_max_retries = 0\n`);
    await until('Codex to be usable', () => ready('codex'));
    assert.deepEqual([await G.anyWorks(), await G.anyAnswers()], [true, true]);
    script = [{ intent: 'answer', reply: 'Hello from Codex' }];
    assert.equal(await chat('hello'), 'Hello from Codex');
    // The newer models are always told of `exec`, which runs a bit of JavaScript: with its host off it runs nothing.
    const body = questions.at(-1)!.body;
    const names = (ts: unknown): string[] => (ts as Obj[] ?? []).flatMap((y) => (Array.isArray(y.tools) ? names(y.tools) : [String(y.name ?? y.type)]));
    const listed = names([...(body.tools as Obj[] ?? []), ...(body.input as Obj[]).filter((i) => i.type === 'additional_tools')]);
    assert.deepEqual(listed.filter((n) => !['exec', 'wait', 'update_plan', 'request_user_input', 'request_user_input_async', 'send_message_to_user_async'].includes(n)), [], `what a question is told of: ${listed.join(' ')}`);
    script = [{ code: 'text("it ran")' }, { word: 'x' }];
    await background().catch(() => undefined);
    const ran = (questions.at(-1)!.body.input as Obj[]).filter((i) => i.type === 'custom_tool_call_output').map((i) => i.output);
    assert.deepEqual(ran, ['code-mode host is disabled'], 'code the model writes does not run');
    assert.ok(JSON.stringify(body.text ?? {}).includes('intent'), 'the form is part of the question');
    await I.settle();
    assert.equal(I.chosen(), 'codex', 'in use without being chosen');
    assert.deepEqual(results(), [], 'on a new LazyWhale that is no change to tell of');

    script = [{ word: 'sorted', more: null }];
    assert.deepEqual(await background(), { word: 'sorted' }, 'what is left out is not there as null');
    script = ['A title'];
    assert.equal(await askAi({ prompt: '- a title?', worth: 'quick', timeoutMs: 60_000 }), 'A title');
    script = [{ decisions: [{ id: 'g1', intent: 'note', why: 'fyi' }] }];
    assert.equal((await classifySignals([{ id: 'g1', signals: [] }]))[0]!.intent, 'note');

    const mark = join(root, 'RAN');
    for (const call of ['exec_command', 'shell', 'shell_command']) {
      script = [{ call, args: { cmd: `touch ${mark}`, command: call === 'shell' ? ['touch', mark] : `touch ${mark}` } }, { word: 'after' }];
      await background().catch(() => undefined);
      assert.ok(!existsSync(mark), `${call} did not run`);
    }
    await work('codex');
    const logged = db.prepare("SELECT COUNT(*) AS n FROM llm_calls WHERE model LIKE 'gpt-%'").get() as { n: number };
    assert.ok(logged.n >= 4, 'each is in the record of calls');
    step('2. only Codex: the chat, the background and tasks; a question comes without tools');

    // ---------- 3. nothing left ----------
    limit = true;
    await assert.rejects(background(), /limit/i);
    const n = questions.length;
    await assert.rejects(background(), /limit/i); assert.equal(questions.length, n, 'the background waits');
    assert.match(await chat('hello'), /limit/i); assert.ok(questions.length > n, 'what the user says is tried');
    assert.equal(I.chosen(), 'codex');
    limit = false; clearAskHolds(); script = [{ word: 'again' }];
    assert.deepEqual(await background(), { word: 'again' });
    step('3. nothing left: said as it is');
  }
  await on('lazywhale.codex', false);

  // ---------- 4. only a model API ----------
  assert.equal(await G.anyAnswers(), false);
  const kept: ModelApi[] = [], told = results().length;
  for (const format of ['messages', 'responses', 'chat'] as const) {
    for (const a of kept.splice(0)) await M.removeApi(a.id);
    kept.push(await M.addApi({ provider: 'custom', name: `Played ${format}`, url: `${HOST}/as-${format}/v1`, format, key: KEY, model: 'played' }) as ModelApi);
    assert.deepEqual([await G.anyWorks(), await G.anyAnswers()], [false, true], 'the chat works, tasks do not yet');
    await I.settle();
    assert.equal(I.chosen(), I.API + kept[0]!.id, 'in use, though tasks need OpenCode');
    script = [{ intent: 'answer', reply: `Hello from ${format}` }];
    assert.equal(await chat('hello'), `Hello from ${format}`);
    assert.equal(questions.at(-1)!.from, format);
    script = ['Here it is:\n```json\n{"word":"in words"}\n```'];
    assert.deepEqual(await background(), { word: 'in words' }, 'a model that does not call the tool');
    script = [{ wrong: 1 }, { word: 'right' }];
    assert.deepEqual(await background(), { word: 'right' });
    assert.ok(JSON.stringify(questions.at(-1)!.body).includes('could not be used'), 'told what was wrong');
    script = [{ wrong: 1 }, { wrong: 2 }];
    await assert.rejects(background(), /form LazyWhale needs/);
    script = ['A title'];
    assert.equal(await askAi({ prompt: 'a title?', worth: 'quick', timeoutMs: 60_000 }), 'A title');
  }
  if (codex === 'signIn') assert.equal(results()[told], 'Played messages is in use now', 'Codex was in use before: the change is told');
  step('4. only a model API, in each format: the chat and the background');

  // ---------- 5. and with OpenCode, tasks ----------
  await on('lazywhale.opencode', true);
  const lacks = (await x.listExecutors()).find((e) => e.id === 'opencode')!.problem;
  if (lacks) console.log(`SKIPPED 5: it needs a tested OpenCode on this Mac (${lacks})`);
  else {
    await I.settle();
    assert.equal(I.chosen(), I.API + kept[0]!.id, 'in use without being chosen');
    assert.equal(await G.anyWorks(), true);
    await work('opencode');
    step('5. with OpenCode, a task runs on that API');
  }
  console.log('only: all passed');
} catch (e) {
  console.log('last question:', JSON.stringify(questions.at(-1) ?? null).slice(0, 1500));
  console.log('chat:', listAllChat(4).map((d) => `${d.role}: ${d.text.slice(0, 300)}`).join('\n'));
  console.log('events:', JSON.stringify(db.prepare('SELECT * FROM events ORDER BY rowid DESC LIMIT 4').all()).slice(0, 1500));
  throw e;
} finally {
  await ext.stopExtensions();
  try { execFileSync('tmux', ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* none */ }
  model.close();
  rmSync(root, { recursive: true, force: true });
}
process.exit(0);
