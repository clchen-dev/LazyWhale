import { chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { config } from '../config.ts';
import { db } from '../db.ts';
import { logger } from './log.ts';

const log = logger('conversations');

/*
 * Every conversation is kept on this Mac for good, also after its task ended and
 * was cleaned up, and after Claude Code deleted its own copy.
 *
 * - The record itself is files: <dataDir>/conversations/<number>/conversation.jsonl, as the agent wrote it, with what
 *   belongs to it (sub-agents, large tool results) beside it. A 60 MB conversation has no place in the database.
 * - The index is the table `kept_conversations`: the number (counts up, never used twice), the task, the title, what it
 *   was about, what came out, when, and where it is. about.json in each folder says the same, so the files can be read
 *   without the database.
 *
 * One conversation is one transcript: after a /clear the same session goes on in another file, which gets its own number.
 * Nothing here deletes. A transcript that became shorter or different is kept beside the earlier copy, not over it.
 */

const DIR = join(config.dataDir, 'conversations');
const MAIN = 'conversation.jsonl';

interface Row {
  n: number; source: string; session: string | null; task: string | null; agent: string; title: string; intro: string; summary: string;
  bytes: number; first_at: string; last_at: string;
}
export interface Whose { session?: string | null; task?: string | null; agent?: string; title?: string; at?: string }

const folder = (n: number) => join(DIR, String(n).padStart(6, '0'));
const rowOf = (source: string) => db.prepare('SELECT * FROM kept_conversations WHERE source = ?').get(source) as Row | undefined;
const own = (dir: string) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); };
const sideOf = (transcript: string) => transcript.replace(/\.jsonl$/, '');
const isFile = (p: string) => { try { return lstatSync(p).isFile(); } catch { return false; } };

/** Whether two files hold the same bytes just before `end`: the longer one is the shorter one with more written after it. */
function sameUpTo(a: string, b: string, end: number): boolean {
  const len = Math.min(end, 64 * 1024);
  const tail = (f: string) => { const fd = openSync(f, 'r'); try { const buf = Buffer.alloc(len); readSync(fd, buf, 0, len, end - len); return buf; } finally { closeSync(fd); } };
  return tail(a).equals(tail(b));
}

/** Copies one file when it changed. On the Mac's disk a copy shares its space with the original (a clone), so it is quick and small. */
function copyNew(src: string, dst: string): boolean {
  const s = statSync(src);
  if (existsSync(dst)) {
    const d = statSync(dst);
    if (d.size === s.size && Math.abs(d.mtimeMs - s.mtimeMs) < 1000) return false;
    // Only a record that grows is replaced by the longer one.
    if (dst.endsWith('.jsonl') && (s.size < d.size || !sameUpTo(src, dst, d.size))) {
      let i = 1;
      while (existsSync(dst.replace(/\.jsonl$/, `.${i}.jsonl`))) i++;
      renameSync(dst, dst.replace(/\.jsonl$/, `.${i}.jsonl`));
    }
  }
  const part = `${dst}.part`;
  rmSync(part, { force: true });
  copyFileSync(src, part, constants.COPYFILE_FICLONE);
  chmodSync(part, 0o600);
  utimesSync(part, s.atime, s.mtime);
  renameSync(part, dst);
  return true;
}

/** Everything under a folder, links left out. */
function copyTree(from: string, to: string): boolean {
  let any = false;
  own(to);
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) any = copyTree(join(from, e.name), join(to, e.name)) || any;
    else if (e.isFile()) any = copyNew(join(from, e.name), join(to, e.name)) || any;
  }
  return any;
}

/** The row of a conversation, made when it is new, with the task's title, goal and summary as they are now. */
function indexed(source: string, w: Whose, last: string): { row: Row; changed: boolean } {
  const t = w.task ? db.prepare('SELECT title, goal, summary FROM tasks WHERE id = ?').get(w.task) as { title: string; goal: string | null; summary: string | null } | undefined : undefined;
  const old = rowOf(source);
  const next = {
    source, session: w.session ?? old?.session ?? null, task: w.task ?? old?.task ?? null, agent: w.agent ?? old?.agent ?? 'claude',
    title: t?.title || old?.title || w.title || '', intro: t?.goal || old?.intro || '', summary: t?.summary || old?.summary || '', first_at: old?.first_at ?? w.at ?? last, last_at: last,
  };
  if (!old) db.prepare(`INSERT INTO kept_conversations (source, session, task, agent, title, intro, summary, first_at, last_at)
    VALUES (@source, @session, @task, @agent, @title, @intro, @summary, @first_at, @last_at)`).run(next);
  else if ((Object.keys(next) as (keyof typeof next)[]).some((k) => next[k] !== old[k])) db.prepare(`UPDATE kept_conversations SET session = @session, task = @task, agent = @agent, title = @title, intro = @intro,
    summary = @summary, first_at = @first_at, last_at = @last_at WHERE source = @source`).run(next);
  else return { row: old, changed: false };
  return { row: rowOf(source)!, changed: true };
}

function finish(row: Row, changed: boolean) {
  const dir = folder(row.n);
  const bytes = statSync(join(dir, MAIN)).size;
  if (!changed && bytes === row.bytes && existsSync(join(dir, 'about.json'))) return;
  db.prepare('UPDATE kept_conversations SET bytes = ? WHERE n = ?').run(bytes, row.n);
  const about = { number: row.n, task: row.task, title: row.title, about: row.intro, result: row.summary, agent: row.agent, startedAt: row.first_at, lastAt: row.last_at, source: row.source };
  writeFileSync(join(dir, 'about.json'), `${JSON.stringify(about, null, 2)}\n`, { mode: 0o600 });
}

