import WebSocket from 'ws';

/*
 * Codex's app-server protocol: JSON-RPC both ways. Codex answers our requests, tells us what happens, and asks us
 * before a step; a question stays open until it is answered, and is asked again on a new connection.
 */

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
export interface Handlers {
  told(method: string, params: Obj): void;
  /** Its result is the answer. A throw is an error to Codex, which then does not take the step. */
  asked(method: string, params: Obj): Promise<unknown>;
  closed(): void;
  /** What went wrong, in the user's language. */
  say(key: 'connectionClosed' | 'doesNotAnswer' | 'doesNotListen', values?: Record<string, string>): string;
}

export class Rpc {
  private n = 0;
  private waiting = new Map<number, { ok: (v: Obj) => void; no: (e: Error) => void; timer: NodeJS.Timeout }>();
  private write: (text: string) => void;
  private h: Handlers;
  constructor(write: (text: string) => void, h: Handlers) { this.write = write; this.h = h; }

  /** `params` undefined: a method that takes none. Codex refuses an empty object there. */
  request(method: string, params: Obj | undefined, ms = 30_000): Promise<Obj> {
    const id = ++this.n;
    return new Promise((ok, no) => {
      const timer = setTimeout(() => { this.waiting.delete(id); no(new Error(this.h.say('doesNotAnswer', { method }))); }, ms);
      this.waiting.set(id, { ok, no, timer });
      this.write(JSON.stringify({ id, method, params }));
    });
  }
  /** Returns the version Codex names itself with. */
  async hello(): Promise<string> {
    const r = await this.request('initialize', { clientInfo: { name: 'lazywhale', title: 'LazyWhale', version: '1' }, capabilities: { experimentalApi: true } });
    this.write(JSON.stringify({ method: 'initialized' }));
    return /^[^/]+\/(\S+)/.exec(String(r.userAgent))?.[1] ?? '';
  }
  got(text: string) {
    let m: Obj;
    try { m = obj(JSON.parse(text)); } catch { return; }
    const { id, method } = m;
    if (typeof method === 'string') {
      if (id === undefined || id === null) return this.h.told(method, obj(m.params));
      void this.h.asked(method, obj(m.params)).then((result) => this.write(JSON.stringify({ id, result })), (e: Error) => this.write(JSON.stringify({ id, error: { code: -32000, message: e.message } }))).catch(() => undefined);
      return;
    }
    const w = this.waiting.get(id as number);
    if (!w) return;
    this.waiting.delete(id as number); clearTimeout(w.timer);
    if (m.error) w.no(new Error(String(obj(m.error).message ?? 'Codex refused'))); else w.ok(obj(m.result));
  }
  end() {
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.no(new Error(this.h.say('connectionClosed'))); }
    this.waiting.clear();
    this.h.closed();
  }
}

const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Connects to the socket a Codex that was just started will listen on. */
export async function connect(socket: string, h: Handlers, ms = 15_000): Promise<{ rpc: Rpc; close: () => void }> {
  for (const end = Date.now() + ms; ;) {
    const ws = new WebSocket(`ws+unix://${socket}:/`, { handshakeTimeout: 5000, maxPayload: 256 * 1024 * 1024 });
    const failed = await new Promise<Error | null>((r) => { ws.on('open', () => r(null)); ws.on('error', r); });
    if (!failed) {
      const rpc = new Rpc((t) => ws.send(t), h);
      ws.on('message', (d) => rpc.got(d.toString()));
      ws.on('close', () => rpc.end());
      return { rpc, close: () => ws.terminate() };
    }
    ws.terminate();
    if (Date.now() > end) throw new Error(h.say('doesNotListen', { problem: failed.message }));
    await nap(100);
  }
}
