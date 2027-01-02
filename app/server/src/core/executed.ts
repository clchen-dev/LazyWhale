import { SUBSTITUTION, commandAt, programOf, runnerAt, simpleCommands, tokens, type Heredoc } from './shellParts.ts';

/*
 * What a shell command runs, apart from the text it only holds (docs/DESIGN.md, the gate). The classifiers look for
 * words such as `gh pr comment` or `git push` anywhere in a command, so a file written by the command (a test, a page
 * of documentation, a commit message) that mentions one was held as if it had been sent. Here such a text is taken
 * out before they look. It is taken out only when it is known to be text:
 * - a heredoc that `cat` or `tee` writes to a file, or a commit's message, and no later part of the command may run it;
 * - a program for python, node, … (in the heredoc, or in the file written) that starts no other program.
 * Anything else stays. What such a program sends by itself is judged in core/gateHarden.ts (scriptWrite).
 */

/** How a program starts another one. */
export const SCRIPT_RUNS = /\b(?:subprocess|os\.system|os\.popen|popen|Popen|child_process|create_subprocess_\w+|posix_spawnp?|pty|importlib|__import__|execSync|execFileSync|execFile|spawnSync|spawn|exec|exec[lv]p?e?|eval|system|shell_exec|passthru|qx|Deno\.Command|Bun\.spawn|doShellScript)\b|`/;
/** The texts in a program's source. */
export const TEXTS = /"""([\s\S]*?)"""|'''([\s\S]*?)'''|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
/** A program that starts no other one. Code inside a text (`${…}`, an f-string's {…}) counts, and a backtick outside JavaScript runs a command. */
export const startsNothing = (prog: string, source: string) => {
  const js = /^(?:node|nodejs|deno|bun|tsx|ts-node)$/.test(prog);
  return !SCRIPT_RUNS.test(source.replace(TEXTS, (...m: unknown[]) => {
    const all = m[0] as string, before = source[(m.at(-2) as number) - 1] ?? '';
    if (all.startsWith('`')) return !js ? all : all.includes('${') ? all.slice(1, -1).replace(/\\`/g, '') : '""';
    return /[fF]/.test(before) && all.includes('{') ? all.replace(/["']/g, ' ') : '""';
  }));
};

const SOURCE = /^(?:python[\d.]*|pypy3?|node|nodejs|deno|bun|tsx|ts-node|ruby|perl|php|osascript)$/;
const RUNS_FILES = /^(?:bash|sh|zsh|dash|ksh|fish|source|\.|eval|chmod|open|make)$/;
const nameOf = (path: string) => path.split('/').pop()!;
const program = (t: string[]) => { const at = commandAt(t); return at < 0 ? '' : programOf(t[runnerAt(t, at)]!); };

