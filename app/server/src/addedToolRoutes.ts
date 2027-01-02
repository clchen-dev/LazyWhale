import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ToolDraft } from '@ws/shared';
import { tr } from './i18n.ts';
import * as added from './core/addedTools.ts';
import { body, str } from './core/http.ts';
import { cameBack, howItWent, LOGIN_PATH } from './core/toolLogin.ts';
import { readPaste } from './core/toolPaste.ts';

/** The Connectors page's part for tools the user adds (core/addedTools.ts). Sessions cannot reach these: guardWhale. */
export function addedToolRoutes(app: FastifyInstance) {
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  const answer = async (reply: FastifyReply, f: () => unknown) => {
    try { return await f(); } catch (e) { return reply.code(400).send({ error: (e as Error).message, detail: e instanceof added.ToolError ? e.detail : null }); }
  };
  app.get('/api/tools', async () => added.listAdded());
  // Reads what was pasted; starts nothing.
  app.post('/api/tools/read', (req, reply) => answer(reply, () => readPaste(str(body(req).text) ?? '')));
  // Runs it, lists its tools, and keeps it when that worked.
  app.post('/api/tools', (req, reply) => answer(reply, () => added.addTool(body(req).draft as ToolDraft)));
  // The browser comes back here from a service's own sign-in page, with a code only that sign-in can use.
  app.get(LOGIN_PATH, async (req, reply) => {
    const q = Object.fromEntries(Object.entries(req.query as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'));
    const r = await cameBack(q);
    const text = r.text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    return reply.code(r.ok ? 200 : 400).type('text/html; charset=utf-8').header('cache-control', 'no-store').header('x-frame-options', 'DENY')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
      .send(`<!doctype html><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>LazyWhale</title><body style="font:16px/1.6 -apple-system,sans-serif;display:grid;place-content:center;min-height:90vh;margin:0 24px;text-align:center"><h1 style="font-size:20px">${r.ok ? '✓ ' : ''}${tr('common.lazywhale')}</h1><p>${text}</p>`);
  });
  app.get(`${LOGIN_PATH}/:key`, async (req) => howItWent((req.params as { key: string }).key));
  app.post('/api/tools/:id/login', (req, reply) => answer(reply, () => added.signIn(id(req))));
  app.post('/api/tools/:id/test', (req, reply) => answer(reply, () => added.testTool(id(req))));
  app.post('/api/tools/:id', (req, reply) => answer(reply, () => added.setTool(id(req), body(req) as Parameters<typeof added.setTool>[1])));
  app.post('/api/tools/:id/remove', (req, reply) => answer(reply, async () => { await added.removeTool(id(req)); return { ok: true }; }));
}
