/*
 * An outward write names its target in the command (app/server/src/core/explicit.ts, gate.ts), on a throwaway data folder
 * and a throwaway repository; nothing is sent:
 * 1. Which pushes name their remote and branch, and which gh writes name their repository and PR.
 * 2. A bare `git push` makes no card: the session is told the command to run, with the folder's repository and branch.
 *    On a release line or a detached HEAD it is told to push a head branch instead.
 * 3. A push that names them is held as a card with the repository in its target and the commits in what you approve:
 *    the same branch name in another repository is another card, and a commit added after the approval voids it.
 * 4. A gh write without -R or the PR number makes no card; one with them is held as before. A read is let through.
 *
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-explicit LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false \
 *     npx tsx app/server/test/gate/explicit.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
process.env.LAZYWHALE_CLAUDE_PROJECTS = process.env.LAZYWHALE_DATA;
const DATA = process.env.LAZYWHALE_DATA!;
const { db, now } = await import('../../src/db.ts');
const ex = await import('../../src/core/explicit.ts');
const { tokens } = await import('../../src/core/gateHarden.ts');
const gate = await import('../../src/gate.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const w = (s: string) => tokens(s);

// 1. What is named and what is not.
const miss = (cmd: string) => ex.pushMissing(ex.readPush(w(cmd))!);
assert.deepEqual(miss('git push'), ['the remote', 'the branch']);
assert.deepEqual(miss('git push origin'), ['the branch']);
assert.deepEqual(miss('git push -u origin'), ['the branch']);
assert.equal(miss('git push origin HEAD').length, 1);
assert.equal(miss('git push origin "$BR"').length, 1);
assert.deepEqual(miss('git push origin feature-x'), []);
assert.deepEqual(miss('git -C /tmp/r push -u origin REL.202611D.External.INC-1'), []);
assert.deepEqual(miss('git push origin HEAD:feature-x 2>&1'), []);
assert.deepEqual(miss('git -c user.name=x push --force-with-lease origin +feature-x'), []);
assert.deepEqual(miss('git push origin --tags'), []);
assert.equal(ex.readPush(w('git status')), null);
assert.equal(ex.readPush(w('echo git push')), null);
const gap = (cmd: string) => ex.ghGap(w(cmd))?.missing.length ?? 0;
assert.equal(gap('gh pr comment --body hi'), 2, 'no PR number, no repository');
assert.equal(gap('gh pr comment 12 --body hi'), 1);
assert.equal(gap('gh pr comment 12 -R acme/api --body hi'), 0);
assert.equal(gap('gh pr review https://github.com/acme/api/pull/12 --approve'), 0, 'a PR link names both');
assert.equal(gap('gh pr review --approve 12 -R acme/api'), 1, 'the number comes right after the verb');
assert.equal(gap('gh -R acme/api pr comment 12 --body hi'), 0, 'options may stand before the verb');
assert.equal(gap('gh -R acme/api pr comment --body hi'), 1, 'and the number is still asked for');
assert.equal(gap('gh pr create --fill'), 5);
assert.equal(gap('gh pr create -R acme/api --head REL.1.External.INC-1 --base REL.1.External --title t --body-file /tmp/b.md'), 0);
assert.equal(gap('gh pr create --repo=acme/api -H a -B b -t t -b ""'), 0, 'an empty body is still a body');
assert.equal(gap('gh issue close 4'), 1);
assert.equal(gap('gh workflow run build.yml'), 1);
assert.equal(gap('gh api -X POST repos/{owner}/{repo}/issues/1/comments -f body=x'), 1);
assert.equal(gap('gh api -X POST repos/acme/api/issues/1/comments -f body=x'), 0);
assert.equal(gap('gh api repos/{owner}/{repo}/pulls/1'), 0, 'a read');
assert.equal(gap('gh pr view'), 0);
assert.equal(gap('gh pr list'), 0);
assert.equal(ex.slugOf('git@github.com:acme/api.git'), 'acme/api');
assert.equal(ex.slugOf('https://github.com/acme/api'), 'acme/api');
step('pushes and gh writes that name their target are told from those that do not');

// Two repositories with a remote each (bare folders named like GitHub's), both with a branch of the same name.
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const HEAD = 'REL.202611D.External.INC-7';
function repo(name: string): string {
  const bare = join(DATA, 'remotes', 'acme', `${name}.git`);
  const dir = join(DATA, name);
  mkdirSync(bare, { recursive: true }); mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['init', '-q', '-b', 'REL.202611D.External', dir]);
  git(dir, 'remote', 'add', 'origin', bare);
  writeFileSync(join(dir, 'a.txt'), 'one\n'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'push', '-q', 'origin', 'REL.202611D.External');
  git(dir, 'switch', '-q', '-c', HEAD);
  writeFileSync(join(dir, 'a.txt'), 'two\n'); git(dir, 'commit', '-q', '-am', `fix the thing in ${name}`);
  return dir;
}
const API = repo('api');
const WEB = repo('web');
db.prepare(`INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at) VALUES ('M-1', 1, 't', '', 'generic', 'running', 'today', ?, ?)`).run(now(), now());
const S = '10000000-0000-4000-8000-000000000001';
const pre = (command: string, cwd: string) => gate.onPreToolUse(S, 'M-1', 'Bash', { command }, cwd);
const cards = () => (db.prepare("SELECT COUNT(*) AS c FROM actions WHERE state = 'pending'").get() as { c: number }).c;
const row = (id: string) => db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as { state: string; target: string; summary: string; payload: string; command: string | null; fingerprint: string; class: string };

// 2. A bare push: no card, and the command to run.
const bare = await pre('git push', API);
assert.equal(bare.decision, 'deny');
assert.equal(bare.actionId, undefined);
assert.match(bare.reason ?? '', /does not name the remote or the branch/);
assert.ok((bare.reason ?? '').includes(`push origin ${HEAD}`), 'the command to run names the branch');
assert.match(bare.reason ?? '', /acme\/api/);
assert.equal(cards(), 0);
assert.equal((db.prepare("SELECT COUNT(*) AS c FROM actions WHERE state = 'refused' AND class = 'code.implicit'").get() as { c: number }).c, 1);
const viaCd = await pre(`cd ${WEB} && git push -u origin HEAD`, API);
assert.match(viaCd.reason ?? '', /acme\/web/, 'the folder is the one the command moved to');
git(API, 'switch', '-q', 'REL.202611D.External');
const onLine = await pre('git push', API);
assert.match(onLine.reason ?? '', /is a release line/);
assert.ok(!(onLine.reason ?? '').includes('push origin REL.202611D.External\n'), 'never told to push the line itself');
git(API, 'switch', '-q', '--detach', HEAD);
assert.match((await pre('git push', API)).reason ?? '', /detached HEAD/);
git(API, 'switch', '-q', HEAD);
assert.equal(cards(), 0);
step('a bare push makes no card and is told the command to run; never one that pushes a release line');

// 3. A push that names them.
const held = await pre(`git push origin ${HEAD}`, API);
assert.equal(held.decision, 'deny');
const A = held.actionId!;
assert.ok(A, 'a card');
assert.equal(row(A).target, `acme/api:${HEAD}`);
assert.match(row(A).summary, /push api → REL\.202611D\.External\.INC-7.*1/);
assert.match(row(A).payload, /Repository: acme\/api/);
assert.match(row(A).payload, /new on origin/);
assert.match(row(A).payload, /fix the thing in api/);
assert.ok(!row(A).payload.includes('base'), 'only what the line does not have');
assert.equal(row(A).command, `git push origin ${HEAD}`);
// The same words in the other repository: another card.
const other = await pre(`git push origin ${HEAD}`, WEB);
assert.ok(other.actionId && other.actionId !== A);
assert.notEqual(row(other.actionId!).fingerprint, row(A).fingerprint);
assert.equal(row(A).state, 'pending', 'the first card is still there');
// Approved: it goes through, once, from its own repository.
assert.deepEqual(await gate.decide(A, 'approve'), { ok: true });
assert.equal((await pre(`git push origin ${HEAD}`, API)).decision, 'allow');
assert.equal(row(A).state, 'executed');
// A commit added after the approval: what was approved is not what would go up.
const B = (await pre(`git -C ${API} push origin ${HEAD}`, DATA)).actionId!;
assert.ok(B);
await gate.decide(B, 'approve');
writeFileSync(join(API, 'a.txt'), 'three\n'); git(API, 'commit', '-q', '-am', 'one more');
const after = await pre(`git -C ${API} push origin ${HEAD}`, DATA);
assert.equal(after.decision, 'deny');
assert.ok(after.actionId && after.actionId !== B, 'a new card');
assert.match(row(after.actionId!).payload, /one more/);
step('a push that names them is a card with the repository and its commits; another repository or a new commit is another card');

// 3b. Where a push really goes: the push address, which may differ from the one it is fetched from; there may be several.
git(WEB, 'config', 'remote.origin.pushurl', 'https://github.com/other/public.git');
const aside = row((await pre(`git push origin ${HEAD}`, WEB)).actionId!);
assert.equal(aside.target, `other/public:${HEAD}`, 'the repository it is pushed to, not the one it is fetched from');
assert.match(aside.payload, /^Repository: other\/public$/m);
assert.ok(!aside.payload.includes('acme/web'));
git(WEB, 'config', '--add', 'remote.origin.pushurl', 'https://someone:hunter2@git.example.com/acme/web.git');
const both = row((await pre(`git push origin ${HEAD}`, WEB)).actionId!);
assert.equal(both.target, `other/public + acme/web:${HEAD}`, 'every repository it goes to');
assert.match(both.payload, /each of them\): other\/public \+ acme\/web/);
assert.match(both.payload, /^Address: https:\/\/git\.example\.com\/acme\/web\.git$/m, "a server that is not GitHub's is shown");
assert.ok(!both.payload.includes('hunter2'), 'never with a password');
git(WEB, 'config', '--unset-all', 'remote.origin.pushurl');
git(WEB, 'config', 'url.https://github.com/third/place.pushInsteadOf', join(DATA, 'remotes', 'acme', 'web.git'));
assert.equal(row((await pre(`git push origin ${HEAD}`, WEB)).actionId!).target, `third/place:${HEAD}`, 'an address git rewrites for pushes');
git(WEB, 'config', '--unset', 'url.https://github.com/third/place.pushInsteadOf');
const inline = row((await pre(`git -c remote.origin.pushurl=https://github.com/fourth/place.git push origin ${HEAD}`, WEB)).actionId!);
assert.equal(inline.target, `fourth/place:${HEAD}`, 'an address given for this one command');
const unread = await pre(`git -c include.path=/tmp/x push origin ${HEAD}`, WEB);
assert.ok(unread.actionId && !row(unread.actionId).payload.includes('Repository:'), 'settings that cannot be read here: the card names no repository');
step('the card of a push names every repository it goes to');

// 4. gh.
const before = cards();
const noRepo = await pre('gh pr comment 12 --body "hi"', API);
assert.equal(noRepo.decision, 'deny'); assert.equal(noRepo.actionId, undefined);
assert.match(noRepo.reason ?? '', /does not name the repository/);
assert.ok((noRepo.reason ?? '').includes('gh pr comment <number> -R acme/api'));
const create = await pre('gh pr create --fill', API);
assert.equal(create.actionId, undefined);
assert.ok((create.reason ?? '').includes(`gh pr create -R acme/api --head ${HEAD} --base REL.202611D.External`), 'head and base read from the folder');
assert.equal(cards(), before);
const full = await pre('gh pr comment 12 -R acme/api --body "hi"', API);
assert.ok(full.actionId, 'held as a card');
assert.equal((await pre('gh pr view --json state', API)).decision, 'allow');
assert.equal((await pre('git status && git log -1', API)).decision, 'allow');
// A merge is refused by its own rule, whatever it names.
assert.match((await pre('gh pr merge', API)).reason ?? '', /never merge/i);
step('a gh write without its repository or PR number makes no card; with them it is held; reads go through');

console.log('explicit: all passed');
process.exit(0);
