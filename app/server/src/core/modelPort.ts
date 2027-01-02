import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect as dial, type AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { homedir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { BoxSpec, GateCall, Json } from '@lazywhale/plugin-sdk';
import { config } from '../config.ts';
import { db, kv } from '../db.ts';
import { tr, LANG } from '../i18n.ts';
import { GIT_ENV, childPath, run as runProgram } from '../sh.ts';
import { askGate, commandBox, hostsOf, mcpOf, type ExecRow } from './executors.ts';
import { onTools } from './addedTools.ts';
import { recordUse } from './apiUse.ts';
import { SANDBOX } from './box.ts';
import { otherPorts } from './gateHarden.ts';
import { apiOf, apiSize, keyHeaders, keyOf, pricesOf, problem, taskApi, usageOf, type Kept } from './modelApis.ts';
import { ownFetch, redactor } from './keychain.ts';
import { logger } from './log.ts';

const log = logger('modelPort');

/*
 * The one place a sandboxed agent (core/box.ts) reaches: a port on this Mac, LazyWhale's own but not the page's.
 *   /model/<api>/…  its model calls, passed on to the API the user added. The key is put in here, so the agent never has
 *                   it; the model is the one chosen there, whatever the agent asks for; the tokens are written down.
 *   /mcp            LazyWhale's tools. Each call goes through the action gate here, so nothing depends on the agent
 *                   asking first. One tool runs a command outside the sandbox: exactly the text the gate judged.
 *   CONNECT         the way out of an agent with a sign-in of its own (plugins/grok): to its maker's hosts and port 443 only.
 *                   What goes through is theirs, encrypted; LazyWhale does not read it.
 * Each run of a session has a pass of its own, good until that run ends. The port stays the same over a restart, since
 * agents that run through it know it.
 */

const KEPT = 'models.port', PASS = 'x-lazywhale-pass', MAX_BODY = 64_000_000;
export const RUN_OUTSIDE = 'run_outside';
const ENDS: Record<Kept['format'], string> = { chat: '/chat/completions', responses: '/responses', messages: '/messages' };

// ---------- the port and who may use it ----------

interface PortKept { port: number; key: string }
let server: Server | null = null, starting: Promise<number> | null = null;
const listen = (s: Server, port: number) => new Promise<number>((ok, no) => { s.once('error', no); s.listen(port, '127.0.0.1', () => { s.removeListener('error', no); ok((s.address() as AddressInfo).port); }); });

export function startModelPort(): Promise<number> {
  starting ??= (async () => {
    const kept = kv.get<PortKept>(KEPT), key = kept?.key ?? randomBytes(32).toString('hex');
    server = createServer((q, r) => { void answer(q, r).catch((e) => { if (!r.headersSent) refuse(r, 500, (e as Error).message); else r.destroy(); }); });
    server.requestTimeout = 0;
    server.on('connect', wayOut);
    const port = await listen(server, kept?.port ?? 0).catch(() => listen(server!, 0));
    server.unref();
    kv.set(KEPT, { port, key } satisfies PortKept);
    otherPorts.add(port);
    return port;
  })().catch((e) => { starting = null; throw e; });
  return starting;
}
export const modelPort = (): number | null => kv.get<PortKept>(KEPT)?.port ?? null;

/** The runs whose pass is good: session → what makes this run's pass another than the last one's. */
const RUNS = 'models.passes';
const runs = () => kv.get<Record<string, string>>(RUNS) ?? {};
/** A session is about to start: a pass for this run, and none before it is good any more. */
export const newPass = (session: string) => kv.set(RUNS, { ...runs(), [session]: randomBytes(16).toString('hex') });
function endPass(session: string) { const { [session]: had, ...rest } = runs(); if (had) kv.set(RUNS, rest); }
function passOf(session: string): string | null {
  const run = runs()[session];
  return run ? `${session}.${createHmac('sha256', kv.get<PortKept>(KEPT)!.key).update(`${session} ${run}`).digest('hex')}` : null;
}
type Row = ExecRow & { role: string };
/** The session a pass belongs to, while it is one. */
function sessionOf(pass: unknown): Row | null {
  if (typeof pass !== 'string' || pass.length > 200) return null;
  const id = pass.split('.')[0]!, good = Object.hasOwn(runs(), id) ? passOf(id) : null;
  if (!good) return null;
  const mine = Buffer.from(good), given = Buffer.from(pass);
  if (mine.length !== given.length || !timingSafeEqual(mine, given)) return null;
  const r = db.prepare("SELECT id, task, cwd, executor, role FROM sessions WHERE id = ? AND role != 'retired'").get(id) as Row | undefined;
  return r ?? null;
}

/** What a session's agent is given. Throws, in words for the user, when there is no API a task can run on. */
export function boxSpec(session: string, ownSignIn = false): BoxSpec {
  const port = modelPort(), s = taskApi(), pass = passOf(session) ?? '';
  if (!port) throw new Error('the model port is not open');
  if (ownSignIn) return { headers: { [PASS]: pass }, tools: { url: `http://127.0.0.1:${port}/mcp` }, proxy: `http://lazywhale:${pass}@127.0.0.1:${port}` };
  if (!s) throw new Error(noApi());
  const at = `http://127.0.0.1:${port}`;
  return { headers: { [PASS]: pass }, model: { url: `${at}/model/${s.id}`, format: s.format, name: s.model, ...apiSize(s) }, tools: { url: `${at}/mcp` } };
}
export const noApi = () => tr('modelPort.addAnApiBelow');

// ---------- what comes in ----------

const refuse = (r: ServerResponse, status: number, message: string) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(JSON.stringify({ error: { message: `LazyWhale: ${message}`, type: 'lazywhale' } })); };
async function bodyOf(q: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const d of q) { n += (d as Buffer).length; if (n > MAX_BODY) throw new Error('the request is too long'); parts.push(d as Buffer); }
  const j = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('not a JSON object');
  return j as Record<string, unknown>;
}
async function answer(q: IncomingMessage, r: ServerResponse): Promise<void> {
  // A page in a browser has no business here, whatever name it reached this Mac by.
  if (q.headers.origin !== undefined || !/^(127\.0\.0\.1|localhost):\d+$/.test(q.headers.host ?? '')) return refuse(r, 403, 'not for browsers');
  const row = sessionOf(q.headers[PASS]);
  if (!row) return refuse(r, 401, 'this session has ended');
  const path = new URL(q.url ?? '/', 'http://x').pathname;
  if (path === '/mcp') {
    if (q.method === 'GET') return events(row, q, r);
    if (q.method !== 'POST') { r.writeHead(405, { allow: 'GET, POST' }); r.end(); return; }
    return await mcp(row, await bodyOf(q), r);
  }
  const m = /^\/model\/([0-9a-f]{10})(\/.+)$/.exec(path), s = m ? apiOf(m[1]!) : null;
  if (!m || q.method !== 'POST') return refuse(r, 404, 'there is nothing here');
  if (!s) return refuse(r, 410, 'this API was removed from Settings → Models');
  if (m[2] !== ENDS[s.format]) return refuse(r, 404, 'only model calls go through here');
  await passOn(row, s, await bodyOf(q), q, r);
}

