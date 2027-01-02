/*
 * A shell command line cut into its simple commands, for the gate's "one outward write per command" rule (gate.ts).
 * `a && b; c | d` gives four parts; so do commands on separate lines and inside $( ), backticks and ( ). Text inside
 * quotes stays with its command, and so does a heredoc's body (which is dropped: it is text, not commands). A shell
 * given its commands as text (`bash -c "…"`, `eval "…"`, `bash <<EOF`) is replaced by those commands.
 *
 * This is not a shell parser. It errs toward more parts: a part that only looks like a write makes the gate refuse a
 * command it could have let through, and the session then runs the pieces one by one. It never joins two commands.
 */

/** The text of one backslash escape inside $'…' (ANSI-C quoting), and how many characters after the backslash it used. */
function ansiEscape(s: string, i: number): [string, number] {
  const c = s[i]!;
  const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
  if (c in simple) return [simple[c]!, 1];
  const hex = (re: RegExp) => { const m = re.exec(s.slice(i + 1)); return m ? [String.fromCodePoint(parseInt(m[0], 16)), m[0].length + 1] as [string, number] : null; };
  if (c === 'x') return hex(/^[0-9a-fA-F]{1,2}/) ?? ['\\x', 1];
  if (c === 'u') return hex(/^[0-9a-fA-F]{1,4}/) ?? ['\\u', 1];
  if (c === 'U') return hex(/^[0-9a-fA-F]{1,8}/) ?? ['\\U', 1];
  const oct = /^[0-7]{1,3}/.exec(s.slice(i));
  if (oct) return [String.fromCharCode(parseInt(oct[0], 8) & 0xff), oct[0].length];
  if (c === 'c' && i + 1 < s.length) return [String.fromCharCode(s.charCodeAt(i + 1) & 0x1f), 2];
  return ['\\' + c, 1];
}

/** A shell word list: quotes and backslashes removed, so `"git" pu""sh`, `g\it` and `$'\x67it'` all read as git. */
export function tokens(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  let any = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) { const n = s[++i]!; cur += '"\\$`\n'.includes(n) ? n : ch + n; }
      else cur += ch;
      continue;
    }
    // $'…' decodes its backslash escapes; $"…" is a double-quoted string.
    if (ch === '$' && s[i + 1] === "'") {
      any = true;
      for (i += 2; i < s.length && s[i] !== "'"; i++) {
        if (s[i] === '\\' && i + 1 < s.length) { const [text, used] = ansiEscape(s, i + 1); cur += text; i += used; } else cur += s[i];
      }
      continue;
    }
    if (ch === '$' && s[i + 1] === '"') { q = '"'; any = true; i++; continue; }
    if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
    if (ch === '\\' && i + 1 < s.length) { cur += s[++i]; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; continue; }
    cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

/**
 * Programs that run the command after them: the options that take the next word as their value, and how many words of
 * their own come before the command (timeout's duration, flock's file).
 */
const WRAPPERS: Record<string, { values?: string; own?: number }> = {
  sudo: { values: '-u -g -h -p -C -T -U -r -t -D -R --user --group --host --prompt --chdir --chroot --role --type' }, doas: { values: '-u -C' },
  env: { values: '-u -P -C --unset --chdir' }, command: {}, exec: { values: '-a' }, eval: {}, builtin: {}, noglob: {}, nohup: {}, setsid: {}, chronic: {}, unbuffer: {},
  time: { values: '-f -o --format --output' }, nice: { values: '-n --adjustment' }, ionice: { values: '-c -n -p' }, arch: {},
  timeout: { values: '-s -k --signal --kill-after', own: 1 }, gtimeout: { values: '-s -k --signal --kill-after', own: 1 }, flock: { values: '-w -E --timeout', own: 1 },
  caffeinate: { values: '-t -w' }, stdbuf: { values: '-i -o -e' }, watch: { values: '-n --interval' }, script: { values: '-t -F', own: 1 },
  xargs: { values: '-I -J -E -d -L -n -P -s -R -S -a --delimiter --max-args --max-procs --max-lines --max-chars --replace --arg-file' },
  parallel: { values: '-j -a -I -S -N -n -L -C --jobs --arg-file --colsep --joblog --results --timeout --delay --retries --sshlogin' },
  'lazywhale-heavy': { values: '--task' },
};
/** Shell words that come before a command without being one: `if true; then curl …` runs curl. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', '(', 'function', 'coproc']);
/**
 * Where the program of a simple command is, past shell keywords (then, do, {, !), `A=b` assignments and wrappers such
 * as env, sudo, xargs, timeout with their options; -1 when there is none (`command -v curl` runs nothing).
 * `stop`: a wrapper that is the answer itself when it is met (plugins/heavy asks whether a build goes through its line).
 */
