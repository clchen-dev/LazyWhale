import type { PlanItemView, PlanNews, PlanState, PlanView, QueueItem, Signal } from '@ws/shared';
import { db, now } from './db.ts';
import { changed } from './bus.ts';
import { config, ME } from './config.ts';
import { L } from './i18n.ts';
import { names } from './slackNames.ts';
import { current, kindOf } from './catalogLive.ts';
import { CUSTOM, resolve } from './catalog.ts';
import { REVIEW_CLASSES, ceilingOf, classOf, isUnseen } from './core/actions.ts';
import { ATTESTS, outside, ruleOn, ruleTitle } from './autoRules.ts';
import type { Classified } from './core/classify.ts';

/*
 * Plans: a session hands in the set of outward writes it intends to make, you decide them on
 * one card, and each call that equals an item of the approved plan goes out once, with no card of its own.
 *
 * - An item is a call, written out whole: a shell command, or a connector tool with its input. LazyWhale reads each one the
 *   way the hook would (hard rules, secrets, one write per command, the catalog) when the plan is handed in, and a plan
 *   with an item that could not be in one is not taken: the session is told which and why.
 * - A match is equality: the same command (or the same tool and input), the same class and target, and for text the
 *   same text. Nothing is judged "close enough"; a call that differs becomes a card as usual, and the card says so.
 * - What may be in a plan: catalog actions only. Text people read only as a Jira or Confluence comment. No review or
 *   approval of a pull request, no step the gate cannot see, no force push.
 * - Whether an approved plan's items run with no card is one auto rule, `plan.items` (autoRules.ts). Off, a plan can
 *   still be approved, each item makes its own card, and that card says the rule would have let it through.
 * - A plan is good for 24 hours from your approval (7 days at most), ends with its task, and pauses when a new message
 *   reaches the task: the premise of your approval may have changed, so you continue or cancel it.
 */

export const RULE = 'plan.items';
const MAX_ITEMS = 300;
const DEFAULT_HOURS = 24;
const MAX_HOURS = 168;
/** Text people read that a plan may carry: each is shown in full on the plan card. Never chat, mail or a pull request. */
const TEXT_KINDS = new Set(['jira.comment', 'confluence.comment']);

interface PlanRow { id: string; n: number; task: string; session: string | null; title: string; reason: string | null; state: PlanState; hours: number; created_at: string; decided_at: string | null; expires_at: string | null; paused: number; news: string | null; note: string | null }
interface ItemRow { plan: string; idx: number; key: string; tool: string; input: string; class: string; adapter: string | null; target: string | null; summary: string; payload: string; command: string | null; kind: string; tier: 'T1' | 'T2' | 'T3'; extra: string | null; after: string | null; state: 'listed' | 'removed' | 'used' | 'carded'; action: string | null; used_at: string | null }

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const stable = (o: unknown): string => JSON.stringify(o, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : v));
/** What makes two calls the same call: a shell command word for word, or a connector tool with every field of its input. */
export const keyOf = (tool: string, input: Record<string, unknown>) => (tool === 'Bash' ? `sh:${norm(String(input.command ?? ''))}` : `mcp:${tool}:${stable(input)}`);
const isPush = (cls: string) => cls === 'code.push' || cls === 'code.push.force';

const plan = (id: string) => db.prepare('SELECT * FROM plans WHERE id = ?').get(id) as PlanRow | undefined;
const itemsOf = (id: string) => db.prepare('SELECT * FROM plan_items WHERE plan = ? ORDER BY idx').all(id) as ItemRow[];
const event = (task: string, title: string, text: string | null = null) => void import('./tasks.ts').then((t) => t.taskEvent(task, 'action', title, text));
const touch = () => { changed('queue'); changed('actions'); };
async function tell(p: PlanRow, text: string, reopen = true) {
  if (reopen) (await import('./tasks.ts')).reopen(p.task, 'lazywhale');
  if (!p.session) return;
  const { sendOrQueue } = await import('./sessions.ts');
  await sendOrQueue(p.session, text, { notify: false }).catch(() => undefined);
}

// ---------- handing one in ----------

export interface PlanInput { title: string; reason?: string; hours?: number; items: { command?: string; tool?: string; input?: Record<string, unknown>; after?: number[] }[] }

/**
 * A session hands in a plan. Every item is read the way the hook would read the call; one that could not be in a plan
 * fails the whole plan, with the reason per item, so the session can take those out and make them as calls of their own.
 */
