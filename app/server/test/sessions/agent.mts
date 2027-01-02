/*
 * Ticket agents: a template that names a workspace agent starts its session with `claude --agent <name>` only while
 * the task's worktree has `.claude/agents/<name>.md`, and passes it again on resume. No session is started and no
 * model is called.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/sessions/agent.mts
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const sessions = await import('../../src/sessions.ts');
const { getTemplate, TEMPLATES, PICKABLE } = await import('../../src/templates.ts');

// 1. The two ticket templates name their agents, and only they do; their tags put them under the review / code caps.
assert.equal(getTemplate('ai-qa').agent, 'ai-qa');
assert.equal(getTemplate('ai-developer').agent, 'ai-developer');
// Own fix is kept for old tasks only: new work on a ticket or a PR of the user's own goes to the AI Developer.
assert.ok(getTemplate('own-fix'), 'old tasks still find their kind');
assert.ok(!PICKABLE().some((t) => t.id === 'own-fix') && PICKABLE().some((t) => t.id === 'code') && !PICKABLE().some((t) => t.agent));
assert.deepEqual(TEMPLATES.filter((t) => t.agent).map((t) => t.id).sort(), ['ai-developer', 'ai-qa']);
assert.deepEqual(config.tagsByTemplate['ai-qa'], ['review']);
assert.deepEqual(config.tagsByTemplate['ai-developer'], ['code']);

// 2. The kickoff keeps the goal and points at the agent file and /ticket-flow, for a session that is not the agent.
const k = getTemplate('ai-qa').kickoff({ id: 'M-1', title: 't', goal: 'INC-1: AI QA, full workflow', sourceUrl: 'https://example.invalid/browse/INC-1' });
assert.match(k, /INC-1: AI QA, full workflow/);
assert.match(k, /\.claude\/agents\/ai-qa\.md/);
assert.match(k, /\/ticket-flow/);

// 3. agentAvailable: true only while the worktree has the file; a name that is not a plain slug never passes.
//    (A made-up name, so a real ~/.claude/agents file cannot answer for it.)
const name = 'lazywhale-test-agent-x';
const wt = mkdtempSync(join(tmpdir(), 'lazywhale-agent-'));
assert.equal(sessions.agentAvailable(wt, name), false);
mkdirSync(join(wt, '.claude', 'agents'), { recursive: true });
writeFileSync(join(wt, '.claude', 'agents', `${name}.md`), `---\nname: ${name}\n---\n`);
assert.equal(sessions.agentAvailable(wt, name), true);
for (const bad of ['', '../x', 'A', 'a b', 'x;rm -rf', '-x']) assert.equal(sessions.agentAvailable(wt, bad), false, JSON.stringify(bad));

// 4. agentArgs: the flag comes from the name kept beside the session's role file, and drops out once the file is gone,
//    so a resume never launches `claude --agent` with a name that would make it exit.
const id = 'test-agent-session';
assert.equal(sessions.agentArgs(id, wt), '');
writeFileSync(join(config.dataDir, 'sessions', `${id}.agent`), name);
assert.equal(sessions.agentArgs(id, wt), ` --agent '${name}'`);
rmSync(join(wt, '.claude', 'agents', `${name}.md`));
assert.equal(sessions.agentArgs(id, wt), '');

rmSync(wt, { recursive: true, force: true });
console.log('agent: ok');
process.exit(0);
