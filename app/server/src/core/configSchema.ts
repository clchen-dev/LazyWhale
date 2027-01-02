import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { watchIds } from './connectorList.ts';
import type { LocalConfig } from '../config.ts';

/*
 * The shape of your settings (lazywhale.json and plugins/<section>.json), used to check them: a key nobody reads (a typo),
 * a value of the wrong kind, a value outside its set, a path that is not there. The types below make the list
 * complete: a setting added to LocalConfig (config.ts) without an entry here, or an entry for a setting that is not
 * there, fails the typecheck. What each setting does is in docs/CONFIG.md and in LocalConfig's comments; this file
 * only says what kind of value it takes.
 *
 * `checkConfig` is read-only and cheap: the doctor report (core/doctor.ts) and scripts/doctor.sh show what it finds.
 */

/** A string that must be one of these; or a path ("~/" allowed) checked to exist; or any string. */
type S = 'string' | 'path' | readonly string[];
type Spec<V> =
  [V] extends [string] ? S :
  [V] extends [number] ? 'number' :
  [V] extends [boolean] ? 'boolean' :
  [V] extends [readonly unknown[]] ? 'list' :
  string extends keyof V ? 'map' | 'cadences' :
  { [K in keyof V]-?: Spec<NonNullable<V[K]>> };
export type AnySpec = S | 'number' | 'boolean' | 'list' | 'map' | 'cadences' | { [k: string]: AnySpec };

const cadence = { workMin: 'number', workMax: 'number', offMin: 'number', offMax: 'number', factor: 'number', deadlineSec: 'number' } as const;
const VIA = ['auto', 'api', 'claude'] as const;

export const configSchema: Spec<LocalConfig> = {
  plugins: 'map',
  pluginProcesses: 'map',
  me: { name: 'string', email: 'string', slackUserId: 'string', githubLogin: 'string', jiraAccountId: 'string', short: 'string', role: 'string', voiceFile: 'path' },
  workspace: { repo: 'path', base: 'string', taskRoot: 'string' },
  pagesDir: 'string',
  claude: { bin: 'path', workModel: 'string', dispatchModel: 'string', chatModel: 'string', mossModel: 'string', judgeModel: 'string', skipPermissions: 'boolean' },
  limits: {
    runningSessions: 'number', graceMin: 'number', transcriptDays: 'number', tags: 'map', llmSlots: 'number', autoCompactTokens: 'number',
    memoryBrakePct: 'number', waitSleepMin: 'number', idleSlotMin: 'number', handsOnSlotMin: 'number', handsOnHours: 'number', stopWaiters: 'boolean', keepQueuedRuns: 'boolean', paneWorkCheck: 'boolean',
    retention: { eventsDays: 'number', signalsDays: 'number', actionPayloadDays: 'number', chatDays: 'number', harnessDays: 'number', residentTranscriptMb: 'number' },
  },
  tagsByTemplate: 'map',
  gate: { mode: ['shadow', 'live'], rules: 'map', classifier: ['legacy', 'adapters'], ownRemotes: 'list', promoteL2: 'number', promoteL3: 'number', undoMin: 'number', followPorts: 'boolean', stuckResend: 'boolean', plans: 'boolean', catalog: ['off', 'shadow'], catalogRef: 'string', ownBranches: 'list', artifacts: ['auto', 'card'], prodHosts: 'list', ownHosts: 'list', forceHeld: 'list', explicitWrites: 'boolean', requireHarnessStamp: 'boolean' },
  service: { label: 'string' },
  update: { enabled: 'boolean', branch: 'string', main: 'string', everyMin: 'number' },
  feedback: { repo: 'string' },
  inbox: { enabled: 'boolean', tickSec: 'number', quietSec: 'number', maxWaitSec: 'number', cards: ['off', 'suggest', 'auto'] },
  follow: { enabled: 'boolean', hours: 'list', delaysH: 'list', idleEndDays: 'number', staleDays: 'number', maxTries: 'number', backlogPerDay: 'number', endTemplates: 'list', buildIdleH: 'number' },
  memory: { enabled: 'boolean', dir: 'string', at: 'string', max: 'number', staleDays: 'number', suggest: 'boolean', indexKb: 'number', noteKb: 'number' },
  signals: {
    github: 'boolean', jira: 'boolean', slack: 'boolean', confluence: 'boolean', gmail: 'boolean', mygmail: 'boolean', qqmail: 'boolean',
    slackEveryMin: 'number', githubEverySec: 'number', jiraEverySec: 'number', gmailModel: 'string', gmailTools: 'list', gmailIgnoreFrom: 'list',
    connectorCheckHours: 'number', cadence: 'cadences', slackChannels: 'list',
    workHours: { from: 'number', to: 'number', days: 'list' }, slackThreadsEveryMin: 'number', slackThreadsMax: 'number', threadSummary: 'boolean',
    notifyAt: 'number', slackModel: 'string', slackVia: ['auto', 'claude', 'api'], jiraVia: VIA, jiraTools: 'list', jiraModel: 'string', jiraClaudeEveryMin: 'number',
    slackKeychain: 'string', slackTokenFile: 'path', context: 'boolean', notify: 'boolean', jiraSite: 'string', slackDomain: 'string', jiraKeychain: 'string', jiraTokenFile: 'string', jiraIgnore: 'list',
  },
  voice: { enabled: 'boolean', whisper: 'string', ffmpeg: 'string', model: 'string', vadModel: 'string', lang: 'string', polish: 'boolean', polishModel: 'string', vocabulary: 'list', keep: 'number', qwenPython: 'path', qwenModel: 'path' },
  ui: { lang: 'string', themesDir: 'string', petsDir: 'string', sessionLook: 'boolean' },
  status: { areas: 'list', repoAliases: 'map', jiraPriority: 'boolean' },
  allowedHosts: 'list',
};

