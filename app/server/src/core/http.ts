import type { FastifyReply } from 'fastify';

/* Small helpers every route uses, in the core and in the plugins. */

export type B = Record<string, unknown>;
export const body = (req: { body?: unknown }) => (req.body ?? {}) as B;
export const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
export const fail = (reply: FastifyReply, e: unknown) => reply.code(400).send({ error: (e as Error).message });
/** A plugin's error: its own code when that is an HTTP error, else 400, and what it gave the page beside the message. */
export const pluginFail = (reply: FastifyReply, e: unknown) => {
  const { code, data } = e as { code?: unknown; data?: object };
  return reply.code(typeof code === 'number' && code >= 400 && code < 600 ? code : 400).send({ ...data, error: (e as Error).message });
};
/** Aborted when the page drops the request before the answer (the user cancelled), so the work behind it stops. */
export const whileWanted = (reply: FastifyReply) => {
  const ac = new AbortController();
  reply.raw.on('close', () => { if (!reply.raw.writableFinished) ac.abort(); });
  return ac.signal;
};
