import { L } from './i18n.ts';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import * as pty from 'node-pty';
import type { ActionChoice, PageMessage, ServerEvent, Settings, Snapshot } from '@ws/shared';
import { getSettings, setSettings } from './settings.ts';
import { config } from './config.ts';
import { setHandsOn as markInUse } from './core/slots.ts';
import { db, kv } from './db.ts';
import { broadcast, onChanged, subscribe, changed } from './bus.ts';
import { executorUsage, listExecutors } from './core/executors.ts';
import { once, outcomeOf } from './core/onceSent.ts';
import * as sessions from './sessions.ts';
import * as mcp from './mcpApi.ts';
import * as projects from './projects.ts';
import * as tasks from './tasks.ts';
import * as gate from './gate.ts';
import * as ledger from './ledger.ts';
import * as autoRules from './autoRules.ts';
import * as plans from './plans.ts';
import { collectStatus } from './collectors/status.ts';
import * as accounts from './core/accounts.ts';
import { ackLogin, remindLogins } from './core/loginExpiry.ts';
import { checkConnectors } from './signals/connectors.ts';
import * as accountRoute from './core/accountRoute.ts';
import { dropOldCalls } from './core/accountConnector.ts';
import { closeAdded } from './core/addedTools.ts';
import { addedToolRoutes } from './addedToolRoutes.ts';
import { modelApiRoutes } from './modelApiRoutes.ts';
import { pastTalk, pastTalks } from './core/history.ts';
import { hasTarget, reapStrayShells, viewArgs } from './tmux.ts';
import * as update from './update.ts';
import { startInbox, sync } from './inbox.ts';
import * as follow from './follow.ts';
import * as memory from './memory.ts';
import * as themes from './themes.ts';
import * as uploads from './uploads.ts';
import { BUILT_IN } from './plugins/index.ts';
import { pluginList, pluginNotRunning, runPlugins, startPlugins, toolsOff } from './core/plugins.ts';
import { setBusLog, ask as busAsk } from './core/bus.ts';
import { buildSlices, buildSnapshot, SLICES, slicesFor, type Slice } from './core/snapshot.ts';
import { noteSnapshot, setLlmProbe, setViewerProbe } from './core/budget.ts';
import { llmState, setLlmSlots } from './core/llmSlots.ts';
import * as viewers from './core/viewers.ts';
import { dailyBackup, listBackups } from './core/migrations.ts';
import { retitle, settingsChanged } from './core/contracts.ts';
import { pluginFail, body, fail, str, type B } from './core/http.ts';
import { childEnv, isSessionVar } from './sh.ts';
import { installWebGuard, pageHeaders, termSize, WS_MAX_PAYLOAD } from './core/webGuard.ts';
import { mcpRoutes } from './mcpRoutes.ts';
import './core/noOutward.ts';
import { pluginRoutes } from './core/pluginRoutes.ts';
import { loadExtensions, pluginTools, restartExtensions, setPluginOn, setPluginSettings, startExtensions, stopExtensions } from './core/extensions.ts';
import { sourceKeyOf } from './sourceKey.ts';
import { desktopNotify, noteShown, pageCanNotify, pageGone, pageNotifies, testNotify } from './notify.ts';

const app = Fastify({ logger: { level: 'warn' }, trustProxy: false });
await app.register(websocket, { options: { maxPayload: WS_MAX_PAYLOAD } });

// This Mac only, its own page only: who may call, and the headers every answer carries (core/webGuard.ts).
installWebGuard(app, () => ({ allowedHosts: config.allowedHosts, observe: config.observe }));

const pageHtml = new Map<string, { mtimeMs: number; html: string }>();
function sendIndex(reply: import('fastify').FastifyReply, page: 'index.html' | 'pet.html' = 'index.html') {
  const file = join(config.webDist, page);
  if (!existsSync(file)) return reply.code(503).send({ error: 'The page is not built yet: cd app && npm run build' });
  const mtimeMs = statSync(file).mtimeMs;
  let cached = pageHtml.get(page);
  if (!cached || cached.mtimeMs !== mtimeMs) { cached = { mtimeMs, html: readFileSync(file, 'utf8') }; pageHtml.set(page, cached); }
  const html = cached.html.replace(/<head>/i, `<head><base href="/"><script>window.__BASE__="/"</script>`)
    // The UI style (app/server/src/themes.ts) after the page's own CSS, so its tokens win, and before the first paint.
    .replace(/<\/head>/i, `<link id="lazywhale-ui" rel="stylesheet" href="api/ui/theme.css?v=${themes.current()}-${themes.stamp()}"></head>`);
  // Its Content-Security-Policy names the inline scripts by hash, so it is built from the HTML being sent.
  return reply.header('cache-control', 'no-cache').headers(pageHeaders(html, String(reply.request.headers.host ?? ''))).type('text/html; charset=utf-8').send(html);
}

// ---------- snapshot and push ----------

const snapshot = buildSnapshot;
setViewerProbe(viewers.visiblePages);
setLlmSlots(config.limits.llmSlots);
setLlmProbe(() => llmState().background);
/** The whole snapshot as JSON, its size noted against the budget (core/budget.ts). */
const snapshotJson = (wrap?: (s: Snapshot) => unknown) => { const s = snapshot(); const json = JSON.stringify(wrap ? wrap(s) : s); noteSnapshot(json.length); return json; };

// Rebuild at most every 300 ms, only the slices the changes can touch (core/snapshot.ts), and push the ones whose
// content differs from the last push. Timeline/resource changes tell an open task page to refetch.
let pendingPush: NodeJS.Timeout | null = null;
const last: Partial<Record<Slice, string>> = {};
const dirty = new Set<Slice>();
let detailDirty = false;
onChanged((what) => {
  // The memory page keeps its own list: it is told to fetch it again.
  if (what === 'memory') broadcast({ type: 'memory', data: null });
  if (['events', 'resources', 'actions', 'sessions', 'tasks', 'watch'].includes(what)) detailDirty = true;
  for (const k of slicesFor(what)) dirty.add(k);
  if (pendingPush) return;
  pendingPush = setTimeout(() => {
    pendingPush = null;
    const want = new Set(dirty);
    dirty.clear();
    const s = buildSlices(want);
    for (const k of SLICES) {
      if (!want.has(k)) continue;
      const json = JSON.stringify(s[k]);
      if (json !== last[k]) { last[k] = json; broadcast({ type: k, data: s[k] } as ServerEvent); }
    }
    if (detailDirty) { detailDirty = false; broadcast({ type: 'task-events', data: { task: '*' } }); }
    void tasks.startReady();
  }, 300);
});

