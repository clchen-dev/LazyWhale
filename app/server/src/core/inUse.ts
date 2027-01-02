import type { AgentChoice, InUse } from '@ws/shared';
import { db, kv } from '../db.ts';
import { changed } from '../bus.ts';
import { tr } from '../i18n.ts';
import { every } from '../languages.ts';
import { config } from '../config.ts';
import { CLAUDE, claudeNeeds, listExecutors, runsApis, titleOf } from './executors.ts';
import { apiOf, setTaskApi, taskApis } from './modelApis.ts';
import { logger } from './log.ts';

const log = logger('inUse');

/*
 * The one choice of what does the work (docs/MODEL-ACCESS.md): Claude Code, another agent, or a model API of the user's own
 * (run by OpenCode). Chosen once in Settings → Models; a task never asks. `tasks.executor` is the agent a task should run
 * on, `sessions.executor` the one its session does run on. Where the two differ, the task's next message goes to a new
 * session on the chosen agent, with the conversation so far (sessions.ts sendMessage, handover.ts).
 */

const CHOSEN = 'inUse.chosen', BY_YOU = 'inUse.byYou', AUTO = 'inUse.auto', EMPTY = 'inUse.empty', OFFER = 'inUse.offer', CUT = 'inUse.cut';
export const API = 'api:';
/** How long an agent that ran out is left out when LazyWhale looks for another one. */
const EMPTY_MS = 60 * 60_000;

/** The chosen one. An API that was removed since counts as not chosen. */
export function chosen(): string {
  const id = kv.get<string>(CHOSEN) ?? CLAUDE;
  return id.startsWith(API) && !apiOf(id.slice(API.length)) ? CLAUDE : id;
}
const boxedAgent = <T extends { id: string }>(list: T[]) => list.find((e) => runsApis(e.id));
const KEPT_AGENT = 'inUse.apiAgent';
/** The executor a new task runs on. */
export const executorNow = (): string => (chosen().startsWith(API) ? kv.get<string>(KEPT_AGENT) ?? 'opencode' : chosen());

/** The name the user knows it by: of an API its own, not that of the program that runs it. */
export const nameOf = (r: { executor: string; api?: string | null }): string => (r.executor === CLAUDE ? 'Claude Code' : (r.api && apiOf(r.api)?.name) || titleOf(r.executor));

/** Listed first, and so the first to take over: Codex, then Claude Code, then the others. The page's list does the same (Models.tsx). */
const FIRST = 'codex';
export async function choices(): Promise<AgentChoice[]> {
  const list = await listExecutors(), runner = boxedAgent(list);
  const all: AgentChoice[] = [
    ...list.filter((e) => !runsApis(e.id)).sort((a, b) => Number(b.id === FIRST) - Number(a.id === FIRST)).map((e): AgentChoice => ({ id: e.id, title: nameOf({ executor: e.id }), model: null, problem: e.problem, setup: e.setup, ...(e.free ? { free: true } : {}) })),
    ...taskApis().map((a): AgentChoice => ({ id: API + a.id, title: a.name, model: a.model, problem: runner ? runner.problem : tr('inUse.needsOpencode'), setup: runner ? runner.setup : true })),
  ];
  // An API answers by itself; only tasks need OpenCode. That is enough to be in use where nothing can do both.
  if (all.every((c) => c.problem)) for (const c of all) if (c.id.startsWith(API)) c.answers = true;
  return all;
}
export const inUse = async (): Promise<InUse> => ({ id: chosen(), auto: kv.get<boolean>(AUTO) === true, choices: await choices() });
export const setAuto = (on: boolean) => { kv.set(AUTO, on); };

/**
 * Chooses what does the work from now on. Every task follows: an idle one at its next message, a busy one at the first message
 * after its turn. One that was cut short because the old agent had nothing left goes on by itself. No task is left out, one
 * that is kept awake neither (2027-01-02). `byYou`: the user chose it, so LazyWhale does not leave it by itself.
 */
export async function use(id: string, byYou = false): Promise<void> {
  const list = await choices(), c = list.find((x) => x.id === id);
  if (!c) throw Object.assign(new Error(tr('inUse.noSuchChoice')), { code: 400 });
  if (c.problem && !c.answers) throw Object.assign(new Error(tr('inUse.cannotBeUsed', { title: c.title, problem: c.problem })), { code: 409 });
  if (id.startsWith(API)) {
    setTaskApi(id.slice(API.length));
    const runner = boxedAgent(await listExecutors());
    if (runner) kv.set(KEPT_AGENT, runner.id);
  }
  kv.set(CHOSEN, id);
  kv.set(BY_YOU, byYou ? id : null);
  alignTasks();
  await closeOffer();
  changed('tasks');
  void import('../sessions.ts').then((s) => s.carryOn()).catch((e) => log.warn('carrying on after the change:', e));
}

/** Every task that is not over goes on with the one in use. Also at start: a version before this one left some out. */
export const alignTasks = () => { db.prepare("UPDATE tasks SET executor = ? WHERE state != 'archived' AND executor != ?").run(executorNow(), executorNow()); };

/**
 * The one in use cannot do anything until the user sets it up: not installed, signed out, its plugin off. When another one
 * is ready (one on free models only counts when `free` says so: the user has seen it), that one is in use from then on, so nobody has to choose twice. Looked at before a task starts or goes on, when
 * an agent is signed out, and when the page asks what is in use. A passing trouble (its plugin starts again) changes nothing.
 * One the user chose by hand is not left that way: what they write would go to another one than they chose. It is said
 * what is missing instead, until they sign out of it here, take it away, or let LazyWhale change by itself.
 */
