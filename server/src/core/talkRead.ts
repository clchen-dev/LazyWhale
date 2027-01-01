import { chmodSync, copyFileSync, createWriteStream, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { basename, dirname, extname, join, sep } from 'node:path';
import type { ConversationBlock, ConversationFile, ConversationInfo, ConversationMessage, ConversationPage } from '@lazywhale/plugin-sdk';
import { db } from '../db.ts';
import { L } from '../i18n.ts';
import { maskSecrets } from '../secrets.ts';
import { asTyped, linesFrom, stepOf, type Block, type Entry } from '../sessions.ts';
import { chatOfDay } from '../taskChat.ts';
import { imageFile } from '../uploads.ts';
import { keptFile } from './conversations.ts';
import { messagesOf } from './executors.ts';
import { pastTalks } from './history.ts';

/*
 * `ctx.conversations`: what a plugin with the permission conversations.read gets of the kept conversations
 *. Read only. It gives a conversation from its start, whole: the steps with what they were
 * given and what came back, the images and the files. The page's own view (core/history.ts) reads from the end and shows
 * less.
 *
 * What looks like a password or a token is hidden here (secrets.ts), so a plugin never has it unless the user turned
 * that off. Images and other files are not looked into.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MB = 1024 * 1024;
/** One text longer than this is cut, and says so: a message must fit in one answer to the plugin's process. */
const LONGEST = 400_000;
/** How much of a conversation is in one answer. */
const PAGE = MB;
/** How many messages are held back for the result of a step that is still missing. */
const HELD = 400;
const IMAGE = /^image\/(png|jpeg|gif|webp)$/;

interface Part { n: number; source: string; intro: string; summary: string }
const partsOf = (id: string) => db.prepare("SELECT n, source, intro, summary FROM kept_conversations WHERE bytes > 0 AND COALESCE(task, 'k' || n) = ? ORDER BY first_at, n").all(id) as Part[];
const mark = () => L('[已遮盖]', '[hidden]');
/** Counts what it hides; `hide` false: counts nothing and changes nothing. */
const hider = (hide: boolean) => {
  const h = { n: 0, text: (t: string) => { if (!hide) return t; const r = maskSecrets(t, mark()); h.n += r.n; return r.text; } };
  return h;
};
/** The same in every text of a value, however deep; the bytes of an image are left alone. */
const deep = (v: unknown, text: (t: string) => string): unknown => (typeof v === 'string' ? text(v)
  : Array.isArray(v) ? v.map((x) => deep(x, text))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'data' && (v as { type?: unknown }).type === 'base64' ? x : deep(x, text)])) : v);
const cut = (t: string, most = LONGEST) => (t.length <= most ? t : `${t.slice(0, most)}\n${L(`…（内容过长，后面 ${t.length - most} 个字符未包含）`, `… (too long: ${t.length - most} more characters left out)`)}`);
const turn = () => new Promise((r) => { setImmediate(r); });

/** All of them, the latest first. */
export function conversationList(): ConversationInfo[] {
  return pastTalks().map((t) => {
    const last = t.kind === 'task' ? partsOf(t.id).at(-1) : undefined;
    const hide = (s: string) => maskSecrets(s, mark()).text;
    return { id: t.id, source: t.kind, title: hide(t.title), task: t.task, agent: t.agent, createdAt: t.firstAt, updatedAt: t.lastAt, about: hide(last?.intro ?? ''), result: hide(last?.summary ?? ''), parts: t.parts, bytes: t.bytes ?? 0 };
  });
}

/** A message's text, with the images and files you sent in it as blocks of their own (their lines: uploads.ts). */
function textBlocks(text: string, hide: (t: string) => string): ConversationBlock[] {
  const out: ConversationBlock[] = [];
  let plain: string[] = [];
  const flush = () => { const t = plain.join('\n').trim(); if (t) out.push({ type: 'text', text: cut(hide(t)) }); plain = []; };
  for (const l of text.split('\n')) {
    const m = /^\s*\[(?:Image|File): .+?\/uploads\/([^/\]]+)\/([^/\]]+)\]\s*$/.exec(l), f = m && imageFile(m[1]!, m[2]!);
    if (!f) { plain.push(l); continue; }
    flush();
    const image = IMAGE.test(f.type);
    out.push({ type: image ? 'image' : 'file', ref: `upload:${m[1]}/${m[2]}`, name: image ? m[2]! : m[2]!.slice(13), bytes: statSync(f.file).size } satisfies ConversationFile);
  }
  flush();
  return out;
}

