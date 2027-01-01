import { execFile } from 'node:child_process';
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { definePlugin, PluginError, type ConversationInfo, type PluginContext } from '@lazywhale/plugin-sdk';
import { folderOf, localTime, numberOf, titleOf, writeConversation, writeTop, type Listed } from './write.ts';

/*
 * Exports kept conversations as a zip in the Downloads folder. LazyWhale reads them and
 * hides what looks like a password; this plugin only writes the files. The page says which conversations and polls
 * nothing: every change is told with ctx.changed(). Nothing leaves the computer.
 */

interface Job { stage: 'write' | 'zip'; done: number; total: number; title: string }
interface Last { name: string; bytes: number; conversations: number; hidden: number; missing: number; /** The titles of those that could not be read. */ failed: string[]; /** Downloads could not be written, so it is in the plugin's own folder. */ own: boolean; gone?: boolean }
interface Check { done: number; total: number; found: number; /** How many could not be read. */ failed: number }

let ctx: PluginContext;
let job: (Job & { stop: AbortController }) | null = null;
let last: (Last & { file: string }) | null = null;
let failure: string | null = null;
let check: (Check & { stop: AbortController; key: string; /** The conversations as they were then. */ of: Set<string> }) | null = null;
/** What a check found, for as long as the conversation stays as it is. */
const found = new Map<string, number>();
const seen = (c: ConversationInfo) => `${c.id} ${c.updatedAt} ${c.bytes}`;

// At most a few times a second: a page that is open reads the state again on each.
let told = 0, later: NodeJS.Timeout | undefined;
const tell = (now = false) => {
  const wait = now ? 0 : told + 300 - Date.now();
  if (wait <= 0) { clearTimeout(later); later = undefined; told = Date.now(); ctx.changed(); } else later ??= setTimeout(() => { later = undefined; told = Date.now(); ctx.changed(); }, wait);
};

async function pick(ids: unknown): Promise<ConversationInfo[]> {
  if (!Array.isArray(ids) || !ids.length || !ids.every((i) => typeof i === 'string')) throw new PluginError(ctx.l('请先选择要导出的对话', 'Choose the conversations to export first'));
  const want = new Set(ids as string[]), all = (await ctx.conversations.list()).filter((c) => want.has(c.id));
  if (!all.length) throw new PluginError(ctx.l('没有找到这些对话', 'These conversations were not found'), 404);
  return all;
}

const run = (cmd: string, args: string[], o: { cwd?: string; signal?: AbortSignal } = {}) => new Promise<void>((ok, bad) => { execFile(cmd, args, { ...o, env: { PATH: '/usr/bin:/bin', LC_ALL: 'en_US.UTF-8' }, maxBuffer: 4e6 }, (e, _out, err) => (e ? bad(o.signal?.aborted ? o.signal.reason as Error : new Error(err.trim() || e.message)) : ok())); });

/** Puts the zip in Downloads under a name that is free. Null: that folder may not be written. */
function toDownloads(zip: string, stem: string): string | null {
  const dir = join(homedir(), 'Downloads');
  for (let i = 1; i < 1000; i++) {
    const to = join(dir, `${stem}${i > 1 ? ` (${i})` : ''}.zip`);
    try { copyFileSync(zip, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE); chmodSync(to, 0o600); return to; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      if (code === 'ENOSPC') { rmSync(to, { force: true }); throw e; }
      ctx.log.warn(`the Downloads folder cannot be written: ${code}`);
      return null;
    }
  }
  return null;
}

