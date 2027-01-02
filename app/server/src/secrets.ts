import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { config } from './config.ts';
import { findSecrets, type Finding } from './core/secretText.ts';
import { addedLines } from './core/diff.ts';
import { addStage, commitStage, gitCalls, hiddenWord, joined, pathIn, placed, STAGED, type GitCall, type Stage } from './core/gitCalls.ts';
import { besideAllowed, sendsFiles } from './core/sentFiles.ts';
import { options, simpleCommands, type Heredoc } from './core/shellParts.ts';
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

/**
 * What the check found: the secrets, and what it could not read (git failed, timed out, or had too much to show). An
 * unread commit or push is not let through as clean: the gate holds it as a card that says why (gate.ts).
 */
export interface ScanResult { findings: Finding[]; unscanned: string[] }

export { _forgetOwn, findSecrets, mask, maskSecrets, unmatchedSecretFiles, type Finding } from './core/secretText.ts';

/** Folders where a secret may be written: your secrets folder, LazyWhale's data folder, ~/.ssh. Nothing inside a repo. */
export function secretPlaceOk(path: string): boolean {
  const p = resolve(path.replace(/^~(?=\/|$)/, homedir()));
  return [config.secretsDir, config.dataDir, `${homedir()}/.ssh`].some((d) => p === d || p.startsWith(`${resolve(d)}/`));
}

/** Each git read is bounded; the whole scan of one call gets SCAN_MS (under the hook's 14 s limit). */
const GIT_MS = 4000;
const SCAN_MS = 9000;
const GIT_MAX = 16 * 1024 * 1024;
/** What one scan reads from files at most; what is over it is reported as not read. */
const FILES_MAX = 16 * 1024 * 1024;
/** One git read, off the event loop. Null when it failed, timed out or overflowed: the caller says what it could not read. */
const git = (cwd: string, args: string[], left = GIT_MS) => new Promise<string | null>((done) => {
  if (left <= 0) return done(null);
  execFile('git', args, { cwd, encoding: 'utf8', timeout: Math.max(500, Math.min(GIT_MS, left)), maxBuffer: GIT_MAX, env: childEnv() },
    (err, out) => done(err ? null : out));
});
const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv'];
/** What was read, and whether that is all of it. */
export interface Read { text: string; whole: boolean }
/** How a scan reads: the options that name the repository, and the time it has left. */
interface How { repo?: string[]; left?: () => number }

/**
 * The text of files, all of them or said otherwise. A file with a NUL byte near its start (a picture, an archive) is
 * taken as read: the check looks for text. `gone`: a file that is not there counts as read (the command makes it).
 */
async function readAll(files: string[], left: () => number, gone = true): Promise<Read> {
  const texts: string[] = [];
  let bytes = 0, whole = true;
  for (const f of files) {
    if (left() <= 0) { whole = false; break; }
    let h;
    try {
      const st = await lstat(f);
      if (st.isSymbolicLink() && gone) continue;
      h = await open(f, 'r');
      const real = await h.stat();
      if (!real.isFile()) { if (!gone) whole = false; continue; }
      const head = Buffer.alloc(Math.min(8192, real.size));
      await h.read(head, 0, head.length, 0);
      if (head.includes(0)) continue;
      if (bytes + real.size > FILES_MAX) { whole = false; continue; }
      bytes += real.size;
      texts.push(await h.readFile('utf8'));
    } catch (e) { if (!gone || (e as NodeJS.ErrnoException).code !== 'ENOENT') whole = false; } finally { await h?.close(); }
  }
  return { text: texts.join('\n'), whole };
}

/** The tree with nothing in it, which git knows in every repository: what a first commit is compared with. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * What a `git commit` could record: the staged change, and what `stage` adds from the working tree (the hook runs
 * before a `git add` in the same command). Anything else in the working tree (a test's data folder, a local tool's
 * state) is not part of this commit.
 */