interface Picture { type?: string; source?: { type?: string; media_type?: string; data?: string } }
const isPicture = (b: Picture) => b.type === 'image' && b.source?.type === 'base64' && IMAGE.test(b.source.media_type ?? '') && !!b.source.data;
const picture = (b: Picture, ref: string): ConversationFile => ({ type: 'image', ref, name: `${ref.replace(/\D+/g, '-')}.${b.source!.media_type!.slice(6).replace('jpeg', 'jpg')}`, bytes: Math.floor(b.source!.data!.length * 3 / 4) });

type Raw = Omit<ConversationMessage, 'id' | 'part'>;
type Tool = Extract<ConversationBlock, { type: 'tool' }>;

/** One transcript of Claude Code, from its start. A step waits here for its result, which comes some lines later. */
async function* transcript(n: number, file: string, hide: (t: string) => string): AsyncGenerator<Raw> {
  const size = statSync(file).size;
  const open = new Map<string, Tool>();
  let held: { m: Raw; waits: string[] }[] = [];
  const ready = function* (all: boolean) {
    let i = 0;
    while (i < held.length && (all || held.length - i > HELD || !held[i]!.waits.some((x) => open.has(x)))) { for (const x of held[i]!.waits) open.delete(x); yield held[i++]!.m; }
    held = held.slice(i);
  };
  for (let at = 0, span = 4 * MB; at < size;) {
    const to = Math.min(size, at + span), got = linesFrom(file, at, to, false);
    // One line longer than that; at the end, one that is not written out yet.
    if (!got.lines.length) { if (to === size || span >= 256 * MB) break; span *= 2; continue; }
    span = 4 * MB;
    let next = at;
    for (const line of got.lines) {
      const start = next;
      next += Buffer.byteLength(line) + 1;
      let e: Entry;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.isSidechain || e.isMeta || e.isCompactSummary) continue;
      const when = e.timestamp ?? '';
      const add = (role: Raw['role'], content: ConversationBlock[], waits: string[] = []) => { if (content.length) held.push({ m: { role, createdAt: when, content }, waits }); };
      const typed = (t0: string): ConversationBlock[] => { const t = asTyped(t0); return t ? textBlocks(t, hide) : []; };
      const say = (content: ConversationBlock[]) => { const t = content[0]; add(t?.type === 'text' && /^\[Request interrupted by user/.test(t.text) ? 'note' : 'user', content); };
      if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && e.attachment.origin?.kind === 'human') {
        const p = e.attachment.prompt;
        say(typed(typeof p === 'string' ? p : (p ?? []).map((b) => b.text ?? '').join('\n')));
        continue;
      }
      if (e.type !== 'user' && e.type !== 'assistant') continue;
      const content = e.message?.content;
      if (typeof content === 'string') { if (e.type === 'user') say(typed(content)); else if (content.trim()) add('assistant', [{ type: 'text', text: cut(hide(content)) }]); continue; }
      const said: ConversationBlock[] = [], waits: string[] = [];
      (content ?? []).forEach((b0, i) => {
        const b = b0 as Block & Picture & { id?: string; tool_use_id?: string };
        if (b.type === 'text' && b.text?.trim()) said.push(...(e.type === 'user' ? typed(b.text) : [{ type: 'text' as const, text: cut(hide(b.text)) }]));
        else if (isPicture(b)) said.push(picture(b, `${n}:${start}:${i}`));
        else if (b.type === 'tool_use') {
          const name = b.name ?? 'tool', input = (b.input ?? {}) as Record<string, unknown>, s = stepOf(name, input);
          const t: Tool = { type: 'tool', name, title: hide(s.what ?? s.text), input: cut(name === 'Bash' && typeof input.command === 'string' ? hide(input.command) : JSON.stringify(deep(input, hide))), output: '' };
          said.push(t);
          if (b.id) { open.set(b.id, t); waits.push(b.id); }
        } else if (b.type === 'tool_result' && b.tool_use_id) {
          const t = open.get(b.tool_use_id);
          if (!t) return;
          const parts = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : Array.isArray(b.content) ? b.content as (Block & Picture)[] : [];
          t.output = cut(hide(parts.map((x) => x.text ?? '').filter(Boolean).join('\n')));
          if (b.is_error) t.failed = true;
          const images = parts.flatMap((x, j) => (isPicture(x) ? [picture(x, `${n}:${start}:${i}:${j}`)] : []));
          if (images.length) t.images = images;
          open.delete(b.tool_use_id);
        }
      });
      if (e.type === 'user') say(said); else add('assistant', said, waits);
      yield* ready(false);
    }
    at = got.end;
    await turn(); // the rest of LazyWhale gets its turn
  }
  yield* ready(true);
}

