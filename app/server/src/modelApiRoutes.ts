import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ApiDraft } from '@ws/shared';
import { body } from './core/http.ts';
import * as apis from './core/modelApis.ts';
import { chosen } from './core/inUse.ts';
import { tr } from './i18n.ts';

/** Settings → Models: the model APIs the user adds (core/modelApis.ts). Sessions cannot reach these: guardWhale. */
export function modelApiRoutes(app: FastifyInstance) {
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  const answer = async (reply: FastifyReply, f: () => unknown) => {
    try { return await f(); } catch (e) { const p = e instanceof apis.ApiProblem ? e : null; return reply.code(400).send({ error: (e as Error).message, detail: p?.detail ?? null, field: p?.field ?? null }); }
  };
  app.get('/api/model-apis', async () => apis.listApis());
  app.post('/api/model-apis', (req, reply) => answer(reply, () => apis.addApi(body(req).draft as ApiDraft)));
  app.get('/api/model-apis/:id/models', (req, reply) => answer(reply, () => apis.modelsOf(id(req))));
  app.get('/api/model-apis/:id/balance', (req, reply) => answer(reply, async () => ({ balance: await apis.balanceOf(id(req)) })));
  app.post('/api/model-apis/:id', (req, reply) => answer(reply, () => apis.setApi(id(req), body(req) as Parameters<typeof apis.setApi>[1])));
  app.post('/api/model-apis/:id/test', (req, reply) => answer(reply, () => apis.testApi(id(req))));
  app.post('/api/model-apis/:id/remove', (req, reply) => answer(reply, async () => {
    if (chosen() === `api:${id(req)}`) throw new Error(tr('inUse.chooseAnotherFirst'));
    await apis.removeApi(id(req)); return { ok: true };
  }));
}
