import { commandAt, options, programOf, runnerAt, simpleCommands, tokens } from './shellParts.ts';

/*
 * A gh command read the way gh reads it. Options may stand before the command words (`gh -R o/r pr review 1`,
 * `gh pr --repo o/r review 1`), several short ones may be one word (`-ab "text"`), and a method may be glued to its
 * option (`-XPUT`). The gate's classifiers look for `gh pr review` written out, so a command in another order was an
 * ordinary API write to them: it lost the checks of its class, and a merge could be put on a card.
 */

export interface GhCall {
  group: string;
  /** The second command word; '' for `gh api`, whose words after it are its path and options, and when there is none. */
  sub: string;
  /** What follows the command words, as written. */
  args: string[];
  /** The options that stood before the last command word, with their values. */
  early: string[];
}

/** A simple command's words as a gh call, or null when it runs something else. */
export function ghCall(t: string[], at = commandAt(t)): GhCall | null {
  if (at < 0 || programOf(t[at] ?? '') !== 'gh') return null;
  const words: string[] = [], early: string[] = [];
  let i = at + 1;
  for (; i < t.length && words.length < (words[0] === 'api' ? 1 : 2); i++) {
    const w = t[i]!;
    if (!w.startsWith('-') || w === '-') { words.push(w); continue; }
    early.push(w);
    // As gh's own parser does: `--flag value` and `-f value` take the next word, `--flag=value` and `-fvalue` do not.
    if (!/^(--help|-h|--version)$/.test(w) && (w.startsWith('--') ? !w.includes('=') : w.length === 2) && i + 1 < t.length) early.push(t[++i]!);
  }
  return words.length ? { group: words[0]!, sub: words[1] ?? '', args: t.slice(i), early } : null;
}

/** Every gh call of a shell command. */
export const ghCalls = (command: string): GhCall[] => (/\bgh\b/.test(command) ? simpleCommands(command).flatMap((p) => {
  const t = tokens(p), at = commandAt(t);
  const call = at < 0 ? null : ghCall(t, runnerAt(t, at));
  return call ? [call] : [];
}) : []);

const API_SHORT = { X: 'method', f: 'raw-field', F: 'field', H: 'header', q: 'jq', t: 'template', p: 'preview', i: 'include' };
const API_VALUES = new Set(['method', 'raw-field', 'field', 'header', 'jq', 'template', 'preview', 'input', 'hostname', 'cache']);
export interface GhApi { path: string; method: string; /** `name=value`, as given. */ fields: string[]; input: string | null }
/** What a `gh api` call asks for: with fields or an input it is a POST unless it says otherwise. */
export function ghApi(call: GhCall): GhApi | null {
  if (call.group !== 'api') return null;
  const all = options([...call.early, ...call.args], API_SHORT, API_VALUES);
  const last = (name: string) => all.filter(([n]) => n === name).at(-1)?.[1];
  const fields = all.filter(([n]) => n === 'field' || n === 'raw-field').map(([, v]) => v);
  const input = last('input') ?? null;
  return { path: all.find(([n]) => n === '')?.[1] ?? '', method: (last('method') ?? (fields.length || input !== null ? 'POST' : 'GET')).toUpperCase(), fields, input };
}

export type ReviewVerdict = 'approve' | 'request_changes' | 'comment';
const REVIEW_SHORT = { a: 'approve', r: 'request-changes', c: 'comment', b: 'body', F: 'body-file', R: 'repo' };
const REVIEW_VALUES = new Set(['body', 'body-file', 'repo']);
/**
 * The verdict a command's review gives, from its options alone; null when it submits none. The text of a review may
 * hold " -a" or "--approve" as well ("ls -a shows it"): a request for changes read as an approval that way.
 */
export function reviewVerdict(command: string): ReviewVerdict | null {
  for (const call of ghCalls(command)) {
    if (call.group === 'pr' && call.sub === 'review') {
      const has = new Set(options([...call.early, ...call.args], REVIEW_SHORT, REVIEW_VALUES).map(([n]) => n));
      return has.has('approve') ? 'approve' : has.has('request-changes') ? 'request_changes' : 'comment';
    }
    const api = ghApi(call);
    const event = api && /\/pulls\/\d+\/reviews$/.test(api.path) ? /^event=(APPROVE|REQUEST_CHANGES|COMMENT)$/i.exec(api.fields.find((f) => /^event=/i.test(f)) ?? '')?.[1] : null;
    if (event) return event.toLowerCase() as ReviewVerdict;
  }
  return null;
}

