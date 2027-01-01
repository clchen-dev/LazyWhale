import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { HeavyRun, HeavyView } from '@ws/shared';
import { config } from '../../config.ts';
import { L } from '../../i18n.ts';
import { commandAt, tokens } from '../../core/gateHarden.ts';
import { simpleCommands } from '../../core/shellParts.ts';
import { getSettings } from '../../settings.ts';

/*
 * Builds and test runs take turns.
 *
 * What slows the machine down is not how many Claude sessions are awake but how many of them compile or run tests at
 * the same moment, each in its own worktree. The limit on review tasks stood in for that and missed both ways: a
 * sleeping review woken by a message ran beside another one (2026-11-24, M-412 and M-460), and code tasks were never
 * counted. So the limit is on the runs themselves:
 *   - scripts/lazywhale-heavy is the line: a run takes a ticket (a file in dataDir/heavy), waits until it is among the
 *     first N, runs, and leaves a note in done/. It works without the server, so a restart never stops or frees a run.
 *   - the gate refuses a build or test command a task session runs directly and tells it the same command through the
 *     line (`unqueued`), like a push that does not name its branch.
 *   - this file writes N for the script (the "heavy runs at once" setting), shows the line on the page, and tells a
 *     session at rest that its run ended (`poll`): a run started detached outlives the turn that started it.
 * What is started through another program is not read: a tool with a lock of its own keeps its own line.
 */

export const DIR = join(config.dataDir, 'heavy');
const DONE = join(DIR, 'done');
/** The line's script, by its full path: a session's shell has no LazyWhale folder on its PATH. */
export const SCRIPT = resolve(import.meta.dirname, '..', '..', '..', '..', '..', 'scripts', 'lazywhale-heavy');

// ---------- which commands are heavy ----------

const MVN = new Set(['compile', 'test-compile', 'test', 'package', 'verify', 'install', 'integration-test']);
/** An npm, yarn or pnpm script that builds or tests: "test", "build:prod", "test-ci", "e2e". Not "lint", "start", "install". */
const SCRIPT_NAME = /(^|[:_.-])(tests?|build|e2e|karma|jest|cypress|playwright|compile)([:_.-]|$)/;
const base = (w: string) => w.split('/').pop()!.replace(/\.(cmd|bat|sh)$/, '');

/** Shell words of one simple command: is it a build or a test run started directly? */
export function isHeavy(t: string[]): boolean {
  const at = commandAt(t);
  if (at < 0 || at >= t.length) return false;
  const after = t.slice(at + 1);
  if (after.some((w) => w === '--help' || w === '--version')) return false;
  let p = base(t[at]!);
  // Its words that are not options or redirections. An option's value stays in ("-pl core"): it is rarely a goal's name.
  let rest = after.filter((w) => !w.startsWith('-') && !/^\d*[<>&]/.test(w));
  // A package runner in front: `npx ng test`, `yarn exec jest`.
  if (['npx', 'bunx', 'pnpx'].includes(p) && rest.length) { p = base(rest[0]!); rest = rest.slice(1); }
  else if (['npm', 'yarn', 'pnpm', 'bun'].includes(p) && ['exec', 'dlx', 'x'].includes(rest[0] ?? '') && rest[1]) { p = base(rest[1]); rest = rest.slice(2); }
  if (/^python[\d.]*$/.test(p)) { const m = after.indexOf('-m'); return m >= 0 && ['pytest', 'unittest', 'tox'].includes(after[m + 1] ?? ''); }
  switch (p) {
    case 'mvn': case 'mvnw': case 'mvnd': return rest.some((w) => MVN.has(w) || /^(surefire|failsafe):/.test(w));
    case 'gradle': case 'gradlew': return rest.some((w) => /^(build|test|check|assemble|compile\w*|\w*Test)$/.test(w.split(':').pop()!));
    case 'ng': return ['test', 'build', 'e2e'].includes(rest[0] ?? '');
    case 'npm': case 'yarn': case 'pnpm': case 'bun': {
      if (rest[0] === 'test' || (p === 'npm' && rest[0] === 't')) return true;
      const script = rest[0] === 'run' || rest[0] === 'run-script' ? rest[1] : p === 'npm' ? undefined : rest[0];
      return !!script && SCRIPT_NAME.test(script);
    }
    case 'jest': case 'vitest': case 'mocha': case 'karma': case 'pytest': case 'py.test': case 'tox': return true;
    case 'playwright': return rest[0] === 'test';
    case 'cypress': return rest[0] === 'run';
    default: return false;
  }
}

/** The first build or test run in a command line that does not go through the line, as it is written there. */
export function unqueued(shell: string): string | null {
  for (const part of simpleCommands(shell)) if (isHeavy(tokens(part))) return part;
  return null;
}

