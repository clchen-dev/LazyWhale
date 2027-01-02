import { chmodSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { obj, type Obj } from './rpc.ts';

/*
 * Codex's own screen for a session that runs, for the page's terminal. `codex resume --remote` can connect to the
 * session's server, but that server does whatever a connection asks, and any connection may answer its questions. So the
 * screen gets a socket of its own, and what comes over it is read here first: it can show the conversation, send the
 * user's words and stop a turn. It never sees a question about a step (LazyWhale's gate alone answers those), and what
 * it asks for beyond the list below, a setting, a command of its own, another conversation, is refused. A message is
 * written anew from the parts that are known, never passed on as it came.
 */

/** Reads that name no conversation, and change nothing. */
const READS = ['account/read', 'account/rateLimits/read', 'app/list', 'collaborationMode/list', 'config/read', 'configRequirements/read', 'experimentalFeature/list', 'hooks/list', 'mcpServerStatus/list', 'model/list', 'modelProvider/capabilities/read', 'permissionProfile/list', 'skills/list'];
/** What is about the session's own conversation, with the parts of the question that are kept. How it runs (model, sandbox, who is asked, folder) is not among them. */
const OWN: Record<string, string[]> = {
  'thread/resume': ['excludeTurns', 'initialTurnsPage'], 'thread/read': ['includeTurns'], 'thread/turns/list': ['cursor', 'limit', 'sortDirection', 'itemsView'], 'thread/items/list': ['turnId', 'cursor', 'limit', 'sortDirection'],
  'thread/unsubscribe': [], 'thread/goal/get': [], 'thread/compact/start': [], 'thread/backgroundTerminals/list': ['cursor', 'limit'],
  'turn/start': ['input', 'clientUserMessageId'], 'turn/steer': ['expectedTurnId', 'input', 'clientUserMessageId'], 'turn/interrupt': ['turnId'],
};
const pick = (p: Obj, keys: string[]) => Object.fromEntries(keys.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));

/** What the screen asks, as it goes on to Codex; null when it does not. */
export function passed(method: string, asked: unknown, thread: string): { params: unknown } | null {
  const p = obj(asked);
  if (method === 'initialize') return { params: pick(p, ['clientInfo', 'capabilities']) };
  if (READS.includes(method)) return { params: asked };
  const keys = Object.hasOwn(OWN, method) ? OWN[method]! : null;
  if (!keys || p.threadId !== thread) return null;
  const params: Obj = { threadId: thread, ...pick(p, keys) };
  if (keys.includes('input')) {
    // Words only: a picture or a skill is a file that Codex would read without a question.
    const input = (Array.isArray(p.input) ? p.input : []).map(obj);
    if (!input.length || input.some((i) => i.type !== 'text' || typeof i.text !== 'string')) return null;
    params.input = input.map((i) => ({ type: 'text', text: i.text, text_elements: [] }));
    // By this the plugin knows the words were typed here (index.ts, userMessage).
    if (typeof p.clientUserMessageId !== 'string' || !p.clientUserMessageId) return null;
  }
  return { params };
}

const NO_TURN = { id: 'refused', clientTurnId: null, rootTurnId: null, items: [], itemsView: 'full', status: 'completed', error: null, startedAt: null, completedAt: null, durationMs: null };
/** An error to one of these ends Codex's screen. They get the answer of something done that changed nothing, and the refusal as a notice. */
export function quietly(method: string, asked: unknown, thread: string): Obj | null {
  const p = obj(asked), of = p.threadId === thread;
  if (of && ['thread/shellCommand', 'thread/approveGuardianDeniedAction', 'thread/backgroundTerminals/clean'].includes(method)) return {};
  if (of && method === 'review/start') return { reviewThreadId: thread, turn: NO_TURN };
  if (method === 'config/batchWrite' && Array.isArray(p.edits) && !p.edits.length) return { status: 'ok', version: '0', filePath: '/', overriddenMetadata: null };
  return null;
}

