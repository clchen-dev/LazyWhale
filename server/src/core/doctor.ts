import { existsSync } from 'node:fs';
import type { DoctorCheck, DoctorReport, Status } from '@ws/shared';
import { config, rawConfig } from '../config.ts';
import { kv } from '../db.ts';
import { L } from '../i18n.ts';
import { run } from '../sh.ts';
import { checkConfig } from './configSchema.ts';
import { pluginList } from './plugins.ts';

/*
 * doctor: one report of how this LazyWhale is set up (GET /api/doctor, the Health block on /machine, scripts/doctor.sh).
 * The settings against their schema (core/configSchema.ts), what LazyWhale needs on this Mac (Claude Code, tmux), the
 * sign-in lines the status strip already shows (the workspace repo, GitHub, the connectors), and every plugin: running,
 * off, or failed, and why. Read-only and cheap.
 */

async function local(): Promise<DoctorCheck[]> {
  const [tmux, claude] = await Promise.all([
    run('tmux', ['-V'], { timeoutMs: 5000 }),
    existsSync(config.claude) ? run(config.claude, ['--version'], { timeoutMs: 10_000 }) : Promise.resolve(null),
  ]);
  const multi = (await import('../secrets.ts')).unmatchedSecretFiles();
  // Without Claude Code, tasks can still run on another agent that is ready.
  const other = claude?.code === 0 ? undefined : (await (await import('./executors.ts')).listExecutors().catch(() => [])).find((x) => x.id !== 'claude' && !x.problem);
  const { INDEX_READ, indexSize } = await import('../memory.ts'), index = indexSize();
  return [
    ...(multi.length ? [{ level: 'warn' as const, text: `The secret check cannot match these files in ${config.secretsDir}: ${multi.map((f) => f.slice(config.secretsDir.length + 1)).join(', ')} (more than one line)`, fix: 'keep one value per file (one password or token each); the check then refuses any text that carries it' }] : []),
    claude?.code === 0 ? { level: 'ok', text: `Claude Code ${claude.stdout.trim().split(' ')[0]}` }
      : { level: other ? 'warn' : 'bad', text: `Claude Code not found at ${config.claude}${other ? `; tasks run on ${other.title}, the chat and the summaries need Claude Code` : ''}`, fix: 'scripts/setup.sh --agent claude, or set claude.bin in lazywhale.json' },
    ...(index.lines > INDEX_READ.lines || index.bytes > INDEX_READ.bytes ? [{ level: 'warn' as const, text: `The memory index MEMORY.md is too long (${index.lines} lines, ${Math.round(index.bytes / 1000)} KB): Claude Code does not read its end`, fix: `ask Claude to move lines of ${config.memory.dir}/MEMORY.md into topic files` }] : []),
    tmux.code === 0 ? { level: 'ok', text: tmux.stdout.trim() } : { level: 'bad', text: 'tmux is missing', fix: 'brew install tmux' },
  ];
}

export async function runDoctor(): Promise<DoctorReport> {
  const problems = checkConfig(rawConfig);
  const st = kv.get<Status>('status');
  const access: DoctorCheck[] = (st?.access ?? []).map((a) => ({ level: a.health.state === 'ok' ? 'ok' : a.health.state === 'bad' ? 'bad' : 'warn', text: `${a.name}: ${a.health.text}` }));
  const over: DoctorCheck[] = (st?.budget?.readings ?? []).filter((r) => r.overSince).map((r) => ({ level: 'warn', text: L(`超出资源预算：${r.id} ${r.value}${r.unit}（上限 ${r.limit}${r.unit}）`, `Over its budget: ${r.id} ${r.value}${r.unit} (limit ${r.limit}${r.unit})`) }));
  const checks = [...(await local().catch((e): DoctorCheck[] => [{ level: 'warn', text: `local checks failed: ${(e as Error).message}` }])), ...access, ...over];
  const plugins = pluginList().map((p) => ({
    id: p.id, name: p.name, state: p.state, core: p.core, why: p.state === 'running' ? null : p.error ?? (p.state === 'off' ? L('已在设置中关闭', 'turned off in the settings (plugins)') : null),
    tools: p.tools ?? [], cards: p.cards ?? [],
  }));
  const levels = [...problems.map((p) => (p.level === 'error' ? 'bad' : 'warn')), ...checks.map((c) => c.level), ...plugins.filter((p) => p.state === 'failed').map(() => 'bad')];
  return {
    configFile: config.configFile, observe: config.observe, config: problems, checks, plugins,
    bad: levels.filter((l) => l === 'bad').length, warn: levels.filter((l) => l === 'warn').length, at: new Date().toISOString(),
  };
}
