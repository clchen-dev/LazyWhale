/*
 * A shell command line cut into its simple commands, for the gate's "one outward write per command" rule (gate.ts).
 * `a && b; c | d` gives four parts; so do commands on separate lines and inside $( ), backticks and ( ). Text inside
 * quotes stays with its command, and so does a heredoc's body (which is dropped: it is text, not commands). A shell
 * given its commands as text (`bash -c "…"`, `eval "…"`, `bash <<EOF`) is replaced by those commands.
 *
 * This is not a shell parser. It errs toward more parts: a part that only looks like a write makes the gate refuse a
 * command it could have let through, and the session then runs the pieces one by one. It never joins two commands.
 */

const SHELL = String.raw`(?:\S+=\S*\s+)*(?:(?:sudo|env|time|nohup|command|exec)\s+)*(?:[\w.~/-]*/)?(?:bash|sh|zsh|dash)\b`;
const SHELL_C = new RegExp(String.raw`^\s*(?:${SHELL}(?:\s+-\w+)*\s+-\w*c|(?:\S+=\S*\s+)*eval)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')`);
const SHELL_HEAD = new RegExp(String.raw`^\s*${SHELL}`);

/**
 * What stays in a command where a $( … ) or backtick substitution was: the substitution's own commands become parts of
 * their own, and the command around it keeps this marker, so `git $(echo push) origin` is still one command whose
 * subcommand is not known (core/gateHarden.ts holds that), not the three pieces `git`, `echo push`, `origin`.
 */
export const SUBSTITUTION = '$(…)';

export function simpleCommands(raw: string, depth = 0): string[] {
  const cmd = raw.replace(/\\\r?\n/g, ' ');
  const out: string[] = [];
  let cur = '';
  /** The quote we are in, and for each $( … ) or backtick we are inside of: the text before it and the quote around it. */
  let quote: '"' | "'" | null = null;
  const stack: { quote: '"' | "'" | null; before: string; tick: boolean }[] = [];
  const open = (tick: boolean) => { stack.push({ quote, before: cur, tick }); cur = ''; quote = null; };
  const close = () => { end(); const s = stack.pop()!; cur = s.before + SUBSTITUTION; quote = s.quote; };
  /** Heredocs opened on this line: their bodies start after the next newline. */
  let docs: { word: string; dash: boolean }[] = [];
  const end = (body = '') => {
    const part = cur.trim();
    cur = '';
    if (!part) return;
    const inner = SHELL_C.exec(part);
    const text = inner ? (inner[1] !== undefined ? inner[1].replace(/\\(["\\$`])/g, '$1') : inner[2]!) : body && SHELL_HEAD.test(part) ? body : null;
    if (text !== null && depth < 3) out.push(...simpleCommands(text, depth + 1));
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
      if (m) { docs.push({ word: m[2] ?? m[3] ?? m[4]!, dash: !!m[1] }); cur += m[0]; i += m[0].length - 1; continue; }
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
    if (ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')') { end(); continue; }
    cur += ch;
  }
  end();
  // A substitution left open (a syntax error the shell refuses) still keeps the text before it.
  while (stack.length) { cur = stack.pop()!.before + SUBSTITUTION; end(); }
  return out;
}
