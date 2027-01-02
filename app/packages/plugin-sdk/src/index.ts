/*
 * The LazyWhale plugin SDK (docs/PLUGIN-SPEC.md): the only LazyWhale package a plugin may import. A plugin runs in the
 * extension host, a process of its own beside the server, so everything here is asynchronous and every value that
 * crosses is JSON.
 */

/** The API's version. A plugin's `engines.lazywhale` names the range it was written for. */
export const API_VERSION = '0.1.16';

/** What looks like a ticket and is not: standards, ciphers, model and hardware names. */
const NO_TICKET = /^(?:UTF|ISO|SHA|SHA2|SHA3|AES|RSA|ECDSA|RFC|HTTP|HTTPS|TLS|SSL|TCP|UDP|CVE|CWE|PEP|JEP|JSR|IEEE|ECMA|ANSI|ASCII|WINDOWS|LATIN|GPT|CLAUDE|GLM|LLAMA|QWEN|COVID|USB|HDMI)-/;
/** The ticket keys in a text ("INC-2025"), each once; not "UTF-8", "SHA-256" or "CVE-2026-1234". */
export const ticketKeys = (text: string): string[] => [...new Set([...text.matchAll(/(?<![\w-])([A-Z][A-Z0-9]+-\d+)\b/g)].map((m) => m[1]!).filter((k) => !NO_TICKET.test(k)))];

/** A text in the languages it is there in; English is shown for the others. In a manifest, "%key%" stands for the text of that key in the plugin's languages/*.json. */
export type { Text, Value as TextValue, Values as TextValues } from '@lazywhale/language';
import type { Text, Values as TextValues } from '@lazywhale/language';
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export interface Disposable { dispose(): void }

/** What a plugin asks for in its manifest. The server refuses a call whose permission is not declared. */
export const PERMISSIONS = {
  'tasks.read': 'Read the state and report of any task',
  'tasks.create': 'Create tasks, and end the ones it created',
  'tasks.note': "Write notes on any task's timeline",
  'executors.provide': 'Run the sessions of tasks with another coding agent; every step it asks about goes to the approval gate',
  'connectors.provide': 'Bring new messages from an app into your inbox',
  'apps.read': 'Read the app it connects, with the login LazyWhale has; it never sees the login',
  'models.use': 'Ask the model short questions, on your Claude account',
  'work.read': 'Read the words in your Jira tickets, Confluence pages and Slack messages',
  'remote.open': 'Let your own devices open LazyWhale over your private network',
  'conversations.read': 'Read all your kept conversations, with their images and files',
} as const satisfies Record<string, string>;
export type Permission = keyof typeof PERMISSIONS;

export interface ToolDef {
  /** The tool's name for a task's session, unique among all plugins. */
  name: string;
  title: string;
  /** `{{me}}` stands for the name the sessions use for the user. */
  description: string;
  /** JSON Schema of the arguments (an object). */
  inputSchema: { [k: string]: Json };
  readOnly?: boolean;
  /** One line for the sessions' instructions, on when to use it. */
  instruction?: string;
}
/**
 * A command with more to say than its name. `timeoutMs`: how long it may take (30 s without it, at most 10 minutes).
 * `file`: it is reached through /api/plugins/<id>/file/<name> instead of /command/<name>. `out`: a GET that answers with
 * a file (it returns FileOut), so it must only read. `in`: a POST whose body is a file (its argument is a FileIn).
 */
export interface CommandDef { name: string; timeoutMs?: number; file?: 'in' | 'out' }
/** The file at `file` goes to the page as it is: an image, audio or video. */
export interface FileOut { file: string; type: string; /** The browser may keep it, asking each time whether it changed; without it nothing is kept. */ cache?: boolean }
/** What the page sent, in a file that is gone once the command has answered, and the words of the address (`?task=…`). */
export interface FileIn { file: string; type: string; bytes: number; query: { [k: string]: string } }
export interface ScheduleDef { id: string; everyMs: number; firstMs?: number }
/** A coding agent that can run a task's session, besides the built-in Claude. `title` is its product name. */
/** `box`: it has no sandbox of its own and speaks ACP over stdin and stdout. LazyWhale runs it in its sandbox, puts it on the session's socket, and gives it a model API of the user's (SessionSpec.box).
 * `{ hosts }` instead of true: it has a sign-in of its own, kept in its home, and reaches these hosts (and what is under them), on port 443, and nothing else. It has no shell: commands run through LazyWhale's tool `run`, in a sandbox without network. */
