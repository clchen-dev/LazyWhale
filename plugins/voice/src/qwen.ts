import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cfg, dataDir, L } from './host.ts';
import { squash } from './voiceDict.ts';

/*
 * The default speech recognizer (Settings → Voice input → Recognizer): Qwen3-ASR on Apple's MLX. qwenInstall.ts gets it. Loading the
 * model takes a few seconds, so one worker (qwen_worker.py) keeps it loaded: it starts when a recording starts (warm),
 * answers one recording at a time, and ends after IDLE_MS without work, which gives its 2-3 GB of memory back. voice.ts falls
 * back to whisper whenever this one is not installed, fails, takes too long, or hands back its own word list.
 */

const WORKER = fileURLToPath(new URL('./qwen_worker.py', import.meta.url));
const IDLE_MS = 10 * 60_000;
/** How long loading the model may take; a test makes it shorter. */
export const limits = { loadMs: 60_000 };
const REQUIREMENTS = fileURLToPath(new URL('./qwen-requirements.txt', import.meta.url));

/**
 * Whether the Python environment LazyWhale made is complete and has today's packages: scripts/voice-qwen.sh writes the checksum
 * of qwen-requirements.txt into it as its last step. One your config names is yours: it only has to exist.
 */
function envReady(): boolean {
  const { qwenPython, qwenChosen } = cfg();
  if (!existsSync(qwenPython)) return false;
  if (qwenChosen) return true;
  // The second name is the older one, so an environment made before stays installed.
  const sum = (name: string) => { try { return readFileSync(join(dirname(qwenPython), '..', name), 'utf8').trim(); } catch { return null; } };
  try { return (sum('lazywhale-packages') ?? sum('moss-packages')) === createHash('sha256').update(readFileSync(REQUIREMENTS)).digest('hex'); } catch { return false; }
}

/** What is still missing before it can run; empty when it is ready. */
export function qwenMissing(): string[] {
  const { qwenPython, qwenModel } = cfg();
  const missing: string[] = [];
  if (!envReady()) missing.push(L(`运行环境 ${qwenPython}`, `its Python environment ${qwenPython}`));
  if (!existsSync(join(qwenModel, 'config.json')) || !existsSync(join(qwenModel, 'model.safetensors'))) missing.push(L(`模型 ${qwenModel}`, `its model ${qwenModel}`));
  return missing;
}

interface Answer { ready?: boolean; id?: number; text?: string; error?: string }
interface Worker { child: ChildProcessWithoutNullStreams; ready: Promise<void>; failed: (e: Error) => void; waiting: Map<number, { ok: (text: string) => void; bad: (e: Error) => void }>; stderr: string }
let worker: Worker | null = null;
let seq = 0;
/** Recordings it is doing or that wait for it to load. */
let busy = 0;
let idle: ReturnType<typeof setTimeout> | undefined;