/** The GraphQL mutations that merge, or that let GitHub merge by itself later. */
const MERGE_MUTATION = /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch)\b/;
/** The API addresses that merge a PR, or one branch into another. */
const MERGE_PATH = /(?:^|\/)repos\/[^/\s]+\/[^/\s]+\/(?:pulls\/[^/\s]+\/merge|merges)\/?(?:\?\S*)?$/;
const decoded = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/**
 * Whether a gh call merges a PR, however it is spelled. `read`: a file's text, for a query or a body the call takes
 * from a file.
 */
export function ghMerges(call: GhCall, read: (file: string) => string | null = () => null): boolean {
  if (call.group === 'pr') return call.sub === 'merge';
  const api = ghApi(call);
  if (!api) return false;
  if (MERGE_PATH.test(decoded(api.path))) return api.method !== 'GET' && api.method !== 'HEAD';
  if (!/(?:^|\/)graphql\/?$/.test(api.path)) return false;
  const texts = api.fields.map((f) => { const v = f.slice(f.indexOf('=') + 1); return v.startsWith('@') ? read(v.slice(1)) ?? '' : v; });
  if (api.input && api.input !== '-') texts.push(read(api.input) ?? '');
  return texts.some((t) => MERGE_MUTATION.test(t));
}
/** Whether an HTTP write made with curl and the like merges a PR: by its address, or by the query it sends. */
export const httpMerges = (words: string[]): boolean => words.some((w) => MERGE_PATH.test(decoded(w)))
  || (words.some((w) => /^(?:https?:\/\/)?[\w.-]+(?:\/api)?\/graphql\/?$/.test(w)) && words.some((w) => MERGE_MUTATION.test(w)));

const MERGE_WORDS = /\bgh\s+pr\s+merge\b/g;
const SEARCHES = /^(?:grep|egrep|fgrep|zgrep|rg|ag|ack)$/;
/** Programs that run a text they are given: with one of them in the command, what a search prints may be run. */
const RUNS_TEXT = /\b(?:sh|bash|zsh|dash|ksh|fish|eval|source|exec|xargs|parallel|env|python[\d.]*|node|deno|bun|ruby|perl|php|awk|sed|osascript|ssh|tee)\b|(?:^|[\s;&|])\.\s/;
/**
 * A command that names a merge only in what it searches for (`grep -rn "gh pr merge" docs`): the same command without
 * those words, for the classifiers; null when they stand anywhere else, or when something in it could run what is found.
 */
export function mergeOnlySearched(command: string): string | null {
  const all = command.match(MERGE_WORDS)?.length ?? 0;
  if (!all || RUNS_TEXT.test(command)) return null;
  let found = 0;
  for (const p of simpleCommands(command)) {
    const n = p.match(MERGE_WORDS)?.length ?? 0;
    if (!n) continue;
    const t = tokens(p), at = commandAt(t);
    if (at < 0 || !(SEARCHES.test(programOf(t[at]!)) || (programOf(t[at]!) === 'git' && t[at + 1] === 'grep'))) return null;
    found += n;
  }
  return found === all ? command.replace(MERGE_WORDS, 'gh pr view') : null;
}

const SIMPLE = /^[\w./:@%+=,-]+$/;
/**
 * The command with each gh call's command words first (`gh -R o/r pr review 1 --approve` → `gh pr review 1 -R o/r
 * --approve`), for the classifiers. Only for reading: what the card shows and what runs is the command as written.
 */
export function ghPlain(command: string): string {
  if (!/\bgh\s+(?:\w+\s+)?-/.test(command)) return command;
  let out = command;
  for (const p of simpleCommands(command)) {
    const t = tokens(p);
    const at = commandAt(t);
    const call = at < 0 ? null : ghCall(t, at);
    if (!call || !call.early.length || call.group === 'api') continue;
    const head = t.slice(at, t.length - call.args.length);
    if (!head.every((w) => SIMPLE.test(w))) continue;
    const raw = new RegExp(`(^|[\\s;&|(\`])${head.map((w) => w.replace(/[.+]/g, '\\$&')).join('\\s+')}(\\s+[^-\\s;&|)<>][^\\s;&|)]*)?(?=[\\s;&|)\`]|$)`);
    out = out.replace(raw, (_all, lead: string, next: string | undefined) => `${lead}gh ${[call.group, call.sub].filter(Boolean).join(' ')}${next ?? ''} ${call.early.join(' ')}`);
  }
  return out;
}