let settling: Promise<void> | null = null;
export async function settle(free = false): Promise<void> {
  // One that goes on already may not look at the free ones.
  if (free) await settling;
  await (settling ??= look(free).catch((e) => log.warn('what is in use:', e)).finally(() => { settling = null; }));
}
async function look(free: boolean): Promise<void> {
  if (config.observe) return;
  const from = chosen();
  const stuck = (list: AgentChoice[]) => { const c = list.find((x) => x.id === from); return !c || (!!c.problem && c.setup === true); };
  if (from === CLAUDE && !await claudeNeeds()) return;
  const other = (list: AgentChoice[]) => list.find((c) => !c.problem && !c.free) ?? (free ? list.find((c) => !c.problem) : undefined) ?? (from.startsWith(API) && apiOf(from.slice(API.length)) ? undefined : list.find((c) => c.answers));
  const first = await choices();
  if (!stuck(first) || !other(first)) return;
  if (kv.get<string>(BY_YOU) === from && kv.get<boolean>(AUTO) !== true && first.some((c) => c.id === from)) return;
  const told = kv.get<string>(CHOSEN) !== undefined || (db.prepare('SELECT EXISTS (SELECT 1 FROM sessions) AS n').get() as { n: number }).n;
  if (told) await new Promise((r) => setTimeout(r, settleMs.again));
  const list = await choices(), to = other(list);
  if (!stuck(list) || !to || chosen() !== from) return;
  const was = nameOf({ executor: executorNow(), api: from.startsWith(API) ? from.slice(API.length) : null });
  await use(to.id);
  // On a new LazyWhale nothing was in use before: there is no change to tell of.
  if (told) (await import('../results.ts')).addResult({ task: null, kind: 'reply', title: tr('inUse.nowInUse', { to: to.title }), body: tr('inUse.notSetUpSoChanged', { from: was, to: to.title }) });
}
export const settleMs = { again: 2500 };
/** The user signed out of it here: when it was the one in use, another one may take over. */
export const signedOut = (id: string) => { if (kv.get<string>(BY_YOU) === id) kv.set(BY_YOU, null); };

// ---------- an agent with nothing left ----------

/** Sessions whose agent ran out in the middle of their work: they go on by themselves once another one is chosen. */
export const cutShort = (): string[] => kv.get<string[]>(CUT) ?? [];
export const markCut = (session: string, on: boolean) => {
  const was = cutShort();
  if (was.includes(session) !== on) kv.set(CUT, on ? [...was, session] : was.filter((x) => x !== session));
};

interface Offer { ask: string; to: Record<string, string> }
async function closeOffer() {
  const o = kv.get<Offer>(OFFER);
  if (!o) return;
  kv.set(OFFER, null);
  (await import('../mcpApi.ts')).closeAsk(o.ask, 'withdrawn', 'another agent was chosen');
}

/**
 * The agent in use has no quota left. With "change by itself" on, the next one that is ready takes over; else the user is
 * asked once, one click to change. Nothing is asked when there is nothing to change to.
 */
let busy = false;
export async function ranOut(executor: string): Promise<void> {
  if (busy || executorNow() !== executor) return;
  const from = chosen(), empty = kv.get<Record<string, number>>(EMPTY) ?? {};
  // Already said for this one, and not long ago.
  if (Date.now() - (empty[from] ?? 0) < EMPTY_MS) return;
  busy = true;
  try {
    const now = { ...empty, [from]: Date.now() };
    const list = await choices(), was = list.find((c) => c.id === from)?.title ?? nameOf({ executor });
    const ready = list.filter((c) => c.id !== from && !c.problem && Date.now() - (now[c.id] ?? 0) >= EMPTY_MS);
    kv.set(EMPTY, now);
    if (!ready.length) return;
    // By itself it goes to none the user never agreed to; asked, they may choose it.
    const next = ready.find((c) => !c.free);
    if (kv.get<boolean>(AUTO) === true && next) {
      await use(next.id);
      const { addResult } = await import('../results.ts');
      addResult({ task: null, kind: 'reply', title: tr('inUse.nowInUse', { to: next.title }), body: tr('inUse.ranOutSoChanged', { from: was, to: next.title }) });
      return;
    }
    if (kv.get<Offer>(OFFER)) return;
    const { ask } = await import('../mcpApi.ts');
    const to = Object.fromEntries(ready.slice(0, 3).map((c) => [tr('inUse.changeTo', { to: c.title }), c.id]));
    kv.set(OFFER, { to, ask: ask({ task: null, source: 'LazyWhale', question: tr('inUse.ranOutChange', { from: was }), detail: tr('inUse.ranOutDetail'),
      options: [...Object.keys(to).map((label) => ({ label })), { label: tr('inUse.waitForIt') }] }) } satisfies Offer);
  } finally { busy = false; }
}
/** It has quota again: the next time it runs out is said again. */
export const hasQuota = (id: string) => { const m = kv.get<Record<string, number>>(EMPTY) ?? {}; if (m[id]) { delete m[id]; kv.set(EMPTY, m); } };

/** The answer to the question above; false for any other question. */
export function onAnswer(askId: string, answer: string | null): boolean {
  const o = kv.get<Offer>(OFFER);
  if (o?.ask !== askId) return false;
  kv.set(OFFER, null);
  const id = answer && !Object.values(every('inUse.waitForIt')).includes(answer) ? o.to[answer] : undefined;
  if (id) void use(id, true).catch(async (e) => { (await import('../results.ts')).addResult({ task: null, kind: 'reply', title: tr('inUse.notChanged'), body: (e as Error).message }); });
  return true;
}