export interface ExecutorDef { id: string; title: string; box?: boolean | { hosts: string[] }; /** The https address of its maker's service; Settings → Connectors shows whether it answers. Left out when it only runs the user's model APIs. */ service?: string; /** How LazyWhale gets it in one click, for a user who does not have it. */ install?: AgentInstall; /** Its own program can be shown on a session that runs (Executor.terminal). */ terminal?: boolean }
/** The version this plugin was tried with, as its maker gives it out. `command`: one line that installs it by hand in a terminal. */
export interface AgentInstall { version: string; command: string; arm64: AgentPackage; x64: AgentPackage }
/** A .tgz or .zip. `integrity`: "sha512-" or "sha256-" and the sum in base64. `file`: the program in it; one that ends in .br is unpacked too. */
export interface AgentPackage { url: string; bytes: number; integrity: string; file: string }
/** Where a connector stands on the page; the page shows them in the order below. */
export type ConnectorCategory = 'chat' | 'mail' | 'work' | 'code' | 'design' | 'other';
export const CONNECTOR_CATEGORIES: readonly ConnectorCategory[] = ['code', 'chat', 'work', 'mail', 'design', 'other'];
/**
 * How the user signs in. claude: through Claude's own connection to the app. token: an API token. oauth: a sign-in page.
 * code: an address and a code, typed on the page. cli: the app's own program on this Mac, already signed in.
 */
export type SignIn = 'claude' | 'token' | 'oauth' | 'code' | 'cli';
export const SIGN_INS: readonly SignIn[] = ['claude', 'token', 'oauth', 'code', 'cli'];
/**
 * How often something is looked at, in minutes. Every field may be left out: LazyWhale has a default for each. The user's
 * own choice (Settings → Message watcher) wins, but is never below `atLeast`.
 */
export interface WatchDef {
  /** In work hours: the wait after a look that brought something new, and the longest wait while nothing comes. */
  every?: [number, number];
  /** The same outside work hours. */
  offHours?: [number, number];
  /** The shortest wait the app puts up with. */
  atLeast?: number;
  /** The same when it is read through Claude: each look is a run of the model. */
  atLeastThroughClaude?: number;
  /** How many times longer the wait gets while nobody has LazyWhale open; 1 without it, for what should notify at once. */
  unseenSlower?: number;
  /** How long one look may take, in seconds. */
  deadline?: number;
}
/** One thing a connector brings (Atlassian: Jira and Confluence). `id` is the name given to ctx.connectors.provide. */
export interface PartDef {
  id: string;
  title: string | Text;
  /** What is read there, one line each. `{n}` is the number of entries in `needs`. */
  reads?: Text[];
  /** It can be watched for new messages. Left out: it only connects, and there is nothing to watch. */
  watch?: WatchDef;
  /** Its messages are shown as this other part's. */
  shownAs?: string;
  /** A list in LazyWhale's configuration (one of `config`): without entries there is nothing to read, and the part is not shown. */
  needs?: string;
}
/** What the user types to connect, for the sign-in `code`. `url`: where the code is made. */
export interface ConnectForm { example: string; code: Text; url: string; steps: Text[] }
/**
 * Something about the user the app cannot be read without (Slack: their member ID). Until it is there the Connectors page
 * asks for it, with these steps, and the app is not looked at. `key` is one of `config`, where the plugin reads it.
 * `pattern`: what in the typed text is the value, so that a pasted link can do; what does not match is refused.
 */
export interface SetupDef { key: string; title: Text; steps?: Text[]; example: string; pattern: string }
/**
 * An app the plugin connects: one sign-in, and what it brings. Another plugin may add parts to it by naming the same `id`
 * and its own `parts`, without a title. `{ id, title }` alone is an app with one part of the same name, which is watched.
 */
export interface ConnectorDef {
  id: string;
  title?: string | Text;
  category?: ConnectorCategory;
  signIn?: SignIn[];
  form?: ConnectForm;
  setup?: SetupDef[];
  parts?: PartDef[];
}

/**
 * A setting of the plugin's own. LazyWhale draws it on the plugin's settings page, checks and keeps the value, and the
 * plugin reads it with ctx.settings.get(key); the event `settings` says that one changed.
 */
export type SettingDef = { key: string; title: Text; description?: Text } & (
  | { type: 'boolean'; default: boolean }
  | { type: 'number'; default: number; min?: number; max?: number }
  | { type: 'text'; default: string; placeholder?: Text }
  | { type: 'choice'; default: string; options: { value: string; label: Text }[] });

/** A page LazyWhale has and a plugin turns on. */
export type PageName = 'phone' | 'feedback' | 'guide';

