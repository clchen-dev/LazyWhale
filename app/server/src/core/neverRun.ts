import { commandAt, programOf, runnerAt, simpleCommands, tokens } from './shellParts.ts';

/*
 * The commands the user never lets a session run (Settings → Autopilot → Your own rules, settings.neverRun): a program
 * ("kubectl") or a program with words that follow it ("terraform apply"). The list is empty until the user fills it.
 *
 * Only running counts. A command that names one is fine when everything in it merely reads, prints or stores text
 * (`grep -rn kubectl docs/`, a commit message). Anything else that names it is refused: run directly, behind a wrapper,
 * over ssh, inside a script's text, from a variable, or written to a file and started in the same command.
 */

/** Programs that read, print or store text and start nothing named in their arguments. */
const TEXT_ONLY = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'echo', 'printf', 'cat', 'tee', 'ls', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'nl', 'diff', 'comm',
  'jq', 'cd', 'pwd', 'mkdir', 'touch', 'which', 'type', 'true', 'test', '[', 'find', 'git', 'gh']);
const GIT_TEXT = new Set(['commit', 'log', 'show', 'diff', 'grep', 'status', 'add', 'blame']);
const GH_TEXT = new Set(['pr', 'issue', 'search']);

function onlyText(part: string): boolean {
  const t = tokens(part);
  const at = commandAt(t);
  if (at < 0) return false;
  const prog = programOf(t[runnerAt(t, at)]!), args = t.slice(at + 1);
  if (!TEXT_ONLY.has(prog)) return false;
  if (prog === 'find') return !args.some((a) => /^-(exec|ok)/.test(a));
  if (prog === 'rg') return !args.some((a) => a.startsWith('--pre'));
  if (prog === 'git') return GIT_TEXT.has((args[0] === '-C' ? args[2] : args[0]) ?? '');
  if (prog === 'gh') return GH_TEXT.has(args[0] ?? '');
  return true;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** An entry as a pattern: its words in this order, other words (options) between them, within one command. */
const pattern = (entry: string) => new RegExp(entry.trim().split(/\s+/).map((w) => `(?<!\\w)${esc(w)}(?!\\w)`).join('[^;&|\\n]*?\\s[^;&|\\n]*?'), 'i');

/** The entry of `list` this command would run, or null. */
export function neverRuns(command: string, list: readonly string[]): string | null {
  if (!list.length) return null;
  const raw = command.replace(/\\\r?\n/g, ' ');
  const parts = simpleCommands(raw);
  // Also with the quotes taken off: "kube"ctl is the same program.
  const named = [raw, ...parts.map((p) => tokens(p).join(' '))];
  const hit = list.find((e) => e.trim() && named.some((s) => pattern(e).test(s)));
  return hit && !(parts.length && parts.every(onlyText)) ? hit : null;
}
