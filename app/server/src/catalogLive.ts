import type { CatalogView } from '@ws/shared';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CatalogShape } from '@ws/shared';
import { changed } from './bus.ts';
import { shapeOf } from './catalogShapes.ts';
import { CUSTOM, commitAt, readCatalog, resolve, type Catalog } from './catalog.ts';
import { config } from './config.ts';
import { db, kv } from './db.ts';
import { tr, lang } from './i18n.ts';
import { logger } from './core/log.ts';

const log = logger('catalogLive');

/*
 * The catalog in use (catalog.ts), and the label it puts on each action: `kind` (a catalog id, or "custom") and
 * `params`, with the catalog commit they were read under. Labelling changes nothing about what is held or approved.
 *
 * The catalog is read again when its ref moves (looked at once a minute at most). When it does, the actions of the
 * last 90 days are labelled again, so the numbers on the page are always those of the catalog in use.
 */

const CHECK_MS = 60_000;
const RELABEL_DAYS = 90;
let cat: Catalog | null = null;
let checkedAt = 0;

const ref = () => config.gate.catalogRef || config.workspace.base;

/** The catalog in use; an empty one (with `problem`) when the switch is off or it cannot be read. */
export function current(force = false): Catalog {
  if (config.gate.catalog === 'off') return (cat = { commit: null, ref: ref(), actions: [], flows: [], fields: {}, rejected: [], problem: 'gate.catalog is off' });
  if (cat && !force && Date.now() - checkedAt < CHECK_MS) return cat;
  checkedAt = Date.now();
  // The ref did not move: what was read still holds (one cheap git call a minute).
  if (cat?.commit && !force && commitAt(config.workspace.repo, ref()) === cat.commit) return cat;
  const next = readCatalog(config.workspace.repo, ref());
  const moved = !cat || cat.commit !== next.commit;
  cat = next;
  if (moved && next.commit) setImmediate(() => { try { relabel(); } catch (e) { log.warn('catalog relabel failed:', e); } });
  return cat;
}

interface Row { id: string; tool: string; class: string; target: string | null; payload: string | null; command: string | null; call_payload: string | null; state?: string }

/** The parameters as kept on the row: a long text (a message, a comment body) is the action's payload already, so only its length stays here. */
const short = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'string' && v.length > 200 ? { chars: v.length } : v]));

function labelRow(c: Catalog, r: Row): boolean {
  // What the call sends, not a text you edited on the card.
  // A call a rule refused never ran and never waited: it is no write to label (its row keeps the reason).
  const got = r.state === 'refused' ? null : resolve(c, { tool: r.tool, cls: r.class, target: r.target, payload: r.call_payload ?? r.payload, command: r.command });
  db.prepare('UPDATE actions SET kind = ?, params = ?, catalog = ? WHERE id = ?').run(got?.kind ?? null, got && got.kind !== CUSTOM ? JSON.stringify(short(got.params)) : null, c.commit, r.id);
  return !!got;
}

/** Labels one action that was just recorded. */
export function label(id: string): void {
  const c = current();
  if (!c.commit) return;
  const r = db.prepare('SELECT id, tool, class, target, payload, command, call_payload, state FROM actions WHERE id = ?').get(id) as Row | undefined;
  if (r) labelRow(c, r);
}

/** Labels again every recent action that was labelled under another catalog commit (or never). */
export function relabel(): number {
  const c = current();
  if (!c.commit) return 0;
  const since = new Date(Date.now() - RELABEL_DAYS * 864e5).toISOString();
  const rows = db.prepare('SELECT id, tool, class, target, payload, command, call_payload, state FROM actions WHERE created_at > ? AND (catalog IS NULL OR catalog != ?)').all(since, c.commit) as Row[];
  db.transaction(() => { for (const r of rows) labelRow(c, r); })();
  if (rows.length) changed('actions');
  return rows.length;
}

/** The catalog action of an action row, for its card: its title in the page's language. */
export function kindOf(kind: string | null): { id: string; title: string; custom: boolean } | null {
  if (!kind) return null;
  if (kind === CUSTOM) return { id: CUSTOM, title: tr('catalogLive.notInTheCatalog'), custom: true };
  const a = current().actions.find((x) => x.id === kind);
  return a ? { id: a.id, title: (lang() === 'zh' && a.titleZh) || a.title, custom: false } : { id: kind, title: kind, custom: false };
}

/** What the Machine page shows: the catalog in use and, for the last 30 days, how many actions each entry took. */
export function catalogView(): CatalogView {
  const c = current();
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const rows = db.prepare("SELECT kind, COUNT(*) AS n, SUM(state = 'rejected') AS rejected FROM actions WHERE created_at > ? AND kind IS NOT NULL AND state != 'refused' GROUP BY kind").all(since) as { kind: string; n: number; rejected: number }[];
  const n = new Map(rows.map((r) => [r.kind, r]));
  const writes = rows.reduce((s, r) => s + r.n, 0);
  const custom = n.get(CUSTOM)?.n ?? 0;
  return {
    mode: config.gate.catalog, ref: c.ref, commit: c.commit, problem: c.problem, rejected: c.rejected,
    actions: c.actions.map((a) => ({ id: a.id, title: (lang() === 'zh' && a.titleZh) || a.title, cls: a.cls, grant: a.grant, effects: a.effects, file: a.file, n: n.get(a.id)?.n ?? 0, rejected: n.get(a.id)?.rejected ?? 0 })),
    flows: c.flows.map((f) => ({ id: f.id, title: (lang() === 'zh' && f.titleZh) || f.title, main: f.main, steps: f.steps.map((s) => s.action) })),
    writes, custom,
  };
}

// ---------- step 2: the writes outside the catalog, by shape ----------