export async function propose(task: string | null, session: string | null, cwd: string | undefined, p: PlanInput): Promise<{ ok: true; id: string; items: number; text: string } | { ok: false; error: string }> {
  if (!config.gate.plans) return { ok: false, error: 'Plans are switched off on this LazyWhale (gate.plans). Make each call as usual: each is held as its own card.' };
  if (!task) return { ok: false, error: 'no task for this session' };
  const title = norm(p.title ?? '');
  if (!title) return { ok: false, error: 'a plan needs a title: one line that says what the whole set does' };
  if (!Array.isArray(p.items) || p.items.length < 2) return { ok: false, error: 'a plan has at least two items; one write is made as its own call' };
  if (p.items.length > MAX_ITEMS) return { ok: false, error: `a plan has at most ${MAX_ITEMS} items; split it by kind` };
  const cat = current();
  if (!cat.commit) return { ok: false, error: `the action catalog could not be read (${cat.problem ?? 'unknown'}), so nothing can be in a plan now. Make each call as usual.` };
  const { inspectCall } = await import('./gate.ts');
  const bad: string[] = [];
  const rows: Omit<ItemRow, 'plan' | 'state' | 'action' | 'used_at'>[] = [];
  const seen = new Map<string, number>();
  for (const [i, it] of p.items.entries()) {
    const n = i + 1;
    const tool = it.command ? 'Bash' : String(it.tool ?? '');
    const input = it.command ? { command: it.command } : (it.input ?? {});
    if (tool !== 'Bash' && !tool.startsWith('mcp__')) { bad.push(`item ${n}: give either command (a shell command) or tool (an mcp__… tool name) with input`); continue; }
    const got = await inspectCall(session, task, tool, input, cwd).catch((e) => ({ ok: false as const, why: `could not be read (${(e as Error).message})` }));
    if (!got.ok) { bad.push(`item ${n}: ${got.why}`); continue; }
    const c = got.c;
    const cls = classOf(c.actionClass);
    const res = resolve(cat, { tool, cls: c.actionClass, target: c.target, payload: c.payload, command: c.command ?? null });
    const def = res && res.kind !== CUSTOM ? cat.actions.find((a) => a.id === res.kind) : undefined;
    if (REVIEW_CLASSES.includes(cls) || ceilingOf(cls) === 'L0') { bad.push(`item ${n} (${c.summary}): a review or approval of a pull request is never in a plan`); continue; }
    if (!res || !def || def.cls !== c.actionClass) { bad.push(`item ${n} (${c.summary}): it is not an action of the catalog, so it cannot be in a plan`); continue; }
    if (isUnseen(cls)) { bad.push(`item ${n} (${c.summary}): the gate cannot see this step as a call, so it cannot be in a plan (propose_action as before)`); continue; }
    if (cls === 'code.push.force') { bad.push(`item ${n} (${c.summary}): a force push is never in a plan`); continue; }
    if (def.effects.text && !TEXT_KINDS.has(def.id)) { bad.push(`item ${n} (${c.summary}): text people read can be in a plan only as a Jira or Confluence comment`); continue; }
    const key = keyOf(tool, input);
    if (seen.has(key)) { bad.push(`item ${n}: the same call as item ${seen.get(key)}`); continue; }
    seen.set(key, n);
    const after = [...new Set((it.after ?? []).map(Number))];
    if (after.some((a) => !Number.isInteger(a) || a < 1 || a > p.items.length || a === n)) { bad.push(`item ${n}: after names items of this plan by their number (1 to ${p.items.length}), never itself`); continue; }
    rows.push({ idx: n, key, tool, input: JSON.stringify(input), class: c.actionClass, adapter: c.adapter, target: c.target, summary: c.summary, payload: c.payload.slice(0, 20000), command: c.command ?? (tool === 'Bash' ? String(input.command) : null), kind: def.id, tier: def.effects.attests ? 'T3' : def.effects.text ? 'T2' : 'T1', extra: res.kind === 'jira.transition' ? JSON.stringify({ ticket: String(res.params.ticket ?? ''), transition: String(res.params.transition ?? '') }) : null, after: after.length ? JSON.stringify(after) : null });
  }
  if (bad.length) return { ok: false, error: `The plan was not taken. ${bad.join('; ')}. Take those out and hand the plan in again; make each of them as its own call, which is held as its own card.` };
  // A ticket's move: the status it leads to, read from Jira, is what the plan card shows; a status that speaks for
  // you (or one that could not be read) is listed among what speaks for you.
  await pooled(rows.filter((r) => r.kind === 'jira.transition'), 6, async (r) => {
    const x = JSON.parse(r.extra!) as { ticket: string; transition: string };
    const to = (await outside.transitions(x.ticket).catch(() => null))?.find((t) => t.id === x.transition)?.to ?? null;
    r.extra = JSON.stringify({ ...x, to });
    if (!to || ATTESTS.test(to)) r.tier = 'T3';
  });
  const n = ((db.prepare('SELECT MAX(n) AS n FROM plans').get() as { n: number | null }).n ?? 0) + 1;
  const id = `P-${n}`;
  const hours = Math.min(MAX_HOURS, Math.max(1, Math.round(Number(p.hours) || DEFAULT_HOURS)));
  db.transaction(() => {
    // The same plan handed in again (after taking items out, or with changed text) replaces the one that still waits.
    for (const old of db.prepare("SELECT id FROM plans WHERE task = ? AND state = 'pending' AND title = ?").all(task, title) as { id: string }[]) db.prepare("UPDATE plans SET state = 'superseded', decided_at = ?, note = ? WHERE id = ?").run(now(), `replaced by ${id}`, old.id);
    db.prepare("INSERT INTO plans (id, n, task, session, title, reason, state, hours, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)").run(id, n, task, session, title.slice(0, 200), p.reason?.trim().slice(0, 2000) || null, hours, now());
    const ins = db.prepare("INSERT INTO plan_items (plan, idx, key, tool, input, class, adapter, target, summary, payload, command, kind, tier, extra, after, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'listed')");
    for (const r of rows) ins.run(id, r.idx, r.key, r.tool, r.input, r.class, r.adapter, r.target, r.summary, r.payload, r.command, r.kind, r.tier, r.extra, r.after);
  })();
  event(task, L(`${id} 计划等你批准：${title}（${rows.length} 项）`, `${id} plan waiting for your approval: ${title} (${rows.length} items)`), p.reason ?? null);
  touch();
  return { ok: true, id, items: rows.length, text: `Plan ${id} (${rows.length} items) waits for ${ME} on their page. Do not make any of its calls yet: LazyWhale messages you when it is approved or rejected, and says which items were taken out. Do not put the same writes up one by one meanwhile. If the plan changes, hand it in again with the same title (it replaces this one); if it is no longer wanted, call withdraw_plan.` };
}

