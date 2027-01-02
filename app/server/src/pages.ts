import { execFile } from 'node:child_process';
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import type { TaskPage } from '@ws/shared';
import { config } from './config.ts';
import { db } from './db.ts';

/*
 * The web pages a task made for the user (a report, a draft to look at), shown on its overview. They are files on this
 * Mac in one fixed folder, `<pagesDir>/<task>-<name>/index.html` with the images beside it, so they outlive the task's
 * own folder. A page belongs to the task its folder is named after: nothing has to be registered. A page that is only
 * in the task's folder counts when the session named it (a report, its last words).
 *
 * LazyWhale never serves them: a page's script would then run at LazyWhale's own address, where the Approve buttons are.
 * They open as files, in the user's browser.
 */

const HTML = /\.html?$/i;
/** Most a page's folder may hold to be copied: a report with its pictures and a video or two. */
const MAX_COPY = 500 * 1024 * 1024;
const MAX_LISTED = 40;

const inside = (p: string, dir: string) => { const r = relative(dir, p); return !!r && r !== '..' && !r.startsWith(`..${sep}`) && !r.startsWith(sep); };
const real = (p: string) => { try { return realpathSync(p); } catch { return null; } };

const titles = new Map<string, { at: number; title: string }>();
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
/** What the page calls itself, read from its first 16 KB; else its folder's name. */
function titleOf(file: string, mtimeMs: number, fallback: string): string {
  const had = titles.get(file);
  if (had?.at === mtimeMs) return had.title || fallback;
  let title = '';
  try {
    const fd = openSync(file, 'r'), b = Buffer.alloc(16_384);
    try { title = /<title[^>]*>([^<]*)<\/title>/i.exec(b.toString('utf8', 0, readSync(fd, b, 0, b.length, 0)))?.[1] ?? ''; } finally { closeSync(fd); }
  } catch { /* gone, or not readable */ }
  title = title.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITY[e]!).replace(/\s+/g, ' ').trim().slice(0, 160);
  if (titles.size > 2000) titles.clear();
  titles.set(file, { at: mtimeMs, title });
  return title || fallback;
}

const page = (file: string, name: string): TaskPage | null => {
  try { const s = statSync(file); return s.isFile() ? { path: file, title: titleOf(file, s.mtimeMs, name), at: s.mtime.toISOString() } : null; } catch { return null; }
};
const entries = (dir: string) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

/** M-5 and M-5-report are task M-5's; M-51 is not. */
const ownerOf = (name: string, task: string) => name === task || name.startsWith(`${task}-`) || (HTML.test(name) && name.replace(HTML, '') === task);
const nameOf = (name: string, task: string) => name.replace(HTML, '').slice(task.length + 1).replace(/[-_]+/g, ' ') || name;