// ---------- read ----------

app.get('/api/snapshot', async (_req, reply) => reply.type('application/json; charset=utf-8').send(snapshotJson()));
// The plugins and what each offers (Settings → About → Plugins).
app.get('/api/plugins', async () => pluginList());
// The plugins' tools, for the MCP tools (mcp-stdio.ts asks once at start).
app.get('/api/plugins/tools', async () => pluginTools());
// The page runs a plugin's commands and exchanges files with it; the plugin runs in the extension host (core/extensions.ts).
pluginRoutes(app);
addedToolRoutes(app);
modelApiRoutes(app);
app.post('/api/plugins/:id/on', async (req, reply) => { try { await setPluginOn((req.params as { id: string }).id, body(req).on === true); return { ok: true }; } catch (e) { return pluginFail(reply, e); } });
app.post('/api/plugins/:id/settings', async (req, reply) => { try { setPluginSettings((req.params as { id: string }).id, body(req)); return { ok: true }; } catch (e) { return pluginFail(reply, e); } });
app.post('/api/plugins/:id/restart', async (req, reply) => { try { await restartExtensions((req.params as { id: string }).id); return { ok: true }; } catch (e) { return pluginFail(reply, e); } });
// How this LazyWhale is set up: settings against their schema, local needs, sign-ins, plugins (core/doctor.ts). Read-only.
app.get('/api/doctor', async () => (await import('./core/doctor.ts')).runDoctor());
// For the MCP tools (mcp-stdio.ts asks once at start): the tools of plugins that are not running are not offered.
app.get('/api/plugins/tools-off', async () => [...toolsOff(), ...(config.gate.plans ? [] : ['propose_plan', 'withdraw_plan'])]);
// The database copies in dataDir/backups (core/migrations.ts), newest first, for /machine.
app.get('/api/backups', async () => listBackups(config.dataDir).map((b) => ({ file: b.file, at: new Date(b.at).toISOString(), mb: Math.round(b.bytes / 2 ** 20 * 10) / 10 })));
app.get('/api/version', async () => ({ name: 'lazywhale', startedAt, configFile: config.configFile, dataDir: config.dataDir, configHome: config.configHome, pluginFiles: config.pluginFiles, secretsDir: config.secretsDir, legacyConfig: !config.configFile.startsWith(config.configHome) }));
app.get('/api/tasks/:id/links', async (req) => (await import('./taskLinks.ts')).taskLinks((req.params as { id: string }).id, (req.query as { fresh?: string }).fresh === '1'));
app.post('/api/actions/recheck', async (req) => { const b = body(req) as { ids?: string[]; withdraw?: boolean }; return { ok: true, tasks: await (await import('./recheck.ts')).recheck((b.ids ?? []).map(String), { withdraw: b.withdraw === true }) }; });
app.get('/api/search', async (req) => (await import('./search.ts')).search(String((req.query as { q?: string }).q ?? '')));
app.get('/api/tasks/:id', async (req, reply) => tasks.taskDetail((req.params as { id: string }).id) ?? reply.code(404).send({ error: L('没有找到这个任务', 'No such task') }));
// The code checkouts inside a task's folder (asked of git each time: the page's Resources tab).
app.get('/api/tasks/:id/checkouts', async (req) => (await import('./ledger.ts')).checkoutsOf(tasks.getTask((req.params as { id: string }).id)?.workdir ?? null));
// `n`: how many things said, from the end. The page asks to follow first, then for what is there.
// Settings → Conversations: all that is kept, and one of them to read (core/history.ts). Read-only.
app.get('/api/conversations', async () => pastTalks());
app.get('/api/conversations/:id', async (req, reply) => (await pastTalk((req.params as { id: string }).id, (req.query as { before?: string }).before ?? null)) ?? reply.code(404).send({ error: L('没有找到这个对话。', 'There is no such conversation.') }));
app.get('/api/sessions/:id/messages', async (req) => sessions.readMessages((req.params as { id: string }).id, Math.min(5000, Math.max(1, Number((req.query as { n?: string }).n) || 60))));
app.post('/api/sessions/:id/follow', async (req) => { sessions.followMessages((req.params as { id: string }).id); return { ok: true }; });
// The auto rules (autoRules.ts): the table with what each ran and would have let through, and its switches.
// Plans (plans.ts): your decision on a set of writes a session handed in.
app.get('/api/plans/:id', async (req, reply) => plans.getPlan((req.params as { id: string }).id) ?? reply.code(404).send({ error: L('没有找到这个计划', 'No such plan') }));
app.get('/api/tasks/:id/plans', async (req) => plans.plansFor((req.params as { id: string }).id));
app.post('/api/plans/:id/:op', async (req, reply) => {
  const { id, op } = req.params as { id: string; op: string };
  const b = body(req) as { remove?: unknown; reason?: unknown };
  const r = op === 'approve' ? plans.approve(id, Array.isArray(b.remove) ? b.remove.map(Number) : [])
    : op === 'reject' ? plans.reject(id, typeof b.reason === 'string' ? b.reason : undefined)
    : op === 'continue' ? plans.resume(id)
    : op === 'cancel' ? plans.cancel(id, typeof b.reason === 'string' ? b.reason : undefined)
    : { ok: false, error: 'no such operation' };
  return r.ok ? r : reply.code(409).send(r);
});
// What became of writes that went out alone (outcomes.ts): your mark on one, and the daily look.
app.post('/api/actions/:id/not-alone', async (req, reply) => { const r = (await import('./outcomes.ts')).markNotAlone((req.params as { id: string }).id, typeof body(req).reason === 'string' ? body(req).reason as string : undefined); if (r.ok) void collectStatus(true); return r.ok ? r : reply.code(409).send(r); });
app.post('/api/auto/look/seen', async () => (await import('./outcomes.ts')).lookSeen());
app.get('/api/auto/rules', async (req) => autoRules.view(Number(((req.query ?? {}) as Record<string, string>).days) || 14));
app.post('/api/auto/rules/:id', async (req, reply) => { const r = autoRules.setRule((req.params as { id: string }).id, body(req).on === true); if (r.ok) void collectStatus(true); return r.ok ? r : reply.code(400).send(r); });
app.post('/api/auto/all-off', async () => { const r = autoRules.allOff(); void collectStatus(true); return r; });
app.post('/api/auto/restore', async (_req, reply) => { const r = autoRules.restore(); if (r.ok) void collectStatus(true); return r.ok ? r : reply.code(400).send(r); });
// The gate's two classifiers compared (core/gateShadow.ts), for /machine; and the count started again.
app.get('/api/gate/catalog', async () => (await import('./catalogLive.ts')).catalogView());
// Step 2 of the catalog: the writes outside it by shape, the mark "not for the catalog", and a task that drafts an entry.
app.get('/api/gate/catalog/shapes', async () => (await import('./catalogLive.ts')).shapes());
app.post('/api/gate/catalog/shapes/ignore', async (req) => { const b = body(req); const m = await import('./catalogLive.ts'); m.ignoreShape(String(b.key ?? ''), b.ignore !== false); return m.shapes(); });
app.post('/api/gate/catalog/shapes/draft', async (req, reply) => {
  const g = (await import('./catalogLive.ts')).draftGoal(String(body(req).key ?? ''));
  if (!g) return reply.code(404).send({ error: L('没有这种形式，或它不是目录的候选', 'No such shape, or it is not a candidate for the catalog') });
  return tasks.createTask({ title: g.title, goal: g.goal, sourceKey: g.sourceKey, template: 'generic' });
});
app.post('/api/gate/catalog/reload', async () => { const m = await import('./catalogLive.ts'); m.current(true); return m.catalogView(); });
app.get('/api/gate/shadow', async () => (await import('./core/gateShadow.ts')).shadowStatus());
app.post('/api/gate/shadow/reset', async () => { (await import('./core/gateShadow.ts')).resetShadow(); return { ok: true }; });
// Desktop notifications: whether they are on (signals.notify) and whether an open page shows them; a test one.
app.get('/api/notify', async () => ({ on: config.signals.notify, page: pageNotifies() }));
app.post('/api/notify/test', async () =>
  testNotify({ title: 'LazyWhale', subtitle: L('测试', 'Test'), body: L('点击这条通知，会回到设置页的通知部分。', 'Click this notification to come back to the notification settings.'), link: { page: 'settings', section: 'notifications' } }));