/** The file a heredoc is written to (`cat > f <<E`, `tee f <<E`); undefined when it goes anywhere else, '' when nowhere. */
function fileOf(h: Heredoc): string | undefined {
  const rest = /^(?:[^|;&"']|"[^"]*"|'[^']*'|>&|&>)*/.exec(h.after)![0];
  if (h.after[rest.length] === '|' && h.after[rest.length + 1] !== '|') return undefined;
  const t = tokens(`${h.before} ${rest}`.replace(/(\d?>>?)(?![>&])/g, ' $1 '));
  const prog = program(t);
  if (prog !== 'cat' && prog !== 'tee') return undefined;
  const to = t.flatMap((w, i) => (/^1?>>?$/.test(w) && t[i + 1] ? [t[i + 1]!] : []));
  if (prog === 'tee') to.push(...t.slice(commandAt(t) + 1).filter((w, i, all) => !/^-|[<>]/.test(w) && !/[<>]$/.test(all[i - 1] ?? '')));
  const files = to.filter((f) => f !== '/dev/null');
  return files.length > 1 ? undefined : files[0] ?? '';
}

/** A file this command writes and a later part of it may run. */
export interface Written { /** The interpreter that runs it, or '' for a shell or an unknown one. */ prog: string; text: string }

/**
 * A part that starts with a variable (`$H bash x`, zsh's `${=H} …`), with the variable's words in its place: only when the
 * command sets it once, to plain text. Null when that cannot be told.
 */
function spelledOut(t: string[], cmd: string): string[] | null {
  const name = /^\$(?:(\w+)|\{=?(\w+)\})$/.exec(t[0] ?? '')?.slice(1).find(Boolean);
  if (!name || new RegExp(`\\b(?:for|read|select|getopts|printf|unset|typeset|declare|local|eval|source)\\b[^\\n;]*\\b${name}\\b`).test(cmd)) return null;
  const sets = [...cmd.matchAll(new RegExp(`(?<![\\w$])${name}\\+?=("[^"$\`\\\\]*"|'[^']*'|[\\w./:@%-]*)(?=[\\s;]|$)`, 'g'))];
  if (sets.length !== 1 || (cmd.match(new RegExp(`(?<![\\w$])${name}\\+?=`, 'g')) ?? []).length !== 1) return null;
  const words = tokens(sets[0]![1]!.replace(/^(["'])([\s\S]*)\1$/, '$2'));
  return words.length ? [...words, ...t.slice(1)] : null;
}
/** Words that may stand for the file: they name it, or end in something only the shell knows (`$F`, `*.sh`). */
const mayName = (w: string, name: string) => w.includes(name) || w.split(/[\s;&|()"'<>]+/).some((x) => /[$*?[`]/.test(nameOf(x)));

/** The parts that may run the file: null when none does, '' for a shell or when it cannot be told. */
function runBy(file: string, parts: string[], cmd: string): string | null {
  const name = nameOf(file);
  let by: string | null = null;
  for (const p of parts) {
    const t = tokens(p), prog = program(t);
    if (!prog || prog === 'cat' || prog === 'tee') continue;
    if (prog.includes('$')) {
      const full = spelledOut(t, cmd);
      if (!full || full.some((w) => mayName(w, name))) return '';
      continue;
    }
    const named = t.some((w) => w.includes(name)), blind = t.some((w) => /[$*?[]/.test(w));
    if (SOURCE.test(prog)) { if (named || (blind && !/^-/.test(t[commandAt(t) + 1] ?? '-'))) by ??= prog; }
    else if ((RUNS_FILES.test(prog) && (named || blind)) || prog.includes(name)) return '';
  }
  return by;
}

function read(command: string): { text: string; written: Written[] } {
  const cmd = command.replace(/\\\r?\n/g, ' ');
  const bodies: Heredoc[] = [];
  const parts = simpleCommands(cmd, 0, undefined, undefined, bodies);
  const written: Written[] = [];
  let text = cmd;
  for (const h of bodies.reverse()) {
    const body = cmd.slice(h.start, h.end);
    // Without quotes around its word the shell runs what stands in $( … ) inside the body.
    if (!h.quoted && /\$\(|`/.test(body)) continue;
    const t = tokens(h.before), prog = program(t);
    // Inside $( … ) the text becomes part of another command: known to be text only for gh's body and git's message.
    if (h.around !== null && !/^(?:gh|git)$/.test(program(tokens(h.around)))) continue;
    let only = prog === 'git' && /\s(?:commit|tag|notes)\b/.test(h.before);
    if (SOURCE.test(prog)) only = startsNothing(prog, body);
    else if (!only) {
      const file = fileOf(h);
      if (file === undefined || /[$*?]/.test(nameOf(file)) || file.includes(SUBSTITUTION)) continue;
      const by = file ? runBy(file, parts, cmd) : null;
      if (by !== null) written.push({ prog: by, text: body });
      only = by === null || (by !== '' && startsNothing(by, body));
    }
    if (only) text = text.slice(0, h.start) + text.slice(h.end);
  }
  return { text, written };
}

/** The command without the texts it only holds. Never more than the command: what cannot be told stays. */
export const executed = (command: string): string => (command.includes('<<') ? read(command).text : command);
/** The files a command writes and then runs itself: as good as written out in it. */
export const writtenAndRun = (command: string): Written[] => (command.includes('<<') ? read(command).written : []);
