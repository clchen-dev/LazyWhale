import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { extname, join } from 'node:path';
import type { ConversationBlock, ConversationFile, ConversationInfo, ConversationMessage, PluginContext } from '@lazywhale/plugin-sdk';

/*
 * One conversation as a folder (docs/CONVERSATION-EXPORT.md): conversation.md to read, conversation.json for programs,
 * files/ with its images and files, original/ with the agent's own records when they were asked for. Written while it
 * is read, since one can be hundreds of MB.
 */

export const FORMAT = 'lazywhale-conversation/1';
type Ctx = Pick<PluginContext, 'tr' | 'env' | 'conversations'>;

/** What a person calls it: 5 for M-5, the day for the main chat. */
export const numberOf = (c: ConversationInfo) => c.id.replace(/^[A-Z]+-(?=\d+$)/, '');
export const titleOf = (ctx: Ctx, c: ConversationInfo) => (c.source === 'main' ? ctx.tr('mainChat') : c.title.trim() || ctx.tr('conversationWithoutATitle'));
/** The local day and time, as in 2026-12-31 14:30. */
export const localTime = (iso: string) => {
  const d = new Date(iso), two = (n: number) => String(n).padStart(2, '0');
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
/** A name every system takes for a file: no separators, no control characters, not too long (a name holds 255 bytes). */
export const safeName = (s: string, most = 60) => [...s.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ')].slice(0, most).join('').replace(/^[.\s]+|[.\s]+$/g, '') || '-';
export const folderOf = (ctx: Ctx, c: ConversationInfo) => (c.source === 'main' ? `${c.id} ${titleOf(ctx, c)}` : `${localTime(c.createdAt).slice(0, 10)} ${safeName(titleOf(ctx, c))} (${numberOf(c)})`);

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A code block whose fence is longer than any inside it. */
const fenced = (s: string) => { const f = '`'.repeat(Math.max(3, ...[...s.matchAll(/`{3,}/g)].map((m) => m[0].length + 1))); return `${f}\n${s}\n${f}`; };
const oneLine = (s: string, most = 160) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > most ? `${t.slice(0, most)}…` : t; };
/** The page to read shows this much of a step; all of it is in the JSON. */
const STEP = 4000;

/** A file that is written in pieces, no faster than the disk takes them. */
function writer(file: string) {
  const out = createWriteStream(file, { mode: 0o600, flags: 'wx' });
  const failed = once(out, 'error').then(([e]) => { throw e as Error; });
  failed.catch(() => undefined);
  return {
    put: async (s: string) => { if (!out.write(s)) await Promise.race([once(out, 'drain'), failed]); },
    end: async () => { out.end(); await Promise.race([once(out, 'close'), failed]); },
    drop: () => { out.destroy(); },
  };
}

export interface Written { messages: number; hidden: number; missing: number }

export async function writeConversation(ctx: Ctx, c: ConversationInfo, dir: string, o: { mask: boolean; original: boolean; signal: AbortSignal }): Promise<Written> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const agent = c.agent === 'claude' ? 'Claude Code' : c.agent === 'codex' ? 'Codex' : c.agent ?? 'LazyWhale';
  const n: Written = { messages: 0, hidden: 0, missing: 0 };
  // Files: each once, under a name of its own.
  const names = new Map<string, string | null>(), used = new Set<string>();
  const fileOf = async (f: ConversationFile): Promise<string | null> => {
    const had = names.get(f.ref);
    if (had !== undefined) return had;
    o.signal.throwIfAborted();
    const ext = safeName(extname(f.name), 12).replace(/^-$/, ''), stem = safeName(f.name.slice(0, f.name.length - extname(f.name).length));
    let name = `${stem}${ext}`;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${stem}-${i}${ext}`;
    used.add(name.toLowerCase());
    mkdirSync(join(dir, 'files'), { recursive: true, mode: 0o700 });
    let to: string | null = `files/${name}`;
    // One that was deleted since must not stop the rest.
    try { await ctx.conversations.save(f.ref, join(dir, 'files', name)); } catch (e) { if (/ENOSPC/.test(String(e))) throw e; to = null; n.missing++; }
    names.set(f.ref, to);
    return to;
  };
  const fileJson = async (f: ConversationFile) => { const file = await fileOf(f); return { type: f.type, name: f.name, ...(file ? { file } : { missing: true }) }; };
  const fileMd = async (f: ConversationFile) => {
    const file = await fileOf(f), label = f.name.replace(/[[\]\\]/g, '\\$&');
    return file ? `${f.type === 'image' ? '!' : ''}[${label}](${encodeURI(file).replace(/[()#?]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)})` : ctx.tr('thisFileIsGone2', { label });
  };
  const blockJson = async (b: ConversationBlock) => (b.type === 'text' ? b : b.type === 'tool' ? { ...b, ...(b.images ? { images: await Promise.all(b.images.map(fileJson)) } : {}) } : fileJson(b));
  const blockMd = async (b: ConversationBlock): Promise<string> => {
    if (b.type === 'text') return b.text;
    if (b.type !== 'tool') return fileMd(b);
    const cut = (s: string) => (s.length > STEP ? `${s.slice(0, STEP)}\n${ctx.tr('allOfItIs')}` : s);
    const images: string[] = [];
    for (const f of b.images ?? []) images.push(await fileMd(f));
    return [`<details><summary>${html(`${b.name}${b.title ? `: ${oneLine(b.title)}` : ''}${b.failed ? ctx.tr('failed') : ''}`)}</summary>`, fenced(cut(b.input)), ...(b.output ? [fenced(cut(b.output))] : []), ...images, '</details>'].join('\n\n');
  };

  const md = writer(join(dir, 'conversation.md')), json = writer(join(dir, 'conversation.json'));
  try {
    const head = { format: FORMAT, id: numberOf(c), title: titleOf(ctx, c), source: c.source, agent: c.agent, created_at: c.createdAt, updated_at: c.updatedAt, about: c.about, result: c.result };
    await json.put(`${JSON.stringify(head, null, 2).slice(0, -2)},\n  "messages": [`);
    await md.put([`# ${oneLine(head.title, 300)}`, [
      c.task && ctx.tr('task', { id: head.id }), `- ${ctx.tr('with')}: ${agent}`, `- ${ctx.tr('time')}: ${localTime(c.createdAt)} – ${localTime(c.updatedAt)}`,
    ].filter(Boolean).join('\n'), ...(c.about ? [`## ${ctx.tr('goal')}`, c.about] : []), ...(c.result ? [`## ${ctx.tr('result')}`, c.result] : []), `## ${ctx.tr('conversation')}`].join('\n\n'));
    let was: ConversationMessage | undefined;
    for await (const page of ctx.conversations.read(c.id, { mask: o.mask, signal: o.signal })) {
      n.hidden += page.hidden;
      for (const m of page.messages) {
        o.signal.throwIfAborted();
        const content = [], text = [];
        for (const b of m.content) { content.push(await blockJson(b)); text.push(await blockMd(b)); }
        await json.put(`${n.messages ? ',' : ''}\n    ${JSON.stringify({ id: m.id, ...(m.part ? { part: m.part } : {}), role: m.role, created_at: m.createdAt, content })}`);
        const parts = [];
        if (was && m.part !== was.part) parts.push('---', ctx.tr('aNewConversationStarts'));
        // What the agent says in a row stands under one heading.
        if (!was || was.role !== m.role || was.part !== m.part || m.role === 'user') parts.push(`### ${m.role === 'user' ? ctx.tr('user') : m.role === 'note' ? ctx.tr('note') : agent}${localTime(m.createdAt) && ` · ${localTime(m.createdAt)}`}`);
        await md.put(`\n\n${[...parts, ...text].join('\n\n')}`);
        was = m; n.messages++;
      }
    }
    await json.put(`${n.messages ? '\n  ' : ''}]\n}\n`);
    await md.put('\n');
    await json.end(); await md.end();
  } catch (e) { md.drop(); json.drop(); throw e; }
  if (o.original) await ctx.conversations.original(c.id, join(dir, 'original'), { mask: o.mask, signal: o.signal });
  return n;
}

export interface Listed { id: string; title: string; source: string; agent: string | null; created_at: string; updated_at: string; folder: string; messages: number }

/** The files at the top: what is in here, how an AI should go about it, and the list. */
export function writeTop(ctx: Ctx, dir: string, list: Listed[], o: { mask: boolean; original: boolean }): void {
  const { tr } = ctx, mark = tr('hidden');
  const put = (name: string, text: string) => writeFileSync(join(dir, name), text, { mode: 0o600, flag: 'wx' });
  put('conversations.json', `${JSON.stringify({ format: 'lazywhale-export/1', created_at: new Date().toISOString(), secrets_hidden: o.mask, conversations: list }, null, 2)}\n`);
  put('CLAUDE.md', tr('readAgentsMdAgents'));
  put('AGENTS.md', tr('forTheAiReading', { mark }));
  put('README.md', tr('lazywhaleConversationExportConversation', { n: list.length, hasOriginal: !!o.original, format: FORMAT, mark, hasMask: !!o.mask, original: !!(o.original && !o.mask) }));
}
