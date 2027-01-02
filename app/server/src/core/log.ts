import { appendFileSync, chmodSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LogLevel, LogLine } from '@ws/shared';
import { config } from '../config.ts';
import { maskSecrets } from './secretText.ts';
import { fileLines } from './fileLines.ts';

/*
 * The one place everything LazyWhale and its plugins log goes through (docs/ARCHITECTURE.md "Logs"). A line knows who wrote
 * it: a module of LazyWhale's (`logger('memory')`) or a plugin, whose name the plugin host adds (Settings → Plugins shows each
 * its own). Kept as one JSON object a line in `dataDir/logs/<day>.jsonl` for KEEP_DAYS days; warnings and errors
 * are also printed, into the server's own log file.
 *
 * Before a line is kept, secrets in it are masked, and it is cut to size. One that writes without end is cut off for the
 * rest of the minute, with a line that says how many are missing. Writing never holds up the server: lines are
 * gathered and appended together.
 *
 * Only functions are exported, and nothing here runs on import: modules this file itself needs log through it too.
 */

export const KEEP_DAYS = 7;
export const PER_MINUTE = 120;
const MAX_TEXT = 4000, MAX_DATA = 8000, MAX_DAY = 20 * 1024 * 1024;

type Data = Record<string, unknown>;
export interface Logger { info(text: unknown, data?: unknown): void; warn(text: unknown, data?: unknown): void; error(text: unknown, data?: unknown): void }

/** A module's log. `data` is what belongs to the line: an object, or the error that was caught. */
export function logger(from: string): Logger {
  const at = (level: LogLevel) => (text: unknown, data?: unknown) => record({ level, from, text, data });
  return { info: at('info'), warn: at('warn'), error: at('error') };
}

const state = () => (globalThis as { __lwLog?: State }).__lwLog ??= { waiting: [], timer: null, writing: Promise.resolve(), counts: new Map(), day: '', size: 0, hooked: false };
interface State { waiting: LogLine[]; timer: NodeJS.Timeout | null; writing: Promise<void>; counts: Map<string, { minute: number; n: number }>; day: string; size: number; hooked: boolean }