export function commandAt(t: string[], stop?: string): number {
  let i = 0;
  while (i < t.length) {
    const w = t[i]!;
    if (KEYWORDS.has(w)) { i++; continue; }
    if (/^[A-Za-z_]\w*=/.test(w)) { i++; continue; }
    const b = w.split('/').pop()!;
    const wrap = Object.hasOwn(WRAPPERS, b) && b !== stop ? WRAPPERS[b]! : null;
    if (!wrap) return i;
    const values = new Set((wrap.values ?? '').split(' ').filter(Boolean));
    let own = wrap.own ?? 0;
    for (i++; i < t.length; i++) {
      const a = t[i]!;
      if (b === 'command' && /^-[vV]+$/.test(a)) return -1;
      // env -S "curl -d x": its value is the command.
      if (b === 'env' && (a === '-S' || a === '--split-string')) { i++; break; }
      if (values.has(a)) { i++; continue; }
      if (a.startsWith('-') && a.length > 1) continue;
      if (b === 'env' && /^[A-Za-z_]\w*=/.test(a)) continue;
      if (own > 0) { own--; continue; }
      break;
    }
  }
  return -1;
}

/** A command word as a program's name: without its folder, a package's scope and its version (`@openai/codex@latest` is codex). */
export function programOf(word: string): string {
  const b = word.replace(/(?<=.)@[^/@]*$/, '').split('/').pop()!;
  return b === 'claude-code' ? 'claude' : b === 'gemini-cli' ? 'gemini' : b === 'opencode-ai' ? 'opencode' : b;
}

/** Programs that run another one named further on, by the words that lead to it: `npx x`, `npm exec x`, `uv run x`. */
const RUNNERS: Record<string, string[]> = {
  npx: [], bunx: [], pnpx: [], uvx: [], npm: ['exec', 'x'], pnpm: ['exec', 'dlx'], yarn: ['exec', 'dlx'], bun: ['x'], uv: ['run'], pipx: ['run'],
  poetry: ['run'], pipenv: ['run'], bundle: ['exec'], mise: ['exec', 'x'], op: ['run'], doppler: ['run'], 'aws-vault': ['exec'], dotenv: [], devstack: ['lease'],
};
/** Past a runner at `at`, where the program it runs is; `at` itself when it runs none. */
export function runnerAt(t: string[], at: number): number {
  for (let hops = 0; hops < 3; hops++) {
    const prog = programOf(t[at] ?? '');
    // python3 -m twine upload …
    if (/^(?:python[\d.]*|pypy3?)$/.test(prog)) {
      const m = t.indexOf('-m', at);
      return m > 0 && t[m + 1] && t.slice(at + 1, m).every((w) => w.startsWith('-') && w !== '-c') ? m + 1 : at;
    }
    if (!Object.hasOwn(RUNNERS, prog)) return at;
    const subs = RUNNERS[prog]!;
    let i = at + 1;
    if (subs.length) { if (!subs.includes(t[i] ?? '')) return at; i++; }
    const cut = t.indexOf('--', i);
    if (cut >= 0) i = cut + 1;
    else for (; i < t.length && t[i]!.startsWith('-'); i++) if (/^(-p|--package|--from|--with|--python|--project|-w|--workspace)$/.test(t[i]!)) i++;
    if (i >= t.length) return at;
    const next = commandAt(t.slice(i));
    if (next < 0) return at;
    at = i + next;
  }
  return at;
}

/**
 * A command's arguments as [name, value], read as most programs read them (`-ab text`, `-Xvalue`, `--name=value`, `--`): `names` gives each short one its long name, `values` are the long names that take a
 * value. Words that are no option are ['', word].
 */