export async function commitDiff(cwd: string, stage: Stage = STAGED, { repo = [], left = () => GIT_MS }: How = {}): Promise<Read> {
  const read = (...args: string[]) => git(cwd, [...repo, ...args], left());
  // A merge being concluded: against HEAD the staged change is everything the other side brings (a release line
  // merged into a branch is more than git shows in time, so the commit was held as unread, 11-25 M-192). That side is
  // commits that exist already. What this commit can add is in the difference to it: our side and the resolutions.
  const merging = (await read('rev-parse', '-q', '--verify', 'MERGE_HEAD'))?.trim();
  const staged = await read('diff', ...DIFF, '--cached', ...(merging ? [merging] : []));
  if (staged === null) return { text: '', whole: false };
  const texts = [addedLines(staged)];
  if (!stage.tracked && !stage.all && !stage.paths.length) return { text: texts[0]!, whole: true };
  let whole = true;
  const base = merging || ((await read('rev-parse', '-q', '--verify', 'HEAD')) ? 'HEAD' : EMPTY_TREE);
  const only = stage.tracked || stage.all ? [] : ['--', ...stage.paths];
  const changed = await read('diff', ...DIFF, base, ...only);
  if (changed === null) whole = false; else texts.push(addedLines(changed));
  if (stage.all || stage.paths.length) {
    const root = (await read('rev-parse', '--show-toplevel'))?.trim() || cwd;
    const others = await git(root, [...repo, 'ls-files', '-z', '--others', ...(stage.force ? [] : ['--exclude-standard']), ...(stage.all ? [] : ['--', ...stage.paths])], left());
    if (others === null) whole = false;
    else {
      const fresh = await readAll(others.split('\0').filter((f) => f && !f.endsWith('/')).map((f) => resolve(root, f)), left);
      texts.push(fresh.text);
      whole &&= fresh.whole;
    }
  }
  return { text: texts.join('\n'), whole };
}

/** The folder the commit in `cmd` is made in. */
export function gitDir(cmd: string, cwd: string): string {
  for (const { words, at, prog, dir } of placed(cmd, cwd)) {
    if (prog !== 'git' || !words.includes('commit', at)) continue;
    const to = words.slice(at, words.indexOf('commit', at)).flatMap((w, i, all) => (all[i - 1] === '-C' ? [w] : []));
    return to.reduce((d, w) => pathIn(d, w), dir);
  }
  return placed(cmd, cwd).at(-1)?.dir ?? cwd;
}

const PUSH_VALUES = new Set(['push-option', 'repo', 'receive-pack', 'exec']);
/**
 * What a push sends: the commits of everything it pushes (each refspec's left side, `--all`, `--tags`, else HEAD) that
 * no remote branch has yet, a merge's own changes and the messages included. A key added in one commit and removed in
 * the next is still in the history that goes out. `made`: branches the same command makes before, which are HEAD now.
 */