async function pooled<T>(list: T[], size: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => { while (i < list.length) await fn(list[i++]!); }));
}

// ---------- your decision ----------

const takenOut = (ids: number[]) => (ids.length ? ` Taken out by ${ME} (do not make these calls, neither now nor as calls of their own, unless ${ME} says so): item${ids.length === 1 ? '' : 's'} ${ids.join(', ')}.` : '');
const howToRun = () => (ruleOn(RULE)
  ? 'Each call that equals its item goes through once, with no card of its own.'
  : `Each call is still held as its own card (the auto rule "${ruleTitle(RULE)}" is off on this LazyWhale), so make them all now and ${ME} decides them in one visit.`);

/** You approve a plan, with or without some of its items. */
export function approve(id: string, remove: number[] = []): { ok: boolean; error?: string } {
  const p = plan(id);
  if (!p) return { ok: false, error: L('没有找到这个计划', 'No such plan') };
  if (p.state !== 'pending') return { ok: false, error: L(`${id} 已经是 ${p.state}`, `${id} is already ${p.state}`) };
  const items = itemsOf(id);
  const out = [...new Set(remove.map(Number))].filter((n) => items.some((i) => i.idx === n));
  // An item that was to go out after one you took out has lost what it rested on: it goes with it.
  for (let grew = true; grew;) {
    grew = false;
    for (const i of items) if (!out.includes(i.idx) && (JSON.parse(i.after ?? '[]') as number[]).some((a) => out.includes(a))) { out.push(i.idx); grew = true; }
  }
  if (out.length >= items.length) return { ok: false, error: L('一项都不保留等于拒绝，请点「拒绝」', 'With no item left this is a rejection: reject the plan instead') };
  const at = now();
  db.transaction(() => {
    for (const n of out) db.prepare("UPDATE plan_items SET state = 'removed' WHERE plan = ? AND idx = ?").run(id, n);
    db.prepare("UPDATE plans SET state = 'approved', decided_at = ?, expires_at = ?, paused = 0, news = NULL WHERE id = ?").run(at, new Date(Date.now() + p.hours * 3600_000).toISOString(), id);
  })();
  out.sort((a, b) => a - b);
  event(p.task, L(`${id} 你已批准计划：${p.title}${out.length ? `（移除第 ${out.join('、')} 项）` : ''}`, `${id} you approved the plan: ${p.title}${out.length ? ` (without item${out.length === 1 ? '' : 's'} ${out.join(', ')})` : ''}`));
  touch();
  void tell(p, `LazyWhale: plan ${id} (${p.title}) is approved by ${ME}.${takenOut(out)} Make its ${items.length - out.length} call${items.length - out.length === 1 ? '' : 's'} now, one call at a time, each exactly as you listed it (the same command, or the same tool with the same input, character for character), keeping the order you gave with after. ${howToRun()} A call that differs from its item in anything is held as a card of its own. The plan is good for ${p.hours} hours, each item once, and it pauses when a new message reaches this task.`);
  return { ok: true };
}

