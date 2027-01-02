import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.ts';
import { run } from '../sh.ts';

/*
 * The workspace's own `.claude/scripts/harness-version`, which the server runs to name what drives a session. A session
 * can change the copy in its worktree, and a server that ran that one would do for it what the session may not do itself.
 * So the worktree's copy is never run: the `.claude/scripts` of the workspace's base branch is taken out of git into the
 * data folder, once per commit, and run from there with the worktree as an argument.
 */
const SCRIPTS = '.claude/scripts', NAME = 'harness-version';
const isFile = (p: string) => { try { return lstatSync(p).isFile(); } catch { return false; } };

/** The script to run for this worktree; null when the worktree or the base branch has none. */
export async function harnessScript(cwd: string): Promise<string | null> {
  if (!existsSync(join(cwd, SCRIPTS, NAME))) return null;
  const { repo, base } = config.workspace;
  const r = await run('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`], { timeoutMs: 10_000 });
  const commit = r.stdout.trim();
  if (r.code !== 0 || !/^[0-9a-f]{40,64}$/.test(commit)) return null;
  const all = join(config.dataDir, 'workspace-scripts'), dir = join(all, commit), script = join(dir, SCRIPTS, NAME);
  if (!existsSync(dir)) {
    mkdirSync(all, { recursive: true, mode: 0o700 });
    const tmp = mkdtempSync(join(all, 'new-')), tar = join(tmp, 'scripts.tar');
    try {
      const a = await run('git', ['-C', repo, 'archive', '--format=tar', '-o', tar, commit, SCRIPTS], { timeoutMs: 20_000 });
      if (a.code !== 0 || (await run('tar', ['-xf', tar, '-C', tmp], { timeoutMs: 20_000 })).code !== 0) return null;
      rmSync(tar);
      if (!existsSync(dir)) renameSync(tmp, dir);
      for (const old of readdirSync(all)) if (old !== commit && !old.startsWith('new-')) rmSync(join(all, old), { recursive: true, force: true });
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  return isFile(script) ? script : null;
}
