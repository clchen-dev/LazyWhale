import { basename } from 'node:path';
import { CUSTOM, resolve, type CallRow, type Catalog } from './catalog.ts';
import { classifyCall } from './core/classify.ts';
import { tokens } from './core/gateHarden.ts';
import { SUBSTITUTION, simpleCommands } from './core/shellParts.ts';

/*
 * Why a write is in no catalog entry, and its shape (step 2 of the catalog plan).
 * All of it is read from the action row by code; no model is asked.
 *
 * A write outside the catalog is one of three things:
 * - `wrapped`: one command in the line is a catalog action when taken alone, but the line is not one plain command
 *   (a pipe to `tail`, a redirect, several commands, a variable). The catalog needs nothing; the line was written in
 *   a way that cannot be read with certainty, so it keeps its card.
 * - `unmatched`: a write that no entry recognizes: a new action, or a new form of a known one. These are the
 *   candidates for the catalog.
 * - `no_write`: the gate held the line, but no single command in it is an outward write (a heredoc that quotes a
 *   command, a grep for one). A matter of the gate's classifier, not of the catalog.
 *
 * The shape is the write with its values taken out (`gh api POST repos/{repo}/pulls/{n}/reviews (event=APPROVE,
 * commit_id, body)`), so the same kind of call on another PR is the same shape and the list can count them.
 */

export type ShapeWhy = 'wrapped' | 'unmatched' | 'no_write';
export interface Shape {
  /** Stable id of the shape: rows with the same key are the same kind of call. */
  key: string; why: ShapeWhy;
  /** The call with its values taken out. */
  text: string;
  /** `wrapped`: the catalog action the command is when taken alone. */
  would: string | null;
  /** `wrapped`: what keeps the line from being one plain command. */
  marks: string[];
}

/** gh flags that take a value as the next word (the rest are switches or use =). */
const GH_VALUE = new Set(['-R', '--repo', '-b', '--body', '-F', '--body-file', '-t', '--title', '-B', '--base', '-H', '--head', '-X', '--method', '-f', '--field', '--raw-field', '--header', '--jq', '-q', '--input', '--template', '-c', '--comment', '-r', '--reviewer', '-a', '--assignee', '-l', '--label', '-m', '--milestone', '--add-reviewer', '--remove-reviewer', '--add-label', '--remove-label', '--add-assignee', '--remove-assignee', '--subject', '--delete-branch']);
GH_VALUE.delete('--delete-branch');
const GIT_VALUE = new Set(['-C', '-c', '-o', '--push-option', '--repo', '--receive-pack', '--exec']);

const flagName = (w: string) => (w.startsWith('--') && w.includes('=') ? w.slice(0, w.indexOf('=')) : w);
const uniq = (a: string[]) => [...new Set(a)].sort();

