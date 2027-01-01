import { existsSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { L } from './i18n.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { run } from './sh.ts';
import { processesIn } from './ledger.ts';

/*
 * Build output of idle tasks.
 *
 * A task that waits (on you, on a reviewer, on a land) keeps its folder for days, and most of that folder is build
 * output: on 12-04 the open tasks held 82 GB, and the largest one was 16.5 GB of Maven `target/` in a 20 GB folder.
 * The source and the session's conversation are what a waiting task needs; the build can be made again.
 *
 * So: when every session of an open task has been quiet for `follow.buildIdleH` hours and no process runs in its
 * folder, the Maven `target/` folders in it are deleted (a folder named `target` next to a `pom.xml`), and since 12-10
 * the installed npm packages (`node_modules` next to a `package.json`: a 6 GB gwsc task folder had no `target`).
 * Only folders physically inside the task's own folder: `find` does not follow links, and each path is checked again.
 */

const STATES = ['sleeping', 'waiting', 'blocked', 'done'];

/**
 * What can be made again inside `dir`: Maven build folders (named `target`, next to a pom.xml) and installed npm
 * packages (`node_modules` next to a package.json, the outermost one; `npm ci` brings it back). Not under .git.
 */
export async function buildDirs(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const r = await run('find', [dir, '-maxdepth', '8', '-name', '.git', '-prune', '-o', '-type', 'd', '(', '-name', 'target', '-o', '-name', 'node_modules', ')', '-print', '-prune'], { timeoutMs: 120_000 });
  let root: string;
  try { root = realpathSync(dir); } catch { return []; }
  return r.stdout.split('\n').filter(Boolean).filter((p) => {
    if (!existsSync(join(dirname(p), p.endsWith('/target') ? 'pom.xml' : 'package.json'))) return false;
    try { return realpathSync(p).startsWith(root + '/'); } catch { return false; }
  });
}

const kbOf = async (path: string) => Number((await run('du', ['-sk', path], { timeoutMs: 120_000 })).stdout.split('\t')[0] || 0);

/** The open tasks whose sessions have all been quiet for `hours`. */
function idleTasks(hours: number): { id: string; workdir: string }[] {
  const before = new Date(Date.now() - hours * 3600_000).toISOString();
  return db.prepare(`SELECT id, workdir FROM tasks t WHERE resident = 0 AND workdir IS NOT NULL AND state IN (${STATES.map(() => '?').join(',')})
    AND EXISTS (SELECT 1 FROM sessions s WHERE s.task = t.id)
    AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.task = t.id AND (s.updated_at > ? OR s.state = 'working'))`).all(...STATES, before) as { id: string; workdir: string }[];
}

let busy = false;

/** One pass (every half hour). Returns what it freed, per task, in KB. */
export async function sweepBuilds(): Promise<{ task: string; kb: number; dirs: number }[]> {
  const hours = config.follow.buildIdleH;
  if (!hours || busy) return [];
  busy = true;
  const out: { task: string; kb: number; dirs: number }[] = [];
  try {
    for (const t of idleTasks(hours)) {
      const dirs = await buildDirs(t.workdir);
      if (!dirs.length) continue;
      // Something still runs from this folder (a local server, a build): its output stays.
      if ((await processesIn(t.workdir)).length) continue;
      let kb = 0, n = 0;
      for (const d of dirs) {
        const size = await kbOf(d);
        try { rmSync(d, { recursive: true, force: true }); kb += size; n++; } catch (e) { console.warn(`build sweep: ${d}`, (e as Error).message); }
      }
      if (!n) continue;
      out.push({ task: t.id, kb, dirs: n });
      const gb = (kb / 1048576).toFixed(1);
      // Written without taskEvent: it would count as activity on the task (its place under "Last updated").
      db.prepare('INSERT INTO events (task, kind, title, text, at) VALUES (?, ?, ?, ?, ?)').run(t.id, 'resource',
        L(`已清理可以重新生成的目录：${n} 个（Maven target、node_modules），共 ${gb} GB（会话已闲置 ${hours} 小时以上；源码未改动，需要时重新构建或运行 npm ci）`, `Deleted ${n} folder(s) that can be made again (Maven target, node_modules), ${gb} GB (its sessions were idle for over ${hours} h; the source is untouched: build again, or npm ci, when needed)`),
        null, new Date().toISOString());
    }
  } finally { busy = false; }
  return out;
}
