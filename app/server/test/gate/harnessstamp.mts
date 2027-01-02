// needs: {"env":{"LAZYWHALE_PACE":"0.1"}}
/*
 * The harness-stamp gate rule (core/harnessStamp.ts) through the hook endpoint, on a throwaway data folder, a
 * throwaway git repo standing in for a task's workspace worktree, and stand-ins for the workspace's
 * harness-version script and for gh (only `gh pr view … headRefOid` is answered). No session starts, no model runs,
 * nothing reaches GitHub: every review below is either refused by the rule or held as a card.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false \
 *     LAZYWHALE_CONFIG=<temp file with {"signals":{"notify":false}}> npx tsx app/server/test/gate/harnessstamp.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');

const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-stamp-'));
const repo = join(tmp, 'ws'), bin = join(tmp, 'bin');
mkdirSync(join(repo, '.claude/scripts'), { recursive: true }); mkdirSync(bin);
const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const VERSION = { v: '2026.11.1', ahead: 2, commit: 'f23d5152b', dirty: false, tag: 'harness/2026.11.1', tag_date: '2026-11-20T00:00:00+00:00', reasons: [] as string[] };
const setVersion = (v: object) => writeFileSync(join(tmp, 'version.json'), JSON.stringify(v));
setVersion(VERSION);
// The workspace's script, as a stand-in: prints whatever version.json says.
writeFileSync(join(repo, '.claude/scripts/harness-version'), `#!/bin/sh\ncat ${JSON.stringify(join(tmp, 'version.json'))}\n`); chmodSync(join(repo, '.claude/scripts/harness-version'), 0o755);
// gh, as a stand-in: answers the PR head, fails anything else.
writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$*" in *"pr view"*headRefOid*) cat ${JSON.stringify(join(tmp, 'head'))};; *) exit 9;; esac\n`); chmodSync(join(bin, 'gh'), 0o755);
writeFileSync(join(tmp, 'head'), HEAD + '\n');
process.env.LAZYWHALE_GH = join(bin, 'gh');
process.env.LAZYWHALE_REQUIRE_HARNESS_STAMP = '1';
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
writeFileSync(process.env.LAZYWHALE_CONFIG, JSON.stringify({ workspace: { repo, base: 'main' } }));
execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']); execFileSync('git', ['-C', repo, 'add', '.claude']);
execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'script']);

const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const { config } = await import('../../src/config.ts');
const { parseStamp, parseJiraLine, stampOf } = await import('../../src/core/harnessStamp.ts');

db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('M-1', 1, 'review', 'g', 'pr-review', 'running', now(), now());
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('M-2', 2, 'other', 'g', 'generic', 'running', now(), now());
for (const [s, t] of [['s-review', 'M-1'], ['s-other', 'M-2']]) db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(s, t, repo, 'running', 't', now(), now());

const stamp = (o: Partial<Record<string, string | number>> = {}) => {
  const f = { v: '2026.11.1', ahead: 2, commit: 'f23d5152b', dirty: 0, skill: 'acme-code-review', layer: 'lazywhale@53467be', model: 'opus', head: HEAD.slice(0, 10), verdict: 'approve', run: 'r-8f3a2c1d', ...o };
  return `Verdict: approve\n\n🤖 acme-code-review · harness 2026.11.1+2 (f23d515) · LazyWhale · reviewed head abcdef1\n<!-- acme-harness ${Object.entries(f).map(([k, v]) => `${k}=${v}`).join(' ')} -->\n`;
};
let n = 0;
/** Writes the body, runs the command through PreToolUse, returns the action row it made. */
async function call(session: string, body: string | null, args: string, kind = 'pr') {
  const file = `body-${++n}.md`;
  if (body != null) writeFileSync(join(repo, file), body);
  // Names its repo: the gate makes no card for a gh write without a target (gate.explicitWrites).
  return hook(session, 'Bash', { command: `cd ${repo} && gh ${kind} ${args} --repo o/r${body != null ? ` --body-file ${file}` : ''}` });
}
/** Any tool call through PreToolUse; returns the decision and the action row it made. */
async function hook(session: string, tool: string, input: Record<string, unknown>) {
  const out = await sessions.onHook('PreToolUse', { session_id: session, tool_name: tool, tool_input: input }) as { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason?: string } };
  const row = db.prepare('SELECT state, class, reason, stamp_run, stamp_model FROM actions ORDER BY n DESC LIMIT 1').get() as { state: string; class: string; reason: string; stamp_run: string | null; stamp_model: string | null } | undefined;
  return { decision: out?.hookSpecificOutput?.permissionDecision, reason: out?.hookSpecificOutput?.permissionDecisionReason ?? '', row };
}
const jira = (session: string, body: string) => hook(session, 'mcp__claude_ai_Atlassian__addCommentToJiraIssue', { cloudId: 'x', issueIdOrKey: 'APP-1', commentBody: body });
const jiraLine = (via = 'LazyWhale M-2', label = '2026.11.1+2 (f23d515)') => `Done.\n\n🤖 manual · harness ${label} · Opus 5.5 · ${via} · run r-1234abcd\n`;
const refused = (r: Awaited<ReturnType<typeof call>>, re: RegExp, label: string) => {
  assert.equal(r.decision, 'deny', label); assert.equal(r.row?.state, 'refused', label); assert.match(r.reason, re, label);
  console.log(`ok  refused: ${label}`);
};
const held = (r: Awaited<ReturnType<typeof call>>, label: string) => {
  assert.equal(r.decision, 'deny', label); assert.equal(r.row?.state, 'pending', `${label}: ${r.reason}`);
  console.log(`ok  held as a card: ${label}`);
};

