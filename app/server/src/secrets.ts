import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { config } from './config.ts';
import { childEnv } from './sh.ts';

/*
 * The secret check (a hard rule of the gate, app/server/src/gate.ts): a secret or token never goes into a file in a repo,
 * a commit, a push, a PR, or anything sent out (Slack, Jira, Confluence, GitHub). Tokens live only in the user's local
 * secrets folder (config.secretsDir, outside every repo) or the Keychain.
 *
 * What counts: the shapes of known tokens (Slack, GitHub, Atlassian, AWS, Anthropic, OpenAI, Google, private keys,
 * JWTs), a high-entropy value assigned to a name like password / token / secret / api_key, and the user's own token
 * values (the files in the secrets folder and the Jira token file), whatever their shape. A finding names the kind and
 * where it is, never the value: the value is shown as its first four characters and its length.
 */

export interface Finding { kind: string; where: string; sample: string }
/**
 * What the check found: the secrets, and what it could not read (git failed, timed out, or had too much to show). An
 * unread commit or push is not let through as clean: the gate holds it as a card that says why (gate.ts).
 */
export interface ScanResult { findings: Finding[]; unscanned: string[] }

const PATTERNS: [string, RegExp][] = [
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ['Slack webhook', /https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+/g],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g],
  ['Atlassian API token', /\bATATT3[A-Za-z0-9_\-=]{30,}/g],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['OpenAI API key', /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['Private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/g],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
];
/**
 * name = "value" where the name says it is secret and the value looks random (not a placeholder). The name's parts
 * around the secret word are bounded: unbounded, a 12 KB line of `.token.token…` took 26 s on the server's only
 * thread. Lines over ASSIGNED_MAX characters skip this pass (minified files, data);
 * the token shapes above still run on them.
 */
const ASSIGNED = /\b([A-Za-z0-9_.-]{0,64}(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]{0,64})["']?\s*[:=]\s*["']([^"'\s]{16,512})["']/gi;
const ASSIGNED_MAX = 4096;
const PLACEHOLDER = /^(\$\{?|<|\{\{|xxx|your|example|changeme|dummy|test|fake|redacted|\*+)/i;

/** Bits per character: a random token is near 4 or more; words and paths are well below. */
function entropy(s: string): number {
  const n = new Map<string, number>();
  for (const c of s) n.set(c, (n.get(c) ?? 0) + 1);
  let e = 0;
  for (const k of n.values()) { const p = k / s.length; e -= p * Math.log2(p); }
  return e;
}

/**
 * Files in the secrets folder the check cannot match: one value per file is matched exactly, a file of several lines
 * (notes with a few passwords in them) is not. Named in the doctor report with the advice to split it.
 */
export function unmatchedSecretFiles(): string[] {
  try {
    if (!existsSync(config.secretsDir)) return [];
    return execFileSync('find', [config.secretsDir, '-maxdepth', '3', '-type', 'f'], { encoding: 'utf8', timeout: 3000 }).split('\n').filter(Boolean)
      .filter((f) => { try { return readFileSync(f, 'utf8').trim().includes('\n'); } catch { return false; } });
  } catch { return []; }
}

/** For a test: read the secrets folder again. */
export const _forgetOwn = () => { ownCache = null; };

/** Whether the value of such an assignment looks random: no placeholder, no word. */
const looksSecret = (v: string) => !(PLACEHOLDER.test(v) || /^[a-z]+$/i.test(v) || entropy(v) < 3.5 || !/\d/.test(v) || !/[A-Za-z]/.test(v));

export const mask = (v: string) => `${v.slice(0, 4)}… (${v.length} characters)`;

/**
 * The user's own secret values: every file in the secrets folder, and the Jira token file. Kept in memory a minute
 * (every tool call of every session passes here), never written anywhere.
 */
let ownCache: { at: number; values: string[] } | null = null;
function ownSecrets(): string[] {
  if (ownCache && Date.now() - ownCache.at < 60_000) return ownCache.values;
  const out: string[] = [];
  const add = (f: string) => { try { const v = readFileSync(f, 'utf8').trim(); if (v.length >= 12 && !v.includes('\n')) out.push(v); } catch { /* not there */ } };
  add(config.signals.jiraTokenFile);
  // LazyWhale's own hook secret: with it, a process can call the hook and MCP routes as a session.
  add(join(config.dataDir, 'hook-secret'));
  try {
    if (existsSync(config.secretsDir)) for (const f of execFileSync('find', [config.secretsDir, '-maxdepth', '3', '-type', 'f'], { encoding: 'utf8', timeout: 3000 }).split('\n').filter(Boolean)) add(f);
  } catch { /* unreadable */ }
  ownCache = { at: Date.now(), values: out };
  return out;
}

/** Secrets in a text. `where` names the text (a file, "the commit", "the PR body"). */
export function findSecrets(text: string, where: string, own = ownSecrets()): Finding[] {
  if (!text) return [];
  const out: Finding[] = [];
  const seen = new Set<string>();
  const add = (kind: string, v: string) => { if (seen.has(v)) return; seen.add(v); out.push({ kind, where, sample: mask(v) }); };
  for (const [kind, re] of PATTERNS) for (const m of text.matchAll(re)) add(kind, m[0]);
  const short = text.length <= ASSIGNED_MAX ? text : text.split('\n').filter((l) => l.length <= ASSIGNED_MAX).join('\n');
  for (const m of short.matchAll(ASSIGNED)) {
    const v = m[2]!;
    if (!looksSecret(v)) continue;
    add(`a value for ${m[1]}`, v);
  }
  for (const v of own) if (text.includes(v)) add('one of your own tokens', v);
  return out;
}

/** A private key from its first line to its last, or to the end of the text. */
const WHOLE_KEY = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----|$)/g;

/** The text with everything findSecrets would report replaced by `mark` (a private key as a whole), and how many places that were. */
export function maskSecrets(text: string, mark: string, own = ownSecrets()): { text: string; n: number } {
  if (text.length < 12) return { text, n: 0 };
  let n = 0;
  const hide = () => { n++; return mark; };
  let t = text;
  for (const v of own) if (t.includes(v)) { const parts = t.split(v); n += parts.length - 1; t = parts.join(mark); }
  t = t.replace(WHOLE_KEY, hide);
  for (const [, re] of PATTERNS) t = t.replace(re, hide);
  if (/passw|secret|token|key/i.test(t)) {
    const assigned = (s: string) => s.replace(ASSIGNED, (all: string, _name: string, v: string) => (v !== mark && looksSecret(v) ? `${all.slice(0, -1 - v.length)}${hide()}${all.slice(-1)}` : all));
    if (t.length <= ASSIGNED_MAX) t = assigned(t);
    else {
      // As in findSecrets, a very long line skips this pass; the lines around it do not.
      const out: string[] = [];
      let short: string[] = [];
      const flush = () => { if (short.length) out.push(assigned(short.join('\n'))); short = []; };
      for (const l of t.split('\n')) if (l.length > ASSIGNED_MAX) { flush(); out.push(l); } else short.push(l);
      flush();
      t = out.join('\n');
    }
  }
  return { text: t, n };
}

/** Folders where a secret may be written: your secrets folder, LazyWhale's data folder, ~/.ssh. Nothing inside a repo. */
export function secretPlaceOk(path: string): boolean {
  const p = resolve(path.replace(/^~(?=\/|$)/, homedir()));
  return [config.secretsDir, config.dataDir, `${homedir()}/.ssh`].some((d) => p === d || p.startsWith(`${resolve(d)}/`));
}

/** Each git read is bounded; the whole scan of one call gets SCAN_MS (under the hook's 14 s limit). */
const GIT_MS = 4000;
const SCAN_MS = 9000;
const GIT_MAX = 16 * 1024 * 1024;
/** One git read, off the event loop. Null when it failed, timed out or overflowed: the caller says what it could not read. */
const git = (cwd: string, args: string[], left = GIT_MS) => new Promise<string | null>((done) => {
  execFile('git', args, { cwd, encoding: 'utf8', timeout: Math.max(500, Math.min(GIT_MS, left)), maxBuffer: GIT_MAX, env: childEnv() },
    (err, out) => done(err ? null : out));
});
/** Only the lines a diff adds: a secret being removed is fine. */
const added = (diff: string) => diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');

/**
 * What a `git commit` could record: the staged change; with -a / --all, or when the same command stages everything first
 * (`git add -A && git commit`), every change in the working tree, new files included (the hook runs before the add);
 * when it stages named paths (`git add a.ts b.ts && git commit`), the staged change plus those paths. Null when git
 * could not show it.
 */
export async function commitDiff(cwd: string, all: boolean | string[]): Promise<string | null> {
  // A merge being concluded: against HEAD the staged change is everything the other side brings (a release line
  // merged into a branch is more than git shows in time, so the commit was held as unread, 11-25 M-192). That side is
  // commits that exist already. What this commit can add is in the difference to it: our side and the resolutions.
  const merging = (await git(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']))?.trim();
  const staged = await git(cwd, ['diff', '--no-color', '--no-ext-diff', '--cached', ...(merging ? [merging] : [])]);
  if (staged === null) return null;
  if (all === false) return added(staged);
  // `git add <paths> && git commit`: what is staged already, plus those paths' changes and new files. Anything else
  // in the working tree (a test's data folder, a local tool's state) is not part of this commit.
  const only = Array.isArray(all) ? ['--', ...all] : [];
  const head = await git(cwd, ['diff', '--no-color', '--no-ext-diff', 'HEAD', ...only]);
  const tracked = added(head ?? staged) + (only.length ? '\n' + added(staged) : '');
  const root = (await git(cwd, ['rev-parse', '--show-toplevel']))?.trim();
  const others = await git(cwd, ['ls-files', '--others', '--exclude-standard', ...only]);
  if (others === null) return null;
  const fresh = others.split('\n').filter(Boolean).slice(0, 300);
  const texts = root ? fresh.map((f) => { try { const b = readFileSync(resolve(cwd, f)); return b.length > 1024 * 1024 || b.includes(0) ? '' : b.toString('utf8'); } catch { return ''; } }) : [];
  return [tracked, ...texts].join('\n');
}

/**
 * What a `git add` / `git stage` in the same command stages: false when there is none, the named paths when it names
 * them, or true (everything) for -A, --all, -u, `.`, a glob, or when it cannot be told.
 */
export function addScope(cmd: string): boolean | string[] {
  const adds = [...cmd.matchAll(/\bgit\b(?:\s+-C\s+\S+)?\s+(?:add|stage)\b([^\n;&|]*)/g)].map((m) => m[1]!.trim().split(/\s+/).filter(Boolean));
  if (!adds.length) return false;
  const paths: string[] = [];
  for (const args of adds) {
    const named = args.filter((a) => !a.startsWith('-'));
    if (!named.length || args.some((a) => /^(-A|--all|-u|--update|--no-ignore-removal)$/.test(a)) || named.some((a) => a === '.' || a === '*' || /[*?[]/.test(a) || /[$`]/.test(a))) return true;
    paths.push(...named.map((a) => a.replace(/^["']|["']$/g, '')));
  }
  return paths;
}

/** The folder a git command in `cmd` runs in: its `-C <dir>`, else the last `cd <dir>` before it, else cwd. */
export function gitDir(cmd: string, cwd: string, verb: 'commit' | 'push'): string {
  const at = new RegExp(`\\bgit\\b[^\\n;&|]*\\s${verb}\\b`).exec(cmd);
  const before = at ? cmd.slice(0, at.index) : cmd;
  const c = new RegExp(`\\bgit\\s+-C\\s+["']?([^\\s"']+)[^\\n;&|]*\\s${verb}\\b`).exec(cmd)?.[1];
  const cds = [...before.matchAll(/(?:^|[;&|(]\s*)cd\s+["']?([^\s"';&|]+)/g)].map((m) => m[1]!);
  const dir = c ?? cds.at(-1);
  return dir ? resolve(cwd, dir.replace(/^~(?=\/|$)/, homedir())) : cwd;
}

/**
 * What a push sends: the commits of the pushed source (its refspec's left side, else HEAD) that no remote branch has
 * yet, their messages included. A key added in one commit and removed in the next is still in the history that goes
 * out. Null when git could not show it; '' when nothing goes out (a delete).
 */
export async function pushDiff(cwd: string, cmd = ''): Promise<string | null> {
  const words = /\bgit\b[^\n;&|]*?\spush\b([^\n;&|]*)/.exec(cmd)?.[1]?.trim().split(/\s+/).filter((w) => w && !w.startsWith('-')) ?? [];
  const spec = words[1] ?? 'HEAD';
  if (spec.startsWith(':')) return '';
  const src = spec.replace(/^\+/, '').split(':')[0] || 'HEAD';
  const range = [src, '--not', '--remotes'];
  const diff = await git(cwd, ['log', '-p', '--no-color', '--no-ext-diff', '--format=', ...range]);
  const messages = await git(cwd, ['log', '--format=%B', ...range]);
  if (diff === null || messages === null) return null;
  return `${added(diff)}\n${messages}`;
}

/** The message a `git commit` records: its -m / --message values (in the command text) and its -F / --file file. */
function commitMessage(cmd: string, dir: string): string {
  const file = /\scommit\b[^\n;&|]*\s(?:-F|--file)[ =]["']?([^\s"';&|]+)/.exec(cmd)?.[1];
  let text = cmd;
  if (file && file !== '-') { try { text += '\n' + readFileSync(resolve(dir, file.replace(/^~(?=\/|$)/, homedir())), 'utf8').slice(0, 100_000); } catch { /* unreadable: the command text is scanned */ } }
  return text;
}

/**
 * The secrets a tool call would put into a file, a commit, a push or an outward message, and what could not be read.
 * `outward` is the text the call sends (a held call's payload, or what an allowed connector write or curl sends).
 */
export async function secretsInCall(tool: string, input: Record<string, unknown>, cwd: string | undefined, outward: string | null): Promise<ScanResult> {
  const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));
  const findings: Finding[] = [];
  const unscanned: string[] = [];
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const path = s(input.file_path ?? input.notebook_path);
    if (path && secretPlaceOk(path)) return { findings, unscanned };
    const text = tool === 'MultiEdit' ? (Array.isArray(input.edits) ? input.edits.map((e) => s((e as { new_string?: unknown }).new_string)).join('\n') : '')
      : s(input.content ?? input.new_string ?? input.new_source);
    return { findings: findSecrets(text, path || 'a file'), unscanned };
  }
  if (tool === 'Bash' || tool === 'Monitor') {
    const cmd = s(input.command);
    const base = cwd && existsSync(cwd) ? cwd : homedir();
    const started = Date.now();
    const late = () => Date.now() - started > SCAN_MS;
    if (/(^|[;&|(]\s*)git\b[^\n;&|]*\scommit\b/m.test(cmd)) {
      const all = /\scommit\b[^\n;&|]*\s(-a\b|--all\b|-[a-zA-Z]*a[a-zA-Z]*\b)/.test(cmd) || addScope(cmd);
      const dir = gitDir(cmd, base, 'commit');
      if (existsSync(dir)) {
        const diff = late() ? null : await commitDiff(dir, all);
        if (diff === null) unscanned.push('the commit');
        else findings.push(...findSecrets(diff, 'the commit'));
        findings.push(...findSecrets(commitMessage(cmd, dir), 'the commit message'));
      }
    }
    if (/(^|[;&|(]\s*)git\b[^\n;&|]*\spush\b/m.test(cmd)) {
      const dir = gitDir(cmd, base, 'push');
      if (existsSync(dir)) {
        const sent = late() ? null : await pushDiff(dir, cmd);
        if (sent === null) unscanned.push('the push');
        else findings.push(...findSecrets(sent, 'the push'));
      } else unscanned.push('the push');
    }
    // A command that writes a file with a secret in it (echo / cat > file), anywhere but the secrets folder.
    const redirect = /(?:>|\btee\s+(?:-a\s+)?)\s*["']?([^\s"'|;&]+)/.exec(cmd)?.[1];
    if (redirect && !secretPlaceOk(redirect) && !/^\/dev\//.test(redirect)) findings.push(...findSecrets(cmd, `the file ${redirect}`));
    // Something it sends: the text (a gh body, a curl payload) and the whole command, which carries titles and fields.
    if (outward) findings.push(...findSecrets(`${outward}\n${cmd}`, 'what it sends'));
    return { findings: dedupe(findings), unscanned };
  }
  // Slack, Jira, Confluence, Google Drive writes: what goes out.
  return { findings: outward ? findSecrets(outward, 'what it sends') : [], unscanned };
}

/** One finding per kind, place and value. */
const dedupe = (fs: Finding[]) => [...new Map(fs.map((f) => [`${f.kind}|${f.where}|${f.sample}`, f])).values()];