/** Brings the kept copy of a transcript up to date. Its number, or null when there is nothing to keep yet. Throws when it could not be copied. */
export function keepTranscript(transcript: string, w: Whose = {}): number | null {
  if (!transcript.endsWith('.jsonl') || !isFile(transcript) || statSync(transcript).size === 0) return null;
  const { row, changed } = indexed(transcript, w, statSync(transcript).mtime.toISOString());
  const dir = folder(row.n);
  own(DIR); own(dir);
  let any = copyNew(transcript, join(dir, MAIN));
  const side = sideOf(transcript);
  try { if (lstatSync(side).isDirectory()) any = copyTree(side, join(dir, 'files')) || any; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  finish(row, changed || any);
  return row.n;
}

/** The conversation of an agent that is not Claude Code: its messages are rows here, written out as a file as well. */
function keepMessages(session: string, w: Whose): number | null {
  const source = `session:${session}`;
  const end = db.prepare('SELECT COUNT(*) AS n, MAX(at) AS at FROM session_messages WHERE session = ?').get(session) as { n: number; at: string | null };
  if (!end.n) return null;
  const before = rowOf(source);
  const { row, changed } = indexed(source, w, end.at!);
  const dir = folder(row.n), file = join(dir, MAIN);
  own(DIR); own(dir);
  if (!before || before.last_at !== end.at || !existsSync(file)) {
    const all = db.prepare('SELECT seq, role, text, at FROM session_messages WHERE session = ? ORDER BY seq').all(session);
    writeFileSync(`${file}.part`, all.map((m) => `${JSON.stringify(m)}\n`).join(''), { mode: 0o600 });
    renameSync(`${file}.part`, file);
  }
  finish(row, changed);
  return row.n;
}

interface Session { id: string; task: string | null; executor: string; title: string; transcript: string | null; created_at: string }
const keepOf = (s: Session) => {
  const w: Whose = { session: s.id, task: s.task, agent: s.executor, title: s.title, at: s.created_at };
  return s.executor !== 'claude' ? keepMessages(s.id, w) : s.transcript ? keepTranscript(s.transcript, w) : null;
};
const SESSIONS = 'SELECT id, task, executor, title, transcript, created_at FROM sessions';

/** After a turn, and before a session goes on in another file. Never throws: the next round tries again. */
export function keepSession(id: string): void {
  try { const s = db.prepare(`${SESSIONS} WHERE id = ?`).get(id) as Session | undefined; if (s) keepOf(s); }
  catch (e) { log.warn(`conversation of session ${id.slice(0, 8)} not kept yet:`, e); }
}

/** Every conversation LazyWhale knows, also one a session left with /clear. Returns how many could not be copied. */
export function keepAll(): number {
  let failed = 0;
  const each = (what: string, f: () => unknown) => { try { f(); } catch (e) { failed++; log.warn(`conversation ${what} not kept yet:`, e); } };
  const seen = new Set<string>();
  for (const s of db.prepare(SESSIONS).all() as Session[]) { if (s.transcript) seen.add(s.transcript); each(s.id.slice(0, 8), () => keepOf(s)); }
  for (const r of db.prepare("SELECT source FROM kept_conversations WHERE source LIKE '/%'").all() as { source: string }[]) if (!seen.has(r.source)) each(basename(r.source), () => keepTranscript(r.source));
  return failed;
}

/** Whether all of a transcript is in the kept copy, bringing it up to date first. Only then may the original be deleted (ledger.ts). */
export function keptWhole(transcript: string, task: string): boolean {
  try {
    if (!existsSync(transcript) || statSync(transcript).size === 0) return true;
    const s = db.prepare(`${SESSIONS} WHERE transcript = ?`).get(transcript) as Session | undefined;
    const n = s ? keepOf(s) : keepTranscript(transcript, { task });
    if (n === null) return false;
    const copy = join(folder(n), MAIN), size = statSync(transcript).size;
    return statSync(copy).size === size && sameUpTo(transcript, copy, size);
  } catch (e) { log.warn(`${basename(transcript)} stays: it could not be kept first:`, e); return false; }
}

/** Where to read a transcript: the agent's own file, or the kept copy once that is gone. */
export function readableTranscript(transcript: string | null | undefined): string | null {
  if (!transcript) return null;
  if (existsSync(transcript)) return transcript;
  const r = rowOf(transcript);
  const copy = r ? join(folder(r.n), MAIN) : null;
  return copy && existsSync(copy) ? copy : null;
}

/** The kept file of a conversation, or null when it is not there. */
export function keptFile(r: { n: number }): string | null {
  const f = join(folder(r.n), MAIN);
  return existsSync(f) ? f : null;
}

/** Puts a conversation back where Claude Code looks for it, so a session can go on with it. Never over a file that is there. */
export function restoreTranscript(transcript: string | null | undefined): boolean {
  if (!transcript) return false;
  if (existsSync(transcript)) return true;
  const copy = readableTranscript(transcript);
  if (!copy) return false;
  mkdirSync(dirname(transcript), { recursive: true });
  // Only into Claude Code's own folder.
  if (!`${realpathSync(dirname(transcript))}/`.startsWith(`${realpathSync(config.claudeProjects)}/`)) return false;
  const files = join(dirname(copy), 'files');
  if (existsSync(files)) copyTree(files, sideOf(transcript));
  copyNew(copy, transcript);
  return true;
}

/** What the task's page says about its kept conversations. */
export function keptFor(task: string): { count: number; bytes: number; lastAt: string } | null {
  const r = db.prepare('SELECT COUNT(*) AS count, SUM(bytes) AS bytes, MAX(last_at) AS lastAt FROM kept_conversations WHERE task = ? AND bytes > 0').get(task) as { count: number; bytes: number; lastAt: string };
  return r.count ? r : null;
}
