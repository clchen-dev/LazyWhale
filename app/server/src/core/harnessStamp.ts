import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { ghBody } from '../adapters/github.ts';
import { harnessScript } from './workspaceScript.ts';
import { config } from '../config.ts';
import { db } from '../db.ts';
import { run } from '../sh.ts';
import { simpleCommands } from './shellParts.ts';

/*
 * The harness stamp on GitHub and Jira writes (gate rule `harness-stamp`, off unless gate.requireHarnessStamp).
 *
 * workspace repo's `.claude/scripts/harness-stamp` ends a body with a stamp. GitHub gets a line for people and a hidden
 * `<!-- harness v=… ahead=… commit=… dirty=… skill=… layer=… model=… head=… verdict=… run=… task=… -->`;
 * Jira gets only the line for people, ending in ` · run r-…`. The line names the harness version, the model and
 * where the write went out from (`LazyWhale M-325` or `CLI`).
 *
 * LazyWhale refuses a write whose stamp would not count, before it becomes a card:
 *   - a review (every `gh pr review`, and the `gh pr comment` of a pr-review task): the full check the land check
 *     relies on: a stamp, not dirty, the version the task's worktree has now, the PR's head now,
 *     and an approve / request-changes that matches the stamp's verdict;
 *   - any other GitHub write with a body (`gh pr|issue comment|create|edit`, `gh api` POST/PATCH/PUT to comments,
 *     reviews, issues or pulls), and a Jira comment or description: a stamp that says LazyWhale <this task> and this
 *     worktree's harness version. Dirty is fine here: no land check reads it. The model is checked by the
 *     workspace repo PreToolUse hook (harness-stamp-check), which reads the session's transcript.
 * The stamp's run id is stored on the action (actions.stamp_run, stampOf) so what went out through LazyWhale can be counted.
 *
 * A refusal tells the session what to run. Design: the "Harness version tags and code review automation plan"
 * doc, sections 4 and 6.1.
 */


const STAMP_RE = /<!--\s*(?:\w+-)?harness\s+([\s\S]*?)\s*-->/g;

