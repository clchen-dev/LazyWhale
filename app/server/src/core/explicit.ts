import { RELEASE_LINE } from '@ws/shared';
import { join } from 'node:path';
import { config, ME } from '../config.ts';
import { run } from '../sh.ts';
import { simpleCommands, SUBSTITUTION } from './shellParts.ts';
import { commandAt, tokens } from './gateHarden.ts';
import { ghCall } from './ghWords.ts';

/*
 * An outward write names its target in the command itself.
 *
 * What happened (11-24, A-1947 and A-1950): a session ran a bare `git push` in two repositories. The cards showed
 * the two words and nothing else: no repository, no branch. The brief could only say "cannot tell, reject", one card
 * waited two hours, and both had the same fingerprint, so LazyWhale took a push to e2e-tests and a push to gwsc for the same
 * action.
 *
 * So, before a card is made:
 *   - a `git push` must name its remote and its destination branch, literally (no HEAD alone, no $variable);
 *   - a `gh` write must name its repository (-R) and the PR or issue number; a new PR also its head, base, title
 *     and body.
 * One that does not is refused at once, with no card: the session is told what is missing and the command to run
 * instead, with the repository and branch LazyWhale read from the folder the command ran in (implicitWrite).
 * For a push that does name them, the card gets what the two words never said: the repository and the commits that
 * would go up (pushFacts).
 */