const IGNORED = 'catalog.shapes.ignored';
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** The key a draft task of a shape is filed under, so one shape has one open draft. */
export const draftKey = (key: string) => `catalog-shape:${createHash('sha1').update(key).digest('hex').slice(0, 12)}`;

interface ShapeRow extends Row { task: string | null; state: string; created_at: string }

/** The custom writes of the last 30 days grouped by shape; candidates first, then by how often they still occur. */
export function shapes(): CatalogShape[] {
  const c = current();
  if (!c.commit) return [];
  const since = new Date(Date.now() - 30 * 864e5).toISOString(), week = new Date(Date.now() - 7 * 864e5).toISOString();
  const rows = db.prepare("SELECT id, task, tool, class, target, payload, command, call_payload, state, created_at FROM actions WHERE created_at > ? AND kind = ? AND state != 'refused' ORDER BY created_at DESC").all(since, CUSTOM) as ShapeRow[];
  const ignored = new Set(kv.get<string[]>(IGNORED) ?? []);
  const by = new Map<string, CatalogShape>();
  for (const r of rows) {
    const s = shapeOf(c, { tool: r.tool, cls: r.class, target: r.target, payload: r.call_payload ?? r.payload, command: r.command });
    let g = by.get(s.key);
    if (!g) by.set(s.key, g = { key: s.key, why: s.why, text: s.text, would: s.would, n: 0, n7: 0, executed: 0, last: r.created_at, examples: [], ignored: ignored.has(s.key), draftTask: null });
    g.n++;
    if (r.created_at > week) g.n7++;
    if (r.state === 'executed') g.executed++;
    // Three examples, the newest first; one line each (a body or a message is the card's content, not the shape's).
    if (g.examples.length < 3) g.examples.push({ id: r.id, task: r.task, at: r.created_at, state: r.state, line: clip((r.command?.trim() || (r.tool === 'Bash' ? r.payload ?? '' : `${r.tool.replace(/^mcp__.+?__/, '')} → ${r.target ?? ''}`)).replace(/\s*\n\s*/g, ' ⏎ '), 400) });
  }
  const open = db.prepare("SELECT id, source_key FROM tasks WHERE source_key LIKE 'catalog-shape:%' AND state NOT IN ('archived','dropped','done')").all() as { id: string; source_key: string }[];
  for (const g of by.values()) g.draftTask = open.find((t) => t.source_key === draftKey(g.key))?.id ?? null;
  const rank = { unmatched: 0, wrapped: 1, no_write: 2 };
  return [...by.values()].sort((a, b) => Number(a.ignored) - Number(b.ignored) || rank[a.why] - rank[b.why] || b.n7 - a.n7 || b.n - a.n);
}

/** Marks a shape as not for the catalog (or takes the mark back). It keeps its card either way. */
export function ignoreShape(key: string, on: boolean): void {
  const cur = new Set(kv.get<string[]>(IGNORED) ?? []);
  if (on) cur.add(key); else cur.delete(key);
  kv.set(IGNORED, [...cur].slice(-500));
}

/**
 * The goal of the task that drafts a shape's catalog entry. The task's session edits `.claude/actions` in the
 * workspace repo and opens a pull request; that write waits for the user like any other, and the catalog changes
 * only when the user merges it. LazyWhale itself never edits the catalog.
 */
export function draftGoal(key: string): { title: string; goal: string; sourceKey: string } | null {
  const s = shapes().find((x) => x.key === key);
  if (!s || s.why !== 'unmatched') return null;
  // The recorded calls of this shape (20 at most), for the session's check of its edit.
  const c = current();
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const all = db.prepare("SELECT id, tool, class, target, payload, command, call_payload FROM actions WHERE created_at > ? AND kind = ? AND state != 'refused' ORDER BY created_at DESC").all(since, CUSTOM) as Row[];
  const mine = all.map((r) => ({ id: r.id, tool: r.tool, cls: r.class, target: r.target, payload: r.call_payload ?? r.payload, command: r.command })).filter((r) => shapeOf(c, r).key === key).slice(0, 20);
  const rowsFile = join(config.dataDir, 'catalog-shapes', `${draftKey(key).split(':')[1]}.json`);
  mkdirSync(dirname(rowsFile), { recursive: true });
  writeFileSync(rowsFile, JSON.stringify(mine, null, 1), { mode: 0o600 });
  const check = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'catalog-check');
  const goal = [
    `Add one kind of outward write to the action catalog of the workspace repo (.claude/actions/). Read .claude/actions/README.md first: it defines the format and the rules.`,
    ``,
    `The write, with its values taken out:`,
    `    ${s.text}`,
    `LazyWhale recorded it ${s.n} time(s) in the last 30 days (${s.n7} in the last 7; ${s.executed} of them ran), and no entry recognizes it. Examples as recorded:`,
    ...s.examples.map((e) => `    ${e.id} (${e.state}): ${clip(e.line, 300)}`),
    ``,
    `What to do:`,
    `1. Decide what it is: another form of an action that is already in the catalog (then add one recognize rule to that action), or a new action (then add an entry, in the file of its system).`,
    `2. For a new action set the four effects honestly. grant is "none" unless it writes no text, attests nothing, and is clearly a mechanical step; when unsure, "none".`,
    `3. Check your edit: run  ${check} .claude/actions --rows ${rowsFile}  from your task folder. It must report no rejected definition, and its last section must show the recorded calls under your action's id (one that stays "custom" is a form your rule does not cover: say which and why).`,
    `4. Open a pull request to the workspace repo with only that change. Do not merge it.`,
    `If it should not be in the catalog at all (it is not a real outward write, or it should never be done this way), change nothing and say why.`,
  ].join('\n');
  return { title: `Catalog entry: ${clip(s.text, 80)}`, goal, sourceKey: draftKey(key) };
}
