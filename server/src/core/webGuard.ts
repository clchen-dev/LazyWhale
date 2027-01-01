import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { observeAllows } from './observe.ts';

/*
 * Who may talk to LazyWhale over HTTP, and the headers every answer carries.
 * The page has terminals and Approve buttons and no sign-in, so a request is refused unless:
 * - it comes from this Mac (127.0.0.1 or ::1);
 * - its Host names this Mac or a reverse proxy in `allowedHosts` (a page whose own name resolves to 127.0.0.1 — DNS
 *   rebinding — is same-origin with itself and would pass the Origin check);
 * - an Origin, when sent, is this page's own ("null" from a sandboxed frame on any site is refused);
 * - a write (anything but GET/HEAD/OPTIONS) or a WebSocket carries that Origin. Browsers always send one there; a
 *   process on this Mac (curl, a script, a Claude session) sends none, so it cannot decide a card, change settings or
 *   open a terminal through the page's API. The routes such processes use on purpose are listed in NO_ORIGIN;
 * - a browser that says the request comes from another site (Sec-Fetch-Site) is making a top-level navigation, not an
 *   <img>, <script> or fetch from that site.
 * Watch only (core/observe.ts): reads, and nothing else.
 */

export interface GuardRequest { ip: string; method: string; url: string; headers: Record<string, string | string[] | undefined> }
export interface Refusal { code: number; error: string }

/**
 * Writes that come from programs, not from the page: hooks and MCP calls (they carry the hook secret, checked by their
 * routes), the status line's usage report, and the attach command your own terminal runs (`curl … /wake && tmux attach`).
 */
const NO_ORIGIN = [/^\/api\/hooks\/[\w-]+(\?|$)/, /^\/api\/mcp\/(tool\/)?[\w-]+(\?|$)/, /^\/api\/[\w-]+\/mcp\/[\w-]+(\?|$)/, /^\/api\/usage(\?|$)/, /^\/api\/tasks\/[\w-]+\/wake(\?|$)/];

const header = (h: GuardRequest['headers'], k: string) => { const v = h[k]; return Array.isArray(v) ? v[0] : v; };
const hostName = (host: string) => host.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1').toLowerCase();

export function refusal(req: GuardRequest, opts: { allowedHosts: string[]; observe: boolean }): Refusal | null {
  const ip = req.ip.replace(/^::ffff:/, '');
  if (ip !== '127.0.0.1' && ip !== '::1') return { code: 403, error: 'Not allowed from ' + req.ip };
  const host = header(req.headers, 'host') ?? '';
  if (!opts.allowedHosts.includes(hostName(host))) return { code: 403, error: `Host ${host || '(none)'} is not allowed; a reverse proxy's name goes in allowedHosts in lazywhale.config.json` };
  if (opts.observe && !observeAllows(req.method)) return { code: 403, error: 'Watch only: this LazyWhale changes nothing (LAZYWHALE_OBSERVE=1).' };
  const origin = header(req.headers, 'origin');
  if (origin) {
    let from = '';
    try { from = new URL(origin).host; } catch { /* malformed, or "null" */ }
    if (from !== host) return { code: 403, error: 'Cross-site request refused' };
  }
  const path = req.url;
  const socket = (header(req.headers, 'upgrade') ?? '').toLowerCase() === 'websocket';
  if ((socket || !observeAllows(req.method)) && !origin && !NO_ORIGIN.some((re) => re.test(path))) {
    return { code: 403, error: "Refused: a change through LazyWhale's page API must come from the LazyWhale page (no Origin header). Decide cards, answer questions and change settings on the page." };
  }
  // Fetch Metadata: a browser marks a request another site started. Only a top-level navigation (a link to LazyWhale in a
  // chat or a mail) may come from there; an <img>, <script>, fetch or frame may not.
  const site = header(req.headers, 'sec-fetch-site');
  if (site === 'cross-site' || site === 'same-site') {
    const nav = header(req.headers, 'sec-fetch-mode') === 'navigate' && header(req.headers, 'sec-fetch-dest') === 'document' && (req.method === 'GET' || req.method === 'HEAD');
    if (!nav) return { code: 403, error: 'Cross-site request refused' };
  }
  return null;
}

/** Inline <script> bodies of a page, as CSP hash sources. */
export const scriptHashes = (html: string) =>
  [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => `'sha256-${createHash('sha256').update(m[1]!, 'utf8').digest('base64')}'`);

/**
 * The Content-Security-Policy of a page LazyWhale serves: only its own scripts (the inline ones by hash), no frames around
 * it or in it, no plugins, images and media from itself (a remote image in a message is not loaded), connections to
 * itself (its WebSockets named for Safari, which does not count ws: as 'self').
 */
export function pagePolicy(html: string, host: string): string {
  const h = /^[\w.:[\]-]+$/.test(host) ? host : '';
  return [
    "default-src 'self'",
    `script-src 'self' ${[...new Set(scriptHashes(html))].join(' ')}`.trim(),
    // xterm.js writes <style> elements and style attributes; React's style props go through the CSSOM.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src 'self'${h ? ` ws://${h} wss://${h}` : ''}`,
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/** Headers of a page (index.html, pet.html): its CSP, no framing, no referrer, its own browsing context, microphone for itself only. */
export function pageHeaders(html: string, host: string): Record<string, string> {
  return {
    'content-security-policy': pagePolicy(html, host),
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'microphone=(self), camera=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=()',
  };
}

/** Headers on every answer: no type sniffing, not readable or embeddable by another site, no referrer. JSON is never cached. */
export function baseHeaders(reply: FastifyReply) {
  if (!reply.hasHeader('x-content-type-options')) reply.header('x-content-type-options', 'nosniff');
  if (!reply.hasHeader('cross-origin-resource-policy')) reply.header('cross-origin-resource-policy', 'same-origin');
  if (!reply.hasHeader('referrer-policy')) reply.header('referrer-policy', 'no-referrer');
  const type = String(reply.getHeader('content-type') ?? '');
  if (!reply.hasHeader('cache-control') && type.startsWith('application/json')) reply.header('cache-control', 'no-store');
}

/** Registers the request check and the headers on an app (index.ts; tests build their own small app with it). */
export function installWebGuard(app: FastifyInstance, opts: () => { allowedHosts: string[]; observe: boolean }) {
  app.addHook('onRequest', async (req, reply) => {
    const r = refusal({ ip: req.ip, method: req.method, url: req.url, headers: req.headers }, opts());
    if (r) return reply.code(r.code).send({ error: r.error });
  });
  app.addHook('onSend', async (_req, reply, payload) => { baseHeaders(reply); return payload; });
}

/** Most a page may send in one WebSocket message (ws allows 100 MiB): a terminal paste or a page event is far smaller. */
export const WS_MAX_PAYLOAD = 4 * 1024 * 1024;
/** A terminal's size from the page, within what tmux and a screen can use. */
export const termSize = (cols: unknown, rows: unknown, fallback = { cols: 120, rows: 32 }) => ({
  cols: Math.min(1000, Math.max(20, Math.floor(Number(cols)) || fallback.cols)),
  rows: Math.min(500, Math.max(5, Math.floor(Number(rows)) || fallback.rows)),
});