async function* raw(id: string, hide: (t: string) => string): AsyncGenerator<{ m: Raw; part: number }> {
  if (DAY.test(id)) {
    for (const e of chatOfDay(id)) yield { part: 1, m: { role: e.role === 'you' ? 'user' : 'assistant', createdAt: e.at, content: [...textBlocks(e.text, hide), ...(e.detail ? textBlocks(e.detail, hide) : [])] } };
    return;
  }
  let part = 0;
  for (const p of partsOf(id)) {
    part++;
    if (p.source.startsWith('session:')) {
      for (const m of messagesOf(p.source.slice(8))) {
        if (m.role === 'tool') yield { part, m: { role: 'assistant', createdAt: m.at, content: [{ type: 'tool', name: m.kind ?? 'tool', title: hide(m.what ?? cut(m.text, 300)), input: cut(hide(m.text)), output: '' }] } };
        else yield { part, m: { role: m.role === 'user' || m.role === 'assistant' ? m.role : 'note', createdAt: m.at, content: textBlocks(m.text, hide) } };
      }
      continue;
    }
    const file = keptFile(p);
    if (file) for await (const m of transcript(p.n, file, hide)) yield { part, m };
  }
}

/** A conversation from its start. `hidden()`: how many passwords and tokens were hidden so far. */
export function conversationMessages(id: string, mask = true): { messages: AsyncGenerator<ConversationMessage>; hidden: () => number } {
  const h = hider(mask), many = partsOf(id).length > 1;
  return {
    hidden: () => h.n,
    messages: (async function* () {
      let n = 0;
      for await (const { m, part } of raw(id, h.text)) if (m.content.length) yield { id: String(++n), ...(many ? { part } : {}), ...m };
    })(),
  };
}

// ----- a piece at a time, for the plugin's process -----

const KEEP_MS = 10 * 60_000;
interface Reading { talk: ReturnType<typeof conversationMessages>; told: number; timer: NodeJS.Timeout }
const readings = new Map<string, Reading>();
let count = 0;
/** One that would not fit in an answer: its long texts are cut shorter. */
const fit = (m: ConversationMessage): ConversationMessage => (JSON.stringify(m).length < 3 * MB ? m
  : { ...m, content: m.content.map((b) => (b.type === 'text' ? { ...b, text: cut(b.text, 20_000) } : b.type === 'tool' ? { ...b, input: cut(b.input, 20_000), output: cut(b.output, 20_000) } : b)) });

/** The next piece. `from`: '' for the start, else the `next` of the piece before. One nobody goes on with is forgotten after ten minutes. */
export async function conversationPage(plugin: string, id: unknown, from: unknown, mask: unknown, signal?: AbortSignal): Promise<ConversationPage> {
  if (typeof id !== 'string') throw new Error('id is needed');
  const key = from ? `${plugin}:${String(from)}` : `${plugin}:${++count}`;
  let r = readings.get(key);
  if (from && !r) throw new Error('this conversation is no longer being read; start again');
  if (r) { clearTimeout(r.timer); readings.delete(key); } else r = { talk: conversationMessages(id, mask !== false), told: 0, timer: undefined as unknown as NodeJS.Timeout };
  const messages: ConversationMessage[] = [];
  let size = 0, done = false;
  while (size < PAGE && messages.length < 500) {
    if (signal?.aborted) { void r.talk.messages.return(undefined); throw signal.reason as Error; }
    const x = await r.talk.messages.next();
    if (x.done) { done = true; break; }
    const m = fit(x.value);
    messages.push(m); size += JSON.stringify(m).length;
  }
  const hidden = r.talk.hidden() - r.told;
  r.told += hidden;
  if (!done) { const { talk } = r; r.timer = setTimeout(() => { readings.delete(key); void talk.messages.return(undefined); }, KEEP_MS); r.timer.unref(); readings.set(key, r); }
  return { messages, hidden, next: done ? null : key.slice(plugin.length + 1) };
}

// ----- files -----