/** package.json's `lazywhale` field. LazyWhale reads it without running any of the plugin's code. */
export interface Manifest {
  id: string;
  displayName: Text;
  description: Text;
  /** `onStartup`: started once LazyWhale is up. Without it, started by the first call to a command, tool or schedule. */
  activationEvents?: 'onStartup'[];
  permissions?: Permission[];
  /** false: off until the user turns it on. On when left out. */
  enabledByDefault?: boolean;
  /** It only reads, so it may run in watch-only mode. */
  readOnly?: boolean;
  /** LazyWhale's settings and the parts of its configuration it reads (ctx.settings, ctx.config). Its own settings go in contributes.settings. */
  settings?: string[];
  config?: string[];
  contributes?: { settings?: SettingDef[]; commands?: (string | CommandDef)[]; tools?: ToolDef[]; schedules?: ScheduleDef[]; /** Kinds of waiting-list card. */ cards?: string[]; /** Needs the permission executors.provide. */ executors?: ExecutorDef[]; /** Needs the permission connectors.provide. */ connectors?: ConnectorDef[]; /** Pages of LazyWhale's own that it turns on: `phone`, the page a phone gets; `feedback`, Requests & feedback with its button at the top right; `guide`, the setup guide. */ pages?: PageName[] };
}

// ----- connectors: the plugin knows how to read an app; LazyWhale decides when, keeps the place it got to, and does the rest -----

/** One message, in the shape the inbox keeps. */
export interface Message {
  /** The same each time this message is found, and unlike any other app's: a message is stored once by its id. */
  id: string;
  kind: 'review_request' | 'mention' | 'assigned' | 'pr_activity' | 'dm' | 'reply' | 'comment' | 'mail' | 'cc' | 'channel';
  title: string;
  text: string;
  url: string | null;
  author: string | null;
  /** ISO time. */
  at: string;
  /** What it is about (a PR, a thread, a ticket): messages with one key are one conversation. */
  sourceKey: string | null;
  /** Of a message in a watched channel: the channel's category (signals.slackChannels). */
  category?: string;
  /** An app or a bot wrote it. */
  bot?: boolean;
}
/** Something the user did in the app that may answer earlier messages. */
export type Handled =
  | { kind: 'slack'; channel: string; threadTs: string | null; ts: string; /** In a one-to-one DM: the other person. */ withId?: string | null }
  | { kind: 'gmail'; thread: string; at: string }
  /** The user's own mail in a conversation of another mailbox. `key`: the conversation's sourceKey. */
  | { kind: 'mail'; key: string; at: string }
  | { kind: 'jira'; key: string; at: string }
  /** A review request that is no longer pending. */
  | { kind: 'review-gone'; url: string };
/** An open pull request that asks for the user's review now. `key` groups the ones to review together. */
export interface OpenReview { key: string; repo: string; number: number; title: string; url: string; author: string; draft: boolean; createdAt: string }
export interface LookResult {
  messages: Message[];
  /** The first look ever: what it finds was there before, so nobody is told about it. */
  baseline: boolean;
  /**
   * Where the next look goes on from. LazyWhale stores it together with the messages and gives it back; when a look
   * fails, or its messages are not stored, the next one gets the old state again. Any JSON; the plugin's own shape.
   */
  state: Json | object;
  handled?: Handled[];
  /** Every pull request that asks for the user's review now, for an app that has them. */
  openReviews?: OpenReview[];
  /** The plugin did not look this time (it reads through Claude, and did so a few minutes ago): nothing changes, not even the state. */
  skip?: boolean;
  /** The user did something there since the last look (sent a message), so an answer may come soon: the next look comes sooner. */
  active?: boolean;
  /** Something the look could not read although it worked (a missing permission), for the app's row; left out when all is well. */
  note?: string;
  /** Every message still there, as `channel/ts`, from the given times on (epoch seconds): one LazyWhale has and this list has not was deleted by its sender. Only for a look that lists everything. */
  present?: { keys: string[]; dmFrom: number; mentionFrom: number };
  /** Names learned on the way, so that the page can show them instead of ids. */
  names?: { people?: { [id: string]: { name: string; bot: boolean } }; channels?: { id: string; name?: string; dmWith?: string | null }[] };
}
/** One part of a connector, as the plugin does it. Both throw SignInNeeded or RateLimited when that is why. */
export interface Connector {
  /** Asks the app who the user is there. Throws with the reason when that does not work. Not needed for an app read through Claude: LazyWhale checks that connection itself. */
  test?(signal: AbortSignal): Promise<{ account: string }>;
  /** What is new since `state` (null: never looked). It only reads, and keeps nothing itself. `others`: the states of the plugin's other connectors, by id. */
  look(state: Json, signal: AbortSignal, others: { [connector: string]: Json }): Promise<LookResult>;
}

// ----- executors: the plugin knows how to talk to an agent; LazyWhale decides what the agent may do -----