const dir = () => join(config.dataDir, 'logs');
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}… (${s.length} characters)` : s);
const errorText = (e: Error) => (e.stack?.includes(e.message) ? e.stack : `${e.name}: ${e.message}`);

/** What came along, as plain values: an error inside becomes its text. A single word or message joins the line itself. */
function plain(text: unknown, data: unknown): { text: string; data?: Data } {
  let t = text instanceof Error ? text.message : String(text), d: Data = text instanceof Error ? { error: errorText(text) } : {};
  if (data instanceof Error) { t = t.includes(data.message) ? t : `${t.replace(/:?\s*$/, '')}: ${data.message}`; d = { ...d, error: errorText(data) }; }
  else if (data && typeof data === 'object') {
    try { d = { ...d, ...JSON.parse(JSON.stringify(data, (_k, v: unknown) => (v instanceof Error ? errorText(v) : typeof v === 'bigint' ? String(v) : v))) as Data }; } catch { d = { ...d, data: 'could not be written out' }; }
  } else if (data !== undefined && data !== null && data !== '') t = `${t} ${String(data)}`;
  return Object.keys(d).length ? { text: t, data: d } : { text: t };
}

function masked(text: string, max: number): string {
  // Masked before it is cut: half a key would no longer look like one.
  try { return cut(maskSecrets(text.slice(0, 50_000), '…hidden…').text, max); } catch { return 'a line that could not be checked for secrets was left out'; }
}

export interface Entry { level: LogLevel; from: string; text: unknown; data?: unknown; /** The call it was written in. */ call?: string; task?: string | null }

export function record(e: Entry): void {
  const s = state(), now = Date.now(), minute = Math.floor(now / 60_000);
  const c = s.counts.get(e.from);
  if (c?.minute === minute) { if (++c.n > PER_MINUTE) return; } else {
    s.counts.set(e.from, { minute, n: 1 });
    if (c && c.n > PER_MINUTE) keep(s, { at: new Date(now).toISOString(), level: 'warn', from: e.from, text: `${c.n - PER_MINUTE} more lines were left out: over ${PER_MINUTE} in a minute` });
  }
  const p = plain(e.text, e.data);
  let data = p.data;
  if (data) {
    const json = masked(JSON.stringify(data), Infinity);
    try { data = json.length > MAX_DATA ? { cut: cut(json, MAX_DATA) } : JSON.parse(json) as Data; } catch { data = { cut: cut(json, MAX_DATA) }; }
  }
  keep(s, { at: new Date(now).toISOString(), level: e.level, from: e.from, text: masked(p.text, MAX_TEXT), ...(data && { data }), ...(e.call && { call: e.call }), ...(e.task && { task: e.task }) });
}

function keep(s: State, l: LogLine) {
  if (l.level !== 'info') {
    const { error, ...rest } = l.data ?? {};
    console[l.level](`[${l.from}] ${l.text}${l.task ? ` (${l.task})` : ''}${Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : ''}${l.level === 'error' && typeof error === 'string' ? `\n${error}` : ''}`);
  }
  s.waiting.push(l);
  if (!s.hooked) { s.hooked = true; process.on('exit', () => { const t = take(s); if (t) try { appendFileSync(t.file, t.text, { mode: 0o600 }); } catch { /* the disk is full or the folder gone */ } }); }
  s.timer ??= setTimeout(() => void flushLogs(), 500).unref();
}

/** The lines that wait, as text for today's file. A new day starts its file and puts away the old ones. */
function take(s: State): { file: string; text: string } | null {
  const lines = s.waiting.splice(0);
  if (!lines.length) return null;
  const day = new Date().toISOString().slice(0, 10), file = join(dir(), `${day}.jsonl`);
  try {
    if (s.day !== day) {
      mkdirSync(dir(), { recursive: true, mode: 0o700 }); chmodSync(dir(), 0o700);
      s.day = day;
      try { s.size = statSync(file).size; } catch { s.size = 0; }
      pruneLogs();
    }
  } catch { return null; }
  if (s.size > MAX_DAY) return null;
  const text = lines.map((l) => JSON.stringify(l) + '\n').join('');
  s.size += Buffer.byteLength(text);
  return { file, text };
}

/** Writes what waits; resolves when it is in the file. */
export function flushLogs(): Promise<void> {
  const s = state();
  if (s.timer) { clearTimeout(s.timer); s.timer = null; }
  return s.writing = s.writing.then(async () => { const t = take(s); if (t) await appendFile(t.file, t.text, { mode: 0o600 }); }).catch(() => { s.day = ''; });
}

const days = () => { try { return readdirSync(dir()).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort(); } catch { return []; } };
export function pruneLogs(at = Date.now()): number {
  const first = new Date(at - (KEEP_DAYS - 1) * 86400_000).toISOString().slice(0, 10);
  const old = days().filter((f) => f.slice(0, 10) < first);
  for (const f of old) rmSync(join(dir(), f), { force: true });
  return old.length;
}

export interface Ask { /** One module or plugin. */ from?: string; /** Only warnings and errors. */ problems?: boolean; limit?: number }
/** The newest lines, the newest first. */
export async function readLogs({ from, problems, limit = 200 }: Ask = {}): Promise<LogLine[]> {
  await flushLogs();
  const out: LogLine[] = [];
  for (const f of days().reverse()) {
    const day: LogLine[] = [], left = limit - out.length;
    for await (const raw of fileLines(join(dir(), f))) {
      let l: LogLine;
      try { l = JSON.parse(raw) as LogLine; } catch { continue; }
      if ((from && l.from !== from) || (problems && l.level === 'info')) continue;
      day.push(l);
      if (day.length > left * 2) day.splice(0, day.length - left);
    }
    out.push(...day.slice(-left).reverse());
    if (out.length >= limit) break;
  }
  return out;
}

/** What the web server itself says, one JSON line each: a request that failed, with its address. */
export function fromFastify(line: string) {
  try {
    const l = JSON.parse(line) as { level: number; msg?: string; err?: { stack?: string; message?: string }; req?: { method?: string; url?: string }; reqId?: string };
    record({ level: l.level >= 50 ? 'error' : l.level >= 40 ? 'warn' : 'info', from: 'web', text: l.msg || l.err?.message || 'a request failed', data: { ...(l.err && { error: l.err.stack ?? l.err.message }), ...(l.req && { request: `${l.req.method} ${l.req.url?.split('?')[0]}` }) } });
  } catch { process.stderr.write(line); }
}
