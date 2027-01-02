import { accessSync, constants, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GuideAgent, GuideState, GuideWork } from '@ws/shared';
import type { ExecutorCheck } from '@lazywhale/plugin-sdk';
import { config } from '../config.ts';
import { db, kv, now } from '../db.ts';
import { tr } from '../i18n.ts';
import { openers } from '../pages.ts';
import { childPath, run } from '../sh.ts';
import { accountsState, cancelSignIn, MAC, outsideAccounts, primaryId, startSignIn } from './accounts.ts';
import { claudeJson } from './accountUsage.ts';
import { CLAUDE_INSTALL, installAgent, installClaude, installing, packageOf, stopInstall } from './agentInstall.ts';
import { agentCheck, agentSignIn, agentSignOut, CLAUDE } from './executors.ts';
import { agentPlugins, pageOn, type AgentPlugin } from './extensions.ts';
import { choices, chosen, settle, signedOut } from './inUse.ts';
import { taskApi, taskApis } from './modelApis.ts';

/*
 * The setup guide (, plugins/guide): which coding agents are on this Mac, what each of them
 * still needs, and the one step that gives it. A user who starts LazyWhale for the first time sees it by itself; later
 * it is opened from Settings, and then shows what there is already. It decides nothing that Settings does not.
 */

const SEEN = 'guide.seen', AGAIN = 'guide.again', LEFT = 'guide.left';
/** Shown by itself: LazyWhale is new, nothing was asked of it yet, and the guide was neither finished nor left. */
export function firstRun(): boolean {
  if (config.observe || !pageOn('guide')) return false;
  if (kv.get(AGAIN)) return true;
  if (kv.get(SEEN)) return false;
  return !(db.prepare('SELECT EXISTS (SELECT 1 FROM tasks) OR EXISTS (SELECT 1 FROM dispatch) AS used').get() as { used: number }).used;
}
/** From the start, as on a new LazyWhale: until it is finished or left. Tasks, conversations and settings stay as they are. */
export const guideAgain = () => { if (!config.observe) kv.set(AGAIN, now()); };
export async function guideDone(): Promise<void> {
  if (config.observe) return;
  kv.set(SEEN, now()); kv.set(AGAIN, null);
  await settle(true);
  kv.set(LEFT, now());
  if (await anyAnswers()) kv.set(LEFT, null);
}

/** Whether anything here can do tasks: an agent, or a model API with the program that runs it. One on free models only once it is the one in use. */
export const anyWorks = async (): Promise<boolean> => (await choices()).some((c) => !c.problem && (!c.free || c.id === chosen()));
/** Whether anything here can answer in the main chat: that, or a model API alone. */
export const anyAnswers = async (): Promise<boolean> => taskApis().length > 0 || await anyWorks();
/** Whether a page that opens shows the guide: on a new LazyWhale, and when nothing here can answer (left like that, not again until something could). */
export async function guideFirst(): Promise<boolean> {
  if (firstRun()) return true;
  if (config.observe || !pageOn('guide')) return false;
  if (!await anyAnswers()) return !kv.get(LEFT);
  if (kv.get(LEFT)) kv.set(LEFT, null);
  return false;
}

// ----- git -----

/** macOS has a /usr/bin/git that only asks to be installed, so that one counts with the developer tools there. */
async function hasGit(): Promise<boolean> {
  for (const d of childPath.split(':')) {
    try { accessSync(join(d, 'git'), constants.X_OK); } catch { continue; }
    if (d !== '/usr/bin' || (await run('/usr/bin/xcode-select', ['-p'], { timeoutMs: 5000 })).code === 0) return true;
  }
  return false;
}
/** macOS asks the user itself, in a window of its own. */
export const installGit = async () => { await run('/usr/bin/xcode-select', ['--install'], { timeoutMs: 15_000 }); };

// ----- Claude Code -----

/**
 * A Claude Code nobody has opened yet asks for its colours first, in a terminal window the user does not look at.
 * Signed in, that is the one thing left of its own first start, so it is marked as done. Nothing else there is touched.
 */