app.get('/api/actions/:id', async (req, reply) => gate.getAction((req.params as { id: string }).id) ?? reply.code(404).send({ error: L('没有找到这个操作', 'No such action') }));
// The one-shot model calls of the last hours, summed by caller (core/llmLog.ts).
app.get('/api/llm/usage', async (req) => (await import('./core/llmLog.ts')).llmUsage(Math.min(24 * 14, Math.max(1, Number((req.query as { hours?: string }).hours) || 24))));
app.get('/api/history', async (req) => {
  const q = (req.query as { limit?: string }).limit;
  return db.prepare("SELECT id, title, template, state, summary, created_at AS createdAt, closed_at AS closedAt FROM tasks WHERE state = 'archived' ORDER BY n DESC LIMIT ?").all(Number(q) || 100);
});

app.register(async (f) => {
  f.get('/ws', { websocket: true }, (socket) => {
    viewers.connected(socket);
    socket.send(snapshotJson((data) => ({ type: 'snapshot', data } satisfies ServerEvent)));
    socket.send(JSON.stringify({ type: 'session-activity', data: sessions.currentActivity() } satisfies ServerEvent));
    const off = subscribe((_e, json) => { if (socket.readyState === 1) socket.send(json); });
    // The page says whether it can show desktop notifications (notify.ts), and answers the test notification.
    socket.on('message', (raw: Buffer) => {
      try {
        const m = JSON.parse(raw.toString()) as PageMessage;
        if (m.type === 'shown') { if (typeof m.ack === 'string') noteShown(m.ack, m.ok === true, typeof m.error === 'string' ? m.error.slice(0, 200) : undefined); return; }
        if (m.type === 'client') { viewers.described(socket, m.kind === 'pet' ? 'pet' : 'page', m.visible !== false); return; }
        if (m.type !== 'notifier') return;
        pageCanNotify(socket, m.on === true);
        // It could not show one after all (its permission was taken back): another page or macOS shows it.
        const n = m.missed;
        if (n && typeof n.title === 'string' && typeof n.body === 'string' && typeof n.tag === 'string' && n.link) void desktopNotify(n).catch(() => undefined);
      } catch { /* not JSON */ }
    });
    socket.on('close', () => { off(); pageGone(socket); viewers.disconnected(socket); });
  });

  // A terminal on a task session's tmux window: a private grouped tmux session that disappears when the tab closes.
  f.get('/ws/term', { websocket: true }, async (socket, req) => {
    if (config.observe) { socket.close(1008, 'Watch only: no terminals'); return; }
    const q = req.query as { target?: string; cols?: string; rows?: string };
    let target = String(q.target ?? '');
    const size = termSize(q.cols, q.rows);
    const early: string[] = [];
    let term: pty.IPty | null = null;
    // In use (core/slots.ts): the page says every few seconds that it shows this terminal and how long ago you last
    // touched the page. A terminal on show that nobody touched for `handsOnSlotMin` no longer counts.
    let used: string | null = null;
    const seen = (quietMs: number) => {
      const id = used ?? (used = sessions.sessionIdForTarget(target));
      if (id) markInUse(id, quietMs < config.limits.handsOnSlotMin * 60_000);
    };
    // Listen for the close now: a tab closed while the session wakes must not get a terminal spawned after it.
    let closed = false;
    socket.on('close', () => { closed = true; if (used) markInUse(used, false); try { term?.kill(); } catch { /* already gone */ } });
    socket.on('message', (raw: Buffer) => {
      try {
        const m = JSON.parse(raw.toString()) as { type: string; data?: string; cols?: number; rows?: number; quietMs?: number };
        if (m.type === 'input' && typeof m.data === 'string') { if (term) term.write(m.data); else early.push(m.data); seen(0); }
        else if (m.type === 'seen') seen(Number(m.quietMs) || 0);
        else if (m.type === 'away') { if (used) markInUse(used, false); }
        else if (m.type === 'resize' && m.cols && m.rows) { Object.assign(size, termSize(m.cols, m.rows, size)); term?.resize(size.cols, size.rows); }
      } catch { /* ignore malformed frames */ }
    });
    // A sleeping session's window is gone until it wakes: wake it here and attach once it is back.
    if (/^[\w-]+:[\w-]+$/.test(target) && !(await hasTarget(target))) {
      const id = sessions.sessionIdForTarget(target);
      if (id && (sessions.isResumable(id) || sessions.isResuming(id))) {
        if (socket.readyState === 1) socket.send(L('\r\n  正在唤醒 Claude 会话（claude --resume）…\r\n', '\r\n  Waking the Claude session (claude --resume)…\r\n'));
        try { await sessions.resumeSession(id); target = sessions.sessionTarget(id) ?? target; } catch (e) { app.log.warn(e); }
      }
    }
    if (closed) return;
    if (!/^[\w-]+:[\w-]+$/.test(target) || !(await hasTarget(target))) { socket.send(L('\r\n[没有找到这个终端: \' + target + \']\r\n', '\r\n[No such terminal: ' + target + ']\r\n')); socket.close(); return; }
    if (closed) return;
    const [sess, win] = target.split(':');
    const view = `view-${randomBytes(4).toString('hex')}`;
    term = pty.spawn('tmux', viewArgs(sess!, win!, view), {
      name: 'xterm-256color', cols: size.cols, rows: size.rows, cwd: config.home,
      env: childEnv({ TERM: 'xterm-256color', LANG: process.env.LANG ?? 'en_US.UTF-8' }) as Record<string, string>,
    });
    const t = term;
    for (const d of early.splice(0)) t.write(d);
    t.onData((d) => { if (socket.readyState === 1) socket.send(d); });
    t.onExit(() => { if (socket.readyState === 1) socket.close(); });
  });
});

