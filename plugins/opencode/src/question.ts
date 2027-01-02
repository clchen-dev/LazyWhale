import type { AgentAnswer, AgentQuestion, PluginContext, Program } from '@lazywhale/plugin-sdk';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { signInEnded } from './account.ts';
import { obj, type Obj } from './acp.ts';

/*
 * One question to the model alone (Executor.ask): LazyWhale's chat, summaries and sorting, when OpenCode is in use. The text
 * may hold what strangers wrote, so the model can do nothing: its one tool, `read`, asks each time (`askSettings`), every
 * request of the program is refused, and a question whose model starts a step is ended. The conversation is deleted once it is answered.
 */

const HOW = 'You answer one question for LazyWhale, a program on the user\'s computer. Use no tools, they are refused: everything you need is in the message. Answer at once with the answer itself, and nothing about how you got to it.';
const MEDIA: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
/** Does this error say that there is nothing left for now? */
export const nothingLeft = (said: string) => /\b429\b|(usage|rate|free|quota)[^"]{0,20}(limit|exceeded|exhausted)|insufficient (balance|credits?|quota)/i.test(said);

/** That of the free models: OpenCode's own words name its configuration, not LazyWhale's. */
export const freeIsOver = (said: string) => /free usage/i.test(said);

/** `p`: an `opencode acp` that was just started with `askSettings`. The caller ends it. */
export async function question(p: Program, q: AgentQuestion, model: string, cwd: string, signal: AbortSignal, tr: PluginContext['tr']): Promise<AgentAnswer> {
  const waiting = new Map<number, { ok: (v: Obj) => void; no: (e: Error) => void }>();
  let n = 0, buf = '', text = '', part: unknown, session = '';
  const write = (o: Obj) => { p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`); };
  const request = (method: string, params: Obj) => new Promise<Obj>((ok, no) => { waiting.set(++n, { ok, no }); write({ id: n, method, params }); });
  const fail = (e: Error) => { for (const w of waiting.values()) w.no(e); waiting.clear(); };
  p.stdin.on('error', () => undefined);
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d: string) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      let m: Obj;
      try { m = obj(JSON.parse(buf.slice(0, i))); } catch { m = {}; }
      buf = buf.slice(i + 1);
      const w = m.method === undefined ? waiting.get(Number(m.id)) : undefined, u = obj(obj(m.params).update);
      if (w) { waiting.delete(Number(m.id)); if (m.error) w.no(new Error(JSON.stringify(m.error))); else w.ok(obj(m.result)); }
      else if (m.method !== undefined && m.id !== undefined) write({ id: m.id, error: { code: -32601, message: 'LazyWhale: not allowed' } });
      else if (u.sessionUpdate === 'tool_call') fail(new Error('OpenCode started a step where it must only answer'));
      else if (u.sessionUpdate === 'agent_message_chunk' && obj(u.content).type === 'text') {
        if (u.messageId !== part) { part = u.messageId; text = ''; }
        text += String(obj(u.content).text);
      }
    }
  });
  void p.ended.then(() => fail(new Error(tr('theOpencodeProcessStopped'))));
  const stop = () => fail(new Error(tr('noAnswerInTime')));
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
  try {
    const can = obj(obj((await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'lazywhale', version: '1' } })).agentCapabilities).promptCapabilities);
    session = String((await request('session/new', { cwd, mcpServers: [] })).sessionId);
    const words = `${HOW}\n\n${q.prompt}${q.schema ? `\n\nAnswer with JSON only, of this JSON Schema:\n${JSON.stringify(q.schema)}` : ''}`;
    const images = can.image === true ? (await Promise.all((q.images ?? []).map(async (f) => ({ type: 'image', mimeType: MEDIA[extname(f).toLowerCase()], data: (await readFile(f)).toString('base64') })))).filter((x) => x.mimeType) : [];
    const r = await request('session/prompt', { sessionId: session, prompt: [{ type: 'text', text: words }, ...images] }), use = obj(r.usage);
    if (!text.trim()) return { ok: false, why: 'other', problem: tr('gaveNoAnswer') };
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    return { ok: true, text, model, tokens: r.usage ? { input: num(use.inputTokens), cached: num(use.cachedReadTokens), output: num(use.outputTokens) } : null };
  } catch (e) {
    const said = (e as Error).message;
    let whole: Obj = {};
    try { whole = obj(JSON.parse(said)); } catch { /* words already */ }
    const more = obj(whole.data), problem = [whole.message, more.message ?? more.details].filter((x) => typeof x === 'string').join('\n') || said;
    return signInEnded(said) ? { ok: false, why: 'setup', problem: tr('signInIsOver') } : { ok: false, why: nothingLeft(said) ? 'limit' : 'other', problem: freeIsOver(said) ? tr('freeIsUsedUp') : problem };
  } finally {
    signal.removeEventListener('abort', stop);
    if (session) await Promise.race([request('session/delete', { sessionId: session }).catch(() => undefined), new Promise((ok) => setTimeout(ok, 2000).unref())]);
  }
}
