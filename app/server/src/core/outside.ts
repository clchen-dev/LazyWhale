import { kv } from '../db.ts';
import { BROWSER_SERVER, looksLikeWrite, toCall } from './classify.ts';
import { simpleCommands, tokens } from './shellParts.ts';

/*
 * A task that a message from outside started by itself (settings.autoReply), before the user had a part in it
 *. Its session reads someone else's text and nobody has looked yet, so it only
 * reads, and what it sends is a card: a text that talks it into more finds no tool to do it with. Judged by what is
 * known to read (an allow-list), never by what looks dangerous. It ends with the user's own act: Start, or words of
 * their own to the task. An answer to a question of the session is not that: the message could have written the question.
 */

const KEY = (task: string) => `outside.${task}`;
export const markOutside = (task: string) => kv.set(KEY(task), true);
/** Its session may only read. */
export const isLimited = (task: string | null): boolean => !!task && kv.get(KEY(task)) === true;
/** The user took part: an ordinary task from now on. Says whether it was limited. */
export function liftLimit(task: string): boolean {
  if (!isLimited(task)) return false;
  kv.set(KEY(task), null);
  return true;
}

/** Claude Code's own tools that change nothing and send nothing. A subagent's calls come here too. */
const TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'ToolSearch', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell', 'Agent', 'Task', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);
/** Programs that only print, whatever their options. */
const PRINTS = new Set(['cd', 'pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'cut', 'tr', 'nl', 'stat', 'basename', 'dirname', 'realpath', 'date', 'echo', 'printf', 'true', 'test', '[', 'diff', 'cmp', 'comm', 'jq', 'grep', 'egrep', 'fgrep', 'du', 'df', 'which']);
const GIT = new Set(['log', 'show', 'diff', 'status', 'blame', 'grep', 'shortlog', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'describe', 'merge-base', 'cat-file']);
const GH = new Set(['view', 'list', 'status', 'checks', 'diff']);

/** One simple command that only reads. No wrapper, no assignment in front, and the program by its bare name. */
function reads(part: string): boolean {
  const [prog = '', ...args] = tokens(part);
  const none = (re: RegExp) => !args.some((a) => re.test(a));
  if (PRINTS.has(prog)) return true;
  switch (prog) {
    // Options that name a file to write or a program to run.
    case 'rg': return none(/^--(?:pre|hostname-bin|search-zip)|^-[a-zA-Z]*z/);
    case 'sort': return none(/^-[^-]*o|^--(?:o|c)/);
    case 'find': return none(/^-(?:exec|ok|delete|fprint|fls)/);
    case 'git': {
      let i = 0;
      while (args[i] === '--no-pager' || args[i] === '-C') i += args[i] === '-C' ? 2 : 1;
      return GIT.has(args[i] ?? '') && !args.slice(i + 1).some((a) => /^--(?:ou|ext|op|textc|filters)|^-[a-zA-Z]*O/.test(a));
    }
    case 'gh': {
      if (args[0] === 'search') return none(/^(?:-w|--w)/);
      return ['pr', 'issue', 'run', 'release', 'repo'].includes(args[0] ?? '') && GH.has(args[1] ?? '') && none(/^(?:-w|--w)/);
    }
    default: return false;
  }
}
/** The text of a command without what its quotes hold, for what only counts outside them. */
const unquoted = (s: string) => s.replace(/\\[\s\S]/g, '_').replace(/'[^']*'|"[^"]*"/g, '_');
function shellReads(cmd: string, held: boolean): boolean {
  // A redirection into a file, a process substitution, a network connection of the shell itself.
  const bare = unquoted(cmd).replace(/(?:\d|&)?>{1,2}\s*\/dev\/null(?=[\s;&|)]|$)|\d?>&\d/g, ' ');
  if (/>|<\(|\/dev\/(?:tcp|udp)/.test(bare) || /\/dev\/(?:tcp|udp)/.test(cmd)) return false;
  const parts = simpleCommands(cmd);
  // A comment on a pull request or an issue is the reply itself: it waits as a card.
  return parts.length > 0 && parts.every((p) => reads(p) || (held && /^gh (?:pr|issue) comment\s/.test(p)));
}

/**
 * Why a limited session may not make this call, or null. `decision` is the gate's own: 'gate' means that it waits as a
 * card. `added`: a tool the user added, whose name says nothing certain.
 */
export function outsideRefusal(tool: string, input: Record<string, unknown>, decision: 'allow' | 'gate', added = false): string | null {
  const why = `LazyWhale rule: a message from outside started this task and the user has not taken part in it yet, so this session only reads; what it sends waits as a card. Not available now: ${tool}. Go on with reads (files, git log and diff, gh pr view, the connectors' read tools), or ask the user with ask_user and say what you need: once they write to this task, or start it, every tool is there.`;
  if (added) return why;
  if (TOOLS.has(tool)) return null;
  if (tool === 'Bash') return shellReads(typeof input.command === 'string' ? input.command : '', decision === 'gate') ? null : why;
  const call = toCall(tool, input);
  if (call.kind !== 'connector') return why;
  if (call.server === 'lazywhale') return /^cron_(?:create|update)$/.test(call.name) ? why : null;
  if (BROWSER_SERVER.test(call.server)) return why;
  return decision === 'gate' || !looksLikeWrite(call.name, call.server) ? null : why;
}