// parseStamp reads the last stamp's fields.
assert.equal(parseStamp(stamp())?.verdict, 'approve');
assert.equal(parseStamp('no stamp'), null);
assert.equal(parseStamp(stamp({ run: 'r-1' }) + stamp({ run: 'r-2' }))?.run, 'r-2');

refused(await call('s-review', 'Looks good\n', 'review 12 --approve'), /no harness stamp/, 'approve without a stamp');
refused(await call('s-review', null, 'review 13 --approve --body "LGTM"'), /no harness stamp/, 'approve with an inline body');
held(await call('s-review', stamp(), 'review 14 --approve'), 'approve with a good stamp');
refused(await call('s-review', stamp({ dirty: 1 }), 'review 15 --approve'), /local changes/, 'dirty stamp');
refused(await call('s-review', stamp({ ahead: 1 }), 'review 16 --approve'), /this worktree has 2026\.11\.1\+2/, 'stamp from another harness version');
refused(await call('s-review', stamp(), 'review 17 --request-changes'), /stamp says approve/, 'verdict differs from the command');
writeFileSync(join(tmp, 'head'), '9999999999999999999999999999999999999999\n');
refused(await call('s-review', stamp(), 'review 18 --approve'), /head is now 999999999/, 'PR moved after the review');
writeFileSync(join(tmp, 'head'), HEAD + '\n');
setVersion({ ...VERSION, dirty: true, reasons: ['1 uncommitted change(s) under .claude/'] });
refused(await call('s-review', stamp(), 'review 19 --approve'), /uncommitted change/, 'worktree harness is dirty now');
setVersion(VERSION);
refused(await call('s-review', 'Findings…\n', 'comment 20'), /no harness stamp/, "a pr-review task's comment without a stamp");
// Every other GitHub write with a body, and every Jira write with text, says LazyWhale <this task> and this harness.
const note = (o: Partial<Record<string, string | number>> = {}) => stamp({ skill: 'manual', head: '-', verdict: '-', run: 'r-77aa88bb', task: 'M-2', ...o });
refused(await call('s-other', 'Thanks, will fix\n', 'comment 21'), /GitHub write has no harness stamp/, "another task's comment without a stamp");
let r = await call('s-other', note(), 'comment 21');
held(r, "another task's comment stamped LazyWhale M-2");
assert.equal(r.row?.stamp_run, 'r-77aa88bb'); assert.equal(r.row?.stamp_model, 'opus');
console.log('ok  the stamp run id and model are on the action');
held(await call('s-other', note({ dirty: 1 }), 'comment 21'), 'a dirty harness is fine outside a review');
refused(await call('s-other', note({ task: 'M-1' }), 'comment 21'), /stamp says LazyWhale M-1, this write goes out from LazyWhale M-2/, "another task's stamp");
refused(await call('s-other', note({ layer: 'cli' }), 'comment 21'), /stamp says CLI/, 'a CLI stamp sent through LazyWhale');
refused(await call('s-other', note({ ahead: 1 }), 'comment 21'), /this worktree has 2026\.11\.1\+2/, 'a GitHub stamp from another harness version');
refused(await call('s-other', 'New bug\n', 'create --title t', 'issue'), /no harness stamp/, 'issue create without a stamp');
refused(await hook('s-other', 'Bash', { command: `cd ${repo} && gh api repos/o/r/issues/12/comments -f body=hello` }), /no harness stamp/, 'api comment without a stamp');
r = await hook('s-other', 'Bash', { command: `cd ${repo} && gh api -X PATCH repos/o/r/issues/12 -f state=closed` });
assert.notEqual(r.row?.state, 'refused'); console.log('ok  api write without a body: not refused');
refused(await jira('s-other', 'Done.\n'), /Jira write has no harness stamp line/, 'Jira comment without a stamp');
r = await jira('s-other', jiraLine());
held(r, 'Jira comment stamped LazyWhale M-2');
assert.equal(r.row?.stamp_run, 'r-1234abcd'); assert.equal(r.row?.stamp_model, 'Opus 5.5');
refused(await jira('s-other', jiraLine('CLI')), /stamp says CLI/, 'Jira comment stamped CLI');
refused(await jira('s-other', jiraLine('LazyWhale M-2', '2026.11.1+1 (f23d515)')), /this worktree has/, 'Jira stamp from another harness version');
r = await hook('s-other', 'mcp__claude_ai_Atlassian__editJiraIssue', { cloudId: 'x', issueIdOrKey: 'APP-1', fields: { labels: ['a'] } });
assert.notEqual(r.row?.state, 'refused'); console.log('ok  Jira edit without a description: not refused');
assert.equal(parseJiraLine(jiraLine())?.task, 'M-2'); assert.equal(parseJiraLine(jiraLine('CLI'))?.task ?? null, null);
assert.equal(stampOf('nothing'), null); assert.equal(stampOf(jiraLine())?.run, 'r-1234abcd');
held(await call('s-other', stamp(), 'review 22 --approve'), 'any task: approve with a good stamp');

// Off (the default): the rule refuses nothing.
config.gate.requireHarnessStamp = false;
held(await call('s-review', 'Looks good\n', 'review 23 --approve'), 'switch off: unstamped approve is a card as before');

console.log('harnessstamp: all passed');
process.exit(0);