export function options(args: string[], names: Record<string, string>, values: Set<string>): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') { out.push(...args.slice(i + 1).map((w): [string, string] => ['', w])); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = a.slice(2, eq < 0 ? undefined : eq);
      out.push([name, eq >= 0 ? a.slice(eq + 1) : values.has(name) ? args[++i] ?? '' : '']);
    } else if (a.startsWith('-') && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const name = names[a[j]!] ?? a[j]!;
        if (!values.has(name)) { out.push([name, '']); continue; }
        out.push([name, j + 1 < a.length ? a.slice(j + 1).replace(/^=/, '') : args[++i] ?? '']);
        break;
      }
    } else out.push(['', a]);
  }
  return out;
}

const SHELLS = /^(?:bash|sh|zsh|dash|ksh|fish)$/;
/**
 * The commands a shell at `at` is given as text: after -c, or `fed` to it (a heredoc, a here-string, a pipe from
 * echo) when it names no script file. Null when it is not a shell or is given none.
 */
export function innerShell(t: string[], at: number, fed: string | null = null): string | null {
  // parallel, watch and env -S take a whole command in one word.
  if (/\s/.test(t[at] ?? '') && at > 0) return t.slice(at).join(' ');
  if (!SHELLS.test(programOf(t[at] ?? ''))) return null;
  let c = false;
  for (let i = at + 1; i < t.length; i++) {
    const a = t[i]!;
    if (a.startsWith('<')) { if (/^<+$/.test(a)) i++; continue; }
    if (/^[-+]\w+$/.test(a)) { if (a[0] === '-' && a.includes('c')) c = true; if (/[oO]$/.test(a)) i++; continue; }
    if (a.startsWith('-')) continue;
    return c ? a : null;
  }
  return c ? null : fed;
}
/** What a command is given in place of a file: the word after `<<<`. */
function hereString(t: string[]): string | null {
  const i = t.findIndex((w) => w.startsWith('<<<'));
  return i < 0 ? null : t[i]!.length > 3 ? t[i]!.slice(3) : t[i + 1] ?? null;
}

/** Program text given to an interpreter on the command line or fed to it. */
export interface InlineScript { prog: string; text: string }
const INTERPRETER = /^(?:python[\d.]*|pypy3?|node|nodejs|deno|bun|tsx|ts-node|ruby|perl|php|osascript)$/;
function inlineScript(t: string[], fed: string | null): InlineScript | null {
  let at = commandAt(t);
  if (at < 0) return null;
  at = runnerAt(t, at);
  const prog = programOf(t[at]!);
  if (!INTERPRETER.test(prog)) return null;
  const args = t.slice(at + 1);
  const python = /^(?:python|pypy)/.test(prog);
  const flag = python ? /^-\w*c$/ : prog === 'php' ? /^-r$/ : prog === 'osascript' ? /^-e$/ : /^(?:-\w*[ep]|--eval|--print|eval)$/;
  const texts: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const glued = /^(?:--eval|--print)=([\s\S]*)$/.exec(args[i]!);
    if (glued) texts.push(glued[1]!);
    else if (flag.test(args[i]!) && args[i + 1] !== undefined) texts.push(args[++i]!);
    else if (python && /^-c./.test(args[i]!)) texts.push(args[i]!.slice(2));
  }
  if (texts.length) return { prog, text: texts.join('\n') };
  const file = args.find((a, i) => !a.startsWith('-') && !a.startsWith('<') && !/^<+$/.test(args[i - 1] ?? ''));
  return fed !== null && file === undefined ? { prog, text: fed } : null;
}
/** The programs written out in a command for python, node, ruby, perl, php or osascript: with -c or -e, in a heredoc, or piped from echo. */
export function inlineScripts(cmd: string): InlineScript[] {
  const found: InlineScript[] = [];
  simpleCommands(cmd, 0, found);
  return found;
}

/**
 * What stays in a command where a $( … ) or backtick substitution was: the substitution's own commands become parts of
 * their own, and the command around it keeps this marker, so `git $(echo push) origin` is still one command whose
 * subcommand is not known (core/gateHarden.ts holds that), not the three pieces `git`, `echo push`, `origin`.
 */
export const SUBSTITUTION = '$(…)';

/** A heredoc: the command it belongs to as written so far and after it, what is around that command, and where its body is. */
export interface Heredoc { before: string; after: string; /** The text before the $( … ) or backtick it stands in; null outside one. */ around: string | null; quoted: boolean; start: number; end: number }