/** What the session is told: why, and the same command through the line. */
export function refusal(shell: string, task: string): string | null {
  const part = unqueued(shell);
  if (!part) return null;
  const front = `${SCRIPT} --task ${task} --`;
  // The command as the session wrote it, with the line put in front of the heavy part only.
  const again = shell.includes(part) ? shell.replace(part, () => `${front} ${part}`) : `${front} ${part}`;
  return `LazyWhale rule: builds and test runs on this Mac take turns (at most ${getSettings().heavyLimit} at a time), so that tasks do not slow each other and the machine down. This command starts one directly: ${part.slice(0, 160)}
Run it through the line instead, by putting "${front}" in front of the build or test command:
${again.slice(0, 1200)}
It waits for its turn, runs the command and exits with the command's exit code; what it prints is the command's own output. If the wait and the run together may take longer than your command timeout, start it in the background with its output in a log file and read the log when it ends: LazyWhale tells you when it has ended if you are at rest by then.`;
}

// ---------- the line, as the script keeps it ----------

interface Ticket { name: string; task: string | null; cmd: string; cwd: string; pid: number; at: string; startedAt: string | null; endedAt?: string; code?: number }
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const read = (dir: string): Ticket[] => {
  let names: string[] = [];
  try { names = readdirSync(dir).filter((f) => /^\d+-\d+\.json$/.test(f)).sort(); } catch { return []; }
  const out: Ticket[] = [];
  for (const name of names) { try { out.push({ ...(JSON.parse(readFileSync(join(dir, name), 'utf8')) as Omit<Ticket, 'name'>), name }); } catch { /* being written */ } }
  return out;
};

/** The runs in line whose process is still there, oldest first. */
export function line(): Ticket[] {
  return read(DIR).filter((t) => { if (alive(t.pid)) return true; try { unlinkSync(join(DIR, t.name)); } catch { /* gone */ } return false; });
}

const isTask = (name: string | null): name is string => !!name && /^M-\d+$/.test(name);
export function view(): HeavyView {
  const limit = getSettings().heavyLimit;
  const run = (t: Ticket): HeavyRun => ({ task: isTask(t.task) ? t.task : null, cmd: t.cmd.slice(0, 200), since: t.startedAt ?? t.at });
  const l = line();
  return { limit, running: l.filter((t, i) => i < limit && t.startedAt).map(run), waiting: l.filter((t, i) => i >= limit || !t.startedAt).map(run) };
}

/** What LazyWhale does around a run that ended; replaced in tests. */
export const outside = {
  /** Is the task open, and has its session been at rest since before `since` (so it did not see the run end)? */
  missed: async (id: string, since: number): Promise<boolean> => {
    const t = await import('../../tasks.ts');
    const r = t.getTask(id);
    if (!r || !['running', 'waiting', 'sleeping'].includes(r.state)) return false;
    const ss = (await import('../../sessions.ts')).sessionsForTask(id);
    return ss.length > 0 && ss.every((x) => x.state !== 'working' && Date.parse(x.updatedAt) <= since);
  },
  event: async (task: string, title: string, text: string | null): Promise<void> => { (await import('../../tasks.ts')).taskEvent(task, 'state', title, text); },
  tell: async (task: string, text: string): Promise<void> => { await (await import('../../tasks.ts')).sendToTask(task, text, { fromWhale: true }); },
};

/**
 * Every few seconds: the limit goes where the script reads it, and each run that ended is taken from done/. Its
 * session is told when it was at rest before the run ended: it started the run detached and its turn was over, so
 * nothing else would tell it. A session that was still in its turn watched the run itself.
 */
export async function poll(): Promise<number> {
  mkdirSync(DONE, { recursive: true });
  const limit = String(getSettings().heavyLimit);
  let had = '';
  try { had = readFileSync(join(DIR, 'limit'), 'utf8').trim(); } catch { /* first time */ }
  if (had !== limit) writeFileSync(join(DIR, 'limit'), `${limit}\n`);
  let told = 0;
  for (const d of read(DONE)) {
    try { unlinkSync(join(DONE, d.name)); } catch { continue; }
    const ended = Date.parse(d.endedAt ?? '');
    if (!isTask(d.task) || !Number.isFinite(ended) || Date.now() - ended > 6 * 3600_000) continue;
    if (!(await outside.missed(d.task, ended).catch(() => false))) continue;
    const mins = Math.max(1, Math.round((ended - Date.parse(d.startedAt ?? d.at)) / 60_000));
    const how = d.code === 0 ? L('成功', 'passed') : L(`失败（exit ${d.code}）`, `failed (exit ${d.code})`);
    await outside.event(d.task, L(`它排队执行的命令已结束：${how}`, `Its run in the line ended: ${how}`), d.cmd.slice(0, 300)).catch(() => undefined);
    await outside.tell(d.task, `LazyWhale: your run through lazywhale-heavy has ended with exit code ${d.code} after about ${mins} min: ${d.cmd.slice(0, 300)}
(started in ${d.cwd}). Read its output (the log file it wrote) and carry on from where the task stands: fix and run again if it failed, go on with the next step if it passed.`).catch(() => undefined);
    told++;
  }
  return told;
}
