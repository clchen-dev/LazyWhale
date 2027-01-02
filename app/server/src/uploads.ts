// Files pasted, dropped or picked in a text box on the page: images and any other file (a log, a PDF, a CSV, an archive).
// Each is saved on this Mac under <dataDir>/uploads/<day>/ and travels in the message as one line: `[Image: <path>]`
// for an image, `[File: <path>]` for anything else. The saved name keeps the original name after a random prefix, so
// the session sees what the file is. A task session opens the file itself (it has tools); LazyWhale's own calls have none,
// so claudeJson() hands them the images as input and names the other files. They are part of the
// conversation they were sent in, so they are kept.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { config } from './config.ts';
import { tr } from './i18n.ts';
import { run, type RunResult } from './sh.ts';

export const UPLOAD_DIR = join(config.dataDir, 'uploads');
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Any other file: up to 50 MB. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Images LazyWhale looks at in one call; more are still in the message for the session. */
const MAX_IMAGES_PER_CALL = 8;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NAME = /^[0-9a-f]{12}\.(png|jpg|gif|webp)$/;
/** Another file: a random prefix, then its own name made safe (letters, digits, . _ -). */
const FILE_NAME = /^[0-9a-f]{12}-[A-Za-z0-9._-]{1,120}$/;
/** Types served for viewing in the browser; anything else is downloaded, never rendered on LazyWhale's page. */
const VIEW: Record<string, string> = { pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', json: 'text/plain; charset=utf-8' };
const MEDIA: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** The type from the file's first bytes, not from what the browser said: Claude refuses an image whose type is wrong. */
function sniff(b: Buffer): keyof typeof MEDIA | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

export function saveImage(buf: Buffer): { path: string; url: string } {
  if (buf.length > MAX_IMAGE_BYTES) throw new Error(tr('common.theImageIsOver'));
  const ext = sniff(buf);
  if (!ext) throw new Error(tr('uploads.onlyPngJpegGif'));
  const day = new Date().toISOString().slice(0, 10);
  const dir = join(UPLOAD_DIR, day);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `${randomBytes(6).toString('hex')}.${ext}`;
  writeFileSync(join(dir, name), buf, { mode: 0o600 });
  return { path: join(dir, name), url: `api/uploads/${day}/${name}` };
}

/** A file's own name, made safe to keep in a path: letters, digits, dot, dash, underscore; the extension kept. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop()!.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^[._-]+/, '');
  const ext = /\.[A-Za-z0-9]{1,10}$/.exec(base)?.[0] ?? '';
  const stem = base.slice(0, base.length - ext.length).slice(0, 100 - ext.length) || 'file';
  return `${stem}${ext}`;
}

/**
 * Any file. An image (by its first bytes) is saved as an image; anything else keeps its own name. `name` is what the
 * browser said the file is called.
 */
export function saveFile(buf: Buffer, name: string): { path: string; url: string; kind: 'image' | 'file'; name: string; size: number } {
  if (sniff(buf)) return { ...saveImage(buf), kind: 'image', name: safeName(name || 'image'), size: buf.length };
  if (buf.length > MAX_FILE_BYTES) throw new Error(tr('common.theFileIsOver'));
  const day = new Date().toISOString().slice(0, 10);
  const dir = join(UPLOAD_DIR, day);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const safe = safeName(name || 'file');
  const file = `${randomBytes(6).toString('hex')}-${safe}`;
  writeFileSync(join(dir, file), buf, { mode: 0o600 });
  return { path: join(dir, file), url: `api/uploads/${day}/${file}`, kind: 'file', name: safe, size: buf.length };
}

/**
 * The file behind /api/uploads/<day>/<name>, or null for anything that is not one of ours. `inline`: an image, a PDF
 * or plain text the browser may show; anything else is sent as a download.
 */
export function imageFile(day: string, name: string): { file: string; type: string; inline: boolean } | null {
  if (!DAY.test(day) || !(NAME.test(name) || FILE_NAME.test(name))) return null;
  const file = join(UPLOAD_DIR, day, name);
  if (!existsSync(file)) return null;
  const ext = name.split('.').pop()!.toLowerCase();
  if (NAME.test(name)) return { file, type: MEDIA[ext]!, inline: true };
  return VIEW[ext] ? { file, type: VIEW[ext]!, inline: true } : { file, type: 'application/octet-stream', inline: false };
}

/** The uploaded images a message points at, in order, each once. Paths outside the upload folder are ignored. */
export function imagesIn(text: string): string[] {
  const root = resolve(UPLOAD_DIR) + sep;
  const out: string[] = [];
  for (const m of text.matchAll(/\[Image: ([^\]\n]+)\]/g)) {
    const p = resolve(m[1]!.trim());
    if (p.startsWith(root) && imageFile(p.slice(root.length).split(sep)[0]!, p.split(sep).pop()!) && !out.includes(p)) out.push(p);
  }
  return out.slice(0, MAX_IMAGES_PER_CALL);
}

/** The other files a message points at (its [File: …] lines), in order, each once. */
export function filesIn(text: string): string[] {
  const root = resolve(UPLOAD_DIR) + sep;
  const out: string[] = [];
  for (const m of text.matchAll(/\[File: ([^\]\n]+)\]/g)) { const p = resolve(m[1]!.trim()); if (p.startsWith(root) && existsSync(p) && !out.includes(p)) out.push(p); }
  return out;
}

/** `out` with every [Image: …] and [File: …] line of `from` that it lost added back at the end: LazyWhale rewrites a message it passes on. */
export function keepImages(out: string, from: string): string {
  const lost = [...from.matchAll(/\[(?:Image|File): [^\]\n]+\]/g)].map((m) => m[0]).filter((l, i, all) => all.indexOf(l) === i && !out.includes(l));
  return lost.length ? `${out}\n\n${lost.join('\n')}` : out;
}

export interface ClaudeResult { structured_output?: unknown; result?: string; is_error?: boolean }

/**
 * One `claude -p` call that answers with a single result object, as `--output-format json` does. With images, the
 * prompt and the images go in on stdin (`--input-format stream-json`, which needs stream-json output) and the result is
 * the stream's last "result" event. `flags` must not hold -p, the output format or the prompt.
 */
export async function claudeJson(flags: string[], prompt: string, images: string[], opts: { cwd?: string; timeoutMs?: number; llm?: 'user' | 'background'; who?: string; signal?: AbortSignal }): Promise<{ r: RunResult; out: ClaudeResult | null }> {
  if (!images.length) {
    // A long one goes in on stdin: a program's arguments may only be so long.
    const long = prompt.length > 100_000;
    const r = await run(config.claude, ['-p', ...flags, '--output-format', 'json', ...(long ? [] : [prompt])], { ...opts, input: long ? prompt : '' });
    try { return { r, out: JSON.parse(r.stdout) as ClaudeResult }; } catch { return { r, out: null }; }
  }
  const content = [
    { type: 'text', text: prompt },
    ...images.map((p) => ({ type: 'image', source: { type: 'base64', media_type: MEDIA[p.split('.').pop()!], data: readFileSync(p).toString('base64') } })),
  ];
  const input = JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
  const r = await run(config.claude, ['-p', ...flags, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], { ...opts, input });
  let out: ClaudeResult | null = null;
  for (const line of r.stdout.split('\n')) {
    if (!line.includes('"result"')) continue;
    try { const o = JSON.parse(line) as ClaudeResult & { type?: string }; if (o.type === 'result') out = o; } catch { /* a partial line */ }
  }
  return { r, out };
}
