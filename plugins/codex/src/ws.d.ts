/** The part of `ws` this plugin uses (Node's own WebSocket cannot connect to a Unix socket). */
declare module 'ws' {
  import type { Server } from 'node:http';
  export default class WebSocket {
    constructor(url: string, o?: { handshakeTimeout?: number; maxPayload?: number });
    on(event: 'open' | 'close', f: () => void): this;
    on(event: 'error', f: (e: Error) => void): this;
    on(event: 'message', f: (data: { toString(): string }) => void): this;
    send(text: string): void;
    terminate(): void;
  }
  export class WebSocketServer {
    constructor(o: { server: Server; maxPayload?: number });
    on(event: 'connection', f: (socket: WebSocket) => void): this;
    close(): void;
  }
}