// ---------- the way out ----------

const ways = new Map<string, Set<Duplex>>();
/** The host, when it is one of these or under one: by name only, on port 443. */
export function mayReach(hosts: string[], target: string): string | null {
  const host = /^((?:[a-z0-9-]+\.)+[a-z]{2,}):443$/i.exec(target)?.[1]?.toLowerCase();
  return host && hosts.some((h) => host === h || host.endsWith(`.${h}`)) ? host : null;
}
function wayOut(q: IncomingMessage, client: Duplex, head: Buffer) {
  client.on('error', () => undefined);
  const no = (status: string) => { client.end(`HTTP/1.1 ${status}\r\n${status.startsWith('407') ? 'proxy-authenticate: Basic realm="LazyWhale"\r\n' : ''}content-length: 0\r\nconnection: close\r\n\r\n`); };
  const given = /^Basic (.+)$/i.exec(q.headers['proxy-authorization'] ?? '')?.[1];
  const row = given ? sessionOf(Buffer.from(given, 'base64').toString('utf8').replace(/^[^:]*:/, '')) : null;
  if (!row) return no('407 Proxy Authentication Required');
  const host = mayReach(hostsOf(row.executor) ?? [], q.url ?? '');
  if (!host) { log.warn(`[port] ${row.executor} may not reach ${JSON.stringify(q.url).slice(0, 200)}`); return no('403 Forbidden'); }
  if (config.observe) return no('403 Forbidden');
  const far = dial(443, host), mine = ways.get(row.id) ?? new Set<Duplex>();
  ways.set(row.id, mine.add(client));
  let open = false;
  client.on('close', () => { mine.delete(client); far.destroy(); });
  far.on('connect', () => { open = true; client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) far.write(head); far.pipe(client); client.pipe(far); });
  far.on('error', () => { if (open) client.destroy(); else no('502 Bad Gateway'); });
  far.on('close', () => { if (open) client.destroy(); });
}

