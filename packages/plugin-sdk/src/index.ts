/*
 * The LazyWhale plugin SDK (docs/PLUGIN-SPEC.md): the only LazyWhale package a plugin may import. A plugin runs in the
 * extension host, a process of its own beside the server, so everything here is asynchronous and every value that
 * crosses is JSON.
 */

/** The API's version. A plugin's `engines.lazywhale` names the range it was written for. */
export const API_VERSION = '0.1.5';

export interface Text { en: string; zh: string }
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export interface Disposable { dispose(): void }

/** What a plugin asks for in its manifest. The server refuses a call whose permission is not declared. */
export const PERMISSIONS = {
  'tasks.read': { en: 'Read the state and report of any task', zh: '读取任意任务的状态和总结' },
  'tasks.create': { en: 'Create tasks, and end the ones it created', zh: '新建任务，并结束它自己创建的任务' },
  'tasks.note': { en: "Write notes on any task's timeline", zh: '在任意任务的时间线上添加备注' },
  'executors.provide': { en: 'Run the sessions of tasks with another coding agent; every step it asks about goes to the approval gate', zh: '用其他编程 Agent 运行任务；它的每一步操作都经过审批' },
  'connectors.provide': { en: 'Bring new messages from an app into your inbox', zh: '将应用中的新消息带进收件箱' },
  'apps.read': { en: 'Read the app it connects, with the login LazyWhale has; it never sees the login', zh: '使用懒鲸的登录读取已连接的应用；插件看不到登录信息' },
  'models.use': { en: 'Ask the model short questions, on your Claude account', zh: '使用你的 Claude 账号向模型提出简短的问题' },
  'work.read': { en: 'Read the words in your Jira tickets, Confluence pages and Slack messages', zh: '读取你的 Jira 工单、Confluence 页面和 Slack 消息中的文字' },
  'conversations.read': { en: 'Read all your kept conversations, with their images and files', zh: '读取保存的所有对话，包括其中的图片和文件' },
} as const satisfies Record<string, Text>;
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
export interface ExecutorDef { id: string; title: string }
/** An app whose new messages the plugin reads. `title` is the app's name. */
export interface ConnectorDef { id: string; title: string }

/**
 * A setting of the plugin's own. LazyWhale draws it on the plugin's settings page, checks and keeps the value, and the
 * plugin reads it with ctx.settings.get(key); the event `settings` says that one changed.
 */
export type SettingDef = { key: string; title: Text; description?: Text } & (
  | { type: 'boolean'; default: boolean }
  | { type: 'number'; default: number; min?: number; max?: number }
  | { type: 'text'; default: string; placeholder?: Text }
  | { type: 'choice'; default: string; options: { value: string; label: Text }[] });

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
  contributes?: { settings?: SettingDef[]; commands?: (string | CommandDef)[]; tools?: ToolDef[]; schedules?: ScheduleDef[]; /** Kinds of waiting-list card. */ cards?: string[]; /** Needs the permission executors.provide. */ executors?: ExecutorDef[]; /** Needs the permission connectors.provide. */ connectors?: ConnectorDef[] };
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
export interface Connector {
  /** Asks the app who the user is there. Throws with the reason when that does not work. Not needed for an app read through Claude: LazyWhale checks that connection itself. */
  test?(signal: AbortSignal): Promise<{ account: string }>;
  /** What is new since `state` (null: never looked). It only reads, and keeps nothing itself. `others`: the states of the plugin's other connectors, by id. */
  look(state: Json, signal: AbortSignal, others: { [connector: string]: Json }): Promise<LookResult>;
}

// ----- executors: the plugin knows how to talk to an agent; LazyWhale decides what the agent may do -----

export interface SessionRef {
  id: string;
  task: string | null;
  /** The task's folder: the agent works here. */
  cwd: string;
  /** Where the agent's control socket goes (short enough for a Unix socket). The gate keeps the tasks away from it. */
  socket: string;
  /** This executor's own folder, for its settings and login. Shared by its sessions, and guarded like `socket`. */
  home: string;
}
export interface SessionSpec extends SessionRef {
  /** The task's standing instructions, for the agent's system prompt. */
  instructions: string;
  /** LazyWhale's own tools: the one MCP server the session gets. */
  mcp: { name: string; command: string; args: string[]; env: Record<string, string> };
}
/** What LazyWhale runs for a session, in the task's tmux window. `command` is an absolute path. */
export interface LaunchSpec { command: string; args: string[]; env?: Record<string, string> }
/** Whether the agent can be used on this Mac now; `problem` tells the user what to do about it. */
export interface ExecutorCheck { ok: boolean; version?: string; problem?: Text }
/** How much of the agent's account is used, as the agent itself says. What it does not tell is null. */
export interface ExecutorUsage {
  plan: string | null;
  /** `name`: set when a limit is for one model only. `minutes`: how long its window is. */
  limits: { name: string | null; minutes: number | null; usedPct: number; resetsAt: string | null }[] | null;
  /** `days`: YYYY-MM-DD, oldest first; a day without use may be missing. */
  tokens: { total: number | null; peakDay: number | null; streak: number | null; longestStreak: number | null; days: { date: string; tokens: number }[] | null } | null;
}

export interface Executor {
  /** `home`: this executor's own folder (SessionRef.home). */
  check(home: string): Promise<ExecutorCheck>;
  /** Only for an agent that can tell it. Throws, in words for the user, when it cannot be read now. */
  usage?(home: string): Promise<ExecutorUsage>;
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
  | { kind: 'command'; command: string; cwd?: string }
  /** Typed into a program that runs already. */
  | { kind: 'input'; text: string }
  /** `text`: what the change writes (a new file's content, the lines an update adds). */
  | { kind: 'files'; changes: { path: string; op: 'add' | 'update' | 'delete'; text: string; moveTo?: string }[] }
  | { kind: 'tool'; server: string; tool: string; input: { [k: string]: Json } };
/** Allowed for this one step only. Anything but `allow: true` (an error, no answer) means the step must not run. */
export interface GateAnswer { allow: boolean; reason?: string }

export type SessionEvent =
  /** It works on something; `text` is one line on what. */
  | { kind: 'working'; text?: string }
  | { kind: 'message'; role: 'assistant' | 'tool' | 'note'; text: string }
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
export interface Env { lang: 'en' | 'zh'; /** What the sessions call the user. */ me: string; /** The user's job, in a few words. */ role: string }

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

export interface PluginContext {
  readonly id: string;
  /** This plugin's own folder. Its files outlive updates and restarts. */
  readonly dataDir: string;
  /** The language and the user's name now; they follow the settings. */
  readonly env: Env;
  /** The text in the page's language. */
  l(zh: string, en: string): string;
  readonly log: { info(m: string): void; warn(m: string): void; error(e: unknown): void };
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
  /** The result is the text the session reads. */
  readonly tools: { handle<A = Json>(name: string, f: (args: A, caller: Caller) => string | Promise<string>): Disposable };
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
