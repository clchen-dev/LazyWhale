import './core/oldNames.ts'; // first: it fills in the settings given under their old names
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { DEV_TAG } from '@ws/shared';

const HOME = homedir();
const ROOT = resolve(import.meta.dirname, '..', '..', '..');
/** The main folder: server, page, themes, pets. Plugins, docs and scripts sit beside it. */
const APP = join(ROOT, 'app');

/**
 * Your setup lives in lazywhale.config.json at the repo root (git-ignored); app/lazywhale.config.example.json shows every key.
 * Paths may start with "~/". LazyWhale has its own port, tmux socket, data folder and launchd label.
 */
export interface LocalConfig {
  /** Plugins to turn off by id, e.g. { "pets": false } (docs/PLUGINS.md). A core plugin cannot be turned off. */
  plugins?: Record<string, boolean>;
  /** Plugins that get a process of their own: plugin id → any name; the plugins with one name share a process. */
  pluginProcesses?: Record<string, string>;
  me?: {
    name?: string; email?: string; slackUserId?: string; githubLogin?: string; jiraAccountId?: string;
    /** What sessions call you; default: the first word of name. */
    short?: string;
    /** One phrase about you that prompts use, e.g. "an engineering manager at Acme". */
    role?: string;
    /** Optional: a Markdown file describing how you write; sessions read it before drafting a message in your name. */
    voiceFile?: string;
  };
  /** A git repo of yours that every task works in (a git worktree of it per task). Without it LazyWhale uses an empty one of its own. */
  workspace?: { repo?: string; base?: string; taskRoot?: string };
  /** Where the web pages tasks make for you are kept (default ~/.local/share/lazywhale-pages). */
  pagesDir?: string;
  claude?: { bin?: string; workModel?: string; dispatchModel?: string; chatModel?: string; /** chatModel by its old name. */ mossModel?: string; judgeModel?: string; skipPermissions?: boolean };
  limits?: {
    runningSessions?: number; graceMin?: number; transcriptDays?: number; tags?: Record<string, number>; llmSlots?: number;
    memoryBrakePct?: number; waitSleepMin?: number; idleSlotMin?: number; handsOnSlotMin?: number; handsOnHours?: number; stopWaiters?: boolean; keepQueuedRuns?: boolean; paneWorkCheck?: boolean; autoCompactTokens?: number;
    retention?: { eventsDays?: number; signalsDays?: number; actionPayloadDays?: number; chatDays?: number; harnessDays?: number; residentTranscriptMb?: number };
  };
  tagsByTemplate?: Record<string, string[]>;
  gate?: { /** Read by nothing since the auto rules (autoRules.ts); kept so an old file is not an error. */ mode?: 'shadow' | 'live'; /** Auto rules switched by the file: `{ "own.push": true }`. A switch flipped on the page wins. */ rules?: Record<string, boolean>; classifier?: 'legacy' | 'adapters'; ownRemotes?: string[]; promoteL2?: number; promoteL3?: number; undoMin?: number; followPorts?: boolean; /** A call made again after its approval ran out still uses that approval, unless you gave up on it (default on). */ stuckResend?: boolean; /** Plans (plans.ts): a session may hand in a set of writes to be decided on one card (default on). Off: every write is its own card, as before. */ plans?: boolean; /** The action catalog (catalog.ts): off, or shadow (actions are labelled with their catalog entry; nothing else changes). */ catalog?: 'off' | 'shadow'; /** The ref of the workspace repo the catalog is read at; default workspace.base. */ catalogRef?: string; ownBranches?: string[]; /** Publishing a Claude artifact page: auto (no card, the default) or card. */ artifacts?: 'auto' | 'card'; explicitWrites?: boolean; /** Hosts no session may connect to (a production jump server, by name or alias): ssh, scp, rsync and the like to one are refused. */ prodHosts?: string[]; /** Your own machines by their ssh name: a command on one, or a copy to it, needs no card. */ ownHosts?: string[]; /** Programs several tasks share and lock in turn: run with `--force` they are held. */ forceHeld?: string[]; /** Refuse a review whose body has no good harness stamp (core/harnessStamp.ts). */ requireHarnessStamp?: boolean };
  service?: { label?: string };
  update?: { enabled?: boolean; branch?: string; main?: string; everyMin?: number };
  feedback?: { repo?: string };
  inbox?: { enabled?: boolean; tickSec?: number; quietSec?: number; maxWaitSec?: number; cards?: 'off' | 'suggest' | 'auto' };
  follow?: { enabled?: boolean; hours?: [number, number]; delaysH?: number[]; idleEndDays?: number; staleDays?: number; maxTries?: number; backlogPerDay?: number; endTemplates?: string[]; buildIdleH?: number };
  memory?: { enabled?: boolean; dir?: string; at?: string; max?: number; staleDays?: number; suggest?: boolean; indexKb?: number; noteKb?: number };
  signals?: { github?: boolean; jira?: boolean; slack?: boolean; confluence?: boolean; gmail?: boolean; mygmail?: boolean; qqmail?: boolean; /** Before cadence: one interval each (still read when cadence has no entry for that source). */ slackEveryMin?: number; githubEverySec?: number; jiraEverySec?: number; gmailModel?: string; gmailTools?: string[]; gmailIgnoreFrom?: string[]; connectorCheckHours?: number; slackChannels?: { id: string; name?: string; category?: string }[]; cadence?: Record<string, { workMin?: number; workMax?: number; offMin?: number; offMax?: number; factor?: number; deadlineSec?: number }>; workHours?: { from?: number; to?: number; days?: number[] }; slackThreadsEveryMin?: number; slackThreadsMax?: number; threadSummary?: boolean; notifyAt?: number; slackModel?: string; slackVia?: 'auto' | 'claude' | 'api'; jiraVia?: 'auto' | 'api' | 'claude'; jiraTools?: string[]; jiraModel?: string; jiraClaudeEveryMin?: number; slackKeychain?: string; slackTokenFile?: string; context?: boolean; notify?: boolean; jiraSite?: string; slackDomain?: string; jiraKeychain?: string; jiraTokenFile?: string; jiraIgnore?: string[] };
  voice?: { enabled?: boolean; whisper?: string; ffmpeg?: string; model?: string; vadModel?: string; lang?: string; polish?: boolean; polishModel?: string; vocabulary?: string[]; keep?: number; qwenPython?: string; qwenModel?: string };
  ui?: { lang?: string; themesDir?: string; petsDir?: string; sessionLook?: boolean };
  status?: { areas?: { id: string; label: string; projects: string[] }[]; repoAliases?: Record<string, string>; jiraPriority?: boolean };
  /** Extra Host names the server answers to (a reverse proxy in front of it); this machine's own names are always allowed. */
  allowedHosts?: string[];
}

