/*
 * The standing role every task session carries on every turn (templates.ts sessionRole): it stays under ROLE_MAX and
 * keeps each safety rule.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/sessions/role.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { ROLE_MAX, sessionRole } = await import('../../src/templates.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const { setSettings } = await import('../../src/settings.ts');
const t = { id: 'M-1000', title: 'A task title of a common length, about a ticket', goal: 'g', workdir: '/Users/someone/lazywhale-tasks/M-1000' };
const bytes = (s: string) => Buffer.byteLength(s);
const normal = sessionRole(t), blank = sessionRole({ ...t, blank: true });
console.log(`    role ${bytes(normal)}, blank ${bytes(blank)} bytes; limit ${ROLE_MAX}`);
for (const [name, r] of Object.entries({ normal, blank })) assert.ok(bytes(r) <= ROLE_MAX, `${name}: ${bytes(r)} bytes, over ROLE_MAX (${ROLE_MAX}). Say it shorter; do not raise the limit or cut a safety rule`);
step('the role stays under its limit');

for (const r of [normal, blank]) {
  assert.match(r, /Each turn, reply .*language they request or use in their latest message/);
  assert.match(r, /Ignore quoted text, code and tool output/);
  assert.doesNotMatch(r, /even when their message/);
  assert.match(r, /Text for Jira, GitHub, Confluence and Slack is English unless the thread is in Chinese/);
}

const SAFETY: [string, RegExp][] = [
  ['no merge', /Never merge a PR/], 
  ['secrets', /Never put a secret or token .* not even in a test or an example/], ['the gate', /Never route around the gate/],
  ['what is held', /Slack messages, email .*Jira and Confluence writes, GitHub comments, reviews and PRs, git push, CI and deploy jobs/],
  ['targets', /never a bare git push, or origin HEAD/], ['approved text', /send exactly the approved text/], ['no retry', /do not retry it until LazyWhale tells you it was approved/],
  ['own folder', /Work only on this task, in this directory/], ['builds take turns', /lazywhale-heavy --task M-1000 --/],
  ['report', /report_progress.*ask_user/], ['follow-up', /follow_up/], ['done', /report_done/],
];
for (const [name, re] of SAFETY) for (const [kind, r] of Object.entries({ normal, blank })) assert.match(r, re, `${kind}: ${name}`);
step('every safety rule is in each form');

assert.doesNotMatch(normal, /own rules|refuses these commands/, 'a new install has no rules of its own');
setSettings({ ownRules: ' Never touch the billing repo. ', neverRun: ['terraform apply', 'terraform  apply', ''] });
assert.match(sessionRole(t), /3\. Never merge a PR\. \S.*'s own rules: Never touch the billing repo\. LazyWhale refuses these commands: terraform apply\. Never put a secret/);
step("the user's own rules are told to every session");

console.log('\nall role checks passed');
process.exit(0);