/** `stop`: a wrapper whose command is not looked into (commandAt). `bodies`: filled with the heredocs of this text. */
export function simpleCommands(raw: string, depth = 0, found?: InlineScript[], stop?: string, bodies?: Heredoc[]): string[] {
  const cmd = raw.replace(/\\\r?\n/g, ' ');
  const out: string[] = [];
  let cur = '';
  /** The quote we are in, and for each $( … ) or backtick we are inside of: the text before it and the quote around it. */
  let quote: '"' | "'" | null = null;
  const stack: { quote: '"' | "'" | null; before: string; tick: boolean }[] = [];
  const open = (tick: boolean) => { stack.push({ quote, before: cur, tick }); cur = ''; quote = null; };
  const close = () => { end(); const s = stack.pop()!; cur = s.before + SUBSTITUTION; quote = s.quote; };
  /** Heredocs opened on this line: their bodies start after the next newline. */
  let docs: { word: string; dash: boolean; at?: Omit<Heredoc, 'start' | 'end'> }[] = [];
  /** What echo or printf just wrote into a pipe: the text of the program after it. */
  let piped: string | null = null;
  const end = (body: string | null = null, pipe = false) => {
    const part = cur.trim();
    cur = '';
    const from = piped;
    piped = null;
    if (!part) return;
    const t = tokens(part);
    const at = commandAt(t, stop);
    const fed = body || hereString(t) || from;
    if (pipe && at >= 0 && /^(?:echo|printf)$/.test(t[at]!)) piped = t.slice(at + 1).filter((w) => !/^-[neE]+$/.test(w)).join(' ');
    const text = at < 0 ? null : /(?:^|\/)eval$/.test(t[at - 1] ?? '') ? t.slice(at).join(' ') : innerShell(t, at, fed);
    if (found) { const s = inlineScript(t, fed); if (s) found.push(s); }
    if (text !== null && depth < 3) out.push(...simpleCommands(text, depth + 1, found, stop));
    else out.push(part);
  };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    const two = cmd.slice(i, i + 2);
    if (quote === "'") { cur += ch; if (ch === "'") quote = null; continue; }
    if (ch === '\\') { cur += two; i++; continue; }
    // A command substitution runs commands, also inside double quotes.
    if (two === '$(') { open(false); i++; continue; }
    if (ch === '`') { if (stack.length && stack[stack.length - 1]!.tick) close(); else open(true); continue; }
    if (quote === '"') { cur += ch; if (ch === '"') quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === ')' && stack.length && !stack[stack.length - 1]!.tick) { close(); continue; }
    if (two === '<<' && cmd[i + 2] !== '<') {
      const m = /^<<(-?)\s*(?:"([^"]+)"|'([^']+)'|\\?([\w.-]+))/.exec(cmd.slice(i));
      if (m) {
        const at = bodies && { before: cur, after: cmd.slice(i + m[0].length).split('\n', 1)[0]!, around: stack.at(-1)?.before ?? null, quoted: !m[4] || m[0].includes('\\') };
        docs.push({ word: m[2] ?? m[3] ?? m[4]!, dash: !!m[1], ...(at && { at }) }); cur += m[0]; i += m[0].length - 1; continue;
      }
    }
    if (ch === '\n') {
      let body = '';
      for (const d of docs) {
        const lines: string[] = [];
        let j = i + 1;
        while (j < cmd.length) {
          const nl = cmd.indexOf('\n', j);
          const line = cmd.slice(j, nl < 0 ? cmd.length : nl);
          j = nl < 0 ? cmd.length : nl + 1;
          if ((d.dash ? line.replace(/^\t+/, '') : line) === d.word) break;
          lines.push(line);
        }
        if (d.at) bodies?.push({ ...d.at, start: i + 1, end: i + 1 + lines.join('\n').length });
        body += lines.join('\n') + '\n';
        i = j - 1;
      }
      docs = [];
      end(body);
      continue;
    }
    if (two === '&&' || two === '||') { end(); i++; continue; }
    // `2>&1`, `>&2`, `&>file` are redirections, not the end of a command.
    if (ch === '&' && (cmd[i - 1] === '>' || cmd[i + 1] === '>')) { cur += ch; continue; }
    if (ch === '|') { end(null, true); continue; }
    if (ch === ';' || ch === '&' || ch === '(' || ch === ')') { end(); continue; }
    cur += ch;
  }
  end();
  // A substitution left open (a syntax error the shell refuses) still keeps the text before it.
  while (stack.length) { cur = stack.pop()!.before + SUBSTITUTION; end(); }
  return out;
}