// ---------- a model call ----------

const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
/** The `usage` of an answer that comes in pieces: each piece may tell a part of it. */
function usageReader() {
  const usage: Record<string, unknown> = {};
  let buf = '', seen = false;
  const read = new TextDecoder();
  const one = (line: string) => {
    const t = /^data:\s*(\{.*)$/.exec(line)?.[1];
    if (!t?.includes('"usage"')) return;
    let j: Record<string, unknown>;
    try { j = obj(JSON.parse(t)); } catch { return; }
    for (const u of [j.usage, obj(j.message).usage, obj(j.response).usage]) if (u && typeof u === 'object') { Object.assign(usage, Object.fromEntries(Object.entries(u).filter(([, v]) => v !== null))); seen = true; }
  };
  return {
    add(d: Uint8Array) { buf += read.decode(d, { stream: true }); for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) one(buf.slice(0, i).trimEnd()); },
    end: () => { one(buf); return seen ? { usage } : null; },
  };
}

/** The last trouble each session was told about, so a call that is tried again does not say it again. */
const told = new Map<string, string>();
/** A new message of the user's: what is still wrong is said again. */
export const tellAgain = (session: string) => { told.delete(session); };
async function trouble(row: Row, s: Kept, text: string, detail: string | null, empty: boolean) {
  if (told.get(row.id) === text) return;
  told.set(row.id, text);
  const { onExecutorEvent } = await import('../sessions.ts');
  const whole = [`${s.name} · ${s.model}: ${text}`, detail].filter(Boolean).join('\n');
  await onExecutorEvent(row.id, empty ? { kind: 'limit', text: whole } : { kind: 'message', role: 'note', text: whole });
}