// What a new task can run on: Claude, and the executors of the plugins that are on.
app.get('/api/executors', async () => listExecutors());
app.get('/api/executors/:id/usage', async (req, reply) => {
  try { return { usage: await executorUsage((req.params as { id: string }).id) }; } catch (e) { return reply.code(503).send({ error: (e as Error).message }); }
});

// ---------- act ----------


app.post('/api/tasks', async (req, reply) => {
  const b = body(req);
  const goal = str(b.goal)?.trim();
  if (!goal) return reply.code(400).send({ error: L('请填写目标', 'A goal is required') });
  try {
    return await tasks.createTask({
      title: str(b.title)?.trim() || goal.slice(0, 60), goal, template: str(b.template), priority: str(b.priority) as never,
      sourceUrl: str(b.sourceUrl) || null, sourceKey: sourceKeyOf(str(b.sourceUrl), goal), start: b.start !== false, executor: str(b.executor),
    });
  } catch (e) { return fail(reply, e); }
});
// The board's "+": an empty task, started at once, that waits for your first instruction.
app.post('/api/tasks/blank', async (req, reply) => { try { return { task: await tasks.createBlankTask(str(body(req).executor)) }; } catch (e) { return fail(reply, e); } });
const taskId = (req: { params: unknown }) => (req.params as { id: string }).id;
// Your own terminal's attach command calls this first: the session is there and awake when it returns.
// Put a task to sleep now, instead of waiting for its idle time.
app.post('/api/tasks/:id/sleep', async (req, reply) => { try { return { ok: true, ...(await tasks.sleepTask(taskId(req))) }; } catch (e) { return fail(reply, e); } });
app.post('/api/tasks/:id/wake', async (req, reply) => { try { return { ok: true, ...(await tasks.wakeTask(taskId(req))) }; } catch (e) { return fail(reply, e); } });
app.post('/api/tasks/:id/message', async (req, reply) => {
  const id = str(body(req).id)?.slice(0, 80);
  // The page lost the connection and asks how this message went (core/onceSent.ts).
  if (id && body(req).ask === true) { const p = outcomeOf(id); if (!p) return { ok: false, known: false }; try { await p; return { ok: true }; } catch (e) { return fail(reply, e); } }
  const text = str(body(req).text)?.trim();
  if (!text) return reply.code(400).send({ error: L('消息为空', 'Empty message') });
  try { await once(id, () => tasks.sendToTask(taskId(req), text)); return { ok: true }; } catch (e) { return fail(reply, e); }
});
app.post('/api/tasks/:id/start-now', async (req, reply) => { try { await tasks.startNow(taskId(req)); return { ok: true }; } catch (e) { return fail(reply, e); } });
app.post('/api/tasks/:id/start', async (req, reply) => { try { db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ? AND state = 'proposed'").run(taskId(req)); await tasks.startReady(); return { ok: true }; } catch (e) { return fail(reply, e); } });
app.post('/api/tasks/:id/drop', async (req) => ({ ok: tasks.dropTask(taskId(req), str(body(req).reason)) }));
app.post('/api/tasks/:id/done', async (req) => ({ ok: !!tasks.reportDone(taskId(req), str(body(req).summary) ?? L('你已标记为完成', 'You marked it done'), null, { byYou: true }) }));
// A task that was cleaned up goes back to work under the same id (tasks.reopenArchived).
app.post('/api/tasks/:id/reopen', async (req, reply) => { const r = await tasks.reopenArchived(taskId(req), typeof body(req).text === 'string' ? body(req).text as string : undefined); return r.ok ? r : reply.code(400).send(r); });
app.post('/api/tasks/:id/close-now', async (req) => { tasks.closeNow(taskId(req)); void tasks.teardownDue(); return { ok: true }; });
app.post('/api/tasks/:id/teardown', async (req) => { await tasks.teardown(taskId(req), { force: body(req).force === true }); return { ok: true }; });

// "Approve all": every card approved at once on the server; its sessions are told behind the answer (gate.approveAll).
app.post('/api/actions/approve-all', async (req, reply) => {
  const ids = body(req).ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((x) => typeof x === 'string')) return reply.code(400).send({ error: L('ids 必须是操作 id 的列表', 'ids must be a list of action ids') });
  return gate.approveAll(ids as string[]);
});
// "Give up on all": every stuck approval named leaves the waiting list (gate.dismissStuckAll).
app.post('/api/actions/dismiss-all', async (req, reply) => {
  const ids = body(req).ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((x) => typeof x === 'string')) return reply.code(400).send({ error: L('ids 必须是操作 id 的列表', 'ids must be a list of action ids') });
  return gate.dismissStuckAll(ids as string[]);
});
app.post('/api/actions/:id/decide', async (req, reply) => {
  const b = body(req);
  const decision = b.decision === 'approve' ? 'approve' : b.decision === 'reject' ? 'reject' : null;
  if (!decision) return reply.code(400).send({ error: L('decision 必须是 approve 或 reject', 'decision must be approve or reject') });
  const id = (req.params as { id: string }).id;
  const r = await gate.decide(id, decision, { editedPayload: str(b.editedPayload), reason: str(b.reason) });
  // 以后都这样: what he wrote becomes a memory candidate now, not at the next consolidation.
  if (r.ok && b.always === true && (str(b.reason)?.trim() || str(b.editedPayload)?.trim())) memory.propose(id);
  return r.ok ? r : reply.code(400).send(r);
});

// "忽略": the card leaves the page and nothing is sent to the session.
// 稍后: put a card aside until a time ('' or none: no set time), or bring it back.
app.post('/api/queue/:id/defer', async (req, reply) => {
  const id = decodeURIComponent((req.params as { id: string }).id);
  const b = body(req) as { until?: string | null; off?: boolean };
  const m = await import('./cardMarks.ts');
  const r = b.off ? m.undefer(id) : m.defer(id, b.until ?? null);
  return r.ok ? r : reply.code(400).send(r);
});
app.post('/api/actions/:id/retry', async (req, reply) => { const r = await gate.retryApproved((req.params as { id: string }).id); return r.ok ? r : reply.code(409).send(r); });
app.post('/api/actions/:id/dismiss', async (req, reply) => { const r = gate.dismissStuck((req.params as { id: string }).id); return r.ok ? r : reply.code(409).send(r); });
// A result card's whole text (the snapshot carries its first lines), and "the chat was read up to here" (the results
// whose summary line is in the chat are read with it).
app.get('/api/results/:id', async (req, reply) => { const body = (await import('./results.ts')).fullResult(`result:${(req.params as { id: string }).id}`); return body === null ? reply.code(404).send({ ok: false }) : { body }; });
app.post('/api/results/chat-seen', async (req) => ({ ok: true, n: (await import('./results.ts')).seenInChat(str(body(req).at) ?? new Date().toISOString()) }));
app.post('/api/queue/:id/ignore', async (req, reply) => {
  const id = decodeURIComponent((req.params as { id: string }).id);
  const r = id.startsWith('action:') ? gate.ignoreAction(id.slice('action:'.length))
    : id.startsWith('ask:') ? mcp.closeAsk(id.slice('ask:'.length), 'ignored', '')
    : { ok: sessions.ignoreSessionItem(id) };
  return r.ok ? r : reply.code(400).send(r);
});

app.get('/api/settings', async () => getSettings());
// Settings → Accounts (core/accounts.ts): the Claude accounts, their usage, and which one the next task session gets.
app.get('/api/accounts', async () => accounts.accountsState());
app.post('/api/accounts/check', async () => accounts.checkAccounts());
app.post('/api/accounts/sign-in', async (req) => accounts.startSignIn(str(body(req).id) ?? null));
app.post('/api/accounts/sign-in/code', async (req) => accounts.enterCode(str(body(req).code) ?? ''));
app.post('/api/accounts/sign-in/cancel', async () => accounts.cancelSignIn());
// Acknowledge on the card of a login that runs out soon: not again before tomorrow.
app.post('/api/accounts/:id/ack', async (req) => { ackLogin((req.params as { id: string }).id); return accounts.accountsState(); });
// "Continue anyway" on a task's page: it goes on past the pause, on what is kept for messages and reports.
app.post('/api/accounts/continue', async (req) => {
  const id = str(body(req).task);
  if (!id || !tasks.titleSource(id)) throw new Error('no such task');
  accountRoute.goOn(id);
  tasks.taskEvent(id, 'state', L('你让它继续运行，使用为消息和报告预留的额度', 'You had it go on, with the quota kept for messages and reports'), null);
  await tasks.startReady();
  await sessions.deliverQueued();
  return accounts.accountsState();
});
// The primary's connectors are the ones LazyWhale reads through, so they are looked at again after a change.
app.post('/api/accounts/:id/primary', async (req) => {
  const state = await accounts.makePrimary((req.params as { id: string }).id);
  void checkConnectors().then(() => collectStatus()).catch((e: Error) => console.warn('connectors after a change of the primary account:', e.message));
  return state;
});
// Its sessions leave it before its login is deleted.
app.post('/api/accounts/:id/remove', async (req) => accounts.removeAccount((req.params as { id: string }).id, sessions.leaveAccount));
app.post('/api/accounts/:id/tasks', async (req) => accounts.useForTasks((req.params as { id: string }).id, body(req).on === true));
app.get('/api/projects', async () => projects.projects());
app.post('/api/projects', async (req, reply) => {
  try { const r = projects.setProjects(String(body(req).path ?? '')); tasks.refreshRoles(); return r; }
  catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
});
app.post('/api/settings', async (req) => {
  const before = getSettings();
  const next = setSettings(body(req) as Partial<Settings>);
  // Turning auto-review on: review tasks already suggested join the queue too (the review limit still applies).
  let queued: string[] = [];
  if (!before.autoReview && next.autoReview && body(req).queueExisting === true) queued = tasks.queueSuggestedReviews();
  // Automatic memory turned on: what waited to be confirmed is written now, each with its Undo.
  if (!before.memoryAuto && next.memoryAuto) memory.noteWaiting(true);
  // The language changed: every session's role says which language to talk to the user in (read at its next start or resume).
  if (next.lang !== before.lang) { tasks.refreshRoles(); for (const k of ['tasks', 'queue', 'actions', 'signals', 'status'] as const) changed(k); }
  // A higher review limit lets queued reviews start now.
  if (next.reviewLimit > before.reviewLimit) void tasks.startReady();
  // Turning permission auto-review on: the permission cards already waiting are reviewed now.
  if (!before.autoPermit && next.autoPermit) sessions.autoPermitPending();
  settingsChanged(before, next);
  return { ok: true, settings: next, queued };
});

// 刷新: check one card, a list, or (no ids) every waiting card now.
app.post('/api/cards/check', async (req) => {
  const ids = body(req).ids;
  const { checkCards } = await import('./freshness.ts');
  return { ok: true, results: await checkCards(Array.isArray(ids) ? (ids as unknown[]).map(String) : undefined) };
});

app.get('/api/update/notes', async () => update.updateNotes());
app.post('/api/update/check', async () => update.checkUpdate());
app.post('/api/update/apply', async (req, reply) => { const r = await update.applyUpdate((req.body as { from?: string } | null)?.from === 'main' ? 'main' : 'branch'); return r.ok ? r : reply.code(409).send(r); });
app.post('/api/tasks/:id/priority', async (req) => ({ ok: tasks.setPriority(taskId(req), str(body(req).priority) as never) }));
app.post('/api/tasks/:id/pin', async (req) => ({ ok: tasks.setPinned(taskId(req), body(req).on !== false) }));
app.post('/api/tasks/:id/resident', async (req, reply) => { const r = tasks.setResident(taskId(req), body(req).on !== false); return r.ok ? r : reply.code(409).send(r); });
app.post('/api/tasks/:id/title', async (req, reply) => {
  const title = str(body(req).title);
  // No title given: LazyWhale writes one from the goal and what the session reported.
  if (!title?.trim()) { try { return { ok: true, title: await retitle(taskId(req)) }; } catch (e) { return fail(reply, e); } }
  return { ok: tasks.setTitle(taskId(req), title) };
});
app.post('/api/tasks/:id/tags', async (req, reply) => {
  const tags = body(req).tags;
  if (!Array.isArray(tags) || tags.some((x) => typeof x !== 'string')) return reply.code(400).send({ ok: false, error: 'tags must be a list of strings' });
  return { ok: tasks.setTags(taskId(req), tags as string[]) };
});

app.post('/api/actions/:id/choose', async (req, reply) => {
  const r = await gate.choose((req.params as { id: string }).id, Number(body(req).option));
  return r.ok ? r : reply.code(400).send(r);
});

app.post('/api/queue/:id/resolve', async (req, reply) => {
  const id = decodeURIComponent((req.params as { id: string }).id);
  const b = body(req);
  const optionId = str(b.optionId);
  const text = str(b.text);
  if (id.startsWith('ask:')) {
    const ok = mcp.resolveAskItem(id, optionId, text);
    if (ok && b.always === true) memory.propose(id.slice('ask:'.length));
    return { ok };
  }
  if (id.startsWith('action:')) {
    const r = await gate.decide(id.slice('action:'.length), optionId === 'reject' ? 'reject' : 'approve', { reason: text });
    return r.ok ? r : reply.code(400).send(r);
  }
  if (id.startsWith('yours:')) return { ok: await follow.resolveYours(id, optionId, text) };
  if (id.startsWith('teardown:') || id.startsWith('task:')) return { ok: await tasks.resolveTaskItem(id, optionId, text) };
  // A plugin's notice (a lease run that hangs): seen, and put away.
  if (id.startsWith('screen:')) return { ok: await sessions.answerScreen(id, optionId, text) };
  return { ok: await sessions.resolveSessionItem(id, optionId, text) };
});

app.post('/api/sessions/:id/interrupt', async (req, reply) => { try { await sessions.interrupt((req.params as { id: string }).id); return { ok: true }; } catch (e) { return fail(reply, e); } });
// Session slots (core/slots.ts): who holds one, what waits, the tasks lined up next.
app.get('/api/slots', async () => sessions.slotStatus());
app.post('/api/tasks/:id/up-next', async (req, reply) => {
  const op = str(body(req).op) ?? 'add';
  const r = tasks.lineUp(taskId(req), op === 'remove' || op === 'top' ? op : 'add');
  return r.ok ? r : reply.code(409).send(r);
});
app.post('/api/sessions/:id/resume', async (req, reply) => { try { return await sessions.resumeSession((req.params as { id: string }).id); } catch (e) { return fail(reply, e); } });

// 立即同步: pull every source now, check the cards, handle the whole inbox, run the follow-ups that are due.
app.post('/api/sync', async () => sync());
// A card LazyWhale took down itself goes back on the page.
app.post('/api/actions/:id/restore', async (req, reply) => { const r = await (await import('./cards.ts')).restore((req.params as { id: string }).id); return r.ok ? r : reply.code(400).send(r); });
// Follow-up of a task: now, at a set time (inHours), switched off / on, or kept after its part is done (keep).
app.get('/api/harness', async () => (await import('./harness.ts')).list());
app.post('/api/tasks/:id/follow', async (req, reply) => {
  const b = body(req);
  const id = taskId(req);
  try {
    if (b.now === true) return { ok: true, did: await follow.run(id, { force: true }) };
    if (typeof b.on === 'boolean') { follow.setOn(id, b.on); return { ok: true }; }
    if (typeof b.keep === 'boolean') return follow.setKeep(id, b.keep) ? { ok: true } : reply.code(400).send({ error: L(`${id} 已结束`, `${id} has already ended`) });
    if (typeof b.inHours === 'number') { const r = follow.setFollow(id, b.inHours, str(b.waitingOn), 'you'); return r.ok ? r : reply.code(400).send(r); }
    return reply.code(400).send({ error: 'now, on, keep or inHours' });
  } catch (e) { return fail(reply, e); }
});
// Memory (app/server/src/memory.ts): candidates to confirm, the notes, and what the user does with them.
app.get('/api/memory', async (req) => memory.view(str((req.query as { q?: string }).q)));
app.get('/api/memory/:id', async (req, reply) => memory.detail(Number((req.params as { id: string }).id)) ?? reply.code(404).send({ error: L('没有找到这条笔记', 'No such note') }));
app.post('/api/memory/consolidate', async () => ({ ok: await memory.request('you') }));
// 跟 LazyWhale 说怎么改: the words become candidates (memory.instruct); `note` says which note they are about.
app.post('/api/memory/say', async (req, reply) => {
  const b = body(req);
  const r = await memory.instruct(str(b.text) ?? '', typeof b.note === 'number' ? b.note : undefined);
  return r.ok ? r : reply.code(400).send(r);
});
app.post('/api/memory/changes/:id/undo', async (req, reply) => { const r = memory.undo(Number((req.params as { id: string }).id)); return r.ok ? r : reply.code(400).send(r); });
app.post('/api/memory/:id/:verb', async (req, reply) => {
  const { id, verb } = req.params as { id: string; verb: string };
  const b = body(req);
  const n = Number(id);
  const r = verb === 'accept' ? memory.accept(n, { title: str(b.title), description: str(b.description), body: str(b.body) })
    : verb === 'refuse' ? memory.refuse(n)
    : verb === 'confirm' ? memory.confirm(n)
    : verb === 'keep' ? memory.keep(n)
    : verb === 'edit' ? memory.edit(n, { description: str(b.description), body: str(b.body), kind: str(b.kind) })
    : verb === 'delete' ? memory.remove(n)
    : verb === 'direct' ? memory.setDirect(n, b.on === true)
    : { ok: false, error: 'accept, refuse, confirm, keep, edit, delete or direct' };
  return r.ok ? r : reply.code(400).send(r);
});
app.post('/api/orphans/sweep', async () => { const l = tasks.liveSets(); return ledger.sweep(l.workdirs, l.sessions, l.targets); });
app.post('/api/orphans/remove', async (req) => ledger.removeOrphan(str(body(req).id) ?? ''));

app.post('/api/usage', async (req) => {
  const used = accounts.fromStatusLine(req.body), session = String(req.headers['x-lazywhale-session'] ?? '');
  // Which account it is about: for a session of LazyWhale the one it was started on; for one of yours its profile folder
  // (none = this Mac's login; another tool's = not ours). A header is read as latin1, a folder's name is UTF-8.
  const of = sessions.known(session) ? accountRoute.accountOf(session) : accounts.idOfDir(Buffer.from(String(req.headers['x-claude-dir'] ?? ''), 'latin1').toString('utf8'));
  if (of) accounts.noteUsage(of, used);
  if (of === accounts.primaryId()) accounts.showUsage(used.five || used.week ? accounts.readings()[of] : undefined);
  return { ok: true };
});

// ---------- sound (a plugin's file command, core/pluginRoutes.ts) ----------
// The page posts a recording as it is (audio/webm from Chrome, audio/mp4 from Safari); a few minutes of opus is < 2 MB.
app.addContentTypeParser(/^audio\//, { parseAs: 'buffer', bodyLimit: 32 * 1024 * 1024 }, (_req, buf, done) => done(null, buf));
// UI styles (themes.ts): the list for Settings, and the stylesheet of the one in use (or of ?id=, for a preview).
app.get('/api/ui/themes', async () => themes.list());
app.get('/api/ui/theme.css', async (req, reply) => {
  const id = (req.query as { id?: string }).id;
  return reply.header('cache-control', 'no-cache').type('text/css; charset=utf-8').send(themes.css(typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id) ? id : undefined));
});

// ---------- files pasted, dropped or picked in a text box (app/server/src/uploads.ts) ----------
// The page posts the file as it is (application/octet-stream, its name in X-File-Name). An image is told by its first
// bytes, not by a header. image/* bodies from an older page still work.
app.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: uploads.MAX_IMAGE_BYTES + 1024 }, (_req, buf, done) => done(null, buf));
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: uploads.MAX_FILE_BYTES + 1024 }, (_req, buf, done) => done(null, buf));
app.post('/api/uploads', async (req, reply) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(400).send({ error: L('没有收到文件', 'No file received') });
  // A malformed name (a stray %) is the page's mistake: 400 with why, not a server error.
  try { return uploads.saveFile(req.body, decodeURIComponent(String(req.headers['x-file-name'] ?? ''))); } catch (e) { return fail(reply, e); }
});
app.get('/api/uploads/:day/:name', async (req, reply) => {
  const { day, name } = req.params as { day: string; name: string };
  const f = uploads.imageFile(day, name);
  if (!f) return reply.code(404).send({ error: L('没有找到这个文件', 'No such file') });
  // Never rendered as a page on LazyWhale's origin: nosniff, a sandbox policy, and a download for anything not shown inline.
  reply.header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  if (!f.inline) reply.header('content-disposition', `attachment; filename="${name.replace(/^[0-9a-f]{12}-/, '')}"`);
  return reply.type(f.type).header('cache-control', 'private, max-age=31536000, immutable').send(readFileSync(f.file));
});