export interface SessionRef {
  choice?: { model: string; effort: string };
  id: string;
  task: string | null;
  /** The task's folder: the agent works here. */
  cwd: string;
  /** Where the agent's control socket goes (short enough for a Unix socket). The gate keeps the tasks away from it. */
  socket: string;
  /** This executor's own folder, for its settings and login, guarded like `socket`. Shared by its sessions; with `box: true` each has its own. */
  home: string;
}
export interface SessionSpec extends SessionRef {
  /** The task's standing instructions, for the agent's system prompt. */
  instructions: string;
  /** LazyWhale's own tools: the one MCP server the session gets. */
  mcp: { name: string; command: string; args: string[]; env: Record<string, string> };
  box?: BoxSpec;
}
/** For an executor with `box`. Every address is on this Mac, and wants `headers`; no key of the user's is here. */
export interface BoxSpec {
  headers: Record<string, string>;
  /** With `box: true`: the API its model calls go through. `url` is what comes before /chat/completions, /responses or /messages. */
  model?: { url: string; format: 'chat' | 'responses' | 'messages'; name: string; context: number; output: number };
  /** LazyWhale's tools over HTTP, instead of `mcp`. Each call is checked by the gate there. One of them runs a command outside the sandbox. */
  tools: { url: string };
  /** With `box: { hosts }`: the only way out, as a proxy address (HTTPS_PROXY). It holds this run's pass. */
  proxy?: string;
}
/** What LazyWhale runs for a session, in the task's tmux window. `command` is an absolute path. */
/** With `box`: the agent's own program, which speaks ACP; LazyWhale puts the sandbox around it and sets HOME and TMPDIR. */
export interface LaunchSpec {
  command: string; args: string[]; env?: Record<string, string>;
  /** With `box: { hosts }`: what the sandbox needs to know of the agent, all as absolute paths. `programs`: what it may start besides itself (a file, or a folder of them). `writes`: folders it writes besides the task's, its home and the temporary one. `locked`: what in its home it may not change. `listens`: its own parts talk over a local port that it picks. */
  confine?: { programs: string[]; writes: string[]; locked: string[]; listens?: boolean };
}
/** `model`: its id. `efforts`: its reasoning levels, `normal` the one it has by itself. `name`: as the user reads it, where the id does not say it well. `standard`: the one that runs when none was chosen. `note`: what to know before choosing it, in the user's language. */
export interface ModelOption { model: string; efforts: string[]; normal?: string; name?: string; standard?: boolean; note?: string }
/** Whether the agent can be used on this Mac now; `problem` tells the user what to do about it. */
export interface ExecutorCheck { /** The models to choose from. */ modelOptions?: ModelOption[]; /** It works, without the user's own account: on models that are free. LazyWhale does not change to it unasked, as they agreed to nothing there; with `signIn` it offers that too. */ free?: boolean; ok: boolean; version?: string; /** The account it is signed in to, when it can also sign out (`signOut`). */ who?: string; /** Why, for the user: ctx.tr. */ problem?: string; /** What would help: getting it, getting the version this plugin knows, signing in. Without it only `problem` is shown. */ need?: 'install' | 'version' | 'signIn' }
/** A sign-in to the agent's own account. idle: none goes on, or it is done (`check` says which). open: the user signs in on the page at `url`; `opened`: the agent opened it in the browser itself. */
export interface ExecutorSignIn { state: 'idle' | 'starting' | 'open' | 'failed'; url: string | null; opened?: boolean; /** In words for the user. */ error: string | null }
/** How much of the agent's account is used, as the agent itself says. What it does not tell is null. */
export interface ExecutorUsage {
  plan: string | null;
  /** `name`: set when a limit is for one model only. `minutes`: how long its window is. */
  limits: { name: string | null; minutes: number | null; usedPct: number; resetsAt: string | null }[] | null;
  /** `days`: YYYY-MM-DD, oldest first; a day without use may be missing. */
  tokens: { total: number | null; peakDay: number | null; streak: number | null; longestStreak: number | null; days: { date: string; tokens: number }[] | null } | null;
}

/** `schema`: the JSON Schema the answer must have; without it the answer is text. `images`: files to show with it. `effort`: how much thought it is worth. `model`: the one the user chose for this agent, if any. */
export interface AgentQuestion { prompt: string; schema?: { [k: string]: Json }; images?: string[]; effort: 'low' | 'medium' | 'high'; model?: string; timeoutMs: number }
/** `text`: what the model said; with a schema, JSON. `why` of a failure, for LazyWhale: setup (it cannot be used until the user does something), limit (its account has nothing left for now). `problem`: in words for the user. */
export type AgentAnswer =
  | { ok: true; text: string; model: string | null; tokens: { input: number; cached: number; output: number } | null }
  | { ok: false; why: 'setup' | 'limit' | 'other'; problem: string };

/** An app the agent's account is connected to, at the agent's own maker. off: connected, but the account does not let the agent use it. */
export interface AgentApp { id: string; name: string; state: 'ok' | 'off' }

/** `command` and `cwd` are absolute paths. It gets `env` and the plain things a program needs, nothing else of the user's environment. */
export interface TerminalProgram { command: string; args: string[]; env?: Record<string, string>; cwd?: string }

