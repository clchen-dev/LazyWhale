import type { FastifyInstance } from 'fastify';
import type { ActionChoice } from '@ws/shared';
import { tr } from './i18n.ts';
import { config } from './config.ts';
import * as sessions from './sessions.ts';
import * as mcp from './mcpApi.ts';
import * as tasks from './tasks.ts';
import * as gate from './gate.ts';
import * as ledger from './ledger.ts';
import * as follow from './follow.ts';
import * as plans from './plans.ts';
import * as pages from './pages.ts';
import { body, pluginFail, str, whileWanted, type B } from './core/http.ts';
import { runTool } from './core/extensions.ts';
import { runAdded, toolsAfter, toolsFor } from './core/addedTools.ts';
import { callOnPrimary } from './core/accountConnector.ts';
import { logger } from './core/log.ts';

const log = logger('mcpRoutes');

/*
 * The server side of the LazyWhale MCP tools (app/server/src/mcp-stdio.ts), registered by index.ts. Every call carries the hook
 * secret; the task it acts for comes from its session, never from what the call names when the session is known.
 */
export async function mcpRoutes(f: FastifyInstance) {
  f.addHook('onRequest', async (req, reply) => {
    if (!sessions.hookSecretOk(req.headers['x-ws-secret'])) return reply.code(401).send({ error: 'bad secret' });
  });
  /**
   * The task a call is for: a known session's own task (its body.task and cwd are then ignored, so one session cannot
   * act for another task). Every LazyWhale session names itself (LAZYWHALE_SESSION), so a call naming a session LazyWhale does not know
   * acts for no task. A call naming no session (claude started by hand in a task's folder) acts for the task folder its
   * cwd is in, never for a task it only names.
   */
  const taskOf = (b: B): string | null => {
    const sid = str(b.session);
    if (sid) return sessions.getSession(sid)?.task ?? null;
    const cwd = str(b.cwd) ?? '';
    const m = new RegExp(`^${config.workspace.taskRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(M-\\d+)(/|$)`).exec(cwd);
    return m?.[1] ?? null;
  };
  const source = (b: B) => { const s = str(b.session); return s ? sessions.getSession(s)?.title ?? 'Claude' : 'Claude'; };

  // A plugin's tool (docs/PLUGIN-SPEC.md): the plugin gets the arguments and the task of the calling session.
  f.post('/api/mcp/tool/:name', async (req, reply) => {
    const b = body(req);
    try { return { text: String(await runTool((req.params as { name: string }).name, b.args ?? {}, { task: taskOf(b) })) }; } catch (e) { return pluginFail(reply, e); }
  });
  // One connector call on the primary account, or the one it names, only one the gate has just let through for this session.
  f.post('/api/mcp/connector', async (req, reply) => {
    const b = body(req), sid = str(b.session);
    const s = sid ? sessions.getSession(sid) : null;
    if (!sid || !s) return reply.code(400).send({ error: 'no session' });
    try { return { text: await callOnPrimary(sid, { tool: str(b.tool) ?? '', input: (b.input ?? {}) as Record<string, unknown>, ...(str(b.account) ? { account: str(b.account)! } : {}) }, s.cwd) }; } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
  });
  // The tools the user added on the Connectors page (core/addedTools.ts): what this task is offered, and one call the
  // gate has just let through.
  f.post('/api/mcp/added', async (req) => toolsFor(taskOf(body(req))));
  // The same once it changed: a session hears of a new tool without being started again.
  f.post('/api/mcp/added-wait', async (req) => { const b = body(req); return toolsAfter(taskOf(b), str(b.seen) ?? '', 25_000); });
  f.post('/api/mcp/added-call', async (req, reply) => {
    const b = body(req), sid = str(b.session);
    if (!sid || !sessions.getSession(sid)) return reply.code(400).send({ error: 'no session' });
    try { return await runAdded(sid, taskOf(b), `mcp__lazywhale__${str(b.name) ?? ''}`, (b.args ?? {}) as Record<string, unknown>); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
  });
  f.post('/api/mcp/ask', async (req, reply) => {
    const b = body(req) as B & { options?: { label: string; description?: string; recommended?: boolean }[]; waitSeconds?: number };
    const id = mcp.ask({ task: taskOf(b), question: str(b.question) ?? '', detail: str(b.detail), options: b.options, blocking: b.blocking !== false, source: source(b) });
    const answer = b.waitSeconds ? await mcp.waitForAnswer(id, Number(b.waitSeconds) * 1000, whileWanted(reply)) : null;
    return { id, answer, status: mcp.getAsk(id)?.status ?? 'unknown' };
  });
  // A question, a card or a step belongs to one task: a call that names no task acts on none (not on all).
  const NO_TASK = { ok: false, error: 'no task for this session' };
  f.post('/api/mcp/withdraw-question', async (req) => {
    const b = body(req);
    const task = taskOf(b);
    return task ? mcp.closeAsk(str(b.id) ?? '', 'withdrawn', str(b.reason) ?? 'no reason given', task) : NO_TASK;
  });
  f.post('/api/mcp/answer', async (req, reply) => {
    const b = body(req);
    const id = str(b.id) ?? '';
    const owner = mcp.askTask(id);
    if (owner && owner !== taskOf(b)) return { status: 'unknown', answer: null };
    // What the wait brings says more than the row: which cards rest on the answer, or that the question was set aside.
    const said = b.waitSeconds ? await mcp.waitForAnswer(id, Number(b.waitSeconds) * 1000, whileWanted(reply)) : null;
    const q = mcp.getAsk(id);
    return q ? { ...q, answer: said ?? q.answer } : { status: 'unknown', answer: null };
  });
  f.post('/api/mcp/event', async (req, reply) => {
    const b = body(req);
    const task = taskOf(b);
    if (!task) return reply.code(400).send({ error: 'no task for this session' });
    tasks.taskEvent(task, b.kind === 'evidence' ? 'evidence' : 'progress', str(b.title) ?? '', str(b.text) ?? null,
      { url: str(b.url), tag: str(b.tag), source: source(b), next: str(b.next), owner: str(b.owner) });
    // The session read the ticket and gives the task its real title (it was a placeholder).
    if (str(b.taskTitle)) tasks.setTitle(task, str(b.taskTitle)!);
    return { ok: true, task };
  });
  // A page the session made for the user: kept, listed on the task's overview, and opened. One from an agent in the
  // sandbox is only listed: that agent has no network, and a page that opened by itself would give it one.
  f.post('/api/mcp/page', async (req, reply) => {
    const b = body(req);
    const task = taskOf(b), t = task ? tasks.getTask(task) : null;
    if (!t) return reply.code(400).send({ error: 'no task for this session' });
    let path: string;
    try { path = pages.keepPage(t.id, t.workdir, str(b.path) ?? ''); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
    const at = pages.pagesOf(t.id, t.workdir).find((p) => p.path === path);
    tasks.taskEvent(t.id, 'evidence', tr('pages.pageReady', { title: at?.title ?? path }), path, { source: source(b) });
    const sid = str(b.session), own = !!sid && sessions.getSession(sid)?.executor === 'claude';
    let opened = false;
    if (own) try { opened = await pages.openPage(t.id, t.workdir, path); } catch (e) { log.warn('pages: it could not be opened', e); }
    return { path, opened };
  });
  f.post('/api/mcp/propose', async (req, reply) => {
    const b = body(req) as B & { claims?: { claim: string; source: string }[]; choice?: ActionChoice; after?: unknown; needsAnswer?: unknown };
    // The cards this one goes out after (order.ts): action ids of the same task, or the session is told what is wrong.
    const after = (await import('./order.ts')).clean(taskOf(b), Array.isArray(b.after) ? b.after.map(String) : []);
    if (after.bad.length) return reply.code(400).send({ error: `after: ${after.bad.join('; ')}. Give the ids of cards of this task that are held already, or leave after out.` });
    // The questions it rests on: questions of this task, or the session is told what is wrong.
    const asks = Array.isArray(b.needsAnswer) ? [...new Set(b.needsAnswer.map(String))] : [];
    const strange = asks.filter((a) => mcp.askTask(a) !== taskOf(b) || !taskOf(b));
    if (strange.length) return reply.code(400).send({ error: `needs_answer: ${strange.join(', ')} ${strange.length === 1 ? 'is not a question' : 'are not questions'} of this task. Give the id ask_user returned ("ask-1a2b3c4d"), or leave needs_answer out.` });
    const id = gate.addProposal({ asks, session: str(b.session) ?? null, task: taskOf(b), actionClass: str(b.actionClass), target: str(b.target), content: str(b.content) ?? '', confidence: typeof b.confidence === 'number' ? b.confidence : undefined, claims: b.claims, why: str(b.why), background: str(b.background), does: str(b.does), choice: b.choice ?? null, after: after.ids });
    return { ok: true, id };
  });
  // A plan: a set of outward writes handed in at once, decided on one card (plans.ts).
  f.post('/api/mcp/plan', async (req, reply) => {
    const b = body(req) as B & { items?: unknown; hours?: unknown };
    const sid = str(b.session) ?? null;
    const r = await plans.propose(taskOf(b), sid, (sid ? sessions.getSession(sid)?.cwd : undefined) ?? str(b.cwd) ?? undefined, { title: str(b.title) ?? '', reason: str(b.reason), hours: typeof b.hours === 'number' ? b.hours : undefined, items: Array.isArray(b.items) ? b.items as plans.PlanInput['items'] : [] });
    return r.ok ? r : reply.code(400).send(r);
  });
  f.post('/api/mcp/withdraw-plan', async (req) => {
    const b = body(req);
    const task = taskOf(b);
    return task ? plans.withdraw(str(b.id) ?? '', task, str(b.reason) ?? 'no reason given') : NO_TASK;
  });
  f.post('/api/mcp/action-done', async (req) => {
    const b = body(req);
    const task = taskOf(b);
    return task ? gate.actionDone(str(b.id) ?? '', task, str(b.result) ?? '') : NO_TASK;
  });
  f.post('/api/mcp/withdraw', async (req) => {
    const b = body(req);
    const task = taskOf(b);
    return task ? gate.withdrawAction(str(b.id) ?? '', task, str(b.reason) ?? 'no reason given') : NO_TASK;
  });
  f.post('/api/mcp/resource', async (req) => {
    const b = body(req);
    const task = taskOf(b);
    const kind = str(b.kind);
    const handle = str(b.handle)?.trim();
    if (!task || !handle || !['process', 'port', 'dir'].includes(kind ?? '')) return { ok: false, error: 'need a task, a kind (process|port|dir) and a handle' };
    // Teardown stops and deletes what is registered here, so a handle that would hit something else is refused now.
    const why = ledger.resourceProblem(kind!, handle) ?? await ledger.notTasks(kind!, handle, task, str(b.session) ?? null);
    if (why) return { ok: false, error: why };
    ledger.hold(task, kind as 'process' | 'port' | 'dir', handle, str(b.note) ?? null);
    tasks.taskEvent(task, 'resource', tr('mcpRoutes.registeredResource', { kind, handle }), str(b.note) ?? null);
    return { ok: true };
  });
  f.post('/api/mcp/done', async (req) => {
    const b = body(req);
    const task = taskOf(b);
    const res = task ? tasks.reportDone(task, str(b.summary) ?? '', str(b.left), { hours: typeof b.checkInHours === 'number' ? b.checkInHours : undefined, waitingOn: str(b.waitingOn), onUser: typeof b.onUser === 'boolean' ? b.onUser : undefined, links: Array.isArray(b.links) ? (b.links as { label?: unknown; url?: unknown }[]).filter((l) => l && typeof l.url === 'string').slice(0, 8).map((l) => ({ label: typeof l.label === 'string' ? l.label : undefined, url: l.url as string })) : undefined }) : false;
    // Tell the session now what would stop teardown, so it can push before the grace period ends.
    const blockers = res === 'done' ? await ledger.teardownBlockers(tasks.getTask(task!)?.workdir ?? null) : [];
    return { ok: !!res, open: res === 'open', graceMin: config.limits.graceMin, blockers: blockers.map((x) => `${x.path}: ${x.reason}`) };
  });
  f.post('/api/mcp/follow', async (req) => {
    const b = body(req);
    const task = taskOf(b);
    if (!task) return { ok: false, error: 'no task for this session' };
    // A task that is not kept (a review, a reply) ends where it only waits on other people.
    if (b.onUser !== true && await follow.endsHere(task)) {
      const t = tasks.getTask(task);
      const res = tasks.reportDone(task, t?.summary ?? str(b.waitingOn) ?? '', str(b.waitingOn) ?? 'waits on someone else');
      if (res === 'done') return { ok: true, ended: true, graceMin: config.limits.graceMin };
    }
    return follow.setFollow(task, Number(b.inHours) || 24, str(b.waitingOn), 'session', typeof b.onUser === 'boolean' ? b.onUser : undefined);
  });
  f.post('/api/mcp/task', async (req) => {
    const task = taskOf(body(req));
    const d = task ? tasks.taskDetail(task) : null;
    if (!d) return { text: 'No task for this session.' };
    const pend = d.actions.filter((a) => a.state === 'pending').map((a) => `- ${a.id} ${a.summary} (waiting)`);
    const asks = mcp.askQueue().filter((q) => q.task === task).map((q) => `- ${q.title} (unanswered)`);
    return { text: `${d.task.id} [${d.task.state}] ${d.task.title}\nGoal: ${d.task.goal}\nWorkdir: ${d.task.workdir}\n${pend.length ? `Pending actions:\n${pend.join('\n')}\n` : ''}${asks.length ? `Open questions:\n${asks.join('\n')}` : ''}` };
  });
}