async function exportAll(list: ConversationInfo[], o: { mask: boolean; original: boolean }, j: Job, signal: AbortSignal): Promise<void> {
  const work = mkdtempSync(join(ctx.dataDir, 'work-')), stem = `LazyWhale-${localTime(new Date().toISOString()).slice(0, 10)}`;
  try {
    const top = join(work, stem), used = new Set<string>(), listed: Listed[] = [], failed: string[] = [];
    let hidden = 0, missing = 0;
    mkdirSync(join(top, 'conversations'), { recursive: true, mode: 0o700 });
    for (const c of list) {
      signal.throwIfAborted();
      j.title = titleOf(ctx, c); tell();
      let folder = folderOf(ctx, c);
      for (let i = 2; used.has(folder.toLowerCase()); i++) folder = `${folderOf(ctx, c)} ${i}`;
      used.add(folder.toLowerCase());
      try {
        const n = await writeConversation(ctx, c, join(top, 'conversations', folder), { ...o, signal });
        hidden += n.hidden; missing += n.missing;
        listed.push({ id: numberOf(c), title: titleOf(ctx, c), source: c.source, agent: c.agent, created_at: c.createdAt, updated_at: c.updatedAt, folder: `conversations/${folder}`, messages: n.messages });
      } catch (e) {
        // One that cannot be read must not lose the others; a full disk or a stop ends it all.
        if (signal.aborted || /ENOSPC/.test(String(e))) throw e;
        ctx.log.error(e);
        rmSync(join(top, 'conversations', folder), { recursive: true, force: true });
        failed.push(titleOf(ctx, c));
      }
      j.done++;
    }
    if (!listed.length) throw new Error(ctx.l('这些对话都未能读取', 'None of these conversations could be read'));
    writeTop(ctx, top, listed, o);
    j.stage = 'zip'; j.title = ''; tell(true);
    const zip = join(work, 'out.zip');
    // Not /usr/bin/zip or ditto: theirs does not say that names are UTF-8, and other systems then garble Chinese ones.
    await run('/usr/bin/bsdtar', ['-c', '--format', 'zip', '--options', 'zip:hdrcharset=UTF-8', '--no-xattrs', '--no-mac-metadata', '-f', zip, stem], { cwd: work, signal });
    chmodSync(zip, 0o600);
    signal.throwIfAborted();
    let file = toDownloads(zip, stem);
    const own = !file;
    if (!file) { mkdirSync(join(ctx.dataDir, 'exports'), { recursive: true, mode: 0o700 }); file = join(ctx.dataDir, 'exports', `${stem}-${Date.now().toString(36)}.zip`); renameSync(zip, file); }
    last = { file, name: basename(file), bytes: statSync(file).size, conversations: listed.length, hidden, missing, failed, own };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

const said = (e: unknown) => (/ENOSPC/.test(String(e)) ? ctx.l('磁盘空间不足，没有导出。', 'The disk is full; nothing was exported.') : ctx.l(`导出失败：${e instanceof Error ? e.message : String(e)}`, `Not exported: ${e instanceof Error ? e.message : String(e)}`));
const state = () => ({
  job: job && { stage: job.stage, done: job.done, total: job.total, title: job.title },
  last: last && { name: last.name, bytes: last.bytes, conversations: last.conversations, hidden: last.hidden, missing: last.missing, failed: last.failed, own: last.own, gone: !existsSync(last.file) },
  failure,
  check: check && { key: check.key, done: check.done, total: check.total, found: check.found, failed: check.failed },
});

export default definePlugin({
  activate(c) {
    ctx = c;
    // What an export that was cut off left behind.
    for (const f of readdirSync(c.dataDir)) if (f.startsWith('work-')) rmSync(join(c.dataDir, f), { recursive: true, force: true });
    c.commands.handle('state', state);
    // Looks for passwords in the conversations picked, in the background; `key` says for which pick the answer is.
    // An empty choice only stops it.
    c.commands.handle<{ ids?: unknown; key?: unknown }>('check', async (a) => {
      if (Array.isArray(a.ids) && !a.ids.length) { check?.stop.abort(); check = null; return state(); }
      const list = await pick(a.ids), stop = new AbortController();
      if (check && check.key === String(a.key ?? '') && !check.stop.signal.aborted && !check.failed && list.every((t) => check!.of.has(seen(t)))) return state();
      check?.stop.abort();
      const me = check = { key: String(a.key ?? ''), done: 0, total: list.length, found: 0, failed: 0, stop, of: new Set(list.map(seen)) };
      void (async () => {
        for (const t of list) {
          let n = found.get(seen(t));
          if (n === undefined) {
            n = 0;
            try { for await (const p of c.conversations.read(t.id, { signal: stop.signal })) { stop.signal.throwIfAborted(); n += p.hidden; } found.set(seen(t), n); } catch (e) { if (stop.signal.aborted) return; c.log.warn(String(e)); me.failed++; }
          }
          me.found += n; me.done++; tell(me.done === me.total);
        }
      })();
      return state();
    });
    c.commands.handle<{ ids?: unknown; mask?: unknown; original?: unknown }>('start', async (a) => {
      if (job) throw new PluginError(c.l('正在导出，请等待完成或先取消', 'An export is running; wait for it or cancel it'), 409);
      const stop = new AbortController(), me = job = { stage: 'write' as const, done: 0, total: 0, title: '', stop } as Job & { stop: AbortController };
      last = null; failure = null;
      let list: ConversationInfo[];
      try { list = await pick(a.ids); } catch (e) { job = null; throw e; }
      me.total = list.length;
      void exportAll(list, { mask: a.mask !== false, original: a.original === true }, me, stop.signal)
        .catch((e) => { if (!stop.signal.aborted) { c.log.error(e); failure = said(e); } })
        .finally(() => { job = null; tell(true); });
      return state();
    });
    c.commands.handle('cancel', () => { job?.stop.abort(new Error('cancelled')); return state(); });
    // Only the file just made: the page cannot name another.
    c.commands.handle('reveal', async () => {
      if (!last || !existsSync(last.file)) throw new PluginError(c.l('这个文件已不存在', 'This file is gone'), 404);
      await run('/usr/bin/open', ['-R', last.file]);
      return {};
    });
    // Read: the page asks again for the next one. The file stays.
    c.commands.handle('clear', () => { last = null; failure = null; return state(); });
  },
  deactivate() { job?.stop.abort(new Error('stopped')); check?.stop.abort(); clearTimeout(later); },
});