/** `to` must be a new file or folder in the plugin's own folder. */
function inside(dir: string, to: unknown): string {
  if (typeof to !== 'string' || basename(to) === '..' || !`${realpathSync(dirname(to))}${sep}`.startsWith(`${realpathSync(dir)}${sep}`)) throw new Error('the file must go into the plugin\'s own folder');
  return join(realpathSync(dirname(to)), basename(to));
}

/** Puts an image or a file of a conversation (a block's `ref`) where the plugin asks. */
export function saveConversationFile(dir: string, ref: unknown, to: unknown): void {
  const dst = inside(dir, to), gone = () => new Error(`no such file: ${String(ref)}`);
  const up = /^upload:([^/]+)\/([^/]+)$/.exec(String(ref));
  if (up) {
    const f = imageFile(up[1]!, up[2]!);
    if (!f) throw gone();
    copyFileSync(f.file, dst); chmodSync(dst, 0o600);
    return;
  }
  const m = /^(\d+):(\d+):(\d+)(?::(\d+))?$/.exec(String(ref)), file = m && keptFile({ n: Number(m[1]) });
  if (!file) throw gone();
  const at = Number(m[2]), size = statSync(file).size;
  let line: string | undefined;
  for (let span = MB; line === undefined && at < size; span *= 4) { const to2 = Math.min(size, at + span); line = linesFrom(file, at, to2, false).lines[0]; if (to2 === size) break; }
  let b: Picture & { content?: unknown } | undefined;
  try { b = ((JSON.parse(line ?? '') as Entry).message?.content as unknown as Picture[])[Number(m[3])]; } catch { throw gone(); }
  if (m[4]) b = (b?.content as Picture[] | undefined)?.[Number(m[4])];
  if (!b || !isPicture(b)) throw gone();
  writeFileSync(dst, Buffer.from(b.source!.data!, 'base64'), { mode: 0o600 });
}

const TEXT = new Set(['.txt', '.json', '.jsonl', '.md', '.log', '.csv', '.yaml', '.yml', '']);

/** Writes a conversation's own records, as the agent left them, into the folder `to`: one folder for each part. */
export async function saveConversationOriginal(dir: string, id: unknown, to: unknown, mask: unknown, signal?: AbortSignal): Promise<void> {
  const top = inside(dir, to), h = hider(mask !== false);
  const copy = async (src: string, dst: string) => {
    signal?.throwIfAborted();
    if (mask === false || !TEXT.has(extname(src))) { copyFileSync(src, dst); chmodSync(dst, 0o600); return; }
    const size = statSync(src).size;
    if (!src.endsWith('.jsonl')) { writeFileSync(dst, size > 64 * MB ? '' : h.text(readFileSync(src, 'utf8')), { mode: 0o600 }); return; }
    const out = createWriteStream(dst, { mode: 0o600 });
    const failed = once(out, 'error').then(([e]) => { throw e as Error; });
    failed.catch(() => undefined);
    const put = (t: string) => (out.write(t) ? undefined : Promise.race([once(out, 'drain'), failed]));
    for (let at = 0, span = 4 * MB; at < size;) {
      signal?.throwIfAborted();
      const end = Math.min(size, at + span), got = linesFrom(src, at, end, false);
      if (!got.lines.length) { if (end === size || span >= 256 * MB) break; span *= 2; continue; }
      span = 4 * MB;
      for (const l of got.lines) { let t: string; try { t = JSON.stringify(deep(JSON.parse(l), h.text)); } catch { t = h.text(l); } await put(`${t}\n`); }
      at = got.end;
      await turn();
    }
    out.end();
    await Promise.race([once(out, 'close'), failed]);
  };
  const tree = async (src: string, dst: string): Promise<void> => {
    mkdirSync(dst, { recursive: true, mode: 0o700 });
    for (const e of readdirSync(src, { withFileTypes: true })) {
      if (e.isDirectory()) await tree(join(src, e.name), join(dst, e.name));
      else if (e.isFile()) await copy(join(src, e.name), join(dst, e.name));
    }
  };
  mkdirSync(top, { recursive: true, mode: 0o700 });
  if (DAY.test(String(id))) { writeFileSync(join(top, 'messages.json'), `${JSON.stringify(deep(chatOfDay(String(id)), h.text), null, 2)}\n`, { mode: 0o600 }); return; }
  let i = 0;
  for (const p of partsOf(String(id))) {
    const file = keptFile(p);
    i++;
    if (file && lstatSync(dirname(file)).isDirectory()) await tree(dirname(file), join(top, String(i)));
  }
}
