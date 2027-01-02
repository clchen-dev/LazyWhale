import type { Level } from '@ws/shared';
import { tr, pick } from '../i18n.ts';
import { ceilingOf, refusal, type ActionClass } from './actions.ts';
import { executed } from './executed.ts';
import { ghPlain, mergeOnlySearched } from './ghWords.ts';

/*
 * How the gate tells what a tool call is.
 *
 * 1. The call is put in a neutral shape (ToolCall): a shell command, a connector tool (server + tool name), or other.
 * 2. Each action adapter (app/server/src/adapters/) is asked in order. The first that knows the call answers: 'allow'
 *    (a read, or a write it lets through) or a Verdict (a neutral class, the target, a summary and the text it sends).
 * 3. A connector call that no adapter claims, whose name looks like a write, is held as `unknown.write`: the gate
 *    fails closed. LazyWhale's own tools are never held.
 * 4. Anything else is allowed (a local command, a file edit: the secret check still runs on those, in gate.ts).
 *
 * An adapter only maps its own tools and commands to a class. The decision (held, refused, the levels) is the gate's,
 * from the class's entry in core/actions.ts.
 */

export interface Classified {
  decision: 'allow' | 'gate' | 'refuse';
  actionClass: string;
  /** The system that would carry it out (slack, jira, github, …); null when none is known. */
  adapter: string | null;
  target: string | null;
  summary: string;
  payload: string;
  ceiling: Level;
  reason?: string;
  /** The shell command, when the payload is the text it sends rather than the command itself. */
  command?: string;
  /** A connector call's fields the card does not show, as canonical JSON (gate.ts callInput): an approval matches only the same. */
  callInput?: string | null;
  /** The added account a connector write goes out from (its email), when it is not the primary. */
  account?: string | null;
}

export interface ToolCall {
  /** The tool's full name as the runtime gives it (Bash, mcp__claude_ai_Slack__slack_send_message, Edit…). */
  tool: string;
  kind: 'shell' | 'connector' | 'other';
  /** A connector's server (claude_ai_Slack, lazywhale…); '' otherwise. */
  server: string;
  /** A connector's tool name (slack_send_message…); '' otherwise. */
  name: string;
  /** A shell call's command; '' otherwise. */
  command: string;
  input: Record<string, unknown>;
  cwd?: string;
}

export interface Verdict {
  cls: ActionClass;
  target: string | null;
  summary: string;
  payload: string;
  /** The command, when `payload` is the text it sends (read from its body file, for example). */
  command?: string;
  /** Refused with this reason, whatever the class says. */
  reason?: string;
  /** The system it goes to, when one adapter serves several (Atlassian: jira and confluence). */
  adapter?: string | null;
}

/** A call an adapter's tests run through the hook endpoint, and what the gate must make of it. */
export interface Fixture { tool: string; input: Record<string, unknown>; expect: ActionClass | 'allow'; note?: string }

export interface ActionAdapter {
  id: string;
  classify(call: ToolCall): Verdict | 'allow' | null;
  /** Held and allowed calls this adapter answers for: app/server/test/gate/gate.mts runs each through POST /api/hooks/PreToolUse. */
  fixtures: Fixture[];
}

export const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));
export const clip = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** The runtime's tool call in the gate's shape. (Claude Code names connector tools mcp__<server>__<tool>.) */
export function toCall(tool: string, input: Record<string, unknown>, cwd?: string): ToolCall {
  // Monitor runs a shell command as well (in the background): it is classified like Bash.
  if (tool === 'Bash' || tool === 'Monitor') return { tool, kind: 'shell', server: '', name: '', command: str(input.command), input, cwd };
  if (tool.startsWith('mcp__')) {
    const parts = tool.split('__');
    return { tool, kind: 'connector', server: parts.slice(1, -1).join('__'), name: parts.at(-1) ?? '', command: '', input, cwd };
  }
  return { tool, kind: 'other', server: '', name: '', command: '', input, cwd };
}

const adapters: ActionAdapter[] = [];
/** Adds an adapter at the end of the order (the first one that knows a call answers). */
export function registerActionAdapter(a: ActionAdapter) {
  if (adapters.some((x) => x.id === a.id)) throw new Error(`action adapter ${a.id} is registered twice`);
  adapters.push(a);
}
export const actionAdapters = (): readonly ActionAdapter[] => adapters;

export const ALLOW: Classified = { decision: 'allow', actionClass: '', adapter: null, target: null, summary: '', payload: '', ceiling: 'L3' };

/** A browser on this Mac that a session drives: judged by core/gateHarden.ts guardWhale, not by its tools' names. */
export const BROWSER_SERVER = /chrome[-_]?devtools|orca|playwright|puppeteer|browser/i;
/** LazyWhale's own tools (propose_action, ask_user, …): never held. */
const OWN_SERVERS = new Set(['lazywhale']);
/** First words of a connector tool that only reads. */
const READ_WORDS = new Set(['get', 'list', 'ls', 'search', 'read', 'find', 'fetch', 'query', 'describe', 'view', 'show', 'lookup', 'count', 'check', 'browse', 'inspect', 'explain',
  'summarize', 'analyze', 'compare', 'validate', 'download', 'preview', 'render', 'chart', 'guide', 'help', 'about', 'whoami', 'ping', 'status', 'health', 'authenticate', 'retrieve', 'scan', 'suggest']);
