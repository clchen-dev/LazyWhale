import { createReadStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { FileIn, FileOut } from '@lazywhale/plugin-sdk';
import { L } from '../i18n.ts';
import { incomingDir, runCommand } from './extensions.ts';
import { pluginFail, whileWanted } from './http.ts';

/*
 * How the page reaches a plugin: its commands, and the files it hands over or takes. A file never goes through the
 * plugin's process: the plugin names the one to send, and gets the name of the one that came.
 */

const MAX_FILE = 64 * 1024 * 1024;
const MEDIA = /^(image|audio|video)\/[\w.+-]+$/;
const words = (q: unknown) => Object.fromEntries(Object.entries((q ?? {}) as Record<string, unknown>).filter((x): x is [string, string] => typeof x[1] === 'string'));
type At = { id: string; name: string };

export function pluginRoutes(app: FastifyInstance) {
  app.post('/api/plugins/:id/command/:name', async (req, reply) => {
    const { id, name } = req.params as At;
    try { return (await runCommand(id, name, req.body ?? null, whileWanted(reply))) ?? { ok: true }; } catch (e) { return pluginFail(reply, e); }
  });

  app.get('/api/plugins/:id/file/:name', async (req, reply) => {
    const { id, name } = req.params as At;
    try {
      const f = await runCommand(id, name, words(req.query), whileWanted(reply), 'out') as FileOut | null;
      if (!f || typeof f.file !== 'string' || !isAbsolute(f.file) || !MEDIA.test(f.type)) throw Object.assign(new Error(`${id}: ${name} gave no image, audio or video file`), { code: 502 });
      const st = await stat(f.file).catch(() => null);
      if (!st?.isFile()) throw Object.assign(new Error(L('这个文件已不存在', 'That file is no longer there')), { code: 404 });
      if (st.size > MAX_FILE) throw Object.assign(new Error(`${id}: the file is over ${MAX_FILE / 2 ** 20} MB`), { code: 502 });
      const tag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
      // An SVG opened on its own could run a script as LazyWhale's page: the sandbox does not let it.
      reply.header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox").header('cache-control', f.cache ? 'no-cache' : 'no-store');
      if (f.cache) { reply.header('etag', tag); if (req.headers['if-none-match'] === tag) return reply.code(304).send(); }
      return reply.type(f.type).header('content-length', st.size).send(createReadStream(f.file));
    } catch (e) { return pluginFail(reply, e); }
  });

  app.post('/api/plugins/:id/file/:name', async (req, reply) => {
    const { id, name } = req.params as At;
    if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(400).send({ error: L('没有收到文件', 'No file received') });
    let file: string | null = null;
    try {
      const dir = incomingDir(id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      file = join(dir, randomUUID());
      writeFileSync(file, req.body, { mode: 0o600 });
      const args: FileIn = { file, type: String(req.headers['content-type'] ?? ''), bytes: req.body.length, query: words(req.query) };
      return (await runCommand(id, name, args, whileWanted(reply), 'in')) ?? { ok: true };
    } catch (e) { return pluginFail(reply, e); } finally { if (file) rmSync(file, { force: true }); }
  });
}
