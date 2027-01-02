import { randomUUID } from 'node:crypto';
import { connect as open, type Socket } from 'node:net';

/*
 * The Agent Client Protocol (JSON-RPC, one object a line) over the socket LazyWhale's bridge holds
 * (app/server/src/core/stdioBridge.mjs). The bridge numbers what the agent says and keeps it until it is acked, so nothing
 * is lost while this plugin or LazyWhale restarts.
 */

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
export const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
export interface Handlers {
  /** A line of the agent that is not the answer to a `request`: what it tells, asks, or answers to a `post`. */
  line(m: Obj): void;
  /** After line `n` was dealt with. */
  done(n: number): void;
  closed(): void;
  /** What went wrong, in the user's language. */
  say(key: 'connectionClosed' | 'doesNotAnswer' | 'doesNotListen', values?: Record<string, string>): string;
}

export class Acp {
  private waiting = new Map<string, { ok: (v: Obj) => void; no: (e: Error) => void; timer: NodeJS.Timeout }>();
  private s: Socket;
  private h: Handlers;
  constructor(s: Socket, h: Handlers) { this.s = s; this.h = h; }

  private write(o: Obj) { this.s.write(`${JSON.stringify(o)}\n`); }
  ack(n: number) { this.write({ ack: n }); }
  tell(method: string, params: Obj) { this.write({ m: { jsonrpc: '2.0', method, params } }); }
  answer(id: unknown, result: Obj) { this.write({ m: { jsonrpc: '2.0', id, result } }); }
  refuse(id: unknown, message: string) { this.write({ m: { jsonrpc: '2.0', id, error: { code: -32601, message } } }); }
  /** A request whose answer may come long after, perhaps on another connection: it reaches `line` with this id. */
  post(method: string, params: Obj, id: string) { this.write({ m: { jsonrpc: '2.0', id, method, params } }); }
  request(method: string, params: Obj, ms = 30_000): Promise<Obj> {
    const id = randomUUID();
    return new Promise((ok, no) => {
      const timer = setTimeout(() => { this.waiting.delete(id); no(new Error(this.h.say('doesNotAnswer', { method }))); }, ms);
      this.waiting.set(id, { ok, no, timer });
      this.post(method, params, id);
    });
  }
  got(n: number, m: Obj) {
    const w = m.method === undefined ? this.waiting.get(String(m.id)) : undefined;
    if (w) {
      this.waiting.delete(String(m.id)); clearTimeout(w.timer);
      if (m.error) w.no(new Error(String(obj(m.error).message ?? 'OpenCode refused'))); else w.ok(obj(m.result));
    } else this.h.line(m);
    this.h.done(n);
  }
  end() {
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.no(new Error(this.h.say('connectionClosed'))); }
    this.waiting.clear();
    this.h.closed();
  }
  close() { this.s.destroy(); }
}

const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Connects to a bridge that was just started. `boot` names the run of the agent: another one is another process. */
export async function connect(socket: string, h: Handlers, ms = 15_000): Promise<{ acp: Acp; boot: string }> {
  for (const end = Date.now() + ms; ;) {
    const s = open(socket);
    const failed = await new Promise<Error | null>((r) => { s.once('connect', () => r(null)); s.once('error', r); });
    if (failed) {
      s.destroy();
      if (Date.now() > end) throw new Error(h.say('doesNotListen', { problem: failed.message }));
      await nap(100);
      continue;
    }
    const acp = new Acp(s, h);
    let buf = '';
    return await new Promise((ok, no) => {
      s.setEncoding('utf8');
      s.on('error', () => undefined);
      s.on('close', () => { acp.end(); no(new Error(h.say('connectionClosed'))); });
      s.on('data', (d: string) => {
        buf += d;
        for (let i; (i = buf.indexOf('\n')) >= 0;) {
          const x = obj(JSON.parse(buf.slice(0, i)));
          buf = buf.slice(i + 1);
          if (x.hello) ok({ acp, boot: String(obj(x.hello).boot) });
          else if (typeof x.n === 'number') acp.got(x.n, obj(x.m));
        }
      });
    });
  }
}