const hidden = (w: string) => /[$`]/.test(w) || w.includes(SUBSTITUTION);
/** A command's words without its redirections (`2>&1`, `> file`). */
const noRedirects = (t: string[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < t.length; i++) {
    const w = t[i]!;
    if (/^\d*(>>?|<)$/.test(w)) { i++; continue; }
    if (/^\d*(>>?|<)/.test(w) || /^&>/.test(w)) continue;
    out.push(w);
  }
  return out;
};
const home = (d: string) => d.replace(/^~(?=\/|$)/, process.env.HOME ?? '~');
const at = (dir: string | null, cwd?: string) => (!dir ? cwd ?? null : hidden(dir) ? null : dir.startsWith('/') || dir.startsWith('~') ? home(dir) : cwd ? join(cwd, dir) : null);

interface Push { dir: string | null; remote: string | null; specs: string[]; all: boolean; /** Settings given for this one command that say where a remote is (`-c remote.origin.pushurl=…`); null when they cannot be read here. */ config: string[] | null }
/** Options of `git` itself and of `git push` that take the next word as their value. */
const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const PUSH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
/** A simple command's words read as a `git push`, or null when it is not one. */
export function readPush(words: string[]): Push | null {
  const t = noRedirects(words);
  const i0 = commandAt(t);
  if (i0 < 0 || t[i0]!.split('/').pop() !== 'git') return null;
  let dir: string | null = null;
  let config: string[] | null = [];
  let i = i0 + 1;
  for (; i < t.length && t[i]!.startsWith('-'); i++) {
    if (t[i] === '-C') dir = t[i + 1] ?? null;
    if (/^--config-env\b/.test(t[i]!)) config = null;
    if (t[i] === '-c' && /^(?:remote|url|include|includeif)\./i.test(t[i + 1] ?? '')) { if (hidden(t[i + 1]!) || /^include/i.test(t[i + 1]!)) config = null; else config?.push(t[i + 1]!); }
    if (GIT_VALUE.has(t[i]!)) i++;
  }
  if (t[i] !== 'push') return null;
  const pos: string[] = [];
  let all = false;
  for (i++; i < t.length; i++) {
    const w = t[i]!;
    if (PUSH_VALUE.has(w)) { i++; continue; }
    if (/^--(all|mirror|tags|branches)$/.test(w)) all = true;
    if (w.startsWith('-')) continue;
    pos.push(w);
  }
  return { dir, remote: pos[0] ?? null, specs: pos.slice(1), all, config };
}
/** The branch a refspec writes to; '' when it names none (HEAD, @). */
const dstOf = (spec: string) => {
  const s = spec.replace(/^\+/, '');
  const d = (s.includes(':') ? s.slice(s.indexOf(':') + 1) : s).replace(/^refs\/heads\//, '');
  return d === 'HEAD' || d === '@' ? '' : d;
};
/** What a push leaves unsaid; empty when it names its remote and where each ref goes. */
export function pushMissing(p: Push): string[] {
  const miss: string[] = [];
  if (!p.remote) miss.push('the remote');
  else if (hidden(p.remote)) miss.push('the remote, written out (not a variable)');
  if (!p.all) {
    if (!p.specs.length) miss.push('the branch');
    else if (p.specs.some(hidden)) miss.push('the branch, written out (not a variable)');
    else if (p.specs.some((s) => !dstOf(s))) miss.push('the destination branch (HEAD names none: write <branch> or HEAD:<branch>)');
  }
  return miss;
}

const PR_WRITES = new Set(['review', 'comment', 'edit', 'ready', 'reopen', 'close', 'lock', 'unlock', 'update-branch']);
const ISSUE_WRITES = new Set(['comment', 'edit', 'close', 'reopen', 'delete', 'lock', 'unlock', 'pin', 'unpin', 'transfer', 'develop']);
/** Other gh commands that change something in a repository: they must say which one. */
const REPO_WRITES: Record<string, Set<string>> = {
  release: new Set(['create', 'edit', 'delete', 'upload', 'delete-asset']),
  workflow: new Set(['run', 'enable', 'disable']),
  run: new Set(['rerun', 'cancel', 'delete']),
  label: new Set(['create', 'edit', 'delete', 'clone']),
  secret: new Set(['set', 'delete']),
  variable: new Set(['set', 'delete']),
};
/** The value of a gh option in either spelling (`-R o/r`, `--repo o/r`, `--repo=o/r`, `-Ro/r`); undefined when absent. */
function opt(args: string[], short: string | null, long: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === long || (short && a === short)) return args[i + 1] ?? '';
    if (a.startsWith(`${long}=`)) return a.slice(long.length + 1);
    if (short && a.startsWith(short) && !a.startsWith('--') && a.length > short.length) return a.slice(short.length);
  }
  return undefined;
}
const named = (v: string | undefined) => v !== undefined && v !== '' && !v.startsWith('-') && !hidden(v);

export interface GhGap { what: string; missing: string[]; form: (slug: string, branch: string, base: string) => string }
/** A simple command's words read as a gh write that leaves its target unsaid, or null (not gh, a read, or complete). */
export function ghGap(words: string[]): GhGap | null {
  const t = noRedirects(words);
  const i0 = commandAt(t);
  const call = ghCall(t, i0);
  if (!call) return null;
  // The options may stand before the command words too (`gh -R o/r pr review 1`); the number comes right after them.
  const { group: sub, sub: verb } = call;
  const args = [...call.args, ...call.early];
  const miss: string[] = [];
  const repo = named(opt(args, '-R', '--repo'));
  const needRepo = () => { if (!repo) miss.push('the repository (-R <owner>/<repo>)'); };
  const body = () => { if (!named(opt(args, '-b', '--body')) && opt(args, '-b', '--body') !== '' && !named(opt(args, '-F', '--body-file'))) miss.push('the body (--body-file <file> or --body)'); };
  const numbered = (kind: 'pull' | 'issues', label: string) => {
    const ref = call.args[0] ?? '';
    const url = new RegExp(`^https?://[^/]+/[^/]+/[^/]+/${kind}/\\d+`).test(ref);
    if (!url && !/^\d+$/.test(ref)) miss.push(`the ${label} number, right after \`gh ${sub} ${verb}\``);
    if (!url) needRepo();
  };
  let form: GhGap['form'] = (slug) => `gh ${sub} ${verb ?? ''} … -R ${slug}`;
  if (sub === 'pr' && verb && PR_WRITES.has(verb)) {
    numbered('pull', 'PR');
    form = (slug) => `gh pr ${verb} <number> -R ${slug} …`;
  } else if (sub === 'pr' && verb === 'create') {
    needRepo();
    if (!named(opt(args, '-H', '--head'))) miss.push('the head branch (--head)');
    if (!named(opt(args, '-B', '--base'))) miss.push('the base branch (--base)');
    if (!named(opt(args, '-t', '--title'))) miss.push('the title (--title)');
    body();
    form = (slug, branch, base) => `gh pr create -R ${slug} --head ${branch} --base ${base} --title "<title>" --body-file <file>`;
  } else if (sub === 'issue' && verb && ISSUE_WRITES.has(verb)) {
    numbered('issues', 'issue');
    form = (slug) => `gh issue ${verb} <number> -R ${slug} …`;
  } else if (sub === 'issue' && verb === 'create') {
    needRepo();
    if (!named(opt(args, '-t', '--title'))) miss.push('the title (--title)');
    body();
    form = (slug) => `gh issue create -R ${slug} --title "<title>" --body-file <file>`;
  } else if (verb && REPO_WRITES[sub]?.has(verb)) {
    needRepo();
  } else if (sub === 'api') {
    const text = args.join(' ');
    const write = /(^|\s)(-X|--method)[ =]?(POST|PATCH|PUT|DELETE)\b/i.test(text) || /(^|\s)(-f|-F|--field|--raw-field|--input)(\s|=)/.test(text);
    if (write && /\{(owner|repo|branch)\}|(^|[\s/]):(owner|repo|branch)\b/.test(text)) miss.push('the repository, written out in the path (not {owner}/{repo}, which gh fills in from the folder)');
    form = (slug) => `gh api … repos/${slug}/…`;
  } else return null;
  return miss.length ? { what: `gh ${sub}${sub === 'api' ? '' : ` ${verb}`}`, missing: miss, form } : null;
}