export async function pushDiff(cwd: string, args: string[] = [], { repo = [], left = () => GIT_MS }: How = {}, made = new Set<string>()): Promise<Read> {
  const read = (...a: string[]) => git(cwd, [...repo, ...a], left());
  const o = options(args, { d: 'delete', o: 'push-option', f: 'force', n: 'dry-run', u: 'set-upstream' }, PUSH_VALUES).filter(([n, v]) => n || !/^\d*[<>]/.test(v));
  const has = (...names: string[]) => o.some(([n]) => names.includes(n));
  const named = o.filter(([n]) => n === '').map(([, v]) => v);
  const remote = o.find(([n]) => n === 'repo')?.[1] ?? named[0];
  let specs = named.slice(1);
  if (has('delete')) return { text: '', whole: true };
  const what: string[] = [];
  if (has('mirror')) what.push('--all');
  if (has('all', 'branches')) what.push('--branches');
  if (has('tags', 'mirror')) what.push('--tags');
  if (!specs.length && !what.length) {
    // With no refspec the configuration may name more than the branch you are on.
    specs = (remote && !hiddenWord(remote) ? await read('config', '--get-all', `remote.${remote}.push`) : null)?.split('\n').filter(Boolean) ?? [];
    if (!specs.length && (await read('config', '--get', 'push.default'))?.trim() === 'matching') what.push('--branches');
    if (!specs.length) what.push('HEAD');
  }
  let whole = true, tags = has('tags', 'mirror', 'follow-tags') ? ['refs/tags'] : [] as string[];
  for (let i = 0; i < specs.length; i++) {
    let src = specs[i]!.replace(/^\+/, '');
    if (src === 'tag' && specs[i + 1]) src = `refs/tags/${specs[++i]}`;
    if (src.startsWith(':') && src.length > 1) continue;
    if (src.startsWith('^')) continue;
    src = src.split(':')[0]!;
    if (hiddenWord(src) || src.startsWith('-')) { whole = false; continue; }
    if (!src) { what.push('--branches'); continue; }
    if (src.includes('*')) { what.push(`--glob=${src}`); if (src.startsWith('refs/tags')) tags = ['refs/tags']; continue; }
    const kind = (await read('cat-file', '-t', src))?.trim();
    if (!kind && made.has(src)) { what.push('HEAD'); continue; }
    if (!kind) { whole = false; continue; }
    what.push(src);
    if (kind === 'tag') tags.push(`refs/tags/${src.replace(/^refs\/tags\//, '')}`);
  }
  const texts: string[] = [];
  if (what.length) {
    const range = [...what, '--not', '--remotes', '--'];
    const diff = await read('log', '-p', '--cc', ...DIFF, '--format=', ...range);
    const messages = await read('log', '--format=%B', ...range);
    if (diff === null || messages === null) whole = false;
    texts.push(addedLines(diff ?? ''), messages ?? '');
  }
  if (tags.length) {
    const words = await read('for-each-ref', '--format=%(if:equals=tag)%(objecttype)%(then)%(contents)%(end)', ...new Set(tags));
    if (words === null) whole = false; else texts.push(words);
  }
  return { text: texts.join('\n'), whole };
}