/** Page files in the task's own folder that its session named. */
function named(task: string, workdir: string): string[] {
  const dir = real(workdir);
  if (!dir) return [];
  const texts = [
    ...(db.prepare("SELECT title || ' ' || COALESCE(text, '') || ' ' || COALESCE(url, '') AS t FROM events WHERE task = ? ORDER BY id DESC LIMIT 300").all(task) as { t: string }[]),
    ...(db.prepare('SELECT body AS t FROM results WHERE task = ? ORDER BY id DESC LIMIT 100').all(task) as { t: string }[]),
  ];
  const out = new Set<string>();
  for (const { t } of texts) {
    if (!/\.html?/i.test(t)) continue;
    for (const m of t.matchAll(/(?:file:\/\/)?(\/[^\s"'`<>()[\]，。；）]+?\.html?)(?![\w.])/gi)) {
      let p = m[1]!;
      if (m[0].startsWith('file:')) try { p = decodeURIComponent(p); } catch { /* as written */ }
      const r = real(p);
      if (r && inside(r, dir)) out.add(r);
    }
  }
  return [...out];
}

/** The task's pages, the newest first. A folder's other pages follow its first one. */
export function pagesOf(task: string, workdir?: string | null): TaskPage[] {
  const groups: TaskPage[][] = [];
  const root = real(config.pagesDir);
  for (const e of root ? entries(root) : []) {
    if (!ownerOf(e.name, task)) continue;
    const at = join(root!, e.name);
    if (e.isFile() && HTML.test(e.name)) { const p = page(at, nameOf(e.name, task)); if (p) groups.push([p]); continue; }
    if (!e.isDirectory()) continue;
    const files = entries(at).filter((f) => f.isFile() && HTML.test(f.name)).map((f) => f.name)
      .sort((a, b) => Number(/^index\./i.test(b)) - Number(/^index\./i.test(a)) || a.localeCompare(b));
    const list = files.flatMap((f) => page(join(at, f), /^index\./i.test(f) ? nameOf(e.name, task) : `${nameOf(e.name, task)} · ${f.replace(HTML, '')}`) ?? []);
    if (list.length) groups.push(list);
  }
  if (workdir) for (const f of named(task, workdir)) {
    const p = page(f, basename(dirname(f)));
    // A copy of it is kept already (keepPage).
    if (p && !groups.some((g) => g.some((k) => k.title === p.title))) groups.push([p]);
  }
  const newest = (g: TaskPage[]) => g.reduce((a, p) => (p.at > a ? p.at : a), '');
  return groups.sort((a, b) => newest(b).localeCompare(newest(a))).flat().slice(0, MAX_LISTED);
}

const size = (p: string): number => { const s = lstatSync(p); return s.isDirectory() ? entries(p).reduce((n, e) => n + size(join(p, e.name)), 0) : s.size; };

/**
 * Keeps a page its session hands over, and says where. One in the pages folder stays where it is. One in the task's own
 * folder is copied out, with everything beside it when it has a folder to itself, since that folder is deleted with the
 * task. Links in it are not followed: one could bring a file from anywhere. Throws, in words for the session.
 */
export function keepPage(task: string, workdir: string | null, path: string): string {
  const file = path.startsWith('/') ? real(path) : workdir ? real(resolve(workdir, path)) : null;
  if (!file || !HTML.test(file) || !statSync(file).isFile()) throw new Error(`There is no .html file at ${path}.`);
  mkdirSync(config.pagesDir, { recursive: true, mode: 0o700 });
  const root = real(config.pagesDir)!, work = workdir ? real(workdir) : null;
  if (inside(file, root)) {
    if (!ownerOf(relative(root, file).split(sep)[0]!, task)) throw new Error(`That page belongs to another task. Put this task's pages in ${join(config.pagesDir, `${task}-<short name>`)}/index.html.`);
    return file;
  }
  if (!work || !inside(file, work)) throw new Error(`Put the page in the task's folder, or in ${join(config.pagesDir, `${task}-<short name>`)}/index.html, and call this again.`);
  const dir = dirname(file), index = /^index\.html?$/i.test(basename(file));
  // A folder with a repo in it, or the task's folder itself, is not the page's own.
  const own = dir !== work && !existsSync(join(dir, '.git')) && !existsSync(join(dir, 'package.json'));
  const stem = (index ? (own ? basename(dir) : 'page') : basename(file, extname(file))).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'page';
  const name = stem === task || stem.startsWith(`${task}-`) ? stem : `${task}-${stem}`;
  const to = join(root, name);
  if (own && size(dir) > MAX_COPY) throw new Error(`The folder ${dir} is too big to keep beside the page. Put only what the page needs in a folder of its own.`);
  mkdirSync(to, { recursive: true, mode: 0o700 });
  if (own) cpSync(dir, to, { recursive: true, force: true, filter: (s) => !lstatSync(s).isSymbolicLink() && !/^(node_modules|\.git)$/.test(basename(s)) });
  else cpSync(file, join(to, basename(file)), { force: true });
  return join(to, basename(file));
}

export const openers = { /** Shown in Finder. */ reveal: (file: string) => new Promise<void>((ok, bad) => { execFile('open', ['-R', file], (e) => (e ? bad(e) : ok())); }), /** A web page, in the user's browser. */ browse: (url: string) => new Promise<void>((ok, bad) => { if (!url.startsWith('https://')) return bad(new Error('not a web page')); execFile('open', [url], (e) => (e ? bad(e) : ok())); }), run: (file: string) => new Promise<void>((ok, bad) => { execFile('open', [file], (e) => (e ? bad(e) : ok())); }) };

/** Opens one of the task's listed pages in the user's browser. False: it is not one of them (or is gone). */
export async function openPage(task: string, workdir: string | null, path: string): Promise<boolean> {
  if (!pagesOf(task, workdir).some((p) => p.path === path)) return false;
  await openers.run(path);
  return true;
}
