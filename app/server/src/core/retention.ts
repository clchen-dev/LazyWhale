import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pruneHomes } from './executors.ts';
import { config } from '../config.ts';
import { db } from '../db.ts';
import { logger } from './log.ts';

const log = logger('retention');

/*
 * What LazyWhale keeps, and for how long. Once a night, rows older than their limit in
 * config.limits.retention go, so the database stops growing with time:
 *
 * - a closed task's timeline events (the task row itself, its summary and its cards stay);
 * - messages from the watchers, and conversations with nothing new since;
 * - the text of a decided action (payload, brief, claims): its one-line summary, class, target and decision stay, so
 *   the action levels and the history still work. An action you edited keeps everything: it is a correction that
 *   memory learns from;
 * - harness runs, used proposals and old dedup keys.
 *
 * What was said is never deleted: the main conversation's lines stay (unless limits.retention.chatDays sets a limit), and
 * so does every task's conversation (core/conversations.ts).
 *
 * Files: a session's launch files (dataDir/sessions/<id>.*) go when its task has closed or the session is gone; the
 * kickoff prompt file goes a day after the start. A resident task's transcript past its limit gets a fresh session
 * (tasks.renewResidentSession).
 */

const DAY = 86400_000;
const CLOSED = "('archived','dropped','done')";

export interface RetentionResult { events: number; signals: number; conversations: number; actions: number; chat: number; harness: number; proposals: number; resolved: number; files: number; renewed: string[] }

export function pruneRows(at = Date.now(), r = config.limits.retention): Omit<RetentionResult, 'files' | 'renewed'> {
  const before = (days: number) => new Date(at - days * DAY).toISOString();
  return db.transaction(() => ({
    events: db.prepare(`DELETE FROM events WHERE at < ? AND task IN (SELECT id FROM tasks WHERE state IN ${CLOSED})`).run(before(r.eventsDays)).changes,
    // A message tied to a task still going stays with it.
    signals: db.prepare(`DELETE FROM signals WHERE created_at < ? AND (task IS NULL OR task IN (SELECT id FROM tasks WHERE state IN ${CLOSED}))`).run(before(r.signalsDays)).changes,
    conversations: db.prepare('DELETE FROM conversations WHERE last_at < ?').run(before(r.signalsDays)).changes,
    actions: db.prepare(`UPDATE actions SET payload = '', brief = NULL, call_payload = NULL, claims = NULL, news = NULL, prior = NULL, patch = NULL
      WHERE state != 'pending' AND edited_payload IS NULL AND created_at < ? AND (payload != '' OR brief IS NOT NULL OR call_payload IS NOT NULL OR claims IS NOT NULL)`).run(before(r.actionPayloadDays)).changes,
    chat: r.chatDays > 0 ? db.prepare('DELETE FROM dispatch WHERE at < ? AND pending = 0').run(before(r.chatDays)).changes : 0,
    harness: db.prepare('DELETE FROM harness_runs WHERE at < ?').run(before(r.harnessDays)).changes,
    proposals: db.prepare('DELETE FROM proposals WHERE created_at < ?').run(before(30)).changes,
    resolved: db.prepare('DELETE FROM resolved WHERE at < ?').run(before(180)).changes,
  }))();
}

/**
 * Launch files of sessions that are gone or whose task was cleaned up (archived); kickoff prompts a day after the start.
 * A done or dropped task can still be put back to work, and its session resumes with these files (its role prompt and
 * agent), so they stay until the task is archived.
 */
export function pruneSessionFiles(at = Date.now(), dir = join(config.dataDir, 'sessions')): number {
  if (!existsSync(dir)) return 0;
  const rows = db.prepare(`SELECT s.id, t.state FROM sessions s LEFT JOIN tasks t ON t.id = s.task`).all() as { id: string; state: string | null }[];
  const state = new Map(rows.map((x) => [x.id, x.state]));
  let n = 0;
  for (const f of readdirSync(dir)) {
    const m = /^([0-9a-f-]{36})\.(zsh|run\.zsh|inner\.sh|box\.sb|agent\.sb|err|state|role|agent|prompt)$/.exec(f);
    if (!m) continue;
    const file = join(dir, f);
    const known = state.has(m[1]!);
    const closed = known && state.get(m[1]!) === 'archived';
    let old = false;
    try { old = at - statSync(file).mtimeMs > DAY; } catch { continue; }
    if (((!known || closed) && old) || (m[2] === 'prompt' && old)) { rmSync(file, { force: true }); n++; }
  }
  return n;
}

/** The whole nightly pass; the resident check is async (it may start a session). */
export async function runRetention(at = Date.now()): Promise<RetentionResult> {
  const rows = pruneRows(at);
  const files = pruneSessionFiles(at) + pruneHomes(at);
  const renewed: string[] = [];
  const { renewResidentSession } = await import('../tasks.ts');
  for (const t of db.prepare(`SELECT id FROM tasks WHERE resident = 1 AND state NOT IN ${CLOSED}`).all() as { id: string }[]) {
    try { if (await renewResidentSession(t.id, config.limits.retention.residentTranscriptMb)) renewed.push(t.id); } catch (e) { log.warn(`renewing ${t.id}'s session failed:`, e); }
  }
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.pragma('optimize');
  return { ...rows, files, renewed };
}

/**
 * Whether retention is due: it has not run since the last 03:00 on this Mac's clock. So it runs at the first tick after
 * 03:00 each night, and once at start (any hour) when a night was missed; after that it is back at night.
 */
export function retentionDue(lastAt: string | null | undefined, now = new Date()): boolean {
  if (!lastAt) return true;
  const night = new Date(now);
  night.setHours(3, 0, 0, 0);
  if (now < night) night.setDate(night.getDate() - 1);
  return Date.parse(lastAt) < night.getTime();
}