const expand = (p: string) => (p.startsWith('~/') ? join(HOME, p.slice(2)) : p);

/*
 * Your own setup lives outside the repo, in your config home (LAZYWHALE_HOME, default ~/.config/lazywhale; docs/CONFIG.md):
 *
 *   ~/.config/lazywhale/
 *     lazywhale.json              general settings: who you are, the workspace repo, Claude, limits, the gate
 *     plugins/<id>.json      one file per plugin (signals, voice, inbox, follow, memory, status, ui, …): its section
 *     secrets/<name>         one token per file, mode 600 (jira-token, …); never in a repo, a commit or a PR
 *
 * A plugin's file wins over the same section in lazywhale.json, so each plugin's settings stand alone and a new plugin is
 * a new file. An older install keeps working: without ~/.config/lazywhale/lazywhale.json the repo's git-ignored
 * lazywhale.config.json is read (scripts/config-migrate.mjs moves it). LAZYWHALE_CONFIG names one file instead (tests); then
 * plugin files are read only when LAZYWHALE_HOME is set as well.
 */
/** Development (npm run dev): its own port, data folder and tmux server, beside the one in use. */
const DEV = process.env.LAZYWHALE_DEV === '1';
const CONFIG_HOME = expand(process.env.LAZYWHALE_HOME ?? '~/.config/lazywhale');
const LEGACY_FILE = ['lazywhale.config.json', 'moss.config.json'].map((f) => join(ROOT, f)).find((f, i) => i === 1 || existsSync(f))!;
const LOCAL_FILE = process.env.LAZYWHALE_CONFIG ?? (existsSync(join(CONFIG_HOME, 'lazywhale.json')) ? join(CONFIG_HOME, 'lazywhale.json') : LEGACY_FILE);
/** The sections that belong to a plugin and may live in plugins/<id>.json. */
export const PLUGIN_SECTIONS = ['signals', 'voice', 'inbox', 'follow', 'memory', 'status', 'ui', 'feedback', 'update', 'dispatch', 'pets', 'desktop', 'work'] as const;
const readJson = (f: string): Record<string, unknown> => {
  try { return JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>; } catch (e) { if (existsSync(f)) throw new Error(`${f}: ${(e as Error).message}`); return {}; }
};
const local = readJson(LOCAL_FILE) as LocalConfig & Record<string, unknown>;
const PLUGIN_FILES: Record<string, string> = {};
/** The settings as read (lazywhale.json with each plugin's file merged in), for the settings check (core/configSchema.ts). */
export const rawConfig: Record<string, unknown> = local;
if (!process.env.LAZYWHALE_CONFIG || process.env.LAZYWHALE_HOME) {
  for (const id of PLUGIN_SECTIONS) {
    const f = join(CONFIG_HOME, 'plugins', `${id}.json`);
    if (existsSync(f)) { (local as Record<string, unknown>)[id] = readJson(f); PLUGIN_FILES[id] = f; }
  }
}
const SECRETS_DIR = join(CONFIG_HOME, 'secrets');
/** One watcher's cadence in minutes: the wait after a look moves between min and max (see signals.cadence). */
export interface Cadence { workMin: number; workMax: number; offMin: number; offMax: number; factor: number; deadlineSec: number }

const DATA_DIR = expand(process.env.LAZYWHALE_DATA ?? (DEV ? '~/.local/state/lazywhale-dev' : '~/.local/state/lazywhale'));
/**
 * Watch-only (core/observe.ts): reads, changes nothing. It must not share the port, the data folder or the tmux server
 * of the LazyWhale in use, so it does not start without its own (a copy of the database shows your tasks).
 */
const OBSERVE = process.env.LAZYWHALE_OBSERVE === '1';
if (OBSERVE && (!process.env.LAZYWHALE_DATA || !process.env.LAZYWHALE_PORT || DATA_DIR === expand('~/.local/state/lazywhale') || process.env.LAZYWHALE_TMUX === 'lazywhale')) {
  throw new Error('LAZYWHALE_OBSERVE=1 (watch only) needs its own LAZYWHALE_DATA folder and LAZYWHALE_PORT, and never the tmux server "lazywhale": it runs beside the LazyWhale in use and must not share anything with it.');
}

const secToMin = (sec: unknown) => (sec === undefined || sec === null || !Number.isFinite(Number(sec)) ? undefined : Number(sec) / 60);