export function reject(id: string, reason?: string): { ok: boolean; error?: string } {
  const p = plan(id);
  if (!p) return { ok: false, error: L('没有找到这个计划', 'No such plan') };
  if (p.state !== 'pending') return { ok: false, error: L(`${id} 已经是 ${p.state}`, `${id} is already ${p.state}`) };
  db.prepare("UPDATE plans SET state = 'rejected', decided_at = ?, note = ? WHERE id = ?").run(now(), reason?.trim() || null, id);
  event(p.task, L(`${id} 你已拒绝计划：${p.title}`, `${id} you rejected the plan: ${p.title}`), reason ?? null);
  touch();
  void tell(p, `LazyWhale: plan ${id} (${p.title}) was rejected by ${ME}.${reason?.trim() ? ` Their reason: ${reason.trim()}` : ''} Do not make any of its calls, neither as a plan nor one by one. Adjust (and hand in a new plan if it still makes sense) or report back and stop.`);
  return { ok: true };
}

/** A paused plan goes on: the message that paused it changed nothing for you. */
export function resume(id: string): { ok: boolean; error?: string } {
  const p = plan(id);
  if (!p || p.state !== 'approved' || !p.paused) return { ok: false, error: L(`${id} 没有处于暂停状态`, `${id} is not paused`) };
  db.prepare('UPDATE plans SET paused = 0, news = NULL WHERE id = ?').run(id);
  event(p.task, L(`${id} 你让计划继续执行`, `${id} you let the plan go on`));
  touch();
  const left = itemsOf(id).filter((i) => i.state === 'listed').map((i) => i.idx);
  void tell(p, `LazyWhale: ${ME} looked at the new message and plan ${id} (${p.title}) goes on. Make the calls of the items that are left (${left.join(', ')}) now, each exactly as listed. ${howToRun()}`);
  return { ok: true };
}

/** An approved plan is stopped: what is left of it is no longer approved. */
export function cancel(id: string, reason?: string): { ok: boolean; error?: string } {
  const p = plan(id);
  if (!p || p.state !== 'approved') return { ok: false, error: L(`${id} 不是已批准的计划`, `${id} is not an approved plan`) };
  db.prepare("UPDATE plans SET state = 'cancelled', paused = 0, note = ? WHERE id = ?").run(reason?.trim() || null, id);
  event(p.task, L(`${id} 你取消了计划的剩余部分`, `${id} you cancelled what was left of the plan`), reason ?? null);
  touch();
  const left = itemsOf(id).filter((i) => i.state === 'listed').map((i) => i.idx);
  void tell(p, `LazyWhale: ${ME} cancelled what is left of plan ${id} (${p.title}): item${left.length === 1 ? '' : 's'} ${left.join(', ')} ${left.length === 1 ? 'is' : 'are'} no longer approved.${reason?.trim() ? ` Their reason: ${reason.trim()}` : ''} Do not make those calls. Read the new message of this task, then adjust or report back.`);
  return { ok: true };
}

/** The session takes its plan back. */
export function withdraw(id: string, task: string | null, reason: string): { ok: boolean; error?: string } {
  const p = plan(id);
  if (!p) return { ok: false, error: `no plan ${id}` };
  if (!task || p.task !== task) return { ok: false, error: `${id} belongs to ${p.task}, not ${task ?? 'a session with no task'}` };
  if (p.state !== 'pending' && p.state !== 'approved') return { ok: false, error: `${id} is already ${p.state}` };
  db.prepare("UPDATE plans SET state = 'withdrawn', decided_at = COALESCE(decided_at, ?), paused = 0, note = ? WHERE id = ?").run(now(), reason.slice(0, 500), id);
  event(p.task, L(`${id} Agent 撤回了计划`, `${id} the session withdrew the plan`), reason);
  touch();
  return { ok: true };
}