// ---------- Claude Code hooks (task sessions) ----------
app.post('/api/hooks/:event', async (req, reply) => {
  if (!sessions.hookSecretOk(req.headers['x-ws-secret'])) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, body(req));
});

// ---------- for the LazyWhale MCP tools (app/server/src/mcp-stdio.ts, app/server/src/mcpRoutes.ts); same secret as the hooks ----------
app.register(mcpRoutes);

// ---------- the web app ----------
if (existsSync(config.webDist)) {
  await app.register(fastifyStatic, { root: config.webDist, wildcard: true, index: false, allowedPath: (path) => path !== '/index.html' && path !== '/pet.html' });
  app.get('/', (_req, reply) => sendIndex(reply));
  // The desktop pet's window (app/desktop/main.cjs): its own small entry.
  app.get('/pet', (_req, reply) => sendIndex(reply, existsSync(join(config.webDist, 'pet.html')) ? 'pet.html' : 'index.html'));
}
app.setNotFoundHandler((req, reply) => {
  // A route of a plugin that is turned off (or failed to start): 503 with why, not 404.
  const off = req.url.startsWith('/api/') ? pluginNotRunning(req.url) : null;
  if (off) return reply.code(503).send({ error: off });
  if (req.method === 'GET' && !req.url.startsWith('/api') && !req.url.startsWith('/ws') && existsSync(config.webDist)) return sendIndex(reply);
  return reply.code(404).send({ error: 'Not found' });
});