function start(): Worker {
  if (worker) return worker;
  // -I: Python takes no code from the current folder or the user's own packages. Offline: the model is already here.
  const child = spawn(cfg().qwenPython, ['-I', WORKER, cfg().qwenModel], { cwd: dataDir(), env: { ...process.env, HF_HUB_OFFLINE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let loaded!: () => void, failed!: (e: Error) => void;
  const w: Worker = { child, ready: new Promise<void>((ok, bad) => { loaded = ok; failed = bad; }), failed: (e) => failed(e), waiting: new Map(), stderr: '' };
  w.ready.catch(() => undefined); // a warm-up nobody waits for may fail; the recognition that follows reports it
  const slow = setTimeout(() => end(w, new Error(L('模型一分钟没加载完', 'the model did not load within a minute'))), limits.loadMs);
  const gone = (e: Error) => {
    clearTimeout(slow);
    if (worker === w) worker = null;
    failed(e);
    for (const p of w.waiting.values()) p.bad(e);
    w.waiting.clear();
  };
  child.stderr.on('data', (d) => { w.stderr = (w.stderr + String(d)).slice(-600); });
  child.stdin.on('error', () => undefined); // it ended before reading: 'exit' says why
  child.on('error', gone);
  child.on('exit', (code) => gone(new Error(w.stderr.trim().split('\n').pop()?.slice(0, 200) || L(`识别进程停了（${code}）`, `the recognizer stopped (${code})`))));
  createInterface({ input: child.stdout }).on('line', (line) => {
    let a: Answer;
    try { a = JSON.parse(line) as Answer; } catch { return; }
    if (a.ready) { clearTimeout(slow); loaded(); return; }
    const p = w.waiting.get(a.id ?? -1);
    if (!p) return;
    w.waiting.delete(a.id!);
    if (typeof a.text === 'string') p.ok(a.text); else p.bad(new Error(a.error?.slice(0, 200) || 'no text'));
  });
  worker = w;
  return w;
}

/** Ends a worker at once; whatever waits on it, also for it to load, fails with `why`. */
function end(w: Worker, why: Error) {
  if (worker === w) worker = null;
  w.failed(why);
  for (const p of w.waiting.values()) p.bad(why);
  w.waiting.clear();
  w.child.kill('SIGKILL');
}

function rest() {
  clearTimeout(idle);
  idle = setTimeout(() => { if (!busy) stopQwen(); }, IDLE_MS);
  idle.unref();
}

/** Ends the worker and frees its memory (idle, whisper picked again, the plugin stopped). */
export function stopQwen() {
  clearTimeout(idle);
  if (worker) end(worker, new Error(L('识别进程停了', 'the recognizer was stopped')));
}
/** Whisper was picked: ends the worker, unless it is still busy with a recording. */
export const releaseQwen = () => { if (!busy) stopQwen(); };
export const qwenRunning = () => worker?.child.pid ?? null;

/** Loads the model ahead of a recording's end, so recognition does not wait for it. */
export function warmQwen() {
  if (qwenMissing().length) return;
  start();
  rest();
}

const LANGUAGE: Record<string, string> = { zh: 'Chinese', en: 'English' };

/** The text of a 16 kHz wav. Rejects on a failure, after `timeoutMs`, or when `signal` drops it (the worker ends, which frees the GPU). */
export async function qwenHear(wav: string, context: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<string> {
  const w = start();
  busy++;
  clearTimeout(idle);
  let late: ReturnType<typeof setTimeout> | undefined;
  const drop = () => end(w, new Error(L('已取消', 'Cancelled')));
  opts.signal?.addEventListener('abort', drop, { once: true });
  try {
    if (opts.signal?.aborted) drop();
    await w.ready;
    const id = ++seq;
    return await new Promise<string>((ok, bad) => {
      w.waiting.set(id, { ok, bad });
      late = setTimeout(() => end(w, new Error(L('识别超时', 'it took too long'))), opts.timeoutMs ?? 120_000);
      w.child.stdin.write(`${JSON.stringify({ id, wav, context, language: LANGUAGE[cfg().lang] ?? null })}\n`);
    });
  } finally {
    clearTimeout(late);
    opts.signal?.removeEventListener('abort', drop);
    busy--;
    rest();
  }
}

const STEER = '以下是普通话夹着英文术语的口述，用简体中文，英文术语保留英文。';
const TICKET = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
/** The words this recognizer may be given: never a ticket key, which makes it read the whole list back instead of listening. */
export const qwenTerms = (terms: string[]) => terms.filter((t) => !TICKET.test(t));
/** The word list first and the sentence after it: the other way round it sometimes translated Chinese into English. */
export const qwenContext = (terms: string[]) => (terms.length ? `术语：${terms.join(', ')}。${STEER}` : '');

const RUN = 4;
/** Whether the text is the word list read back: the steering sentence, or RUN listed words in a row in the list's order. */
export function echoes(text: string, terms: string[]): boolean {
  const flat = (s: string) => squash(s).replace(/[,，、。;；:：]+/g, '');
  const heard = flat(text);
  if (heard.includes(flat('以下是普通话夹着英文术语'))) return true;
  const words = terms.map(flat);
  return words.some((_, i) => i + RUN <= words.length && heard.includes(words.slice(i, i + RUN).join('')));
}

const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 幺: 1, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** A Chinese number, read digit by digit (幺四六零三二) or as an amount (两万一千五百七十), in digits. */
export function chineseNumber(s: string): string {
  if (!/[十百千万]/.test(s)) return [...s].map((c) => DIGIT[c]).join('');
  let total = 0, part = 0, digit = 0, unit = 1;
  for (const c of s) {
    if (c === '万') { total = (total + part + digit) * 10_000; part = 0; digit = 0; unit = 10_000; }
    else if (UNIT[c]) { part += (digit || 1) * UNIT[c]; digit = 0; unit = UNIT[c]; }
    else { digit = DIGIT[c]!; if (c === '零' || c === '〇') unit = 10; }
  }
  // 两万一 is 21000 and 三百五 is 350: a last digit right after a unit counts in the next smaller unit.
  return String(total + part + digit * Math.max(1, unit / 10));
}

/** What follows an amount: 一百二十 of something. A number read digit by digit is never one, except a year. */
const MEASURE = /^\s*(个|多|条|次|张|行|天|年|月|日|周|秒|毫秒|分钟|小时|种|份|名|位|人|台|家|块|元|倍|项|页|段|篇|封|轮|遍|批|组|套|层|步|字)/;

/**
 * Ticket keys said with a Chinese number come back as "INC 幺四六零三二" or "B U G两万一千五百七十": written as the key.
 * Only after a project key LazyWhale knows, and only for a number of three characters or more that starts with a digit (万一 is a
 * word). An amount of something is not a key either: "QA 一百二十个 case" stays.
 */
export function ticketKeys(text: string, projects: string[]): string {
  const keys = [...new Set(projects.map((p) => p.toUpperCase()))].filter((p) => /^[A-Z][A-Z0-9]+$/.test(p)).sort((a, b) => b.length - a.length);
  if (!keys.length) return text;
  const re = new RegExp(`(?<![A-Za-z0-9])(${keys.map((k) => [...k].join('\\s?')).join('|')})\\s*[-－杠]?\\s*([零〇幺一二两三四五六七八九十百千万]{3,})`, 'gi');
  return text.replace(re, (all: string, key: string, n: string, at: number) => {
    const amount = /[十百千万]/.test(n), next = text.slice(at + all.length);
    if (/^[十百千万]/.test(n) || (amount ? MEASURE : /^\s*年/).test(next)) return all;
    return `${key.replace(/\s/g, '').toUpperCase()}-${chineseNumber(n)}`;
  });
}