// ---------- time, the task's end, a new message ----------

function expire() {
  const late = db.prepare("SELECT id, task, title FROM plans WHERE state = 'approved' AND expires_at < ?").all(now()) as { id: string; task: string; title: string }[];
  for (const p of late) {
    db.prepare("UPDATE plans SET state = 'expired', paused = 0 WHERE id = ?").run(p.id);
    event(p.task, L(`${p.id} 计划已到期，剩余部分不再有效：${p.title}`, `${p.id} the plan ran out; what was left of it is no longer approved: ${p.title}`));
  }
  if (late.length) touch();
}

/** A task is torn down: its plans end with it. */
export function endFor(task: string) {
  const r = db.prepare("UPDATE plans SET state = 'expired', paused = 0 WHERE task = ? AND state IN ('pending', 'approved')").run(task);
  if (r.changes) touch();
}

/**
 * A message arrived for this task. A plan that still waits shows it; an approved plan with items left pauses until you
 * say it goes on, because what you approved rested on what was known then.
 */
export function onMessage(task: string, s: Signal) {
  const open = db.prepare("SELECT * FROM plans WHERE task = ? AND state IN ('pending', 'approved')").all(task) as PlanRow[];
  for (const p of open) {
    if (p.state === 'approved' && !itemsOf(p.id).some((i) => i.state === 'listed')) continue;
    const news: PlanNews = { title: s.title, text: s.text.slice(0, 1500), author: s.author ?? null, url: s.url ?? null, at: s.at };
    db.prepare('UPDATE plans SET news = ?, paused = ? WHERE id = ?').run(JSON.stringify(news), p.state === 'approved' ? 1 : 0, p.id);
    if (p.state === 'approved' && !p.paused) event(task, L(`${p.id} 计划已暂停：任务收到了新消息`, `${p.id} the plan is paused: a new message reached the task`), s.title);
  }
  if (open.length) touch();
}

// ---------- the hook: is this call an item of an approved plan ----------

export interface PlanMatch {
  plan: string; idx: number;
  /** It is an item, and it must not go out now: said to the session, no card is made. */
  wait?: string;
  /** Not an item, and close to one: what the card says. */
  near?: string;
}

/** What the approved plans of a task say about one call. Null: no plan is about it. */
export function match(task: string | null, tool: string, input: Record<string, unknown>, c: Classified): PlanMatch | null {
  if (!task || !config.gate.plans) return null;
  expire();
  const plans = db.prepare("SELECT * FROM plans WHERE task = ? AND state = 'approved' ORDER BY n DESC").all(task) as PlanRow[];
  if (!plans.length) return null;
  const key = keyOf(tool, input);
  let near: PlanMatch | null = null;
  for (const p of plans) {
    const items = itemsOf(p.id);
    const it = items.find((i) => i.key === key && i.state === 'listed');
    if (it) {
      const what = it.class !== c.actionClass || (it.target ?? '') !== (c.target ?? '') ? L('实际的发送目标与计划中的不一致', 'where it goes now is not where the plan says')
        : !isPush(it.class) && norm(it.payload) !== norm(c.payload) ? L('实际要发送的文字与计划中的不一致', 'the text it sends now is not the text in the plan') : null;
      if (what) { near ??= { plan: p.id, idx: it.idx, near: L(`不在计划 ${p.id} 中：与第 ${it.idx} 项是同一条命令，但${what}`, `Not in plan ${p.id}: the same command as item ${it.idx}, but ${what}`) }; continue; }
      if (p.paused) return { plan: p.id, idx: it.idx, wait: `LazyWhale: plan ${p.id} (${p.title}) is paused: a new message reached this task after ${ME} approved it, and they have not yet said whether the plan goes on. Do not make its calls and do not put them up one by one. Read the new message and work on what it changes; LazyWhale messages you when ${ME} continues or cancels the plan.` };
      const first = (JSON.parse(it.after ?? '[]') as number[]).filter((a) => { const b = items.find((x) => x.idx === a); return b && b.state === 'listed'; });
      if (first.length) return { plan: p.id, idx: it.idx, wait: `LazyWhale: item ${it.idx} of plan ${p.id} goes out after item${first.length === 1 ? '' : 's'} ${first.join(', ')}, which ${first.length === 1 ? 'has' : 'have'} not gone out yet. Make ${first.length === 1 ? 'that call' : 'those calls'} first, then this one again, unchanged.` };
      return { plan: p.id, idx: it.idx };
    }
    const used = items.find((i) => i.key === key && i.state !== 'listed');
    if (used) { near ??= { plan: p.id, idx: used.idx, near: used.state === 'removed' ? L(`你批准计划 ${p.id} 时移除了这一项（第 ${used.idx} 项）`, `You took this item (${used.idx}) out when you approved plan ${p.id}`) : L(`计划 ${p.id} 的第 ${used.idx} 项已经使用过${used.action ? `（${used.action}）` : ''}`, `Item ${used.idx} of plan ${p.id} was used once already${used.action ? ` (${used.action})` : ''}`) }; continue; }
    const close = items.find((i) => i.state === 'listed' && i.class === c.actionClass && (i.target ?? '') === (c.target ?? ''));
    if (close) near ??= { plan: p.id, idx: close.idx, near: L(`不在计划 ${p.id} 中：目标与第 ${close.idx} 项相同，但调用内容不一致`, `Not in plan ${p.id}: it goes where item ${close.idx} goes, but the call itself differs`) };
  }
  return near;
}

