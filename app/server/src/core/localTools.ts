import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { LocalTool } from '@ws/shared';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { tr } from '../i18n.ts';
import * as added from './addedTools.ts';
import { chrome } from './chromeTool.ts';
import { body, str } from './http.ts';

/*
 * "Local tools" on the Connectors page (docs/LOCAL-TOOLS.md): programs on this Mac that LazyWhale sets up with one
 * press. A further one is one more description (localPreset.ts) in this list.
 */
for (const p of [chrome]) added.PRESETS.set(p.id, p);

/** Set up was pressed: what is still missing is asked for, and an install that was cut off goes on. */
const STARTED = 'tools.local';
const started = () => kv.get<string[]>(STARTED) ?? [];
const begin = (id: string) => kv.set(STARTED, [...started().filter((x) => x !== id), id]);
const installing = new Map<string, Promise<void>>();
const failed = new Map<string, string>();

function install(id: string) {
  const p = added.PRESETS.get(id)!;
  if (installing.has(id) || p.installed()) return;
  failed.delete(id);
  const run = p.install().catch((e: Error) => { failed.set(id, e.message); }).finally(() => installing.delete(id));
  installing.set(id, run);
}
export function listLocal(): LocalTool[] {
  return [...added.PRESETS.values()].map((p) => {
    const kept = added.keptPreset(p.id), base = { id: p.id, name: p.name, about: p.about(), on: !!kept?.on, tools: kept?.tools ?? 0, sites: added.sitesOf(p.id), error: kept?.error ?? null, detail: kept?.detail ?? null, checkedAt: kept?.checkedAt ?? null, step: null };
    if (kept) return { ...base, state: 'ready' as const };
    if (!started().includes(p.id)) return { ...base, state: 'off' as const };
    if (installing.has(p.id)) return { ...base, state: 'installing' as const };
    if (!p.installed()) return { ...base, state: 'failed' as const, error: failed.get(p.id) ?? tr('localTools.theSetupWasCut') };
    const step = p.step() ?? (p.keyStep ? { id: 'key', ...p.keyStep(), key: true } : null);
    return { ...base, state: 'step' as const, step };
  });
}

export function localToolRoutes(app: FastifyInstance) {
  const id = (req: { params: unknown }) => { const i = (req.params as { id: string }).id; if (!added.PRESETS.has(i)) throw new Error(tr('addedTools.thereIsNoSuch')); return i; };
  const answer = async (reply: FastifyReply, f: () => unknown) => {
    try { await f(); return listLocal(); } catch (e) { return reply.code(400).send({ error: (e as Error).message, detail: e instanceof added.ToolError ? e.detail : null }); }
  };
  app.get('/api/tools/local', async () => listLocal());
  app.post('/api/tools/local/:id/setup', (req, reply) => answer(reply, async () => {
    const i = id(req);
    if (config.observe) throw new Error(tr('addedTools.noToolIsConnected'));
    begin(i); install(i);
    const p = added.PRESETS.get(i)!;
    if (!p.key && p.installed() && !p.step()) await added.keepPreset(i);
  }));
  // On the Mac LazyWhale runs on, also when the page is open on another device.
  app.post('/api/tools/local/:id/open', (req, reply) => answer(reply, () => added.PRESETS.get(id(req))!.open?.(str(body(req).what) ?? '')));
  app.post('/api/tools/local/:id/key', (req, reply) => answer(reply, async () => {
    const i = id(req), key = added.PRESETS.get(i)!.readKey?.(str(body(req).key) ?? '');
    if (!key) throw new Error(tr('localTools.thatIsNotThe'));
    begin(i);
    await added.keepPreset(i, key);
  }));
  app.post('/api/tools/local/:id/test', (req, reply) => answer(reply, () => added.testPreset(id(req))));
  app.post('/api/tools/local/:id/on', (req, reply) => answer(reply, () => added.setTool(id(req), { on: body(req).on === true })));
  app.post('/api/tools/local/:id/forget', (req, reply) => answer(reply, () => added.forgetSite(id(req), str(body(req).task) ?? '', str(body(req).site) ?? '')));
  app.post('/api/tools/local/:id/remove', (req, reply) => answer(reply, async () => {
    const i = id(req);
    await installing.get(i);
    if (added.keptPreset(i)) await added.removeTool(i);
    kv.set(STARTED, started().filter((x) => x !== i));
    failed.delete(i);
    rmSync(join(config.dataDir, 'tools', i), { recursive: true, force: true });
  }));
}