// ---------- start ----------
const startedAt = new Date().toISOString();
// The plugins (core/plugins.ts, plugins/index.ts): their routes exist before LazyWhale listens; their timers start after.
setBusLog((msg, e) => app.log.error({ err: e }, msg));
await startPlugins(BUILT_IN, app);
loadExtensions({ log: (level, t) => app.log[level](t) });
await app.listen({ host: config.host, port: config.port });
// Actions from before an auto rule existed are judged once, from what their rows hold (autoRules.backfill).
setTimeout(() => void autoRules.backfill().catch((e) => console.warn('auto rules backfill failed:', (e as Error).message)), 8000);
// A card left under no task by a conversation that branched from a task's session finds its task again.
try { sessions.adoptStrays(); } catch (e) { app.log.warn(e); }
// The workspace repo is required (workspace.ts): say so at once when it is not usable, and what is missing from it.
// The folder for the user's projects is there from the first start (projects.ts).
if (!config.observe) projects.projects();
void import('./workspace.ts').then(async (w) => {
  const c = await w.checkWorkspace(true);
  if (c.problem) app.log.error(`WORKSPACE REPO: ${c.problem} No task can start until this is fixed.`);
  for (const x of c.warnings) app.log.warn(`workspace repo: ${x}`);
});
app.log.warn(`LazyWhale on http://localhost:${config.port} (auto rules ${autoRules.autoCount().on}/${autoRules.autoCount().total} on)`);
// Started from a Claude Code shell: its session variables are not passed on (sh.ts childEnv), but say where they came from.
{ const leaked = Object.keys(process.env).filter(isSessionVar);
  if (leaked.length) app.log.warn(`started with ${leaked.length} Claude Code session variables (${leaked.join(', ')}); they are not passed to sessions or looks`); }