/**
 * LazyWhale restarted from a task on an added account (scripts/redeploy.sh there) inherits that session's profile, and would
 * take it for this Mac's login. A CLAUDE_CONFIG_DIR of the user's own stays.
 */
export function dropInheritedProfile(env: NodeJS.ProcessEnv) {
  if (/\/accounts\/[0-9a-f]{8}\/?$/.test(env.CLAUDE_CONFIG_DIR ?? '')) { delete env.CLAUDE_CONFIG_DIR; delete env.ANTHROPIC_CONFIG_DIR; }
}
dropInheritedProfile(process.env);

/** The repo task folders are worktrees of: the user's, or an empty one of LazyWhale's own. */
const WORKSPACE = expand(local.workspace?.repo ?? (process.env.LAZYWHALE_DATA || DEV ? join(DATA_DIR, 'workspace') : '~/.local/share/lazywhale-workspace'));

/** The company's name as its Jira and Slack addresses usually have it: from the work e-mail's domain; '' for a personal mailbox. */
const COMPANY = (() => {
  const domain = /@([\w.-]+)$/.exec(local.me?.email ?? '')?.[1]?.toLowerCase() ?? '';
  return /^(gmail|googlemail|outlook|hotmail|live|msn|icloud|me|mac|yahoo|qq|163|126|foxmail|proton|protonmail|pm|example)\./.test(domain) ? '' : domain.split('.')[0]!;
})();
let claudeSet = process.env.LAZYWHALE_CLAUDE ?? local.claude?.bin ?? null, claudeFound: string | null = null;
const CLAUDE_HOME = join(HOME, '.local/bin/claude');
function claudeBin(): string {
  // One that is set but not there gives way to one that is, except in a test, which names its own.
  if (claudeSet && (process.env.LAZYWHALE_CLAUDE || existsSync(expand(claudeSet)))) return expand(claudeSet);
  // Looked for until there is one: it may be installed while LazyWhale runs.
  if (claudeFound && existsSync(claudeFound)) return claudeFound;
  claudeFound = [CLAUDE_HOME, '/opt/homebrew/bin/claude', '/usr/local/bin/claude', join(HOME, '.claude/local/claude'), join(HOME, '.npm-global/bin/claude')].find((f) => existsSync(f)) ?? null;
  return claudeFound ?? CLAUDE_HOME;
}

