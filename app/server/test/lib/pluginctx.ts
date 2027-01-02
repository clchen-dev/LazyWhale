import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { texts, type LanguageFile } from '@lazywhale/language';
import { programsOf, storageOf, timersOf } from '@lazywhale/plugin-host';
import type { Manifest, PluginContext, WorkText } from '@lazywhale/plugin-sdk';
import { config, ME, ROLE } from '../../src/config.ts';
import { lang } from '../../src/i18n.ts';
import { aboutTask, askModel, unknownValue, valuesFor } from '../../src/core/pluginServices.ts';
import { askApp, getApp, viaOf } from '../../src/core/appReads.ts';
import { confluenceTexts, jiraTexts, slackTerms } from '../../src/signals/words.ts';

/** What a plugin's own modules get in a test that runs them in this process: the real settings, configuration and model, as its manifest names them. */
export function pluginCtx(name: string): PluginContext {
  const m = (JSON.parse(readFileSync(new URL(`../../../../plugins/${name}/package.json`, import.meta.url), 'utf8')) as { lazywhale: Manifest }).lazywhale;
  const at = new URL(`../../../../plugins/${name}/languages/`, import.meta.url), files = Object.fromEntries(readdirSync(at).map((f) => [f.replace('.json', ''), JSON.parse(readFileSync(new URL(f, at), 'utf8')) as LanguageFile]));
  const dataDir = join(config.dataDir, 'plugins', m.id);
  mkdirSync(dataDir, { recursive: true });
  const value = (kind: 'settings' | 'config') => ({ get: (key: string) => {
    if (!m[kind]?.includes(key) && !(kind === 'settings' && m.contributes?.settings?.some((s) => s.key === key))) throw new Error(`${kind} ${key} is not in the manifest of ${m.id}`);
    const bad = unknownValue(m); // not before the first look: a test may still write the settings to start from
    if (bad) throw new Error(`${m.id}: ${bad}`);
    return valuesFor(m)[kind][key];
  } });
  return {
    id: m.id, dataDir, get env() { return { lang: lang(), me: ME, role: ROLE }; },
    tr: (key, values) => texts([files[lang()], files.en].filter((f) => !!f))(key, values), log: { info() {}, warn() {}, error() {} }, changed() {}, health: { set() {} }, programs: programsOf(dataDir, () => undefined), storage: storageOf(dataDir, () => undefined), timers: timersOf(() => undefined),
    settings: value('settings'), config: value('config'), tasks: { about: async (id: string) => aboutTask(id) },
    apps: {
      via: viaOf, get: (id: string, path: string, body?: unknown, signal?: AbortSignal) => getApp(id, path, body, signal ?? new AbortController().signal),
      ask: (id: string, prompt: string, signal?: AbortSignal) => askApp(name, id, prompt, signal ?? new AbortController().signal),
    },
    page: { key: async () => 'a'.repeat(64) },
    models: { json: (q: unknown, signal?: AbortSignal) => askModel(name, q, signal) },
    work: { async *texts(s: 'jira' | 'confluence'): AsyncIterable<WorkText[]> { yield await (s === 'jira' ? jiraTexts() : confluenceTexts()); }, slackTerms: () => slackTerms() },
  } as unknown as PluginContext;
}