const every = (ms: number, f: () => unknown, first = ms) => {
  let busy = false;
  const tick = async () => { if (busy) return; busy = true; try { await f(); } catch (e) { app.log.error(e); } finally { busy = false; } };
  setTimeout(() => { void tick(); setInterval(() => void tick(), ms); }, first);
};
/** A timer that changes something (sessions, tasks, cards, files): not started in watch-only mode (core/observe.ts). */
const acting: typeof every = (ms, f, first) => { if (!config.observe) every(ms, f, first); };
every(60_000, () => collectStatus(), 500);
// Who this Mac and each added account are signed in as (core/accounts.ts), and whether a login runs out soon (core/loginExpiry.ts). Their usage comes with the sessions' own reports.
acting(10 * 60_000, () => accounts.checkAccounts().then(() => remindLogins()).then(() => accounts.readMissingUsage()), 2000);
if (!config.observe) void accounts.dropLeftovers().catch((e) => app.log.error(e));
acting(3600_000, () => dropOldCalls(), 5000);
// Someone opened LazyWhale after a while: the status strip is brought up to date at once.
viewers.onLooking((seen) => { if (seen) void collectStatus(true).catch((e) => app.log.error(e)); });
every(3000, () => sessions.pollActivity());
acting(30_000, () => tasks.teardownDue(), 5000);
// The shells tmux 3.8 leaves behind when the page opens a terminal, each holding one of the Mac's 511 terminals (tmux.ts).
acting(5 * 60_000, async () => { const n = (await reapStrayShells()).length; if (n) app.log.info(`tmux: ended ${n} stray shells left by terminal views`); }, 30_000);
// The gate's hook files are LazyWhale's own: one a session changed is put back within a minute (sessions.ts ensureHookFiles).
acting(60_000, () => { const f = sessions.ensureHookFiles(); if (f.length) app.log.warn(`gate: put back hook files that were changed: ${f.join(', ')}`); }, 60_000);
acting(60_000, () => sessions.sleepIdleSessions(config.sleepAfterMin * 60_000, new Set()).then(() => sessions.deliverQueued()));
// Messages kept for sleeping sessions, and the tasks lined up next, as slots free up.
acting(15_000, async () => { await tasks.startUpNext(); await sessions.deliverQueued(); }, 20_000);
// A resident task (a watcher) with no live session: on the board, on its timeline, one notification per outage.
acting(60_000, () => tasks.checkResident(), 45_000);
// Cards made by a follow-up before LazyWhale recorded that: sorted once at start (follow.ts).
void import('./follow.ts').then((f) => { const n = f.markEarlierFollowUps(); if (n) app.log.info(`follow-ups: marked ${n} waiting card(s) made by a follow-up`); });
// A recheck that took its cards back and never got an answer: the cards come back (recheck.ts).
acting(60_000, async () => (await import('./recheck.ts')).sweepRechecks(), 50_000);
void import('./core/ghLimit.ts').then((g) => g.onPause((until) => app.log.warn(`GitHub refused a request for its rate: LazyWhale's own GitHub calls are paused until ${new Date(until).toISOString()}`)));
// Approved GitHub writes kept through a rate limit: sent again once GitHub answers (gate.ts resumeGithubWrites).
acting(60_000, () => gate.resumeGithubWrites(), 40_000);
// What became of the writes that went out alone, and today's look at a few of them (outcomes.ts).
acting(30 * 60_000, async () => { const o = await import('./outcomes.ts'); o.pickLook(); await o.tick(); }, 90_000);
acting(5 * 60_000, () => sessions.recoverLimitBounces(), 30_000);
// Task sessions on the Claude account chosen now, or paused (sessions.ts balanceAccounts).
acting(30_000, async () => { const r = await sessions.balanceAccounts(); if (r.moved.length || r.slept) app.log.info(`accounts: stopped ${r.moved.length} session(s) mid-turn and put ${r.slept} quiet one(s) to sleep to change account`); }, 25_000);
acting(30 * 60_000, () => { const l = tasks.liveSets(); return ledger.sweep(l.workdirs, l.sessions, l.targets); }, 20_000);
acting(3600_000, () => ledger.releaseDue(), 60_000);
// Maven build output of tasks whose sessions have been idle for a day (buildSweep.ts).
acting(30 * 60_000, () => import('./buildSweep.ts').then((b) => b.sweepBuilds()).then((r) => { if (r.length) { app.log.info(`build sweep: ${r.map((x) => `${x.task} ${(x.kb / 1048576).toFixed(1)}G`).join(', ')}`); changed('events'); } }), 5 * 60_000);
// Every slice rebuilt and compared now and then, so a change made without its changed() topic still reaches the page.
every(5 * 60_000, () => changed('*'), 5 * 60_000);
// Every conversation, kept for good (core/conversations.ts); also after each turn (sessions.ts).
acting(5 * 60_000, () => import('./core/conversations.ts').then((c) => c.keepAll()), 15_000);
// Retention, once a night (and 10 minutes after a start): old rows, session launch files, a resident task's oversized
// transcript (core/retention.ts). Runs at the first tick after 03:00, or at start when it missed the last night.
acting(10 * 60_000, async () => {
  const ret = await import('./core/retention.ts');
  if (!ret.retentionDue(kv.get<{ at: string }>('retention.last')?.at)) return;
  const r = await ret.runRetention();
  kv.set('retention.last', { at: new Date().toISOString(), ...r });
  if (Object.values(r).some((v) => (Array.isArray(v) ? v.length : v))) { app.log.warn(`retention: ${JSON.stringify(r)}`); changed('*'); }
}, 10 * 60_000);
// A copy of the database once a day, the newest three kept (core/migrations.ts).
acting(6 * 3600_000, () => dailyBackup(db, config.dataDir), 6 * 3600_000);
void update.initUpdate().then(() => { if (config.update.enabled) acting(config.update.everyMin * 60_000, () => update.checkUpdate(), 15_000); });
runPlugins();
startExtensions();
if (config.observe) app.log.warn('Watch only (LAZYWHALE_OBSERVE=1): reading, changing nothing; no sessions, no inbox, no updates.');
else {
  startInbox(every);
  follow.startFollow(every);
  memory.startMemory(every);
  tasks.refreshRoles();
}
acting(10 * 60_000, () => import('./brief.ts').then((b) => b.briefPending()).then(() => import('./reviewDigest.ts')).then((m) => m.digestPending()), 3000);
// PR review cards: which PR, its changed lines, his last review of it (app/server/src/prFollow.ts).
if (!config.observe) setTimeout(() => void import('./prFollow.ts').then((m) => m.init()).catch((e) => app.log.error(e)), 8000);
// Are the waiting cards still needed? (PR merged, he already replied by hand, the task ended.)
acting(10 * 60_000, () => import('./freshness.ts').then((f) => f.checkCards()), 20_000);
// Approved steps nobody reported back on (a land job submitted in the browser): done when the PR shows it.
acting(5 * 60_000, () => import('./freshness.ts').then((f) => f.settleDone()), 40_000);

const stop = async () => { accounts.cancelSignIn(); await stopExtensions(); await closeAdded(); await app.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