export interface Executor {
  /** `home`: this executor's own folder (SessionRef.home). */
  check(home: string): Promise<ExecutorCheck>;
  /** Only for an agent that can tell it. Throws, in words for the user, when it cannot be read now. */
  usage?(home: string): Promise<ExecutorUsage>;
  /** Only for an agent with an account of its own. start: begins one (or goes on with the one there is) and answers at once. state: how it stands. cancel: ends it. */
  signIn?(home: string, act: 'start' | 'state' | 'cancel'): Promise<ExecutorSignIn>;
  /** Forgets the login in `home`; the user's own one for the same agent stays. */
  signOut?(home: string): Promise<void>;
  /**
   * One question, answered by the agent's model alone: LazyWhale's own short work (the chat, summaries, sorting messages)
   * when this agent is the one in use. Its text may come from strangers, so the model must have no tool it could use.
   * Without this method, LazyWhale asks another agent or API.
   */
  ask?(home: string, q: AgentQuestion, signal: AbortSignal): Promise<AgentAnswer>;
  /** Which apps (Gmail, Slack…) the account in `home` is connected to; only for an agent whose maker keeps such a list. Throws, in words for the user, when it cannot be read now. */
  apps?(home: string): Promise<AgentApp[]>;
  /**
   * The agent's own program, shown in the page's terminal on the session that runs; null when it cannot be just now. What
   * is typed there is a message like any other (`message` with role user), and a step is still asked about with askGate
   * and nowhere else: a program that could answer for the user, or change what the agent may do, must not be given.
   * Needs `terminal: true` in the manifest. Without it LazyWhale shows the conversation there.
   */
  terminal?(s: SessionRef): Promise<TerminalProgram | null>;
  launchSpec(s: SessionSpec): Promise<LaunchSpec>;
  /** The process was started: connect to it, and start the session's conversation or go on with the one it had. Throws when the agent is not confined as it should be. */
  open(s: SessionSpec): Promise<void>;
  /** A message for the agent; one sent in the middle of a turn joins it. */
  send(s: SessionRef, text: string): Promise<void>;
  /** Stops the turn; the session stays. */
  interrupt(s: SessionRef): Promise<void>;
  /** The process is about to be ended. */
  close(s: SessionRef): Promise<void>;
}

/** A step the agent asks to take. What fits none of these is not asked about: it is refused. */
export type GateCall =
  /** `outside`: with `box`, one that LazyWhale runs outside the sandbox. */
  | { kind: 'command'; command: string; cwd?: string; outside?: boolean }
  /** Typed into a program that runs already. */
  | { kind: 'input'; text: string }
  /** `text`: what the change writes (a new file's content, the lines an update adds). */
  | { kind: 'files'; changes: { path: string; op: 'add' | 'update' | 'delete'; text: string; moveTo?: string }[] }
  /** Reads a file, or looks through a folder. */
  | { kind: 'read'; path: string }
  | { kind: 'tool'; server: string; tool: string; input: { [k: string]: Json } };
/** Allowed for this one step only. Anything but `allow: true` (an error, no answer) means the step must not run. */
export interface GateAnswer { allow: boolean; reason?: string }

export type SessionEvent =
  /** It works on something; `text` is one line on what. */
  | { kind: 'working'; text?: string }
  /** user: what the user typed in the agent's own program (Executor.terminal). */
  | { kind: 'message'; role: 'assistant' | 'tool' | 'note' | 'user'; text: string }
  /** How a step the gate allowed ended. */
  | { kind: 'result'; call: GateCall; ok: boolean; output: string }
  /** The turn ended. `text`: the agent's last words in it. */
  | { kind: 'idle'; text?: string }
  /** The agent's account has nothing left for now. */
  | { kind: 'limit'; text: string }
  | { kind: 'ended'; text?: string };

export interface Card {
  /** Unique within the plugin. */
  id: string;
  /** One of the manifest's `cards`. */
  kind: string;
  title: string;
  body?: string;
  task?: string | null;
  createdAt: string;
  /** What the kind's own renderer on the page needs. */
  meta?: { [k: string]: Json };
}