/** A path of the GitHub API with its values taken out. */
const apiPath = (p: string) => p.replace(/^https:\/\/api\.github\.com\//, '').replace(/^\//, '').split('?')[0]!
  .replace(/^repos\/[^/]+\/[^/]+/, 'repos/{repo}').replace(/^orgs\/[^/]+/, 'orgs/{org}')
  .split('/').map((s) => (/^\d+$/.test(s) ? '{n}' : /^[0-9a-f]{7,40}$/.test(s) ? '{sha}' : s)).join('/');

/** One simple command with its values taken out. */
export function generalize(part: string): string {
  let t = tokens(part);
  while (t.length && /^\w+=/.test(t[0]!)) t = t.slice(1);
  if (!t.length) return '?';
  const prog = basename(t[0]!);
  const rest = t.slice(1);
  if (prog === 'gh') {
    if (rest[0] === 'api') {
      let method = '', path = '';
      const fields: string[] = [];
      for (let i = 1; i < rest.length; i++) {
        const w = rest[i]!;
        if (w === '-X' || w === '--method') { method = (rest[++i] ?? '').toUpperCase(); continue; }
        if (w.startsWith('--method=')) { method = w.slice(9).toUpperCase(); continue; }
        if (w === '-f' || w === '-F' || w === '--field' || w === '--raw-field') {
          const kv = rest[++i] ?? '';
          const k = kv.split('=')[0]!;
          // The review event is the act itself; every other value is content.
          fields.push(k === 'event' ? kv : k.replace(/\[\]$/, '[]'));
          continue;
        }
        if (w === '--input') { fields.push('(--input)'); i++; continue; }
        if (GH_VALUE.has(w)) { i++; continue; }
        if (!w.startsWith('-') && !path) path = w;
      }
      method ||= fields.length ? 'POST' : 'GET';
      return `gh api ${method} ${apiPath(path) || '?'}${fields.length ? ` (${uniq(fields).join(', ')})` : ''}`;
    }
    const sub: string[] = [], flags: string[] = [];
    let args = 0;
    for (let i = 0; i < rest.length; i++) {
      const w = rest[i]!;
      if (w.startsWith('-') && w !== '-') { flags.push(flagName(w)); if (GH_VALUE.has(w)) i++; continue; }
      if (sub.length < 2 && !flags.length && /^[a-z][a-z-]*$/.test(w)) sub.push(w); else args++;
    }
    return `gh ${sub.join(' ') || '?'}${args ? ` <${args}>` : ''}${flags.length ? ` [${uniq(flags).join(' ')}]` : ''}`;
  }
  if (prog === 'git') {
    let i = 0;
    while (i < rest.length && rest[i]!.startsWith('-')) i += GIT_VALUE.has(rest[i]!) ? 2 : 1;
    const sub = rest[i] ?? '?';
    const flags: string[] = [];
    let args = 0;
    for (i += 1; i < rest.length; i++) {
      const w = rest[i]!;
      if (w.startsWith('-')) { flags.push(flagName(w)); if (GIT_VALUE.has(w)) i++; } else args++;
    }
    return `git ${sub}${args ? ` <${args}>` : ''}${flags.length ? ` [${uniq(flags).join(' ')}]` : ''}`;
  }
  if (prog === 'curl' || prog === 'wget' || prog === 'http' || prog === 'https' || prog === 'xh') {
    const method = (() => { const i = rest.findIndex((w) => w === '-X' || w === '--request'); return i >= 0 ? (rest[i + 1] ?? '').toUpperCase() : rest.some((w) => /^(-d|--data|--data-\w+|-F|--form|--json)$/.test(w)) ? 'POST' : ''; })();
    const host = /https?:\/\/([^/\s"'?]+)/.exec(part)?.[1]?.replace(/^[^@]*@/, '') ?? '?';
    return `${prog}${method ? ` ${method}` : ''} ${host}`;
  }
  const sub = rest.find((w) => !w.startsWith('-') && /^[\w./-]{1,40}$/.test(w));
  return `${prog}${sub ? ` ${basename(sub)}` : ''}`;
}

/** Shell words in front of a command inside a loop or a condition. */
const KEYWORD = /^(?:(?:do|then|else|elif|if|while|until|time|!|\{)\s+)+/;
/** Programs that read and print: one of them naming a write in its arguments is not that write. */
const TEXT_TOOLS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'echo', 'printf', 'cat', 'head', 'tail', 'less', 'wc', 'sort', 'uniq', 'cut', 'tr', 'ls', 'find', 'jq', 'diff', 'test', '[', 'true', 'false', 'sleep', 'date']);

/** What keeps a shell line from being one plain command. */
function marksOf(line: string, parts: string[]): string[] {
  const bare = line.replace(/'[^']*'/g, "''");
  const m: string[] = [];
  if (line.includes('<<')) m.push('heredoc');
  else if (line.includes('\n')) m.push('several lines');
  if (parts.length > 1 && /\|(?!\|)/.test(bare.replace(/\|\|/g, ''))) m.push('pipe');
  if (/(^|[^0-9&])>{1,2}(?!&)|<(?!<)/.test(bare.replace(/2>&1/g, ''))) m.push('redirect');
  if (parts.some((p) => p.includes(SUBSTITUTION)) || /`/.test(bare)) m.push('substitution');
  if (/\$[\w{]/.test(bare)) m.push('variable');
  if (parts.length > 1 && !m.includes('pipe')) m.push('several commands');
  return m;
}

/** A text option and its quoted value (`--body "…"`, `-t '…'`). */
const INLINE_TEXT = /(\s(?:--body|-b|--title|-t|--comment|-c|--message|-m)[ =])("(?:[^"\\]|\\.)*"|'[^']*')/g;

/** A simple command without its trailing redirects (`2>&1`, `>/dev/null`, `> out.txt`). */
const noRedirect = (p: string) => p.replace(/\s+\d*>{1,2}\s*&?\s*[^\s|;&]+/g, '').trim();

/** The shape of a write that `resolve` labelled `custom`. */
export function shapeOf(c: Catalog, row: CallRow): Shape {
  const connector = /^mcp__.+?__(.+)$/.exec(row.tool)?.[1] ?? null;
  const mk = (why: ShapeWhy, text: string, would: string | null = null, marks: string[] = []): Shape => ({ key: `${why}:${text}${would ? `>${would}` : ''}`, why, text, would, marks });
  // Only a shell call's text is a command; a proposal of something done by hand (tool `unseen`) is words.
  const shell = row.tool === 'Bash' || row.tool === 'Monitor';
  const line = shell ? row.command?.trim() || row.payload || '' : '';
  if (!shell || !line) {
    // A Jira edit is outside the catalog when one of its fields is not listed (jira-fields.yaml): name them.
    let extra = '';
    if (connector === 'editJiraIssue') {
      try {
        const p = JSON.parse(row.payload ?? '{}') as Record<string, unknown>;
        const f = (p.fields && typeof p.fields === 'object' ? p.fields : p) as Record<string, unknown>;
        const unknown = Object.keys(f).filter((k) => !c.fields[k]).sort();
        if (unknown.length) extra = ` (fields not listed: ${unknown.join(', ')})`;
      } catch { /* not JSON */ }
    }
    return mk('unmatched', `${connector ? `connector ${connector}` : row.tool === 'unseen' ? `proposed, done by hand (${row.cls})` : `${row.tool || 'unknown tool'} (${row.cls})`}${extra}`);
  }
  let parts: string[];
  try { parts = simpleCommands(line).filter((p) => !/^cd\s+\S+$/.test(p.trim())); } catch { parts = [line]; }
  const marks = marksOf(line, parts);
  // 1. One command of the line is a catalog action when taken alone.
  for (const raw of parts) {
    const p = raw.trim().replace(KEYWORD, '');
    const got = resolve(c, { ...row, command: noRedirect(p) });
    if (got && got.kind !== CUSTOM) return mk('wrapped', marks.join(', ') || 'not one plain command', got.kind, marks);
    // The text written into the command (--body "…") with a character that could be shell syntax: the same action,
    // unreadable only because of where the text is. In a file (--body-file) it is one plain command.
    const noText = noRedirect(p).replace(INLINE_TEXT, '$1x');
    if (noText !== noRedirect(p)) {
      const again = resolve(c, { ...row, command: noText });
      if (again && again.kind !== CUSTOM) return mk('wrapped', 'text written inline', again.kind, ['text written inline']);
    }
  }
  // 2. A write no entry recognizes: the first command of the line that the gate holds on its own.
  for (const raw of parts) {
    const p = raw.trim().replace(KEYWORD, '');
    // A text tool that only mentions a write (grep for "gh pr review", echo of a command) writes nothing outward.
    if (TEXT_TOOLS.has(basename((tokens(p).find((w) => !/^\w+=/.test(w)) ?? '')))) continue;
    let held = false;
    try { held = classifyCall('Bash', { command: p }).decision !== 'allow'; } catch { held = true; }
    if (held) return mk('unmatched', generalize(noRedirect(p)));
  }
  // 3. Nothing in it is a write by itself.
  return mk('no_write', `held as ${row.cls}`);
}
