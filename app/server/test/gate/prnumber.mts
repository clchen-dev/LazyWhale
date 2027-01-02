/*
 * Which pull request an action is about (freshness.ts prOf). A wrong number would recheck, follow or close another one's card.
 * 1. A link or owner/repo#n in the target counts first, one-digit numbers too.
 * 2. A bare number takes its repository from the command, the one open review with that number, or a link in the task.
 * 3. Digits in a name, a branch or a ticket are no number; nor is a number whose repository is not known.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/gate/prnumber.mts
 */
import assert from 'node:assert/strict';
if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { prOf } = await import('../../src/freshness.ts');
const { db } = await import('../../src/db.ts');
const of = (target: string | null, command = '', task: string | null = null) => { const p = prOf({ target, command, task }); return p && `${p.repo}#${p.n}`; };

// 1.
assert.equal(of('https://github.com/acme/team42/pull/7'), 'acme/team42#7');
assert.equal(of('acme/api2024#3', 'gh pr comment 99 -R other/repo'), 'acme/api2024#3');
assert.equal(of('o/r#12'), 'o/r#12');
console.log('ok  1. the target names it');

// 2.
assert.equal(of('5', 'gh pr comment 5 -R acme/api --body "see 4711"'), 'acme/api#5');
assert.equal(of('3565', 'gh pr review https://github.com/acme/api/pull/3565 --approve'), 'acme/api#3565');
assert.equal(of('#8', 'gh api repos/acme/web/pulls/8/comments'), 'acme/web#8');
assert.equal(of(null, 'gh pr edit 6 --repo acme/web --title "Port 8080"'), 'acme/web#6');
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-1', 1, 't', ?, 'code', 'running', 'x', 'x')").run('Review https://github.com/acme/api/pull/41 and https://github.com/acme/web/pull/412, then https://github.com/acme/web/pull/9 and https://github.com/acme/api/pull/9');
assert.equal(of('41', '', 'M-1'), 'acme/api#41', '412 is another one');
assert.equal(of('web#9', '', 'M-1'), 'acme/web#9', 'the repository name decides');
assert.ok(of('9', '', 'M-1') === null, 'two with that number: not guessed');
console.log('ok  2. a bare number finds its repository, or is not guessed');

// 3.
for (const t of ['fix/PROJ-1234', 'team42', 'release-2024', 'acme/api:main', 'PROJ-1234', '1720000000.123456', '']) assert.ok(of(t, '', 'M-1') === null, t);
assert.ok(of('acme/api:feature-123', 'gh pr create -R acme/api --head feature-123 --base main') === null, 'a new one has no number yet');
assert.ok(of('77') === null, 'no repository known');
console.log('ok  3. digits in a name are no number');
process.exit(0);