/** The secrets a shell command would put into a commit, a push or a file, or send. */
async function secretsInShell(cmd: string, base: string, outward: string | null, held: boolean): Promise<ScanResult> {
  const findings: Finding[] = [], unscanned = new Set<string>();
  const until = Date.now() + SCAN_MS;
  const left = () => until - Date.now();
  const calls = await gitCalls(cmd, base);
  const tops = new Map<string, string>();
  const top = async (c: GitCall) => {
    const key = `${c.dir}\0${c.repo.join(' ')}`;
    if (!tops.has(key)) tops.set(key, (existsSync(c.dir) ? await git(c.dir, [...c.repo, 'rev-parse', '--show-toplevel'], left()) : null)?.trim() || c.dir);
    return tops.get(key)!;
  };
  /** What each repository's index gets from the `git add`s so far. */
  const stages = new Map<string, Stage>();
  const made = new Set<string>();
  const commit = async (c: GitCall) => {
    const own = commitStage(c);
    if (hiddenWord(c.dir)) { unscanned.add('the commit'); return; }
    if (!existsSync(c.dir)) return;
    const diff = await commitDiff(c.dir, joined(stages.get(await top(c)) ?? STAGED, own.stage), { repo: c.repo, left });
    if (!diff.whole) unscanned.add('the commit');
    findings.push(...findSecrets(diff.text, 'the commit'));
    const message = own.message ? (await readAll([own.message], left)).text : '';
    findings.push(...findSecrets(`${cmd}\n${message}`, 'the commit message'));
  };
  const push = async (dir: string, args: string[], repo: string[] = []) => {
    if (hiddenWord(dir) || !existsSync(dir)) { unscanned.add('the push'); return; }
    const sent = await pushDiff(dir, args, { repo, left }, made);
    if (!sent.whole) unscanned.add('the push');
    findings.push(...findSecrets(sent.text, 'the push'));
  };
  for (const c of calls) {
    const first = c.args.find((a) => !a.startsWith('-'));
    if (c.sub === 'add' || c.sub === 'stage') { const t = await top(c); stages.set(t, joined(stages.get(t) ?? STAGED, addStage(c))); }
    else if (/^(?:checkout|switch|branch|tag)$/.test(c.sub)) { for (const a of c.args) if (!a.startsWith('-')) made.add(a); }
    else if (c.sub === 'commit') await commit(c);
    else if (c.sub === 'push' || c.sub === 'send-pack') await push(c.dir, c.args, c.repo);
    else if (c.sub === 'subtree' && first === 'push') await push(c.dir, [], c.repo);
  }
  const bodies: Heredoc[] = [];
  simpleCommands(cmd, 0, undefined, undefined, bodies);
  const steps = placed(cmd, base);
  for (const p of steps) {
    // `gh repo create … --source . --push` pushes as well.
    if (p.prog !== 'gh' || p.words[p.at + 1] !== 'repo' || !p.words.includes('--push')) continue;
    const from = p.words.map((w, i) => /^--source=(.+)$/.exec(w)?.[1] ?? (/^(?:-s|--source)$/.test(p.words[i - 1] ?? '') ? w : null)).find(Boolean);
    await push(pathIn(p.dir, from ?? '.'), []);
  }
  // A command that writes a file with a secret in it (echo / cat > file), anywhere but the secrets folder.
  const { text, to } = besideAllowed(cmd, steps, bodies, secretPlaceOk);
  if (to.length) findings.push(...findSecrets(text, `the file ${to[0]}`));
  // Something it sends: the text (a gh body, a curl payload), the whole command, which carries titles and fields, and the files it names.
  if (outward !== null) {
    findings.push(...findSecrets(`${outward}\n${cmd}`, 'what it sends'));
    const sent = sendsFiles(steps);
    // Only a held call waits for a file nobody could read: an allowed one (a curl to this Mac) sends nothing out.
    const unread = (f: string) => { if (held) unscanned.add(`the file ${f}`); };
    for (const f of sent.hidden) unread(f);
    for (const f of sent.files) {
      // `?`: a word of a command piped into the one that sends, a file only if there is one.
      const maybe = f.startsWith('?'), file = maybe ? f.slice(1) : f;
      if (!existsSync(file)) { if (!maybe && !to.some((w) => pathIn(base, w) === file || w.endsWith(`/${file.split('/').pop()}`) || w === file.split('/').pop())) unread(file); continue; }
      if (maybe && statSync(file).isDirectory()) continue;
      const r = await readAll([file], left, false);
      if (!r.whole) unread(file);
      findings.push(...findSecrets(r.text, `the file ${file}, which it sends`));
    }
  }
  return { findings: dedupe(findings), unscanned: [...unscanned] };
}

/**
 * The secrets a tool call would put into a file, a commit, a push or an outward message, and what could not be read.
 * `outward` is the text the call sends (a held call's payload, or what an allowed connector write or curl sends); `held`
 * says which of the two it is.
 */
export async function secretsInCall(tool: string, input: Record<string, unknown>, cwd: string | undefined, outward: string | null, held = true): Promise<ScanResult> {
  const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const path = s(input.file_path ?? input.notebook_path);
    if (path && secretPlaceOk(path)) return { findings: [], unscanned: [] };
    const text = tool === 'MultiEdit' ? (Array.isArray(input.edits) ? input.edits.map((e) => s((e as { new_string?: unknown }).new_string)).join('\n') : '')
      : s(input.content ?? input.new_string ?? input.new_source);
    return { findings: findSecrets(text, path || 'a file'), unscanned: [] };
  }
  if (tool === 'Bash' || tool === 'Monitor') return secretsInShell(s(input.command), cwd && existsSync(cwd) ? cwd : homedir(), outward, held);
  // Slack, Jira, Confluence, Google Drive writes: what goes out.
  return { findings: outward ? findSecrets(outward, 'what it sends') : [], unscanned: [] };
}

/** One finding per kind, place and value. */
const dedupe = (fs: Finding[]) => [...new Map(fs.map((f) => [`${f.kind}|${f.where}|${f.sample}`, f])).values()];