export interface TaskInfo {
  id: string;
  state: 'proposed' | 'ready' | 'running' | 'waiting' | 'sleeping' | 'done' | 'blocked' | 'dropped' | 'archived' | (string & {});
  /** What it reported when it was done. */
  summary: string | null;
  /** Cards and questions of it that wait on the user. */
  waiting: number;
  /** When it will be cleaned up, once it is done. */
  cleanupAt: string | null;
}
/** What a task is about. */
export interface TaskAbout { title: string; /** Its first 20,000 characters. */ goal: string; /** Its tickets, pull requests and other sources: `INC-123`, `Slack`. */ refs: string[] }
/** A question for the model that is answered with JSON of this shape. It gets no tools. */
export interface ModelAsk {
  prompt: string;
  /** JSON Schema of the answer (an object). */
  schema: { [k: string]: Json };
  /** A model's name; without it, the one LazyWhale uses for its own short questions. */
  model?: string;
  /** Someone waits for the answer: it goes ahead of background work. */
  urgent?: boolean;
  /** 2 minutes without it, at most 10. */
  timeoutMs?: number;
}
/** A piece of the user's own work: a ticket's summary and labels, a page's title, or (`person`) a colleague's name. */
export interface WorkText { text: string; person?: boolean }
export interface NewTask {
  title: string;
  goal: string;
  /** Unique within the plugin: asking twice with one key gives the same task. */
  key: string;
  type?: string;
  tags?: string[];
  /** Put it first in line for the next free session. */
  first?: boolean;
  /**
   * Its session may send nothing: the approval gate itself refuses every outward write and says this reason. It holds
   * whether or not the plugin runs.
   */
  noOutward?: string;
}

/** The caller of a tool: the task its session works on. */
export interface Caller { task: string | null }
export interface Env { /** The user's language: en, zh, or another that has a file. */ lang: string; /** What the sessions call the user. */ me: string; /** The user's job, in a few words. */ role: string }

/** One kept conversation: a task with all its parts (a /clear starts another), or a day of the main chat. */
export interface ConversationInfo {
  /** The task's id (M-5), the day (2026-12-31), or k<number> for one without a task. */
  id: string;
  source: 'task' | 'main';
  /** Empty for a day of the main chat. */
  title: string;
  task: string | null;
  /** The coding agent it was held with; null in the main chat. */
  agent: string | null;
  createdAt: string; updatedAt: string;
  /** What the task was for, and what came out. */
  about: string; result: string;
  parts: number;
  /** How big its record is; 0 for the main chat. */
  bytes: number;
}
/** An image or a file: `save` puts what `ref` stands for into the plugin's folder. */
export interface ConversationFile { type: 'image' | 'file'; ref: string; name: string; bytes: number }
export type ConversationBlock =
  | { type: 'text'; text: string }
  | ConversationFile
  /** A step the agent took. `title`: what it is for, in a line. `input`: a command as it is, anything else as JSON. */
  | { type: 'tool'; name: string; title: string; input: string; output: string; failed?: boolean; images?: ConversationFile[] };
export interface ConversationMessage {
  id: string;
  /** Which part of the conversation, from 1; only when it has several. */
  part?: number;
  /** note: something that happened, such as a stop. */
  role: 'user' | 'assistant' | 'note';
  createdAt: string;
  content: ConversationBlock[];
}
export interface ConversationPage { messages: ConversationMessage[]; /** How many passwords and tokens were hidden in these. */ hidden: number; next: string | null }

/** How a program ended. `said`: the last it wrote. `stopped`: the plugin or LazyWhale ended it. `error`: it could not be started. */
export interface ProgramEnd { code: number | null; signal: string | null; error: string | null; said: string; stopped: boolean }
export interface Program {
  /** null when it could not be started. */
  readonly pid: number | null;
  readonly stdin: import('node:stream').Writable;
  /** What it writes, for the plugin with `stdout: 'read'`; else it is in the log. */
  readonly stdout: import('node:stream').Readable;
  /** Never rejects. */
  readonly ended: Promise<ProgramEnd>;
  /** Asks it and all it started to end, and ends them after `ms` (`stopMs`); 0 ends them at once. */
  stop(ms?: number): Promise<ProgramEnd>;
}
export interface ProgramOptions {
  cwd?: string;
  /** Beside what the plugin's process has. */
  env?: { [k: string]: string | undefined };
  /** It gets `env` and nothing else, so keys among the user's own variables stay out of it. */
  onlyEnv?: boolean;
  /** `read`: the plugin reads what it writes (then it must read all of it). Else each line goes to the plugin's log, as what it writes to stderr always does. */
  stdout?: 'read' | 'log';
  /** How long it has to end by itself when asked: 3 s unless said otherwise. */
  stopMs?: number;
  /** It may run no longer than this. */
  timeoutMs?: number;
  /** It goes on when LazyWhale or the plugin starts again; `running` finds it then. Turning the plugin off ends it all the same. Its output has no reader then: it must bear that. */
  keep?: boolean;
  /** A word kept with it, such as the version it runs; `running` gives it back. */
  tag?: string;
}
/**
 * Programs that go on beside the plugin. LazyWhale ends them with the plugin, also after a crash, and writes down what they say.
 * For one short command, node's own `execFile` with a timeout will do.
 */