async function passOn(row: Row, s: Kept, body: Record<string, unknown>, q: IncomingMessage, r: ServerResponse): Promise<void> {
  if (config.observe) return refuse(r, 503, 'no API is called in watch-only mode');
  body.model = s.model;
  const stream = body.stream === true;
  if (stream && s.format === 'chat') body.stream_options = { ...obj(body.stream_options), include_usage: true };
  const note = (ok: boolean, json: Record<string, unknown> | null) => recordUse({ api: s.id, name: s.name, model: s.model, task: row.task ?? undefined, ok, ...usageOf(s.format, json), prices: pricesOf(s), free: s.provider === 'ollama' || s.provider === 'lmstudio' });
  const gone = new AbortController();
  r.on('close', () => { if (!r.writableFinished) gone.abort(); });
  let key: string | null = null;
  let a: Response;
  try {
    key = await keyOf(s);
    // A base that ends before /v1 (Anthropic's format) gets it here.
    const url = new URL(s.base + (s.format === 'messages' ? '/v1' : '') + ENDS[s.format]);
    const beta = q.headers['anthropic-beta'];
    a = await ownFetch(url.origin)(url, { method: 'POST', signal: gone.signal, body: JSON.stringify(body), headers: {
      accept: stream ? 'text/event-stream' : 'application/json', 'content-type': 'application/json', 'user-agent': 'LazyWhale', ...keyHeaders(s, key), ...(s.format === 'messages' && typeof beta === 'string' ? { 'anthropic-beta': beta } : {}),
    } });
  } catch (e) {
    if (gone.signal.aborted) return;
    const why = redactor(key ? [key] : [])(`${(e as Error).message}${(e as { cause?: Error }).cause?.message ? `: ${(e as { cause: Error }).cause.message}` : ''}`);
    note(false, null);
    await trouble(row, s, tr('modelPort.noConnection'), why, false);
    return refuse(r, 502, `LazyWhale model API: ${why}`);
  }
  if (!a.ok) {
    const text = (await a.text().catch(() => '')).slice(0, 100_000);
    let json: Record<string, unknown> | null = null;
    try { json = obj(JSON.parse(text)); } catch { /* not JSON */ }
    const p = problem({ status: a.status, json, text }, s, key, s.model);
    note(false, null);
    await trouble(row, s, p.message, p.detail, p.empty);
    const wait = a.headers.get('retry-after');
    r.writeHead(a.status, { 'content-type': 'application/json', ...(wait ? { 'retry-after': wait } : {}) });
    r.end(JSON.stringify({ error: { message: ['LazyWhale model API:', p.message, p.detail].filter(Boolean).join(' '), type: 'api_error' } }));
    return;
  }
  told.delete(row.id);
  r.writeHead(a.status, { 'content-type': a.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' });
  const usage = usageReader(), whole: Buffer[] = [];
  const pieces = (a.headers.get('content-type') ?? '').includes('event-stream');
  try {
    for await (const d of a.body ?? []) {
      if (pieces) usage.add(d as Uint8Array); else whole.push(Buffer.from(d as Uint8Array));
      if (!r.write(d)) await new Promise<void>((ok) => { r.once('drain', ok); r.once('close', ok); });
    }
  } catch { /* cut off, by either side: what was said about the tokens still counts */ }
  let json: Record<string, unknown> | null = null;
  if (pieces) json = usage.end(); else try { json = obj(JSON.parse(Buffer.concat(whole).toString('utf8'))); } catch { /* not JSON */ }
  note(true, json);
  r.end();
}

// ---------- LazyWhale's tools ----------

interface ToolLink { client: Client; idle: NodeJS.Timeout; }
const links = new Map<string, Promise<ToolLink>>();
const IDLE_MS = 10 * 60_000;
/** mcp-stdio.ts, the server every session's tools come from, run outside the sandbox on first use and ended when idle. */
function link(row: Row): Promise<ToolLink> {
  let p = links.get(row.id);
  if (!p) {
    p = (async () => {
      const m = mcpOf(row), client = new Client({ name: 'lazywhale-port', version: '1' });
      client.onclose = () => { links.delete(row.id); };
      await client.connect(new StdioClientTransport({ command: m.command, args: m.args, env: { PATH: childPath, HOME: homedir(), ...m.env }, cwd: row.cwd, stderr: 'ignore' }));
      return { client, idle: setTimeout(() => undefined, 0) };
    })();
    links.set(row.id, p);
    p.catch(() => links.delete(row.id));
  }
  return p.then((l) => { clearTimeout(l.idle); l.idle = setTimeout(() => void l.client.close(), IDLE_MS); l.idle.unref(); return l; });
}

const OUTSIDE = {
  name: RUN_OUTSIDE, title: 'Run a command outside the sandbox',
  description: "Runs one shell command in the task's folder outside your sandbox, with network and the user's own git, gh and other logins. Use it for what the sandbox cannot do: git commands that fetch or record changes (fetch, commit, push), gh, installing packages, anything that needs the network. LazyWhale's action gate checks the exact text first: one that sends something out waits for the user, and the answer says so. One command per call, never several outward ones chained.",
  inputSchema: { type: 'object', properties: { command: { type: 'string', description: 'The command, as typed in zsh' }, timeout_seconds: { type: 'number', description: 'Ends it after this long. 120 without it, at most 600.' } }, required: ['command'], additionalProperties: false },
};
/** For an agent that has no shell (`box: { hosts }`). */
export const RUN = 'run';
const INSIDE = {
  name: RUN, title: 'Run a command',
  description: "Your shell. Runs one command in the task's folder, in a sandbox: it writes in the task's folder and a temporary one, has no network (not even localhost) and cannot write to .git. Returns its output and exit code. Each call is a new shell.",
  inputSchema: OUTSIDE.inputSchema,
};
const running = new Map<string, Set<ChildProcess>>();
const kill = (p: ChildProcess) => { try { process.kill(-p.pid!, 'SIGKILL'); } catch { /* gone */ } };
/** What a command left running in the background (a dev server): its processes, each with when it began, since a number is used again. */
const left = new Map<string, Set<string>>();
async function groupOf(...pids: number[]): Promise<string[]> {
  const r = await runProgram('ps', ['-axo', 'pgid=,pid=,lstart=']);
  return r.stdout.split('\n').map((l) => l.trim().replace(/\s+/g, ' ')).filter((l) => pids.includes(Number(l.split(' ')[0])));
}
async function endLeft(session: string) {
  const was = left.get(session);
  if (!was) return;
  left.delete(session);
  const now = await groupOf(...[...was].map((l) => Number(l.split(' ')[0])));
  // A group still led by one it had: all of it goes, with what it started since.
  const groups = new Set(now.filter((l) => was.has(l)).map((l) => l.split(' ')[0]!));
  for (const g of groups) try { process.kill(-Number(g), 'SIGKILL'); } catch { /* gone */ }
}
/** The session's run ends: so do its pass, its tools and what it runs outside. */
export function closeTools(session: string) {
  endPass(session);
  for (const c of ways.get(session) ?? []) c.destroy();
  ways.delete(session);
  for (const p of running.get(session) ?? []) kill(p);
  told.delete(session);
  void endLeft(session).catch(() => undefined);
  void links.get(session)?.then((l) => l.client.close()).catch(() => undefined);
}
function run(row: Row, command: string, seconds: number, inside: boolean): Promise<{ ok: boolean; output: string }> {
  const env = Object.fromEntries(['USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'SSH_AUTH_SOCK'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
  const box = inside ? commandBox(row) : null, how = { cwd: row.cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'] };
  const p = box ? spawn(SANDBOX, ['-f', box.file, '/bin/zsh', '-c', command], { ...how, env: { ...box.env, PATH: childPath } })
    : spawn('/bin/zsh', ['-lc', command], { ...how, env: { ...env, HOME: homedir(), PATH: childPath, TERM: 'dumb', GIT_TERMINAL_PROMPT: '0', ...GIT_ENV } });
  const mine = running.get(row.id) ?? new Set();
  running.set(row.id, mine.add(p));
  let out = '', late = false;
  const got = (d: Buffer) => { out += d.toString(); if (out.length > 400_000) out = out.slice(-200_000); };
  p.stdout.on('data', got); p.stderr.on('data', got);
  return new Promise((ok) => {
    const timer = setTimeout(() => { late = true; kill(p); }, seconds * 1000);
    const end = (code: number | null, why?: string) => {
      clearTimeout(timer); mine.delete(p);
      if (p.pid) void groupOf(p.pid).then((l) => { if (l.length) left.set(row.id, new Set([...(left.get(row.id) ?? []), ...l])); }).catch(() => undefined);
      // What it left in the background keeps its pipes, and is not waited for.
      p.stdout.destroy(); p.stderr.destroy();
      const text = out.length > 30_000 ? `… (the beginning is left out)\n${out.slice(-30_000)}` : out;
      ok({ ok: code === 0, output: `${text}${text && !text.endsWith('\n') ? '\n' : ''}${why ?? (late ? `Ended after ${seconds} s.` : `Exit code ${code ?? 'none'}`)}` });
    };
    p.on('error', (e) => end(null, e.message));
    p.on('exit', (code) => setTimeout(() => end(code), 50));
  });
}

const say = (text: string, isError = false) => ({ content: [{ type: 'text', text }], isError });
async function callTool(row: Row, name: string, input: Record<string, unknown>): Promise<unknown> {
  const outside = name === RUN_OUTSIDE, inside = name === RUN && !!hostsOf(row.executor), shell = outside || inside;
  if (shell && (typeof input.command !== 'string' || !input.command.trim())) return say('command is missing', true);
  const call: GateCall = shell ? { kind: 'command', command: input.command as string, ...(outside ? { outside } : {}) } : { kind: 'tool', server: 'lazywhale', tool: name, input: input as { [k: string]: Json } };
  const a = await askGate(row, call);
  if (a.allow !== true) return say(a.reason ?? 'LazyWhale did not let this through.', true);
  const { onExecutorEvent } = await import('../sessions.ts');
  const done = (ok: boolean, output: string) => onExecutorEvent(row.id, { kind: 'result', call, ok, output: output.slice(-20_000) }).catch((e) => log.warn('[port] result:', e));
  if (shell) {
    const r = await run(row, input.command as string, Math.min(600, Math.max(1, Number(input.timeout_seconds) || 120)), inside);
    await done(r.ok, r.output);
    return say(r.output, !r.ok);
  }
  try {
    const r = await (await link(row)).client.callTool({ name, arguments: input }, undefined, { timeout: 15 * 60_000 });
    await done(r.isError !== true, JSON.stringify(r.content ?? ''));
    return r;
  } catch (e) { await done(false, (e as Error).message); return say(`LazyWhale error: ${(e as Error).message}`, true); }
}

/** The open line on which the session hears that its tools changed; the program behind it has the new list a moment later. */
function events(row: Row, q: IncomingMessage, r: ServerResponse) {
  r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  r.write(': here\n\n');
  const changed = () => void link(row).then((l) => l.client.listTools()).catch(() => undefined).then(() => { if (!r.writableEnded) r.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n\n`); });
  const off = onTools(row.task, () => void setTimeout(changed, 300).unref());
  const beat = setInterval(() => r.write(': here\n\n'), 25_000);
  q.on('close', () => { off(); clearInterval(beat); });
}

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
async function mcp(row: Row, j: Record<string, unknown>, r: ServerResponse): Promise<void> {
  if (j.id === undefined || j.id === null) { r.writeHead(202); r.end(); return; }
  const p = obj(j.params);
  const reply = (x: { result: unknown } | { error: { code: number; message: string } }) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, ...x })); };
  try {
    switch (j.method) {
      case 'initialize': {
        const { client } = await link(row);
        return reply({ result: { protocolVersion: VERSIONS.includes(String(p.protocolVersion)) ? p.protocolVersion : VERSIONS[0], capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'lazywhale', version: '1' }, instructions: client.getInstructions() ?? '' } });
      }
      case 'ping': return reply({ result: {} });
      case 'tools/list': return reply({ result: { tools: [...(await (await link(row)).client.listTools()).tools, ...(hostsOf(row.executor) ? [INSIDE] : []), OUTSIDE] } });
      case 'tools/call': return reply({ result: await callTool(row, String(p.name), obj(p.arguments)) });
      default: return reply({ error: { code: -32601, message: 'no such method' } });
    }
  } catch (e) { reply({ error: { code: -32000, message: (e as Error).message } }); }
}