/** An item's call was let through (`ran`) or became a card of its own: either way the item is used up. */
export function used(m: PlanMatch, action: string, ran: boolean) {
  db.prepare("UPDATE plan_items SET state = ?, action = ?, used_at = ? WHERE plan = ? AND idx = ? AND state = 'listed'").run(ran ? 'used' : 'carded', action, now(), m.plan, m.idx);
  const p = plan(m.plan);
  if (p && p.state === 'approved' && !itemsOf(m.plan).some((i) => i.state === 'listed')) {
    db.prepare("UPDATE plans SET state = 'done', paused = 0 WHERE id = ?").run(m.plan);
    event(p.task, L(`${m.plan} 计划的各项都已发送：${p.title}`, `${m.plan} every item of the plan has gone out: ${p.title}`));
  }
  touch();
}

// ---------- the page ----------

const titleOf = (kind: string) => kindOf(kind)?.title ?? kind;

function toView(p: PlanRow): PlanView {
  const rows = itemsOf(p.id);
  const items: PlanItemView[] = rows.map((r) => {
    const x = r.extra ? JSON.parse(r.extra) as { to?: string | null } : null;
    return {
      idx: r.idx, kind: r.kind, kindTitle: titleOf(r.kind), tier: r.tier, target: names(r.target), summary: names(r.summary),
      // A text item shows what goes out; a mechanical one its command.
      text: r.tier !== 'T1' && r.kind !== 'jira.transition' ? names(r.payload) : null, command: r.command, to: x?.to ?? null,
      after: JSON.parse(r.after ?? '[]') as number[], state: r.state, action: r.action,
    };
  });
  const counts = [...new Map(items.filter((i) => i.state !== 'removed').map((i) => [i.kind, i.kindTitle])).entries()].map(([kind, title]) => ({ kind, title, n: items.filter((i) => i.kind === kind && i.state !== 'removed').length }));
  return {
    id: p.id, task: p.task, title: names(p.title), reason: p.reason ? names(p.reason) : null, state: p.state, hours: p.hours, createdAt: p.created_at, decidedAt: p.decided_at, expiresAt: p.expires_at,
    paused: !!p.paused, news: p.news ? JSON.parse(p.news) as PlanNews : null, note: p.note, items, counts,
    left: items.filter((i) => i.state === 'listed').length, runs: ruleOn(RULE), rule: ruleTitle(RULE),
  };
}

export const getPlan = (id: string): PlanView | null => { const p = plan(id); return p ? toView(p) : null; };
export const plansFor = (task: string): PlanView[] => (db.prepare('SELECT * FROM plans WHERE task = ? ORDER BY n DESC LIMIT 20').all(task) as PlanRow[]).map(toView);

/** The plans that wait for you: one not decided yet, and an approved one a new message paused. */
export function planQueue(): QueueItem[] {
  if (!config.gate.plans) return [];
  expire();
  return (db.prepare("SELECT * FROM plans WHERE state = 'pending' OR (state = 'approved' AND paused = 1) ORDER BY n").all() as PlanRow[]).map((p) => {
    const v = toView(p);
    return { id: `plan:${p.id}`, kind: 'plan', urgency: 2, task: p.task, title: v.title, body: v.reason ?? undefined, source: p.id, createdAt: p.created_at, meta: { plan: v } } satisfies QueueItem;
  });
}
