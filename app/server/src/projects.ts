import { accessSync, constants, existsSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Projects } from '@ws/shared';
import { config } from './config.ts';
import { tr } from './i18n.ts';
import { getSettings, keepProjects } from './settings.ts';

/*
 * The folder the user's projects are in (Settings → General; ~/lazywhale-workspace until they pick another one). It is
 * theirs: LazyWhale makes it when it is missing and puts nothing in it by itself. A task never works in a project
 * directly: it takes a git worktree of it into its own folder, told by `projectsRule` in every session's role, and its
 * branch stays in the project when the task ends. An AGENTS.md in the folder is read by every task.
 *
 * With `workspace.repo` in the config file there is no such folder: tasks are worktrees of that repo, which says itself
 * where its projects are.
 */

const shown = (p: string) => p.replace(config.home, '~');
const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
const inside = (p: string, dir: string) => p === dir || p.startsWith(dir + '/');

export const projectsDir = (): string => getSettings().projects || config.workspace.projects;

export function projects(): Projects {
  const own = config.workspace.own, path = own ? projectsDir() : config.workspace.repo;
  let problem: string | null = null;
  if (own) try { usable(path); } catch (e) { problem = (e as Error).message; }
  return { path: shown(path), first: shown(config.workspace.projects), fixed: !own, problem };
}

/** Made when it is missing; throws what is wrong with it. */
function usable(path: string) {
  try { mkdirSync(path, { recursive: true }); readdirSync(path); accessSync(path, constants.W_OK); }
  catch (e) { throw new Error(tr('projects.cannotBeUsed', { path: shown(path), why: (e as NodeJS.ErrnoException).code ?? String(e) })); }
}

/** Another folder for the projects; '' goes back to the first one. What is in the old one stays there. */
export function setProjects(said: string): Projects {
  const text = said.trim();
  if (!text) { keepProjects(''); return projects(); }
  const wide = text === '~' ? config.home : text.replace(/^~\//, config.home + '/');
  if (!wide.startsWith('/')) throw new Error(tr('projects.fullPath'));
  const path = resolve(wide), at = real(path);
  if (at === '/' || at === real(config.home)) throw new Error(tr('projects.tooWide'));
  if ([config.root, config.dataDir, config.workspace.taskRoot, config.workspace.repo].some((d) => inside(at, real(d)))) throw new Error(tr('projects.lazywhalesOwn'));
  usable(path);
  keepProjects(path === config.workspace.projects ? '' : path);
  return projects();
}

/** What a session is told about it. */
export function projectsRule(me: string): string {
  const dir = projectsDir();
  return `${me}'s projects are in ${dir}${existsSync(join(dir, 'AGENTS.md')) ? ' (read AGENTS.md there first)' : ''}. Never change one there directly: git -C ${dir}/<project> worktree add -b <branch> <this folder>/<project> <its main branch, fetched>, follow its AGENTS.md or CLAUDE.md, and commit; the branch outlives the task. New work worth keeping becomes a project there too (git init, a first commit, then a worktree). Without a remote there is no PR: ask with ask_user before you merge the branch into its main branch.`;
}