export function parseStamp(text: string): Record<string, string> | null {
  const all = [...text.matchAll(STAMP_RE)];
  if (!all.length) return null;
  const out: Record<string, string> = {};
  for (const part of all.at(-1)![1]!.split(/\s+/)) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

/** The Jira stamp line (harness_lib JIRA_LINE_RE): `🤖 skill · harness label · model · LazyWhale M-1|CLI · run r-…`. */
const JIRA_LINE_RE = /^🤖 (\S+) · harness (.+?) · ([^·]+?) · ([^·]+?) · run (r-[0-9a-f]+)\s*$/gm;

export function parseJiraLine(text: string): { skill: string; label: string; model: string; via: string; task: string | null; run: string } | null {
  const m = [...text.matchAll(JIRA_LINE_RE)].at(-1);
  if (!m) return null;
  const via = m[4]!.trim();
  const task = /^LazyWhale (\S+)$/.exec(via)?.[1] ?? null;
  return { skill: m[1]!, label: m[2]!, model: m[3]!.trim(), via, task, run: m[5]! };
}

/** The run id (and model) of the stamp a write carries, GitHub or Jira; null when it has none. */
export function stampOf(text: string): { run: string; model: string | null } | null {
  const s = parseStamp(text);
  if (s?.run && s.run !== '-') return { run: s.run, model: s.model ?? null };
  const j = parseJiraLine(text);
  return j ? { run: j.run, model: j.model } : null;
}

type Version = { v: string; ahead: number; commit: string; dirty: boolean; reasons?: string[] };

/** How harness_lib's Version.label() writes a version: `2026.11.1+3 (a1b2c3d)`, plus ` dirty`. */
const labelOf = (v: Version) => `${v.v}${v.ahead ? `+${v.ahead}` : ''} (${v.commit.slice(0, 7)})${v.dirty ? ' dirty' : ''}`;

async function currentVersion(cwd: string): Promise<Version | string> {
  const script = await harnessScript(cwd);
  if (!script) return 'this worktree or the base branch of the workspace repo has no .claude/scripts/harness-version; merge the base branch first';
  const r = await run(script, ['--json', '--repo', cwd], { timeoutMs: 15_000 });
  if (r.code !== 0) return `harness-version failed: ${(r.stderr || r.stdout).trim().split('\n')[0]}`;
  try { return JSON.parse(r.stdout) as Version; } catch { return 'harness-version printed no JSON'; }
}

/** The folder a command part runs in: its last `cd` (relative to the session's folder), else the session's folder. */
function dirOf(part: string, cwd: string): string {
  const cds = [...part.matchAll(/(?:^|[;&|]\s*)cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g)];
  const d = cds.at(-1);
  if (!d) return cwd;
  const p = d[1] ?? d[2] ?? d[3]!;
  return isAbsolute(p) ? p : join(cwd, p);
}

/** LAZYWHALE_GH: a stand-in gh for tests (run() puts its own PATH first, so a test cannot shadow gh). */
async function prHead(part: string, dir: string): Promise<string | null> {
  const m = /\bgh\s+pr\s+(?:review|comment)\s+([^\s-][^\s]*)/.exec(part);
  if (!m) return null;
  const repo = /(?:-R|--repo)[ =](\S+)/.exec(part)?.[1];
  const r = await run(process.env.LAZYWHALE_GH || 'gh', ['pr', 'view', m[1]!, ...(repo ? ['-R', repo] : []), '--json', 'headRefOid', '-q', '.headRefOid'], { cwd: dir, timeoutMs: 20_000 });
  return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

const verdictOf = (part: string): string | null =>
  /\s(--approve|-a)\b/.test(part) ? 'approve' : /\s(--request-changes|-r)\b/.test(part) ? 'request_changes' : null;

const templateOf = (task: string | null): string | null =>
  task ? ((db.prepare('SELECT template FROM tasks WHERE id = ?').get(task) as { template: string } | undefined)?.template ?? null) : null;

const FIX = 'Re-stamp the body file with `.claude/scripts/harness-stamp … <file>` and send that file with --body-file.';

/** The Jira MCP writes and the field that holds their text (the workspace repo hook's JIRA_TOOLS). */
const JIRA_FIELDS: Record<string, string[]> = {
  addCommentToJiraIssue: ['commentBody'], createJiraIssue: ['description'], editJiraIssue: ['fields', 'description'],
};

/** The text a Jira MCP write sends; null when the call is not one, or carries no text (a label change). */
function jiraText(tool: string, input: Record<string, unknown>): string | null {
  if (!tool.startsWith('mcp__')) return null;
  const name = Object.keys(JIRA_FIELDS).find((n) => tool.endsWith(`__${n}`));
  if (!name) return null;
  let v: unknown = input;
  for (const k of JIRA_FIELDS[name]!) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  return typeof v === 'string' && v.trim() ? v : null;
}

const API_FIELD = /\s(?:-f|-F|--field|--raw-field)[ =]['"]?body=/;

/** A GitHub write with a body that is not a review: `gh pr|issue comment|create|edit --body…`, or a `gh api` write. */
function isGhBodyWrite(part: string): boolean {
  if (/\bgh\s+(?:pr|issue)\s+(?:comment|create|edit)\b/.test(part)) return /\s(?:--body|--body-file|-b|-F)(?:[ =]|$)/.test(part);
  if (!/\bgh\s+api\b/.test(part)) return false;
  if (/\s(?:-X|--method)[ =]?GET\b/i.test(part)) return false;
  if (!/(?:^|\/)(?:comments|reviews|issues|pulls)(?:\/|\s|$|\?)/.test(part)) return false;
  return API_FIELD.test(part) || /\s--input[ =]/.test(part);
}

/** The text a GitHub write sends: the file it names (`--body-file`, `-F body=@f`, `--input f`), its inline body, or the command. */
function ghText(part: string, cwd: string): string {
  const dir = dirOf(part, cwd);
  const file = /\s(?:-F|--field)[ =]['"]?body=@([^\s'"]+)/.exec(part)?.[1]
    ?? /\s--input[ =](?:"([^"]+)"|'([^']+)'|(\S+))/.exec(part)?.slice(1).find(Boolean);
  if (file) {
    const path = isAbsolute(file) ? file : join(dir, file);
    try { if (existsSync(path)) return readFileSync(path, 'utf8'); } catch { /* fall back to the command */ }
  }
  return ghBody(part, cwd) ?? part;
}

/** Why the stamp on a GitHub or Jira write that is not a review does not say LazyWhale <task> and this harness (null: fine). */
async function writeStampReason(kind: 'github' | 'jira', text: string, cwd: string, task: string | null): Promise<string | null> {
  const fix = `Write the text to a file, run \`.claude/scripts/harness-stamp${kind === 'jira' ? ' --target jira' : ''} <file>\` in this session (it fills in the harness, the model and LazyWhale ${task ?? '<task>'}), then send the file's content unchanged.`;
  let via: string, same: (v: Version) => boolean, said: string;
  if (kind === 'jira') {
    const j = parseJiraLine(text);
    if (!j) return `LazyWhale: this Jira write has no harness stamp line. ${fix}`;
    via = j.via; said = j.label; same = (v) => j.label === labelOf(v);
  } else {
    const s = parseStamp(text);
    if (!s) return `LazyWhale: this GitHub write has no harness stamp. ${fix}`;
    via = /^(lazywhale|moss)@/.test(s.layer ?? '') ? `LazyWhale ${s.task ?? '-'}` : 'CLI';
    said = `${s.v}+${s.ahead} (${(s.commit ?? '').slice(0, 7)})`;
    same = (v) => s.v === v.v && Number(s.ahead) === v.ahead && s.commit === v.commit;
  }
  const want = `LazyWhale ${task ?? '-'}`;
  if (via !== want) return `LazyWhale: the stamp says ${via}, this write goes out from ${want}. ${fix}`;
  const now = await currentVersion(cwd);
  if (typeof now === 'string') return null; // no harness here to compare with: the LazyWhale part is what this rule needs
  if (!same(now) && !same({ ...now, dirty: !now.dirty })) return `LazyWhale: the stamp says harness ${said}, this worktree has ${labelOf(now)}. ${fix}`;
  return null;
}

/** Why this call may not go out (null: it may). Only runs when gate.requireHarnessStamp is on. */
export async function harnessStampReason(call: { tool?: string; input?: Record<string, unknown>; shell: string; cwd?: string; task: string | null }): Promise<string | null> {
  if (!config.gate.requireHarnessStamp) return null;
  const cwd = call.cwd ?? process.cwd();
  const jira = call.tool ? jiraText(call.tool, call.input ?? {}) : null;
  if (jira != null) return writeStampReason('jira', jira, cwd, call.task);
  if (!call.shell) return null;
  for (const part of simpleCommands(call.shell)) {
    const m = /\bgh\s+pr\s+(review|comment)\b/.exec(part);
    const review = m && (m[1] === 'review' || templateOf(call.task) === 'pr-review');
    if (!review) {
      if (isGhBodyWrite(part)) {
        const r = await writeStampReason('github', ghText(part, cwd), cwd, call.task);
        if (r) return r;
      }
      continue;
    }
    const dir = dirOf(part, cwd);
    const body = ghBody(part, cwd);
    const stamp = body ? parseStamp(body) : null;
    if (!stamp) return `LazyWhale: this review has no harness stamp, so the land check would not count it. ${FIX}`;
    const now = await currentVersion(cwd);
    if (typeof now === 'string') return `LazyWhale: cannot check the harness stamp: ${now}.`;
    if (stamp.dirty !== '0' || now.dirty) return `LazyWhale: the review ran on a harness with local changes (${(now.reasons ?? []).join('; ') || 'dirty=1 in the stamp'}). Review again from a clean worktree on origin/master.`;
    if (stamp.v !== now.v || Number(stamp.ahead) !== now.ahead || stamp.commit !== now.commit)
      return `LazyWhale: the stamp says harness ${stamp.v}+${stamp.ahead} (${stamp.commit}), this worktree has ${now.v}+${now.ahead} (${now.commit}). ${FIX}`;
    const head = await prHead(part, dir);
    if (!head) return 'LazyWhale: cannot read the PR head to check the harness stamp (gh pr view failed). Try again.';
    if (!stamp.head || !(head.startsWith(stamp.head) || stamp.head.startsWith(head)))
      return `LazyWhale: the stamp is for head ${(stamp.head ?? '?').slice(0, 9)}, the PR head is now ${head.slice(0, 9)}. Review the new commits, then re-stamp.`;
    const v = verdictOf(part);
    if (v && stamp.verdict !== v) return `LazyWhale: the stamp says ${stamp.verdict}, this command posts ${v}. ${FIX}`;
  }
  return null;
}