export function pastFirstStart(file = claudeJson()): void {
  if (config.observe) return;
  let had: Record<string, unknown> = {};
  if (existsSync(file)) try { had = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { return; }
  if (!had || typeof had !== 'object' || Array.isArray(had) || 'hasCompletedOnboarding' in had) return;
  writeFileSync(`${file}.lazywhale`, JSON.stringify({ ...had, hasCompletedOnboarding: true }, null, 2), { mode: 0o600 });
  renameSync(`${file}.lazywhale`, file);
}

function claudeWork(): GuideWork | null {
  const i = installing(CLAUDE);
  if (i) return { doing: 'install', percent: i.percent, url: null, error: i.error };
  const s = accountsState().signIn;
  return s && s.again === MAC ? { doing: 'signIn', percent: null, url: s.url, error: s.error } : null;
}
async function claude(): Promise<GuideAgent> {
  const base: GuideAgent = { id: CLAUDE, title: 'Claude Code', plugin: null, state: 'install', version: null, tested: null, bytes: CLAUDE_INSTALL.bytes, command: CLAUDE_INSTALL.by, problem: null, who: null, free: false, canSignIn: true, work: claudeWork() };
  if (!existsSync(config.claude)) return base;
  const [v, who] = await Promise.all([run(config.claude, ['--version'], { timeoutMs: 20_000 }), outsideAccounts.status(primaryId())]);
  const version = /(\d+\.\d+\.\d+\S*)/.exec(v.stdout)?.[1] ?? null;
  if (v.code !== 0) return { ...base, state: 'problem', problem: tr('guide.doesNotStart', { why: (v.stderr || v.stdout).trim().slice(0, 200) }) };
  if (!who) return { ...base, version, state: 'problem', problem: tr('guide.didNotSay') };
  if (!who.signedIn) return { ...base, version, state: 'signIn' };
  pastFirstStart();
  // Signed in with no address: an API key or a cloud account of the user's company.
  return { ...base, version, state: 'ready', who: who.email };
}

// ----- the agents of plugins -----

/** Two agents of one plugin may be one program (OpenCode on an account, and on an API key): it is installed once, under the first one's name. */
const programOf = (a: AgentPlugin): string => agentPlugins().find((x) => x.plugin === a.plugin && !!x.install && x.install.version === a.install?.version)?.id ?? a.id;
async function pluginWork(a: AgentPlugin): Promise<GuideWork | null> {
  const i = installing(programOf(a));
  if (i) return { doing: 'install', percent: i.percent, url: null, error: i.error };
  if (!a.on) return null;
  const s = await agentSignIn(a.id, 'state').catch(() => null);
  return !s || s.state === 'idle' ? null : { doing: 'signIn', percent: null, url: s.url, error: s.state === 'failed' ? s.error ?? tr('guide.signInEnded') : null };
}
async function ofPlugin(a: AgentPlugin): Promise<GuideAgent> {
  const base: GuideAgent = {
    id: a.id, title: a.title, plugin: a.plugin, state: 'off', version: null, tested: a.install?.version ?? null, bytes: a.install ? packageOf(a.install).bytes : null, command: a.install?.command ?? null,
    problem: null, who: null, free: false, canSignIn: false, work: await pluginWork(a),
  };
  if (!a.on) return base;
  let c: ExecutorCheck;
  try { c = await agentCheck(a.id); } catch (e) { return { ...base, state: 'problem', problem: (e as Error).message }; }
  const signsIn = async () => !!await agentSignIn(a.id, 'state').catch(() => null);
  const at = { ...base, version: c.version ?? null, problem: c.ok ? null : c.problem ?? null };
  if (!c.ok) {
    // What one click cannot give is only said.
    if (c.need === 'install' || c.need === 'version') return { ...at, state: a.install ? c.need : c.need === 'install' ? 'none' : 'problem' };
    return c.need === 'signIn' ? { ...at, state: 'signIn', canSignIn: await signsIn() } : { ...at, state: 'problem' };
  }
  return { ...at, who: c.who ?? null, free: !!c.free, canSignIn: !!c.free && !c.who && await signsIn(), state: a.needsApi && !taskApi() ? 'needsApi' : 'ready' };
}

export async function guideState(): Promise<GuideState> {
  const [agents, git] = await Promise.all([Promise.all([claude(), ...agentPlugins().map(ofPlugin)]), hasGit()]);
  return { agents, git };
}
/** Only what goes on, so the page can ask each second: a whole look starts every agent once. */
export async function guideWork(): Promise<Record<string, GuideWork | null>> {
  return Object.fromEntries([[CLAUDE, claudeWork()], ...await Promise.all(agentPlugins().map(async (a) => [a.id, await pluginWork(a)] as const))]);
}

const agentOf = (id: string): AgentPlugin => {
  const a = agentPlugins().find((x) => x.id === id);
  if (!a) throw Object.assign(new Error(`No agent ${id}`), { code: 404 });
  return a;
};
export function guideInstall(id: string): void {
  if (id === CLAUDE) return installClaude(() => undefined);
  const a = agentOf(id);
  if (!a.install) throw Object.assign(new Error(`${id} cannot be installed from here`), { code: 400 });
  installAgent(programOf(a), a.install, a.dir, () => undefined);
}
/** `here`: the user sits at this Mac, so the page to sign in on may open in its browser. */
export async function guideSignIn(id: string, here: boolean): Promise<void> {
  if (config.observe) return;
  if (id === CLAUDE) { startSignIn(MAC, here); return; }
  agentOf(id);
  await agentSignIn(id, 'start');
  if (!here) return;
  for (let i = 0; i < 60; i++) {
    const s = await agentSignIn(id, 'state');
    if (!s || (s.state !== 'starting' && s.state !== 'open')) return;
    if (s.state === 'open') { if (!s.opened && s.url) await openers.browse(s.url); return; }
    await new Promise((r) => setTimeout(r, 250));
  }
}
export async function guideSignOut(id: string): Promise<void> { await agentSignOut(agentOf(id).id); signedOut(id); await settle(); }
export async function guideCancel(id: string): Promise<void> {
  const program = id === CLAUDE ? id : programOf(agentOf(id));
  if (installing(program)) return stopInstall(program);
  if (id === CLAUDE) { if (accountsState().signIn?.again === MAC) cancelSignIn(); return; }
  await agentSignIn(id, 'cancel');
}