export const config = {
  root: ROOT,
  /** The general settings file in use: ~/.config/lazywhale/lazywhale.json, or the older lazywhale.config.json (shown on the Settings page). */
  configFile: LOCAL_FILE,
  /** Your config home (LAZYWHALE_HOME): lazywhale.json, plugins/, secrets/. */
  configHome: CONFIG_HOME,
  /** Plugin sections read from their own file, by plugin id. */
  pluginFiles: PLUGIN_FILES,
  /** One file per token, mode 600, outside every repo. The gate refuses a token anywhere else (secrets.ts). */
  secretsDir: SECRETS_DIR,
  /** Plugins turned on (true) or off (false) by id; one not named is on. */
  pluginProcesses: (local.pluginProcesses && typeof local.pluginProcesses === 'object' ? local.pluginProcesses : {}) as Record<string, string>,
  plugins: (local.plugins && typeof local.plugins === 'object' ? local.plugins : {}) as Record<string, boolean>,
  /** Where a plugin's own settings file goes. */
  pluginFile: (id: string) => join(CONFIG_HOME, 'plugins', `${id}.json`),
  // This Mac only.
  host: '127.0.0.1',
  port: Number(process.env.LAZYWHALE_PORT ?? (DEV ? 8861 : 8860)),
  /** Host names a request may carry (lower case, no port). Anything else is refused: see the onRequest guard in index.ts. */
  allowedHosts: ['127.0.0.1', 'localhost', '::1', ...(local.allowedHosts ?? []).map((h) => h.toLowerCase())],
  dataDir: DATA_DIR,
  /** The web pages tasks make for the user (pages.ts), one folder each: <task>-<name>. They outlive the task. */
  pagesDir: expand(local.pagesDir ?? (process.env.LAZYWHALE_DATA || DEV ? join(DATA_DIR, 'pages') : '~/.local/share/lazywhale-pages')),
  /** Where Claude Code keeps session transcripts, in a CLAUDE_CONFIG_DIR of the user's own too (LAZYWHALE_CLAUDE_PROJECTS moves it for a test): only files there are read or deleted as transcripts. */
  claudeProjects: expand(process.env.LAZYWHALE_CLAUDE_PROJECTS ?? join(process.env.CLAUDE_CONFIG_DIR || '~/.claude', 'projects')),
  webDist: join(APP, 'web', 'dist'),
  home: HOME,
  me: {
    name: local.me?.name ?? '', email: local.me?.email ?? '', slackUserId: local.me?.slackUserId ?? '',
    githubLogin: local.me?.githubLogin ?? '', jiraAccountId: local.me?.jiraAccountId ?? '',
    short: local.me?.short ?? (local.me?.name ?? '').split(/\s+/)[0] ?? '',
    role: local.me?.role ?? 'a software engineer',
    voiceFile: local.me?.voiceFile ? expand(local.me.voiceFile) : '',
  },
  workspace: {
    /** Main checkout of the workspace repo; each task gets `git worktree add` of it. */
    repo: WORKSPACE,
    /** Not the user's: LazyWhale makes it when it is missing (workspace.ts). */
    own: !local.workspace?.repo,
    /** Where the user's projects are until they pick another folder in Settings (projects.ts). Not used with a repo of theirs. */
    projects: process.env.LAZYWHALE_DATA || DEV ? join(DATA_DIR, 'projects') : join(HOME, 'lazywhale-workspace'),
    /** What task worktrees are cut from. */
    base: local.workspace?.repo ? local.workspace.base ?? 'origin/main' : 'main',
    /** Where task worktrees go. */
    // The dev server counts its own tasks from M-1: its folders and branches must never be the stable one's.
    taskRoot: expand(local.workspace?.taskRoot ?? '~/lazywhale-tasks') + (DEV ? '-dev' : ''),
    branchPrefix: DEV ? 'lazywhale-dev' : 'lazywhale',
  },
  /** Claude Code: the one that is set, else where its installer puts it, else wherever else it was installed (Homebrew, npm). */
  get claude() { return claudeBin(); },
  set claude(file: string) { claudeSet = file; },
  workModel: local.claude?.workModel ?? 'opus',
  dispatchModel: local.claude?.dispatchModel ?? 'sonnet',
  /** LazyWhale itself: every message you send it, on the LazyWhale page or a task page, and its summary of a session's reply. */
  chatModel: local.claude?.chatModel ?? local.claude?.mossModel ?? 'opus',
  /** The two calls the user's approval rests on: the brief on an action card and the review of a permission request. */
  judgeModel: local.claude?.judgeModel ?? 'opus',
  /** Whether Claude Code's sessions work without asking (--dangerously-skip-permissions). Counts until a level is chosen on the page (settings.ts permissionLevel). */
  skipPermissions: local.claude?.skipPermissions,
  /** The tags a new task gets from its template. */
  tagsByTemplate: {
    'pr-review': ['review'], 'ai-qa': ['review'], 'op-doc': ['doc'], 'own-fix': ['code'], 'ai-developer': ['code'], 'port-land': ['code'],
    code: ['code'], report: ['report'], triage: ['triage'], quick: ['quick'], reply: ['reply'], feedback: [DEV_TAG], ...(local.tagsByTemplate ?? {}),
  } as Record<string, string[]>,
  limits: {
    /** Sessions working at once; more tasks wait as "ready". */
    // At most this many running tasks per tag. Code reviews start worktrees, builds and test runs: one at a time (11-05).
    tags: { review: 4, ...(local.limits?.tags ?? {}) } as Record<string, number>,
    runningSessions: Number(process.env.LAZYWHALE_RUNNING ?? local.limits?.runningSessions ?? 6),
    /** Automatic launches (queued tasks, kept messages, Up next) pause while memory use is at or over this (core/slots.ts). */
    memoryBrakePct: Number(process.env.LAZYWHALE_MEMORY_BRAKE ?? local.limits?.memoryBrakePct ?? 90),
    /** A session waiting on you this long with nothing running sleeps; what it asked stays as one reply card. */
    waitSleepMin: Number(local.limits?.waitSleepMin ?? 15),
    /** A session idle this long with nothing running gives up its slot (it still sleeps after sleepAfterMin). */
    idleSlotMin: Number(local.limits?.idleSlotMin ?? 2),
    /** A hands-on session nobody has used for this long gives up its slot (it stays awake); the next queued task can start. */
    handsOnSlotMin: Number(local.limits?.handsOnSlotMin ?? 30),
    /** Over the limit, sessions whose background commands only wait (a lock, a sleep loop, a hung command) are stopped and put to sleep. Off unless set: it ends processes. */
    stopWaiters: local.limits?.stopWaiters === true,
    /** With stopWaiters: a run waiting for its turn in the heavy line is not "only waiting", it is left alone. */
    keepQueuedRuns: local.limits?.keepQueuedRuns !== false,
    /** Before a session sleeps: when its Claude process is not found by command line, look below its tmux pane for running commands. */
    paneWorkCheck: local.limits?.paneWorkCheck !== false,
    /** Minutes between a task ending and its resources being released (you can still say something). */
    graceMin: Number(local.limits?.graceMin ?? 10),
    /** Days Claude Code's own copy of a finished task's transcript stays; LazyWhale's copy is kept for good (core/conversations.ts). */
    transcriptDays: Number(local.limits?.transcriptDays ?? 7),
    /** Background model calls (`claude -p`) at once; more wait in line (core/llmSlots.ts). Calls someone waits on never wait. */
    llmSlots: Math.max(1, Number(local.limits?.llmSlots ?? 2) || 2),
    /**
     * A task session compacts its conversation when it reaches about this many tokens (0 leaves Claude Code's own
     * window, which for a 1M-context model lets a session grow to 400k+ and re-read all of it on every turn). At least
     * 150000: a task session starts at 75-90k and keeps 25-40k of its conversation after a compaction, so a lower
     * point compacts again within a few turns. Measured 11-20/21: at an effective 127k, one task compacted 22 times in
     * a day, every 1-2 minutes, each an Opus summary of the whole conversation.
     */
    autoCompactTokens: ((n) => (n > 0 ? Math.max(150_000, n) : 0))(Number(local.limits?.autoCompactTokens ?? 200_000) || 0),
    /**
     * How long rows are kept (core/retention.ts, nightly): a closed task's events, messages, a decided action's text
     * (its one-line summary stays), harness runs. The main conversation's lines stay for good; chatDays above 0 sets a limit. A resident task's transcript past residentTranscriptMb
     * gets a fresh session.
     */
    retention: {
      eventsDays: Number(local.limits?.retention?.eventsDays ?? 90),
      signalsDays: Number(local.limits?.retention?.signalsDays ?? 30),
      actionPayloadDays: Number(local.limits?.retention?.actionPayloadDays ?? 30),
      chatDays: Number(local.limits?.retention?.chatDays ?? 0),
      harnessDays: Number(local.limits?.retention?.harnessDays ?? 180),
      residentTranscriptMb: Number(local.limits?.retention?.residentTranscriptMb ?? 50),
    },
  },
  gate: {
    /**
     * Which classifier decides what a tool call is: "legacy" (the one from
     * before the action adapters; the adapters answer beside it and the two are compared on /machine) or "adapters".
     */
    classifier: (process.env.LAZYWHALE_GATE_CLASSIFIER ?? local.gate?.classifier ?? 'legacy') as 'legacy' | 'adapters',
    /** Production hosts (jump servers) no session may connect to (core/prodGuard.ts). */
    prodHosts: (local.gate?.prodHosts ?? []).map(String).filter(Boolean),
    /** Your own machines by their name in ~/.ssh/config: a command on one, or a copy to it, needs no card, as with a private address (core/gateHarden.ts). */
    ownHosts: (Array.isArray(local.gate?.ownHosts) ? local.gate!.ownHosts! : []).map((h) => String(h).toLowerCase()).filter((h) => /^[\w.-]+$/.test(h)),
    /** Programs several tasks share and lock in turn: run with `--force` they are held (core/gateHarden.ts). Names only, for example ["devstack"]; an older file's `localStack.cli` counts too. */
    forceHeld: [...(local.gate?.forceHeld ?? []), basename((local.localStack as { cli?: string } | undefined)?.cli ?? '')].map(String).filter(Boolean),
    /**
     * Refuse a `gh pr review` (and a pr-review task's `gh pr comment`) whose body has no good harness stamp
     * (core/harnessStamp.ts). Off until the workspace's review skill stamps.
     */
    requireHarnessStamp: (process.env.LAZYWHALE_REQUIRE_HARNESS_STAMP ? process.env.LAZYWHALE_REQUIRE_HARNESS_STAMP === '1' : local.gate?.requireHarnessStamp ?? false) as boolean,
    /** The action catalog of the workspace repo (catalog.ts): 'shadow' labels each action with its catalog entry and changes nothing else. */
    catalog: (process.env.LAZYWHALE_CATALOG ?? local.gate?.catalog ?? 'shadow') as 'off' | 'shadow',
    /** The merged ref the catalog is read at ('' = workspace.base). Never a working copy. */
    catalogRef: String(process.env.LAZYWHALE_CATALOG_REF ?? local.gate?.catalogRef ?? ''),
    rules: Object.fromEntries(Object.entries(local.gate?.rules ?? {}).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean>,
    /** A port PR whose changed lines equal those of a PR you already decided in the same task gets the same decision without a card. */
    followPorts: local.gate?.followPorts ?? true,
    stuckResend: local.gate?.stuckResend !== false,
    /** Plans (plans.ts): off, propose_plan is not offered and no plan lets a call through. */
    plans: local.gate?.plans !== false,
    /**
     * Your own branches (gate.ts `ownBranchPush`): a plain push to one of them runs without a card and is logged as
     * `code.push.own`. Glob patterns with `*`, for example ["me_*"]. Release lines (REL.…), master and main never match.
     * Empty (the default): every push waits for you.
     */
    ownBranches: Array.isArray(local.gate?.ownBranches) ? local.gate!.ownBranches!.map(String).filter(Boolean) : [] as string[],
    /**
     * Publishing or updating a Claude artifact page (gate.ts `artifactPublish`): "auto" (the default) lets it run
     * without a card and logs it as `page.publish`; "card" holds it like any connector write nobody knows. A page
     * already open to anyone with the link (shared_live "public") always waits for you.
     */
    artifacts: (local.gate?.artifacts === 'card' ? 'card' : 'auto') as 'auto' | 'card',
    /** The remotes an own-branch push may go to without a card (never a URL). */
    /**
     * An outward write names its target in the command (core/explicit.ts): a `git push` without remote and branch, or
     * a gh write without -R and the PR number, is refused with the command to run instead, and no card is made.
     */
    explicitWrites: local.gate?.explicitWrites ?? true,
    ownRemotes: Array.isArray(local.gate?.ownRemotes) ? local.gate!.ownRemotes!.map(String).filter((r) => /^[\w.-]+$/.test(r)) : ['origin'],
  },
  /** The inbox (app/server/src/inbox.ts): events wait here and are handled in batches of events about the same thing. */
  inbox: {
    /** Off: each poll routes its messages at once, as before the inbox. */
    enabled: local.inbox?.enabled ?? true,
    tickSec: Number(local.inbox?.tickSec ?? 20),
    /** A batch goes when nothing new came for it for this long… */
    quietSec: Number(local.inbox?.quietSec ?? 60),
    /** …or when its oldest event has waited this long. Urgent events go at the next tick. */
    maxWaitSec: Number(local.inbox?.maxWaitSec ?? 180),
    /** What LazyWhale does with a waiting card when new messages arrive for its task: nothing, write its read on the card, or also take the card down / pause it. */
    cards: (local.inbox?.cards ?? 'suggest') as 'off' | 'suggest' | 'auto',
  },
  /** Follow-up (app/server/src/follow.ts): a task that was not reported fully done always has a time LazyWhale looks at it next. */
  follow: {
    enabled: local.follow?.enabled ?? true,
    /** Follow-ups run on weekdays between these local hours. */
    hours: (local.follow?.hours ?? [9, 19]) as [number, number],
    /** Hours until the next look when the session named none: first, second, later follow-ups. */
    delaysH: local.follow?.delaysH ?? [24, 72, 168],
    /** A sleeping task that named nothing it waits for ends once its session has been quiet this many days; 0 = never. */
    idleEndDays: Number(local.follow?.idleEndDays ?? 3),
    /** Tasks that have waited on the same thing this many days are listed on one card for the user; 0 = never. */
    staleDays: Number(local.follow?.staleDays ?? 14),
    /** After this many follow-ups with nothing new, the user decides. */
    maxTries: Number(local.follow?.maxTries ?? 3),
    /** Tasks already asleep when follow-up first runs are spread out, this many a day. */
    backlogPerDay: Number(local.follow?.backlogPerDay ?? 10),
    /**
     * Kinds of task that end when their session's part is done and what is left is someone else's (a review that went
     * out and waits for its author, a reply that waits for an answer): not kept, not followed up. A new request or
     * message starts a new task. The user can keep one such task with the "Follow up" box on its cards.
     */
    endTemplates: local.follow?.endTemplates ?? ['pr-review', 'reply'],
    /** Build output (Maven `target/`) of a task whose sessions have slept this many hours is deleted; 0 = never. */
    buildIdleH: Number(local.follow?.buildIdleH ?? 24),
  },
  /** Memory (app/server/src/memory.ts): what the user corrected becomes notes they confirm, and LazyWhale's own model calls read them. */
  memory: {
    enabled: local.memory?.enabled ?? true,
    /** The notes: the Claude Code memory folder of the workspace repo, shared with every task session. */
    dir: expand(process.env.LAZYWHALE_MEMORY ?? local.memory?.dir ?? join('~/.claude/projects', WORKSPACE.replace(/[^a-zA-Z0-9]/g, '-'), 'memory')),
    /** Local time of the daily consolidation, on weekdays. */
    at: local.memory?.at ?? '08:30',
    /** Notes given to one model call at most. */
    max: Number(local.memory?.max ?? 8),
    /** A note LazyWhale never picked for this many days is listed for a look. */
    staleDays: Number(local.memory?.staleDays ?? 90),
    /** A session's question is compared with the notes, and an answer suggested on its card. */
    suggest: local.memory?.suggest ?? true,
    /** The index (MEMORY.md) is kept under this many KB: every session reads it on every turn, and Claude Code stops at 25. */
    indexKb: Math.min(24, Math.max(5, Number(local.memory?.indexKb ?? 15) || 15)),
    /** A note over this many KB gets a shorter version drafted for you to confirm; its full text is kept beside it. 0 = never. */
    noteKb: ((n) => (n > 0 ? Math.max(4, n) : 0))(Number(local.memory?.noteKb ?? 8) || 0),
  },
  /** Requests and feedback about LazyWhale itself (feedback.ts): the GitHub project an issue goes to. A fork names its own. */
  feedback: { repo: local.feedback?.repo ?? 'clchen-dev/LazyWhale' },
  /**
   * Self-update (app/server/src/update.ts): how often LazyWhale looks for new commits on its own repo's branch. `branch` empty
   * (the default): the branch its checkout is on, so a checkout on a branch of your own follows that branch, not main.
   */
  update: { enabled: local.update?.enabled ?? true, branch: local.update?.branch ?? '', main: local.update?.main ?? 'main', everyMin: Number(local.update?.everyMin ?? 60) },
  /** Watching GitHub, Jira and Slack for things that need you (app/server/src/signals/). */
  signals: {
    github: local.signals?.github ?? true,
    jira: local.signals?.jira ?? true,
    slack: local.signals?.slack ?? true,
    confluence: local.signals?.confluence ?? true,
    /** Gmail, read through Claude Code's claude.ai Gmail connector (plugins/gmail). Read only. */
    gmail: local.signals?.gmail ?? true,
    /** Personal Gmail and QQ Mail (plugins/mail), read once the user has connected them on the Connectors page. */
    mygmail: local.signals?.mygmail ?? true,
    qqmail: local.signals?.qqmail ?? true,
    /**
     * How often each watcher looks (app/server/src/plugins/watchers/hub.ts), in minutes, during work hours and outside them, and how
     * long one look may take before the watchdog stops it. The wait adapts: after a look that brought something new (or
     * after you sent a message there) it is `workMin` / `offMin`; each look that brought nothing makes it `factor` times
     * longer, up to `workMax` / `offMax` (an hour at most by default). Slack first: someone may be waiting on you right
     * now. An older config's single interval (slackEveryMin, githubEverySec, jiraEverySec) still counts when cadence has
     * no entry for that source: it sets the work-hours minimum, and outside work hours LazyWhale looks no more often than that.
     * Here is only what the user set, by the part's name; the rest comes from the app's plugin (core/connectorList.ts, cadenceOf).
     */
    cadence: (local.signals?.cadence ?? {}) as Record<string, Partial<Cadence>>,
    /** That older single interval, in minutes. */
    oneInterval: Object.fromEntries(Object.entries({ slack: local.signals?.slackEveryMin, github: secToMin(local.signals?.githubEverySec), jira: secToMin(local.signals?.jiraEverySec) }).filter(([, v]) => v && v > 0)) as Record<string, number>,
    /**
     * Slack channels read in full (plugins/slack/src/channels.ts): every message and thread reply becomes a
     * message with this category, whoever it is for. Needs the Slack user token with channels:history and
     * groups:history. `name` is what the page shows until Slack has told LazyWhale the channel's name.
     */
    slackChannels: (local.signals?.slackChannels ?? []).filter((c) => /^[CG][A-Z0-9]+$/.test(String(c?.id)))
      .map((c) => ({ id: String(c.id), name: c.name ? String(c.name).replace(/^#/, '') : null, category: String(c.category ?? 'channel').toLowerCase().replace(/[^a-z0-9-]/g, '') || 'channel' })),
    /** Work hours on this Mac's clock: from (inclusive) and to (exclusive) hour, and days (0 = Sunday). */
    workHours: { from: Number(local.signals?.workHours?.from ?? 8), to: Number(local.signals?.workHours?.to ?? 20), days: local.signals?.workHours?.days ?? [1, 2, 3, 4, 5] },
    /** Slack threads you took part in are read for new replies at most this often, the newest slackThreadsMax of them. */
    slackThreadsEveryMin: Math.max(1, Number(local.signals?.slackThreadsEveryMin ?? 3)),
    slackThreadsMax: Math.max(0, Number(local.signals?.slackThreadsMax ?? 8)),
    /** A conversation of more than three messages gets a short summary of the earlier ones (one Haiku call, off the hot path). */
    threadSummary: local.signals?.threadSummary ?? true,
    /** A new message with at least this priority (0-100, app/server/src/plugins/watchers/rank.ts) raises a desktop notification. */
    notifyAt: Number(local.signals?.notifyAt ?? 60),
    /**
     * How Jira is read: 'api' (the REST token below), 'claude' (Claude Code's own Atlassian connector, no token), or
     * 'auto' (the token when one is set up, else the connector). signals/jira.ts.
     */
    jiraVia: (['auto', 'api', 'claude'].includes(String(local.signals?.jiraVia)) ? local.signals!.jiraVia : 'auto') as 'auto' | 'api' | 'claude',
    /** The connector's read-only tools, as Claude Code names them (a claude.ai connector, or one added with claude mcp add). */
    jiraTools: local.signals?.jiraTools ?? ['mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql', 'mcp__claude_ai_Atlassian__getJiraIssue', 'mcp__claude_ai_Atlassian__searchConfluenceUsingCql',
      'mcp__atlassian__searchJiraIssuesUsingJql', 'mcp__atlassian__getJiraIssue', 'mcp__atlassian__searchConfluenceUsingCql', 'ToolSearch'],
    jiraModel: local.signals?.jiraModel ?? local.signals?.slackModel ?? 'haiku',
    /** Through the connector each look is a Claude call: at most this often. */
    jiraClaudeEveryMin: Math.max(2, Number(local.signals?.jiraClaudeEveryMin ?? 10)),
    // Haiku finds the same messages as Sonnet at about $0.01 a poll instead of $0.21 (measured 11-03).
    slackModel: local.signals?.slackModel ?? 'haiku',
    /** The model of a Gmail look (one short run with only the Gmail search and read tools). */
    gmailModel: local.signals?.gmailModel ?? local.signals?.slackModel ?? 'haiku',
    /** The Gmail connector's read-only tools a look may use. Never a send, draft or label tool. */
    gmailTools: local.signals?.gmailTools ?? ['mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Gmail__get_thread', 'ToolSearch'],
    /**
     * Senders whose mail is never a message for you (regular expressions on the address): notifications and lists. Jira,
     * GitHub and Confluence mail is left out because those sources are watched directly.
     */
    gmailIgnoreFrom: (local.signals?.gmailIgnoreFrom ?? ['no-?reply', 'do-?not-?reply', 'notifications?@', 'notify@', 'mailer-daemon', 'postmaster', 'bounces?[+@]', 'calendar-notification',
      '@(\\w+\\.)?atlassian\\.net$', '@github\\.com$', '@(\\w+\\.)?slack\\.com$', 'newsletter', 'digest@', 'marketing', 'alerts?@']).map((x) => new RegExp(x, 'i')),
    /** How often the connector check runs (hours), besides once at start. */
    connectorCheckHours: Math.max(1, Number(local.signals?.connectorCheckHours ?? 24)),
    /** How Slack is read: 'claude' (the claude.ai connector, above) or 'api' (a Slack user token, signals/slackApi.ts). */
    /** 'auto' (default): the Slack user token when the Keychain has one (an HTTP call per look), else the connector (a claude process per look). */
    slackVia: (local.signals?.slackVia ?? 'auto') as 'auto' | 'claude' | 'api',
    /** Keychain item holding the Slack user token (xoxp-…, account = me.email), for slackVia 'api'. */
    slackKeychain: local.signals?.slackKeychain ?? 'slack-user-token',
    /**
     * A file holding the Slack user token (one line, mode 600), read before the Keychain: where there is no Keychain
     * (Linux), or to keep the token with the other secrets.
     */
    slackTokenFile: expand(local.signals?.slackTokenFile ?? join(SECRETS_DIR, 'slack-token')),
    /** Before a message is classified, read what surrounds it: its Slack thread (one Haiku run a batch), its tickets, its PR. */
    context: local.signals?.context ?? true,
    /** A macOS notification for review requests, mentions, DMs and assignments. */
    notify: local.signals?.notify ?? true,
    jiraSite: local.signals?.jiraSite ?? (COMPANY ? `${COMPANY}.atlassian.net` : ''),
    /** For links to Slack threads on cards. */
    slackDomain: local.signals?.slackDomain ?? (COMPANY ? `${COMPANY}.slack.com` : 'app.slack.com'),
    /** Keychain item holding the Jira API token (account = me.email). Create it with: security add-generic-password -s lazywhale-jira -a <email> -w <token> */
    jiraKeychain: local.signals?.jiraKeychain ?? null,
    /** File holding the Jira API token (mode 600, outside the repo). Read before the Keychain item; used when it has a value. */
    // The secrets folder first; the older place (the data folder) still works when the token is there.
    jiraTokenFile: expand(local.signals?.jiraTokenFile ?? (existsSync(join(SECRETS_DIR, 'jira-token')) || !existsSync(join(DATA_DIR, 'jira-token')) ? join(SECRETS_DIR, 'jira-token') : join(DATA_DIR, 'jira-token'))),
    // Jira comments that are CI status, not people: release notices and landed-PR notices. Land failures still show.
    jiraIgnore: (local.signals?.jiraIgnore ?? ['^\\S+ is released by (deploy|ci|jenkins|deploy\\w*)\\b', '^Landed pull request #\\d+ in \\S+\\. Landed Commit:']).map((x) => new RegExp(x, 'i')),
  },
  /** Voice input (plugins/voice/src/voice.ts): whisper.cpp on this Mac turns speech into text, one short Claude call cleans it up. */
  voice: {
    enabled: local.voice?.enabled ?? true,
    /** Program names resolve over the server's PATH (Homebrew first). */
    whisper: local.voice?.whisper ?? 'whisper-cli',
    ffmpeg: local.voice?.ffmpeg ?? 'ffmpeg',
    model: expand(local.voice?.model ?? join(DATA_DIR, 'models', 'ggml-large-v3-q5_0.bin')),
    /** Whether the model was chosen in the config; when it was not and the default is not downloaded, the older turbo model is used. */
    modelChosen: !!local.voice?.model,
    /** Whisper's voice-activity model (Silero): cuts silence out before recognition, so a long recording does not loop. Optional. */
    vadModel: expand(local.voice?.vadModel ?? join(DATA_DIR, 'models', 'ggml-silero-v5.1.2.bin')),
    /** The default recognizer, Qwen3-ASR (plugins/voice/src/qwen.ts): its Python and its model folder, which LazyWhale installs itself (qwenInstall.ts) unless you name your own here. */
    qwenChosen: !!(local.voice?.qwenPython || local.voice?.qwenModel),
    qwenPython: expand(local.voice?.qwenPython ?? join(DATA_DIR, 'voice-qwen', 'bin', 'python3')),
    qwenModel: expand(local.voice?.qwenModel ?? join(DATA_DIR, 'models', 'Qwen3-ASR-1.7B-8bit')),
    /** The spoken language: 'auto' detects it per recording; 'zh' or 'en' fixes it. */
    lang: local.voice?.lang ?? 'auto',
    /** The model of the Claude cleanup, which Settings turns on (the voice plugin's own setting `polish`; `voice.polish` in an older config no longer does anything). */
    polishModel: local.voice?.polishModel ?? local.claude?.dispatchModel ?? 'sonnet',
    /** Extra words to expect (names, products), added to the built-in list. */
    vocabulary: local.voice?.vocabulary ?? [],
    /** How many recent recordings stay on this Mac (dataDir/voice/recordings) so a failed one can be recognized again; 0 keeps none. */
    keep: Math.max(0, Math.floor(Number(local.voice?.keep ?? 20)) || 0),
  },
  /**
   * The daily status (app/server/src/plugins/daily-status/dailyStatus.ts). `areas`: how items are grouped, highest priority first; an item's area
   * comes from its ticket's Jira project, and the order of `projects` inside an area ranks them too (INC before OPS).
   * Items with no ticket, or a project in no area, go under Other, last. `repoAliases`: short names for PR chips.
   * `jiraPriority`: fetch each ticket's Jira priority (one search per write) to rank items inside an area.
   */
  status: {
    areas: local.status?.areas ?? [],
    repoAliases: local.status?.repoAliases ?? {},
    jiraPriority: local.status?.jiraPriority ?? true,
  },
  /** Whether a session's terminal gets LazyWhale's look (app/looks/terminal); false: Claude Code's own. */
  sessionLook: local.ui?.sessionLook !== false,
  /** UI styles: the built-in ones in the repo's themes/, your own in `ui.themesDir` (app/server/src/themes.ts, docs/THEMES.md). */
  ui: {
    /** The language before one is picked in Settings; 'system' is this computer's (core/systemLanguage.ts). */
    lang: local.ui?.lang ?? 'system',
    builtinDir: join(APP, 'themes'),
    themesDir: expand(local.ui?.themesDir ?? join(DATA_DIR, 'themes')),
    /** Pets (plugins/pets/src/pets.ts): the built-in ones in the repo, yours in this folder. */
    petsBuiltinDir: join(APP, 'pets'),
    petsDir: expand(local.ui?.petsDir ?? join(DATA_DIR, 'pets')),
  },
  serviceLabel: local.service?.label ?? 'local.lazywhale',
  /** LAZYWHALE_TMUX: a throwaway tmux server for a test (app/server/test/sessions/resident.mts); never set it for the real server. */
  tmuxSocket: process.env.LAZYWHALE_TMUX ?? (OBSERVE ? 'lazywhale-observe' : DEV ? 'lazywhale-dev' : 'lazywhale'),
  /** Watch only (LAZYWHALE_OBSERVE=1, core/observe.ts): LazyWhale reads and changes nothing. */
  observe: OBSERVE,
  /** An idle task session with nothing running goes to sleep after this many minutes. */
  sleepAfterMin: Number(process.env.LAZYWHALE_SLEEP_MIN ?? 5),
};

/** How prompts name the person LazyWhale works for. */
export const ME = config.me.short || 'the user';
export const ROLE = config.me.role;
