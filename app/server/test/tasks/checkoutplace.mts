/*
 * Where a task's session may check code out (app/server/src/core/checkoutPlace.ts): only inside the task's folder.
 * 1. Refused: a `git worktree add` to a temp folder, the scratchpad, another task's folder, a path that leaves the
 *    folder with .., a relative path after `cd` elsewhere or with `git -C` elsewhere, and a path in a variable or a
 *    substitution. Also as one part of a longer command.
 * 2. Allowed: a checkout inside the folder (absolute, relative, with -b, --detach, after `cd` into it), the
 *    workspace's ./worktree script, other worktree subcommands, and text that only mentions the command.
 * 3. A session with no task folder is not looked at.
 * 4. A push from ports/<line>/<repo> whose branch belongs to another line is named; one that agrees, or a push from
 *    any other folder, is not.
 *
 *   npx tsx app/server/test/tasks/checkoutplace.mts
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkoutPlaceReason as why, lineMismatch } from '../../src/core/checkoutPlace.ts';
const step = (s: string) => console.log(`ok  ${s}`);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lazywhale-place-')));
const task = join(root, 'tasks', 'M-1'), other = join(root, 'tasks', 'M-2'), repo = join(root, 'main', 'code');
for (const d of [task, other, repo]) mkdirSync(d, { recursive: true });
const no = (cmd: string, cwd = task) => assert.ok(why(cmd, cwd, task), `should be refused: ${cmd}`);
const yes = (cmd: string, cwd = task) => assert.equal(why(cmd, cwd, task), null, `should be allowed: ${cmd}`);

no(`git -C ${repo} worktree add --detach /tmp/x/wt origin/pr/7`);
no(`git -C ${repo} worktree add --detach /private/tmp/claude-501/-key/sid/scratchpad/wt origin/master`);
no(`git -C ${repo} worktree add -b L1.K ${other}/code origin/L1`);
no(`git -C ${repo} worktree add ${task}/../M-2/x`);
no(`git -C ${repo} worktree add wt`, task);               // relative to -C: lands in the clone
no(`cd ${root} && git worktree add wt`);
no(`git -C ${repo} worktree add "$W" origin/master`);
no(`git -C ${repo} worktree add $(mktemp -d)/wt origin/master`);
no(`git -C ${repo} fetch origin && git -C ${repo} worktree add -B x /tmp/y origin/master; echo done`);
no(`/usr/bin/git -C ${repo} worktree add --detach '/tmp/a b' HEAD`);
assert.match(why(`git -C ${repo} worktree add /tmp/x`, task, task)!, /outside the task's folder/);
assert.match(why(`git -C ${repo} worktree add "$W"`, task, task)!, /variable or a substitution/);
step('a checkout outside the task folder, or at a place LazyWhale cannot read, is refused');

yes(`git -C ${repo} worktree add --detach ${task}/review/code-pr7/code origin/pr/7`);
yes(`git -C ${repo} worktree add -b L2.K "${task}/ports/L2/code" origin/L2`);
yes(`git worktree add scratch/wt/x HEAD`);
yes(`cd ${task}/ports && git -C ${repo} worktree add ${task}/ports/L3/code`);
yes(`./worktree attach --port -b L2 -n K-1 code`);
yes(`./worktree review code 7 && ./worktree peek code origin/L2`);
yes(`git -C ${repo} worktree list --porcelain`);
yes(`git -C ${repo} worktree remove --force /tmp/x`);
yes(`git -C ${repo} worktree prune`);
yes(`echo "git worktree add /tmp/x"`);
yes(`git commit -m "use ./worktree, not git worktree add /tmp/x"`);
yes(`grep -rn "worktree add" .claude/`);
step('a checkout inside the folder, the script, and a mere mention are allowed');

assert.equal(why(`git -C ${repo} worktree add /tmp/x`, root, null), null);
step('a session with no task folder is not looked at');

const P = '/w/lazywhale-tasks/M-1/ports/REL.202610C.External/web-platform';
assert.deepEqual(lineMismatch(`git -C ${P} push origin REL.202611D.External.APP-1`, 'acme/web-platform:REL.202611D.External.APP-1'), { folderLine: 'REL.202610C.External', branch: 'REL.202611D.External.APP-1' });
assert.deepEqual(lineMismatch(`cd ${P} && git push -u origin REL.202611D.External.APP-1`, 'REL.202611D.External.APP-1'), { folderLine: 'REL.202610C.External', branch: 'REL.202611D.External.APP-1' });
assert.equal(lineMismatch(`git -C ${P} push origin REL.202610C.External.APP-1`, 'acme/web-platform:REL.202610C.External.APP-1'), null);
assert.equal(lineMismatch(`cd "${P}" && git push -u origin REL.202610C.External.APP-1`, 'REL.202610C.External.APP-1'), null);
assert.equal(lineMismatch('git -C /w/lazywhale-tasks/M-1/web-platform push origin REL.202611D.External.APP-1', 'REL.202611D.External.APP-1'), null);
assert.equal(lineMismatch(`git -C ${P} status`, 'REL.202611D.External.APP-1'), null);
step("a push from one line's folder with another line's branch is named");

console.log('checkoutplace: all passed');
process.exit(0);
