import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginSetting } from '@ws/shared';
import type { Json, Manifest, ModelAsk, TaskAbout, WorkText } from '@lazywhale/plugin-sdk';
import { settingValue, type Values } from '@lazywhale/plugin-host';
import { config } from '../config.ts';
import { getSettings } from '../settings.ts';
import { run } from '../sh.ts';
import { confluenceTexts, jiraTexts } from '../signals/words.ts';
import { getTask, titleSource } from '../tasks.ts';

/* What LazyWhale does for a plugin beyond tasks and cards (core/extensions.ts): its settings and configuration, a question to the model, the words of the user's work. */

/** The configuration a plugin may name in its manifest. Nothing here is a secret, or says where one is. */
const CONFIG: Record<string, () => unknown> = {
  dataDir: () => config.dataDir, root: () => config.root, port: () => config.port, observe: () => config.observe, lang: () => config.ui.lang,
  dispatchModel: () => config.dispatchModel, 'workspace.repo': () => config.workspace.repo, 'status.areas': () => config.status.areas,
  'me.email': () => config.me.email, 'me.jiraAccountId': () => config.me.jiraAccountId, 'me.slackUserId': () => config.me.slackUserId, 'me.name': () => config.me.name,
  'signals.slackDomain': () => config.signals.slackDomain, 'signals.slackChannels': () => config.signals.slackChannels,
  'signals.slackThreadsMax': () => config.signals.slackThreadsMax, 'signals.slackThreadsEveryMin': () => config.signals.slackThreadsEveryMin,
  'signals.jiraSite': () => config.signals.jiraSite, 'signals.jiraClaudeEveryMin': () => config.signals.jiraClaudeEveryMin,
  // Patterns as text: each is a regular expression without flags of its own but `i`.
  'signals.gmailIgnoreFrom': () => config.signals.gmailIgnoreFrom.map((r) => r.source),
  'signals.jiraIgnore': () => config.signals.jiraIgnore.map((r) => r.source),
  voice: () => config.voice, 'ui.petsBuiltinDir': () => config.ui.petsBuiltinDir, 'ui.petsDir': () => config.ui.petsDir,
};
/** Not a plugin's to read: which Claude accounts there are, and what the other plugins are set to. */
const PRIVATE = ['accounts', 'plugins', 'pluginSettings'];

/** What a manifest names that there is not; null when all of it is there. */
export function unknownValue(m: Manifest): string | null {
  const s = getSettings() as unknown as Record<string, unknown>;
  const bad = (m.settings ?? []).find((k) => !Object.hasOwn(s, k) || PRIVATE.includes(k));
  if (bad) return `unknown setting ${bad}`;
  const c = (m.config ?? []).find((k) => !Object.hasOwn(CONFIG, k));
  return c ? `unknown config ${c}` : null;
}

/** The plugin's own settings and what each is set to. One kept from an older version that the plugin no longer takes gives way to the default. */
export function ownSettings(m: Manifest): PluginSetting[] {
  const kept = getSettings().pluginSettings[m.id] ?? {};
  return (m.contributes?.settings ?? []).map((d) => ({ ...d, value: settingValue(d, kept[d.key]) ?? d.default }) as PluginSetting);
}

export function valuesFor(m: Manifest): Values {
  const s = getSettings() as unknown as Record<string, Json>;
  return {
    settings: Object.fromEntries([...(m.settings ?? []).map((k) => [k, s[k] ?? null] as const), ...ownSettings(m).map((d) => [d.key, d.value] as const)]),
    config: Object.fromEntries((m.config ?? []).map((k) => [k, (CONFIG[k]!() ?? null) as Json])),
  };
}

export function aboutTask(id: unknown): TaskAbout | null {
  const t = typeof id === 'string' ? getTask(id) : null, s = t && titleSource(t.id);
  return s ? { title: s.title, goal: s.goal.slice(0, 20_000), refs: t.refs } : null;
}

const MAX_ASK_MS = 600_000;
/** One short question without tools, on the user's own Claude login; it takes its turn like LazyWhale's own (core/llmSlots.ts). */
export async function askModel(who: string, q0: unknown, signal?: AbortSignal): Promise<Json> {
  const q = (q0 ?? {}) as ModelAsk;
  if (typeof q.prompt !== 'string' || !q.prompt.trim()) throw new Error('prompt is needed');
  if (!q.schema || typeof q.schema !== 'object') throw new Error('schema is needed');
  const model = q.model ?? config.dispatchModel;
  if (typeof model !== 'string' || !/^[A-Za-z][\w.:/[\]-]*$/.test(model)) throw new Error(`not a model name: ${String(model)}`);
  // An empty folder, so that no project's instructions are read.
  const cwd = join(config.dataDir, 'plugins', '.ask');
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  // A prompt that starts with a dash would be read as a flag.
  const prompt = q.prompt.startsWith('-') ? `\n${q.prompt}` : q.prompt;
  const r = await run(config.claude, ['-p', '--model', model, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
    '--no-session-persistence', '--json-schema', JSON.stringify(q.schema), prompt], { cwd, timeoutMs: Math.min(MAX_ASK_MS, Math.max(1000, Number(q.timeoutMs) || 120_000)), input: '', signal, who, llm: q.urgent ? 'user' : 'background' });
  let out: { structured_output?: Json; result?: unknown; is_error?: boolean };
  try { out = JSON.parse(r.stdout) as typeof out; } catch { throw new Error((r.stderr || r.stdout || `claude exited ${r.code}`).slice(0, 300)); }
  if (out.is_error || !out.structured_output || typeof out.structured_output !== 'object') throw new Error(String(out.result || r.stderr || 'no answer').slice(0, 300));
  return out.structured_output;
}

/*
 * Collected whole, handed over in pieces: a year of tickets can be more than one message to the plugin's process may
 * hold. What a plugin does not come back for is let go.
 */
const PAGE = 2000, KEEP_MS = 10 * 60_000;
const kept = new Map<string, { items: WorkText[]; timer: NodeJS.Timeout }>();
let n = 0;
export async function workTexts(plugin: string, source: unknown, from: unknown): Promise<{ items: WorkText[]; next: string | null }> {
  if (source !== 'jira' && source !== 'confluence') throw new Error(`no such source: ${String(source)}`);
  let key: string, at = 0, items: WorkText[];
  if (from) {
    const m = /^(\d+):(\d+)$/.exec(String(from));
    key = `${plugin}:${m?.[1]}`;
    const had = m && kept.get(key);
    if (!had) throw new Error('these texts are no longer kept; start again');
    clearTimeout(had.timer);
    kept.delete(key);
    at = Number(m[2]); items = had.items;
  } else { key = `${plugin}:${++n}`; items = await (source === 'jira' ? jiraTexts() : confluenceTexts()); }
  const end = at + PAGE;
  if (end >= items.length) return { items: items.slice(at), next: null };
  const timer = setTimeout(() => kept.delete(key), KEEP_MS);
  timer.unref();
  kept.set(key, { items, timer });
  return { items: items.slice(at, end), next: `${key.slice(plugin.length + 1)}:${end}` };
}