/**
 * Sections whose settings are read by their own plugin and not typed in LocalConfig (yet): anything is accepted
 * inside them. `work` and `localStack` belong to plugins that are no longer built in; a file that still has them is fine. A top-level key that is neither in the schema nor here is reported as unknown.
 */
export const OPEN_SECTIONS = ['watch', 'dispatch', 'pets', 'desktop', 'work', 'localStack'];

export interface ConfigProblem { level: 'error' | 'warn'; key: string; text: string }

const expand = (p: string) => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const kindOf = (v: unknown) => (Array.isArray(v) ? 'list' : v === null ? 'null' : typeof v === 'object' ? 'object' : typeof v);

/** Close names for a typo: the same letters in another case, or within two edits. */
function closest(name: string, known: string[]): string | null {
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0]![j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length]![b.length]!;
  };
  const hit = known.map((k) => ({ k, n: dist(name.toLowerCase(), k.toLowerCase()) })).sort((x, y) => x.n - y.n)[0];
  return hit && hit.n <= 2 ? hit.k : null;
}

function check(value: unknown, spec: AnySpec, key: string, out: ConfigProblem[], paths: boolean) {
  if (value === undefined || value === null) return;
  const got = kindOf(value);
  const wrong = (want: string) => out.push({ level: 'error', key, text: `${key} should be ${want}, but is ${got === 'string' ? JSON.stringify(value) : `a ${got}`}` });
  // One for each thing the message watcher can look at, which depends on the plugins that are there.
  if (spec === 'cadences') { check(value, Object.fromEntries(watchIds().map((id) => [id, cadence])), key, out, paths); return; }
  if (spec === 'number') { if (got !== 'number' || !Number.isFinite(value as number)) wrong('a number'); return; }
  if (spec === 'boolean') { if (got !== 'boolean') wrong('true or false'); return; }
  if (spec === 'list') { if (got !== 'list') wrong('a list'); return; }
  if (spec === 'map') { if (got !== 'object') wrong('an object'); return; }
  if (spec === 'string' || spec === 'path') {
    if (got !== 'string') { wrong('text'); return; }
    if (spec === 'path' && paths && !existsSync(expand(value as string))) out.push({ level: 'warn', key, text: `${key}: ${value as string} does not exist` });
    return;
  }
  if (Array.isArray(spec)) {
    if (got !== 'string' || !spec.includes(value as string)) wrong(`one of ${spec.map((x) => `"${x}"`).join(', ')}`);
    return;
  }
  if (got !== 'object') { wrong('an object'); return; }
  const fields = spec as { [k: string]: AnySpec };
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const sub = `${key ? key + '.' : ''}${k}`;
    if (k in fields) { check(v, fields[k]!, sub, out, paths); continue; }
    if (!key && OPEN_SECTIONS.includes(k)) continue;
    const near = closest(k, Object.keys(fields));
    out.push({ level: 'warn', key: sub, text: `${sub} is not a setting LazyWhale reads${near ? ` (did you mean ${key ? key + '.' : ''}${near}?)` : ''}` });
  }
}

/**
 * What is wrong with these settings (the merged lazywhale.json and plugin files, as config.ts read them): wrong kinds and
 * values outside their set are errors; unknown keys and paths that do not exist are warnings. `paths: false` skips
 * the file checks (a test).
 */
export function checkConfig(raw: unknown, opts: { paths?: boolean } = {}): ConfigProblem[] {
  const out: ConfigProblem[] = [];
  if (raw === undefined || raw === null) return out;
  if (kindOf(raw) !== 'object') return [{ level: 'error', key: '', text: 'the settings file must hold one JSON object' }];
  check(raw, configSchema as AnySpec, '', out, opts.paths !== false);
  return out;
}