/** What Codex says, whether the screen gets it: answers and news of this conversation, no questions. */
export function shown(m: Obj, thread: string): boolean {
  if (typeof m.method !== 'string') return m.id !== undefined;
  // Nor what Codex says of the settings: LazyWhale made them so.
  if ((m.id !== undefined && m.id !== null) || m.method === 'configWarning') return false;
  const p = obj(m.params), of = p.threadId ?? obj(p.thread).id;
  return of === undefined || of === null || of === thread;
}

export interface Screens { socket: string; close(): void }
/** Listens at `path` for screens of the conversation `thread`, which runs behind `session`. */
export async function screens(path: string, session: string, thread: string, refused: () => string): Promise<Screens> {
  rmSync(path, { force: true });
  const http = createServer((_q, r) => { r.writeHead(404).end(); }), server = new WebSocketServer({ server: http, maxPayload: 16 * 1024 * 1024 });
  const open = new Set<WebSocket>();
  server.on('connection', (screen) => {
    const codex = new WebSocket(`ws+unix://${session}:/`, { handshakeTimeout: 5000, maxPayload: 256 * 1024 * 1024 });
    let early: string[] | null = [], busy = false;
    const on = (m: Obj) => { const t = JSON.stringify(m); if (early) early.push(t); else codex.send(t); };
    const end = () => { open.delete(screen); screen.terminate(); codex.terminate(); };
    open.add(screen);
    for (const w of [screen, codex]) { w.on('close', end); w.on('error', end); }
    codex.on('open', () => { const all = early ?? []; early = null; for (const t of all) codex.send(t); });
    screen.on('message', (d) => {
      let m: Obj;
      try { m = obj(JSON.parse(d.toString())); } catch { return; }
      // An answer of the screen's is to a question it never got.
      if (typeof m.method !== 'string') return;
      if (m.id === undefined || m.id === null) { if (m.method === 'initialized') on({ method: 'initialized' }); return; }
      if (typeof m.id !== 'string' && typeof m.id !== 'number') return;
      const yes = passed(m.method, m.params, thread);
      if (yes) { on({ id: m.id, method: m.method, params: yes.params }); return; }
      const say = (x: Obj) => screen.send(JSON.stringify(x)), result = quietly(m.method, m.params, thread);
      if (!result) { say({ id: m.id, error: { code: -32000, message: refused() } }); return; }
      say({ id: m.id, result });
      if (m.method === 'config/batchWrite') return;
      // "!command": what it printed is the refusal. Of the others the screen keeps it among its warnings.
      const command = m.method === 'thread/shellCommand' ? String(obj(m.params).command ?? '') : '';
      if (command) {
        const item = { type: 'commandExecution', id: `refused-${m.id}`, command, cwd: '/', processId: null, source: 'userShell', status: 'inProgress', commandActions: [], aggregatedOutput: null as string | null, exitCode: null as number | null, durationMs: null as number | null };
        say({ method: 'item/started', params: { threadId: thread, turnId: 'refused', startedAtMs: Date.now(), item } });
        say({ method: 'item/completed', params: { threadId: thread, turnId: 'refused', completedAtMs: Date.now(), item: { ...item, status: 'failed', aggregatedOutput: refused(), exitCode: 1, durationMs: 0 } } });
      } else say({ method: 'warning', params: { threadId: thread, message: refused() } });
      // Else it shows itself at work from here on.
      if (!busy) say({ method: 'turn/completed', params: { threadId: thread, turn: NO_TURN } });
    });
    codex.on('message', (d) => {
      let m: Obj;
      try { m = obj(JSON.parse(d.toString())); } catch { return; }
      if (!shown(m, thread)) return;
      if (m.method === 'turn/completed') busy = false; else if (m.method === 'turn/started' || String(m.method).startsWith('item/')) busy = true;
      screen.send(JSON.stringify(m));
    });
  });
  await new Promise<void>((ok, no) => { http.once('error', no); http.listen(path, () => { http.off('error', no); ok(); }); });
  chmodSync(path, 0o600);
  return { socket: path, close: () => { for (const s of open) s.terminate(); open.clear(); server.close(); http.close(); rmSync(path, { force: true }); } };
}