const git = async (dir: string, ...args: string[]) => {
  const r = await run('git', ['-C', dir, ...args], { timeoutMs: 4000 });
  return r.code === 0 ? r.stdout.trim() : null;
};
/** owner/repo of a remote's address. */
export const slugOf = (url: string | null) => (url ? /[:/]([^/:\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? null : null);
/** The branch a head branch is cut for (`<base>.<KEY-123>` → `<base>`), or null. Core knows no plugin's list of lines: the name's shape tells. */
const lineOf = (branch: string) => /^(.+)\.[A-Z][A-Z0-9]+-\d+$/.exec(branch)?.[1] ?? null;
/** A branch that work is merged into, not pushed to: master, main, or a release line (REL.…) that is not a ticket's head branch. */
const isLine = (branch: string) => /^(master|main)$/.test(branch) || (RELEASE_LINE.test(branch) && !lineOf(branch));

interface Here { top: string | null; branch: string | null; slug: string | null; /** Every address a push to the remote goes to. */ goes: { slug: string; url: string }[] }
/**
 * Where a push to a remote goes, as git says: its push addresses, which may differ from the address it is fetched from,
 * and of which there may be several. An address is given without a password in it.
 */
const pushesTo = async (dir: string, remote: string, config: string[]): Promise<Here['goes']> =>
  ((await git(dir, ...config.flatMap((c) => ['-c', c]), 'remote', 'get-url', '--push', '--all', remote)) ?? '').split('\n').map((u) => u.trim()).filter(Boolean)
    .map((u) => u.replace(/\/\/[^/@]*@/, '//')).map((url) => ({ url, slug: slugOf(url) ?? url }));
/** The repository and branch of a folder, as git says (each null when it cannot). */
async function here(dir: string | null, remote = 'origin', config: string[] = []): Promise<Here> {
  const none: Here = { top: null, branch: null, slug: null, goes: [] };
  if (!dir) return none;
  const top = await git(dir, 'rev-parse', '--show-toplevel');
  if (!top) return none;
  const goes = await pushesTo(dir, /^[\w.-]+$/.test(remote) ? remote : 'origin', config);
  return { top, branch: await git(dir, 'branch', '--show-current'), slug: goes[0]?.slug ?? null, goes };
}

/** A command's simple commands as words, each with the folder a `cd` before it moved to. */
function parts(shell: string): { words: string[]; cd: string | null }[] {
  let cd: string | null = null;
  const out: { words: string[]; cd: string | null }[] = [];
  for (const p of simpleCommands(shell)) {
    const words = tokens(p);
    const i = commandAt(words);
    if (i >= 0 && words[i] === 'cd' && words[i + 1]) { cd = words[i + 1]!; continue; }
    out.push({ words, cd });
  }
  return out;
}

const RULE = `LazyWhale rule: an outward write names its target in the command itself, so ${ME} can see on the card what goes where.`;
const AGAIN = 'No card was made. Make the call again in that form (propose_action first, as for any outward write).';

/**
 * Why a shell command must not go up as a card: a `git push` or a gh write that leaves its target to the folder it
 * runs in. With the command to run instead. Null when the command says where it goes (or is no such write).
 */
export async function implicitWrite(shell: string, cwd?: string): Promise<string | null> {
  if (!config.gate.explicitWrites || !/\b(git|gh)\b/.test(shell)) return null;
  for (const { words, cd } of parts(shell)) {
    const push = readPush(words);
    if (push) {
      const miss = pushMissing(push);
      if (!miss.length) continue;
      const h = await here(at(push.dir ?? cd, cwd), push.remote && !hidden(push.remote) ? push.remote : 'origin');
      const where = h.top ? ` The folder it ran in is ${h.slug ?? h.top}, on ${h.branch ? `branch ${h.branch}` : 'a detached HEAD'}.` : '';
      if (h.top && !h.branch) return `${RULE} This \`git push\` does not name ${miss.join(' or ')}.${where} A detached HEAD has no branch to push: create the head branch first (git switch -c <base>.<KEY>), then run git -C ${h.top} push origin <that branch>. ${AGAIN}`;
      if (h.branch && isLine(h.branch)) return `${RULE} This \`git push\` does not name ${miss.join(' or ')}.${where} ${h.branch} is a release line: a push of it would put commits straight onto the line, past any PR. Put the work on its head branch (<base>.<KEY>) and push that by name: git -C ${h.top} push origin <head branch>. ${AGAIN}`;
      const form = h.top && h.branch ? `git -C ${h.top} push ${push.remote && !hidden(push.remote) ? push.remote : 'origin'} ${h.branch}` : 'git -C <repository folder> push origin <branch>';
      return `${RULE} This \`git push\` does not name ${miss.join(' or ')}.${where} Run it as:\n\n${form}\n\n${h.branch ? 'Check that this is the branch you mean. ' : ''}${AGAIN}`;
    }
    const gap = ghGap(words);
    if (gap) {
      const h = await here(at(cd, cwd));
      const slug = h.slug ?? '<owner>/<repo>';
      const branch = h.branch || '<head branch>';
      const base = (h.branch && lineOf(h.branch)) || '<base branch>';
      const where = h.slug ? ` The folder it ran in is ${h.slug}${h.branch ? `, on branch ${h.branch}` : ''}: check that this is the one you mean.` : '';
      return `${RULE} This \`${gap.what}\` does not name ${gap.missing.join(', ')}. Write it as:\n\n${gap.form(slug, branch, base)}\n${where} ${AGAIN}`;
    }
  }
  return null;
}

export interface PushFacts { slug: string; top: string; remote: string; dst: string; text: string; count: number | null }
/**
 * What a push that names its remote and one branch would send: the repository, the branch, and the commits the
 * remote does not have yet (against the remote branch as last fetched; for a new branch, against the release line it
 * is cut for). Null when git cannot say, or the push is of another shape (several refs, --all, a delete).
 */
export async function pushFacts(shell: string, cwd?: string): Promise<PushFacts | null> {
  if (!/\bgit\b/.test(shell)) return null;
  for (const { words, cd } of parts(shell)) {
    const push = readPush(words);
    if (!push) continue;
    if (push.all || push.specs.length !== 1 || !push.remote || pushMissing(push).length || !/^[\w.-]+$/.test(push.remote)) return null;
    const spec = push.specs[0]!.replace(/^\+/, '');
    if (spec.startsWith(':')) return null;
    const src = spec.includes(':') ? spec.slice(0, spec.indexOf(':')) : spec;
    const dst = dstOf(spec);
    if (!/^[\w./@+-]+$/.test(src) || !/^[\w./+-]+$/.test(dst)) return null;
    if (!push.config) return null;
    const h = await here(at(push.dir ?? cd, cwd), push.remote, push.config);
    if (!h.top || !h.slug) return null;
    const has = async (ref: string) => (await git(h.top!, 'rev-parse', '--verify', '-q', ref)) !== null;
    const remoteRef = `refs/remotes/${push.remote}/${dst}`;
    const line = lineOf(dst);
    const lineRef = line ? `refs/remotes/${push.remote}/${line}` : null;
    const known = await has(remoteRef);
    const since = known ? remoteRef : lineRef && (await has(lineRef)) ? lineRef : null;
    // A remote may push to several repositories at once: the target and the card name every one of them.
    const slug = [...new Set(h.goes.map((g) => g.slug))].join(' + ');
    // The name alone does not say which server: an address that is not GitHub's is shown as well.
    const elsewhere = h.goes.filter((g) => !/^(?:(?:https?|ssh|git):\/\/|[\w.-]+@)?(?:www\.|ssh\.)?github\.com[:/]/.test(g.url));
    const head = [`${h.goes.length > 1 ? 'Repositories (this one push goes to each of them)' : 'Repository'}: ${slug}`, ...elsewhere.map((g) => `Address: ${g.url}`), `Branch: ${dst}${known ? '' : ` (new on ${push.remote})`}${isLine(dst) ? '  ← a release line itself, not a head branch' : ''}`];
    if (!since) {
      const last = await git(h.top, 'log', '--format=%h %s', '-n', '5', src);
      if (last === null) return null;
      return { slug, top: h.top, remote: push.remote, dst, count: null, text: [...head, 'Commits (the last five; LazyWhale has no remote branch to compare with):', ...last.split('\n').filter(Boolean).map((l) => `  ${l}`)].join('\n') };
    }
    // Commits the line already has (it was merged into the branch) go up too, but they are not this branch's work:
    // they are counted, not listed.
    const lineToo = known && lineRef && (await has(lineRef)) ? lineRef : null;
    const log = await git(h.top, 'log', '--format=%h %s', '-n', '31', src, '--not', since, ...(lineToo ? [lineToo] : []));
    const total = lineToo ? Number(await git(h.top, 'rev-list', '--count', `${since}..${src}`)) : NaN;
    if (log === null) return null;
    const list = log.split('\n').filter(Boolean);
    const n = list.length > 30 ? '30+' : String(list.length);
    const against = known ? `${push.remote}/${dst} as last fetched` : `${push.remote}/${line}`;
    const body = list.length ? list.slice(0, 30).map((l) => `  ${l}`) : ['  (none: the remote has everything already)'];
    const merged = Number.isFinite(total) && list.length <= 30 && total > list.length ? [`Plus ${total - list.length} that ${push.remote}/${line} already has (the line merged into this branch).`] : [];
    // The remote branch has commits this one lacks (it was rebased, or someone else pushed): a plain push is refused.
    const behind = known ? Number(await git(h.top, 'rev-list', '--count', `${src}..${since}`)) : 0;
    const apart = behind > 0 ? [`${push.remote}/${dst} has ${behind} commit${behind === 1 ? '' : 's'} this branch does not (rebased, or pushed by someone else): a plain push will be refused, and a force push would drop them.`] : [];
    return { slug, top: h.top, remote: push.remote, dst, count: list.length, text: [...head, `Commits to push: ${n} (not on ${against})`, ...body, ...merged, ...apart].join('\n') };
  }
  return null;
}
