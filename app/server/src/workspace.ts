import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';
import { L } from './i18n.ts';
import { run } from './sh.ts';

/*
 * The workspace repo (`workspace.repo`, by default ~/lazywhale-workspace) is required: every task session runs in
 * a git worktree of it and takes its CLAUDE.md, skills and agents from there. LazyWhale checks it at start and with every
 * status round. While it is not usable, the left column names it in red, no task starts (queued tasks stay queued),
 * and a start asked for by the user fails with what to fix.
 *
 *   problem   nothing can start: no folder, not a git checkout, or the base (`workspace.base`) is not in it
 *   warnings  tasks start, but something LazyWhale's prompts name is not in the base (nothing is named today)
 */

export interface WorkspaceCheck { ok: boolean; repo: string; base: string; problem: string | null; warnings: string[]; at: number }

const NEEDS: { path: string; what: () => string }[] = [];

let last: WorkspaceCheck | null = null;
const git = (args: string[]) => run('git', ['-C', config.workspace.repo, ...args], { timeoutMs: 15_000 });
const shown = (p: string) => p.replace(config.home, '~');

async function look(): Promise<WorkspaceCheck> {
  const { repo, base } = config.workspace;
  const fix = L('请在 ~/.config/lazywhale/lazywhale.json 中将 workspace.repo 设为你的工作区仓库，然后重启 LazyWhale', 'Set workspace.repo in ~/.config/lazywhale/lazywhale.json to your workspace checkout, then restart LazyWhale');
  const res = (problem: string | null, warnings: string[] = []): WorkspaceCheck => ({ ok: !problem, repo, base, problem, warnings, at: Date.now() });
  if (!existsSync(repo)) return res(L(`找不到工作区仓库：${shown(repo)} 不存在。${fix}。`, `The workspace repo is missing: ${shown(repo)} does not exist. ${fix}.`));
  if ((await git(['rev-parse', '--git-dir'])).code !== 0) return res(L(`${shown(repo)} 不是 git 仓库。${fix}。`, `${shown(repo)} is not a git checkout. ${fix}.`));
  if ((await git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`])).code !== 0) {
    return res(L(`${shown(repo)} 中没有 ${base}（任务的 worktree 从它切出）。请在那里运行 git fetch，或修改 workspace.base。`, `${shown(repo)} has no ${base} (task worktrees are cut from it). Run git fetch there, or change workspace.base.`));
  }
  const warnings: string[] = [];
  for (const n of NEEDS) if ((await git(['cat-file', '-e', `${base}:${n.path}`])).code !== 0) warnings.push(L(`${base} 中没有${n.what()}`, `${base} lacks ${n.what()}`));
  return res(null, warnings);
}

/** Checks now (at most once every 20 s) and keeps the result for `workspace()`. */
export async function checkWorkspace(force = false): Promise<WorkspaceCheck> {
  if (!force && last && Date.now() - last.at < 20_000) return last;
  last = await look().catch((e): WorkspaceCheck => ({ ok: false, repo: config.workspace.repo, base: config.workspace.base, problem: String((e as Error).message ?? e), warnings: [], at: Date.now() }));
  return last;
}

/** The command a review task runs: the workspace's own review skill (a `.claude/skills/<name>` that ends in code-review), else Claude Code's. */
export function reviewSkill(): string {
  let own: string | undefined;
  try { own = readdirSync(join(config.workspace.repo, '.claude/skills')).sort().find((n) => /code-review$/.test(n)); } catch { /* no skills folder */ }
  return `/${own ?? 'code-review'}`;
}

/** The last check, or null before the first one. */
export const workspace = () => last;

/** Throws what to fix when no task can start. Looks again first, so a repo cloned a moment ago counts. */
export async function requireWorkspace() {
  const w = last?.ok ? last : await checkWorkspace(true);
  if (!w.ok) throw new Error(w.problem!);
}