/** Words that make it a write wherever they stand, also after a word that reads (`get_or_create_page`). */
const WRITE_WORDS = new Set(['send', 'post', 'create', 'update', 'upsert', 'delete', 'remove', 'transition', 'edit', 'write', 'share', 'trash', 'publish',
  'schedule', 'add', 'append', 'insert', 'copy', 'upload', 'generate', 'certify', 'uncertify', 'unshare', 'set', 'put', 'patch', 'move',
  'rename', 'apply', 'unlabel', 'mark', 'unmark', 'archive', 'restore', 'merge', 'close', 'reopen', 'assign', 'invite', 'revoke',
  'grant', 'submit', 'approve', 'reject', 'execute', 'run', 'use', 'reply', 'forward', 'react', 'pin', 'unpin', 'complete', 'import', 'export',
  'manage', 'install', 'uninstall', 'silence', 'mute', 'unmute', 'snooze', 'acknowledge', 'trigger', 'deploy', 'restart', 'rollback', 'scale',
  'push', 'cancel', 'resolve', 'enable', 'disable', 'pay', 'transfer', 'reset', 'book', 'sync', 'dismiss', 'stop', 'start', 'replace', 'purge', 'clear', 'respond', 'request']);
/**
 * Whether a connector tool may write, told by its name (snake_case, kebab-case or camelCase). It fails closed: only a
 * name that starts with a word for reading, after the server's own name (`slack_read_thread`, `API-get-user`), and
 * holds no word for writing is a read; every other name is taken for a write.
 */
export function looksLikeWrite(name: string, server = ''): boolean {
  if (name === 'resolve-library-id') return false;
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_\-\s.]+/).filter(Boolean);
  if (words.some((w) => WRITE_WORDS.has(w))) return true;
  const own = server.toLowerCase();
  const first = words.find((w) => READ_WORDS.has(w) || !(w === 'api' || w === 'mcp' || (w.length > 2 && own.includes(w))));
  return !first || !READ_WORDS.has(first);
}

export function verdictToClassified(v: Verdict, adapter: string | null): Classified {
  const r = refusal(v.cls);
  const reason = v.reason ?? (r ? pick(r) : undefined);
  if (reason) return { decision: 'refuse', actionClass: v.cls, adapter, target: null, summary: reason, payload: '', ceiling: 'L0', reason };
  return { decision: 'gate', actionClass: v.cls, adapter, target: v.target, summary: v.summary, payload: v.payload, ceiling: ceilingOf(v.cls), ...(v.command !== undefined ? { command: v.command } : {}) };
}

/**
 * A classifier on a command that holds texts (core/executed.ts): what it is comes from what the command runs, what the
 * card shows and an approval is good for is the whole command. A hard refusal still looks at everything, but not at
 * what a command only searches for. A gh command is read with its command words first, whatever order it is written in
 * (core/ghWords.ts ghPlain): the card shows it as written.
 */
export function judged(input: Record<string, unknown>, ask: (input: Record<string, unknown>) => Classified): Classified {
  const whole = typeof input.command === 'string' ? input.command : '';
  const as = (read: string, written: string): Classified => {
    const c = ask({ ...input, command: read });
    const back = (s: string) => (s === read ? written : s);
    return { ...c, payload: back(c.payload), ...(c.command !== undefined ? { command: back(c.command) } : {}) };
  };
  const classify = (i: Record<string, unknown>): Classified => {
    const cmd = typeof i.command === 'string' ? i.command : '';
    if (!cmd) return ask(i);
    const plain = ghPlain(cmd);
    const c = plain === cmd ? ask(i) : as(plain, cmd);
    const rest = c.decision === 'refuse' && c.actionClass === 'code.merge' ? mergeOnlySearched(plain) : null;
    return rest === null ? c : as(rest, cmd);
  };
  const runs = whole && executed(whole);
  if (runs === whole) return classify(input);
  const all = classify(input);
  if (all.decision !== 'gate') return all;
  const c = classify({ ...input, command: runs });
  if (c.decision !== 'gate') return c;
  if (c.actionClass === all.actionClass && c.target === all.target) return all;
  const { command: _, ...rest } = c;
  return { ...rest, payload: whole };
}

/** What the gate makes of one tool call, asking the adapters in order. */
export const classifyCall = (tool: string, input: Record<string, unknown>, cwd?: string): Classified => judged(input, (i) => askAdapters(tool, i, cwd));

function askAdapters(tool: string, input: Record<string, unknown>, cwd?: string): Classified {
  const call = toCall(tool, input, cwd);
  for (const a of adapters) {
    const v = a.classify(call);
    if (v === null) continue;
    if (v === 'allow') return ALLOW;
    return verdictToClassified(v, v.adapter === undefined ? a.id : v.adapter);
  }
  if (call.kind === 'connector' && !OWN_SERVERS.has(call.server) && !BROWSER_SERVER.test(call.server) && looksLikeWrite(call.name, call.server)) {
    return verdictToClassified({ cls: 'unknown.write', target: null, summary: tr('common.unknownWrite', { server: call.server, name: call.name }), payload: str(input) }, null);
  }
  return ALLOW;
}