export interface Programs {
  /** `name`: what it is called in the log; letters, digits, - and _. */
  start(name: string, command: string, args?: string[], o?: ProgramOptions): Program;
  /** The one of that name that runs, also one from before a restart. */
  running(name: string): { pid: number; tag: string | null } | null;
  /** Ends each of that name, also one from before a restart. */
  stop(name: string, ms?: number): Promise<void>;
}

/** Small values of the plugin, kept over updates and restarts: each is the file `<name>.json` in its `dataDir`. Much data, or data to search, belongs in a database of its own. */
export interface Storage {
  /** Null: not there, or it could not be read (then it is put aside and the log says so). */
  get<T = Json>(name: string): T | null;
  /** The whole value, at once: a crash or power cut leaves the old or the new one. `name` may have parts: `sessions/M-7`. */
  set(name: string, value: unknown): void;
  delete(name: string): void;
}

/** Timers that end with the plugin, before its `deactivate`. An error in one goes into the log. Steady work is better declared as a schedule in the manifest. */
export interface Timers {
  after(ms: number, f: () => unknown): Disposable;
  /** Never two runs at once: a turn is left out while the last one still works. */
  every(ms: number, f: () => unknown): Disposable;
}

export interface PluginContext {
  readonly id: string;
  /** This plugin's own folder. Its files outlive updates and restarts. */
  readonly dataDir: string;
  /** The language and the user's name now; they follow the settings. */
  readonly env: Env;
  /** The text in the page's language. */
  tr(key: string, values?: TextValues): string;
  /**
   * What happened, for whoever looks into it: Settings → Plugins shows it on this plugin's page for 7 days. LazyWhale adds the
   * plugin, the call and its task, and masks secrets. `data` holds what belongs to the line (an id, a status, the error caught).
   */
  readonly log: { info(text: unknown, data?: unknown): void; warn(text: unknown, data?: unknown): void; error(text: unknown, data?: unknown): void };
  readonly programs: Programs;
  readonly storage: Storage;
  readonly timers: Timers;
  readonly commands: { handle<A = Json, R = unknown>(name: string, f: (args: A, call: { /** The page no longer waits for it, or it took too long. */ signal: AbortSignal }) => R | Promise<R>): Disposable };
  /** The value now, of one of the manifest's `settings`. They follow the user: see on('settings'). */
  readonly settings: { get<T = Json>(key: string): T };
  /** One of the manifest's `config`. It changes only when LazyWhale restarts. */
  readonly config: { get<T = Json>(key: string): T };
  readonly models: { json<T = Json>(q: ModelAsk, signal?: AbortSignal): Promise<T> };
  readonly work: {
    /** Goes through the user's tickets or pages of the last year, some thousands at a time. */
    texts(source: 'jira' | 'confluence'): AsyncIterable<WorkText[]>;
    /** The team's own words in Slack, picked by the model; it takes minutes. */
    slackTerms(): Promise<{ term: string; count: number; zh?: string | null }[]>;
  };
  /**
   * Needs the permission conversations.read. The conversations LazyWhale keeps, only to read. What looks like a password
   * or a token is hidden before the plugin gets it, unless `mask` is false; images and other files are not looked into.
   */
  readonly conversations: {
    /** All of them, the latest first. */
    list(): Promise<ConversationInfo[]>;
    /** One from its start, some hundred messages at a time. */
    read(id: string, o?: { mask?: boolean; signal?: AbortSignal }): AsyncIterable<ConversationPage>;
    /** Writes an image or file (its `ref`) to `to`, a path in this plugin's `dataDir`. */
    save(ref: string, to: string): Promise<void>;
    /** Writes the agent's own records of it into the folder `to`, in this plugin's `dataDir`. */
    original(id: string, to: string, o?: { mask?: boolean; signal?: AbortSignal }): Promise<void>;
  };
  /**
   * Needs the permission remote.open. Lets the user's own devices open LazyWhale through a proxy on this Mac that writes
   * the sender's account on every request (Tailscale Serve). LazyWhale lets in that one account only.
   */
  readonly remote: {
    /** The names the proxy answers to, and the account let in; null closes it. It is closed too when the plugin is turned off. */
    set(r: { names: string[]; login: string; /** There is an https address as well: LazyWhale sends notifications to the phone only then. */ secure?: boolean } | null): Promise<void>;
    /** When each device last opened something, by its address. */
    seen(): Promise<Record<string, string>>;
  };
  /** The key of the desktop pet's window, which then needs no permission of its own. For lazywhale.pets only. */
  readonly page: { key(): Promise<string> };
  /** The result is the text the session reads. */
  readonly tools: { handle<A = Json>(name: string, f: (args: A, caller: Caller) => string | Promise<string>): Disposable };
  /**
   * It runs, but something is missing that only the user can give (a sign-in, a download): one sentence in their language,
   * which the page shows beside its name. Null: all is well. Forgotten when the plugin stops.
   */
  readonly health: { set(problem: string | null): void };
  /** Never two runs of one schedule at once. */
  readonly schedules: { handle(id: string, f: () => unknown): Disposable };
  /** The plugin's cards on the waiting list, all of them each time. LazyWhale keeps the last list it got. */
  readonly cards: { set(cards: Card[]): Promise<void> };
  readonly tasks: {
    /** The task types to choose from. */
    types(): Promise<{ id: string; label: string }[]>;
    /** The tasks that exist, by id. */
    get(ids: string[]): Promise<Record<string, TaskInfo>>;
    /** Null: no such task. */
    about(id: string): Promise<TaskAbout | null>;
    /** The task made with this key, whatever its state. */
    find(key: string): Promise<string | null>;
    create(t: NewTask): Promise<string>;
    note(id: string, title: string, text?: string | null): Promise<void>;
    // These four work only on tasks this plugin made.
    drop(id: string, reason: string): Promise<void>;
    /** A done task is not cleaned up until `release`. */
    keep(id: string): Promise<void>;
    release(id: string): Promise<void>;
    /** Cleans it up now; what is in its worktree is thrown away. */
    discard(id: string): Promise<void>;
  };
  readonly executors: {
    provide(id: string, e: Executor): Disposable;
    /** The sessions of this plugin's executors whose process runs now: after a restart of the plugin or of LazyWhale, `open` them again. */
    live(): Promise<SessionSpec[]>;
    event(session: string, e: SessionEvent): Promise<void>;
    askGate(session: string, call: GateCall): Promise<GateAnswer>;
  };
  readonly connectors: { provide(id: string, c: Connector): Disposable };
  /** Needs the permission apps.read. Only for the apps this plugin connects, and only to read. */
  readonly apps: {
    /** How LazyWhale gets at the app now: with a key of the user's own ('token': use get), or through Claude's connection to it ('claude': use ask). */
    via(connector: string): Promise<'token' | 'claude'>;
    /**
     * One read of the app's own API with the user's key, which stays with LazyWhale. `path`: from the site's root, with its
     * query. `body`: for a search that the API takes as a POST. Only the reads that core/appReads.ts lists.
     */
    get<T = Json>(connector: string, path: string, body?: Json, signal?: AbortSignal): Promise<T>;
    /**
     * Reads the app through Claude's own connection to it. `prompt` says what to look up and which JSON to answer with.
     * LazyWhale decides which read tools and which model it gets. It throws, with what to do, when Claude has no connection.
     */
    ask<T = Json>(connector: string, prompt: string, signal?: AbortSignal): Promise<T>;
  };
  /** `tasks`: a task or one of its cards changed. */
  on(event: 'tasks' | 'settings', f: () => unknown): Disposable;
  /** What the plugin shows changed: open pages read it again. */
  changed(): void;
  /** Disposed when the plugin stops. Handlers registered through ctx are here already. */
  readonly subscriptions: Disposable[];
}

