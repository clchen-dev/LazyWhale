/*
 * The card's own lines (app/server/src/gate.ts), on a throwaway data folder; nothing leaves the machine:
 * 1. What a session gives as background and does in propose_action is on the card of the call it declared.
 * 2. "Differs from its proposal" only for another text: not when the proposal is the command, the command with the
 *    text after it, or a short description; yes when it is a text of its own that says something else.
 *
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-cardlines LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false \
 *     npx tsx app/server/test/gate/cardlines.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
process.env.LAZYWHALE_CLAUDE_PROJECTS = process.env.LAZYWHALE_DATA;
const DATA = process.env.LAZYWHALE_DATA!;
const { config } = await import('../../src/config.ts');
config.gate.explicitWrites = false;
const { db, now } = await import('../../src/db.ts');
const gate = await import('../../src/gate.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const S = '10000000-0000-4000-8000-000000000001';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('M-1', 1, 't', '', 'generic', 'running', 'today', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(S, 'M-1', '/tmp', 'stopped', 't', now(), now());

const text = 'Thanks Jun. Pushed the test for the close path; all four tests pass on Java 8 and the mutation run fails without the two clear() calls.';
gate.addProposal({ session: S, task: 'M-1', actionClass: 'chat.post', target: 'C0123456789', content: text, confidence: 0.8,
  background: 'Jun reviewed the PR and asks for a test of the close path.', does: 'Posts the reply in the channel.' });
const r = await gate.onPreToolUse(S, 'M-1', 'mcp__claude_ai_Slack__slack_send_message', { channel_id: 'C0123456789', message: text }, DATA);
assert.equal(r.decision, 'deny');
const a = gate.getAction(r.actionId!)!;
assert.equal(a.background, 'Jun reviewed the PR and asks for a test of the close path.');
assert.equal(a.does, 'Posts the reply in the channel.');
assert.equal(a.declared, null);
step('background and does of the proposal are on the card');

const cmd = 'gh pr comment 3845 -R o/r --body-file /tmp/x.md';
assert.equal(gate.differs(cmd, text, cmd), false, 'the command alone');
assert.equal(gate.differs(`${cmd}\n\n${text}`, text, cmd), false, 'the command and the same text');
assert.equal(gate.differs('git -C /x push origin BR', 'Repository: o/r\nBranch: BR\nCommits to push: 1', 'git -C /x push origin BR'), false, 'a push');
assert.equal(gate.differs('(Short review comment, see the file)', text, cmd), false, 'a short description');
assert.equal(gate.differs(text, text.replace('Thanks', 'Thank you'), null), false, 'nearly the same text');
assert.equal(gate.differs('Everything is fine and nothing needs to change here, the release can go ahead tomorrow morning as planned by the team.', text, null), true, 'another text');
assert.equal(gate.differs(null, text, null), false);
step('"differs from its proposal" only for another text');
process.exit(0);
