import { config } from '../config.ts';
import { logger } from './log.ts';

const log = logger('observe');

/*
 * Watch-only mode (LAZYWHALE_OBSERVE=1): LazyWhale reads what it normally reads and changes
 * nothing, so a new build can be tried beside the one in use. It runs on its own port, its own data folder (a copy of
 * the database, if it should show your tasks) and its own tmux server; config.ts refuses to start it without them.
 * Four layers, each enough on its own for what it covers:
 *   1. index.ts starts no timer that changes something (no session starts or sleeps, no inbox, no follow-up, no
 *      teardown, no update), and only the plugins that say they are safe to watch with (`Plugin.observes`).
 *   2. every program LazyWhale runs passes observeRefusal below, an allow-list of reads;
 *   3. the API refuses every request that is not a read, and the terminal socket;
 *   4. launching a session refuses by itself (sessions.ts).
 */

/** Claude tools that only read: the connectors' get / search / lookup / read / fetch / list tools, and ToolSearch. */
const READ_TOOL = /^(ToolSearch|Read|Grep|Glob)$|^(mcp__[\w-]+__)?(get|search|lookup|read|fetch|list|atlassianUserInfo|executeRead$)[\w-]*$|^mcp__[\w-]+__slack_(read|search)_[\w-]+$/i;
const GIT_READS = new Set(['status', 'log', 'rev-parse', 'rev-list', 'diff', 'show', 'ls-files', 'ls-remote', 'merge-base', 'for-each-ref', 'cat-file', 'remote', 'config']);
const GH_READS = new Set(['view', 'list', 'status', 'checks', 'diff']);

const refusedOnce = new Set<string>();

/** Why a program may not run in watch-only mode, or null when it only reads. Always null outside that mode. */
export function observeRefusal(cmd: string, args: string[], observe = config.observe): string | null {
  if (!observe) return null;
  const why = refusal(cmd, args);
  if (why) {
    const key = `${cmd} ${args.slice(0, 3).join(' ')}`;
    if (!refusedOnce.has(key)) { refusedOnce.add(key); log.warn(`watch-only: refused ${key} (${why})`); }
  }
  return why;
}

function refusal(cmd: string, args: string[]): string | null {
  const name = cmd.split('/').pop() ?? cmd;
  if (cmd === config.claude || name === 'claude') {
    if (args.length === 1 && args[0] === '--version') return null;
    if (args[0] === 'mcp' && (args[1] === 'get' || args[1] === 'list')) return null; // the connector check
    // Only one-shot calls whose every tool reads: never a session, never a tool that writes.
    if (!args.includes('-p')) return 'not a one-shot call';
    const listed = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? (args[i + 1] ?? '').split(',').map((t) => t.trim()).filter(Boolean) : []; };
    const writer = [...listed('--tools'), ...listed('--allowedTools')].find((t) => !READ_TOOL.test(t));
    return writer ? `tool ${writer} can write` : null;
  }
  switch (name) {
    case 'git': {
      // Skip the options that take a value (-C <dir>, -c k=v) to find the subcommand.
      const rest = args.filter((a, i) => !((a === '-C' || a === '-c') || args[i - 1] === '-C' || args[i - 1] === '-c'));
      const sub = rest.find((a) => !a.startsWith('-')) ?? '';
      if (sub === 'config') return rest.includes('--get') || rest.includes('--list') || rest.includes('-l') ? null : 'git config can write';
      if (sub === 'remote') return rest.length === 1 || rest.includes('-v') || rest.includes('get-url') ? null : 'git remote can write';
      if (GIT_READS.has(sub)) return null;
      if (sub === 'branch' && (rest.includes('--show-current') || rest.includes('--list') || rest.includes('-a') || rest.includes('-r') || rest.includes('--contains'))) return null;
      if (sub === 'worktree' && rest.includes('list')) return null;
      return `git ${sub} can write`;
    }
    case 'gh': {
      if (args[0] === 'auth' && args[1] === 'status') return null;
      if (args[0] === 'api') {
        if (args[1] === 'graphql') return args.some((a) => /\bmutation\b/i.test(a)) ? 'a GraphQL mutation' : null;
        const write = args.some((a, i) => (a === '-X' || a === '--method') && !/^GET$/i.test(args[i + 1] ?? '')) || args.some((a) => /^(-f|-F|--field|--raw-field|--input)$/.test(a));
        return write ? 'gh api with a write' : null;
      }
      if ((args[0] === 'pr' || args[0] === 'issue' || args[0] === 'repo' || args[0] === 'search') && (GH_READS.has(args[1] ?? '') || args[0] === 'search')) return null;
      return `gh ${args.slice(0, 2).join(' ')} can write`;
    }
    case 'tmux':
      if (args.length === 1 && args[0] === '-V') return null;
      return args[0] === '-L' && args[1] === config.tmuxSocket && !['lazywhale', 'moss'].includes(config.tmuxSocket) ? null : 'not its own tmux server';
    case 'security':
      return args[0] === 'find-generic-password' ? null : 'changes the Keychain';
    case 'ps': case 'pgrep': case 'lsof': case 'du': case 'df': case 'vm_stat': case 'sysctl': case 'which': case 'sw_vers':
      return null;
    // core/reach.ts: a plain look at an address, and which port the Mac goes out through.
    case 'curl': { const no = args.find((a) => a.startsWith('-') && !['-q', '-s', '-I', '-m', '-w'].includes(a)); return no ? `curl ${no} is not a plain look` : null; }
    case 'route': return args.join(' ') === '-n get default' ? null : 'route can write';
    case 'networksetup': return args.join(' ') === '-listallhardwareports' ? null : 'networksetup can write';
    default:
      return 'not on the read-only list';
  }
}

/** Throws when called in watch-only mode: for things that must never happen there. */
export function assertNotObserve(what: string) {
  if (config.observe) throw new Error(`watch-only: ${what} is turned off`);
}

/** Whether an HTTP request may be answered in watch-only mode: reads only. */
export const observeAllows = (method: string) => method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