/** Why a plugin stops: the user turned it `off`, or it starts again at once. */
export type StopReason = 'off' | 'restart';
export interface Plugin { activate(ctx: PluginContext): void | Promise<void>; /** Not called when LazyWhale itself ends. */ deactivate?(why: StopReason): void | Promise<void> }
export const definePlugin = (p: Plugin): Plugin => p;

/** An error whose message is meant for the user or the session. `code` is an HTTP status; the page gets `data` beside the message. */
export class PluginError extends Error {
  code: number;
  data?: { [k: string]: Json };
  constructor(message: string, code = 400, data?: { [k: string]: Json }) { super(message); this.name = 'PluginError'; this.code = code; if (data) this.data = data; }
}
/** The app does not take the sign-in any more: LazyWhale stops looking and asks the user to sign in again. */
export class SignInNeeded extends PluginError { constructor(message: string) { super(message, 401, { problem: 'sign-in' }); } }
/** The app says to wait: LazyWhale looks again after that many seconds, and does not count it as a failure. */
export class RateLimited extends PluginError { constructor(message: string, seconds: number) { super(message, 429, { problem: 'rate-limit', seconds }); } }
export type AppProblem = { kind: 'sign-in' } | { kind: 'rate-limit'; ms: number };
/** Which of the two an error is, also after it crossed from one process to the other; null: an ordinary failure. */
export function appProblem(e: unknown): AppProblem | null {
  const d = (e as { data?: { problem?: unknown; seconds?: unknown } } | null)?.data;
  if (d?.problem === 'sign-in') return { kind: 'sign-in' };
  if (d?.problem !== 'rate-limit') return null;
  // An app that gives no time, or a strange one: a minute, and never more than a day.
  const s = typeof d.seconds === 'number' && Number.isFinite(d.seconds) && d.seconds > 0 ? d.seconds : 60;
  return { kind: 'rate-limit', ms: Math.min(86_400, Math.max(1, s)) * 1000 };
}
