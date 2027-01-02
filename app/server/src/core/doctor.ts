import { existsSync } from 'node:fs';
import type { DoctorCheck, DoctorReport, Status } from '@ws/shared';
import { config, rawConfig } from '../config.ts';
import { kv } from '../db.ts';
import { tr } from '../i18n.ts';
import { run } from '../sh.ts';
import { clip } from './classify.ts';
import { checkConfig } from './configSchema.ts';
import { CLAUDE } from './executors.ts';
import { choices } from './inUse.ts';
import { pluginList } from './plugins.ts';

/*
 * doctor: one report of how this LazyWhale is set up (GET /api/doctor, the Health block on /machine, scripts/doctor.sh).
 * The settings against their schema (core/configSchema.ts), what LazyWhale needs on this Mac (an AI that works, tmux), the
 * sign-in lines the status strip already shows (the workspace repo, GitHub, the connectors), and every plugin: running,
 * off, or failed, and why. Read-only and cheap.
 */

async function local(): Promise<DoctorCheck[]> {
  const [tmux, claude] = await Promise.all([
    run('tmux', ['-V'], { timeoutMs: 5000 }),
    existsSync(config.claude) ? run(config.claude, ['--version'], { timeoutMs: 10_000 }) : Promise.resolve(null),
  ]);
  const works = (await choices()).filter((c) => !c.problem);
  const multi = (await import('../secrets.ts')).unmatchedSecretFiles();
  const { INDEX_READ, indexSize } = await import('../memory.ts'), index = indexSize();
  return [
    ...(multi.length ? [{ level: 'warn' as const, text: `The secret check cannot match these files in ${config.secretsDir}: ${multi.map((f) => f.slice(config.secretsDir.length + 1)).join(', ')} (more than one line)`, fix: 'keep one value per file (one password or token each); the check then refuses any text that carries it' }] : []),
    // Any one of them is enough: an agent that is not here is no fault, having none at all is.
    ...(claude?.code === 0 ? [{ level: 'ok' as const, text: `Claude Code ${claude.stdout.trim().split(' ')[0]}` }]
      : claude ? [{ level: 'warn' as const, text: `Claude Code is here but does not start: ${clip((claude.stderr.trim() || `exit ${claude.code}`).replace(/\s+/g, ' '), 200)}`, fix: 'install it again in the setup guide (Settings → General)' }] : []),
    ...works.filter((c) => c.id !== CLAUDE).map((c) => ({ level: 'ok' as const, text: `${c.title}${c.model ? ` (${c.model})` : ''}: ready` })),
    ...(works.length ? [] : [{ level: 'bad' as const, text: 'No AI is connected: the main chat and tasks cannot work', fix: 'open the setup guide (Settings → General) and connect Codex, Claude Code or a model API' }]),
    ...(index.lines > INDEX_READ.lines || index.bytes > INDEX_READ.bytes ? [{ level: 'warn' as const, text: `The memory index MEMORY.md is too long (${index.lines} lines, ${Math.round(index.bytes / 1000)} KB): Claude Code does not read its end`, fix: `ask Claude to move lines of ${config.memory.dir}/MEMORY.md into topic files` }] : []),
    tmux.code === 0 ? { level: 'ok', text: tmux.stdout.trim() } : { level: 'bad', text: 'tmux is missing', fix: 'brew install tmux' },
  ];
}

export async function runDoctor(): Promise<DoctorReport> {
  const problems = checkConfig(rawConfig);
  const st = kv.get<Status>('status');
  const access: DoctorCheck[] = (st?.access ?? []).map((a) => ({ level: a.health.state === 'ok' ? 'ok' : a.health.state === 'bad' ? 'bad' : 'warn', text: `${a.name}: ${a.health.text}` }));
  const over: DoctorCheck[] = (st?.budget?.readings ?? []).filter((r) => r.overSince).map((r) => ({ level: 'warn', text: tr('doctor.overItsBudgetLimit', { id: r.id, value: r.value, unit: r.unit, limit: r.limit }) }));
  const checks = [...(await local().catch((e): DoctorCheck[] => [{ level: 'warn', text: `local checks failed: ${(e as Error).message}` }])), ...access, ...over];
  const plugins = pluginList().map((p) => ({
    id: p.id, name: p.name, state: p.state, core: p.core, why: p.state === 'running' ? null : p.error ?? (p.state === 'off' ? tr('doctor.turnedOffInThe') : null),
    tools: p.tools ?? [], cards: p.cards ?? [],
  }));
  const levels = [...problems.map((p) => (p.level === 'error' ? 'bad' : 'warn')), ...checks.map((c) => c.level), ...plugins.filter((p) => p.state === 'failed').map(() => 'bad')];
  return {
    configFile: config.configFile, observe: config.observe, config: problems, checks, plugins,
    bad: levels.filter((l) => l === 'bad').length, warn: levels.filter((l) => l === 'warn').length, at: new Date().toISOString(),
  };
}
