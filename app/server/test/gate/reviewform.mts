/*
 * A PR review is posted with `gh pr review` only (app/server/src/adapters/github.ts reviewFormReason).
 * 1. Refused: `gh api` to …/pulls/<n>/reviews with an event, in every order of its options, also after a `cd` and
 *    in a longer line; the reason names the `gh pr review` command for that PR, repo and event.
 * 2. Not refused: `gh pr review`, a draft review (no event), reading reviews, other API writes, a mention in text.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) npx tsx app/server/test/gate/reviewform.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { reviewFormReason: why } = await import('../../src/adapters/github.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const a = why('gh api -X POST repos/acme/app/pulls/3314/reviews -f event=APPROVE -f commit_id=3990a26ab7 -F body=@/tmp/b.md')!;
assert.match(a, /gh pr review 3314 -R acme\/app --approve --body-file/);
assert.match(why('gh api repos/acme/app/pulls/7/reviews --method POST -f event=REQUEST_CHANGES -f body=x')!, /gh pr review 7 -R acme\/app --request-changes/);
assert.match(why('cd /w/app && gh api -X POST repos/acme/app/pulls/9/reviews -f "event=COMMENT" -F body=@b.md; echo done')!, /gh pr review 9 -R acme\/app --comment/);
assert.ok(why('gh api -X POST repos/acme/app/pulls/9/reviews -f event=approve -f body=ok'));
step('a review through the API is refused, with the command to run instead');

for (const ok of [
  'gh pr review 3314 -R acme/app --approve --body-file /tmp/b.md',
  'gh api -X POST repos/acme/app/pulls/9/reviews -f body=draft',
  'gh api repos/acme/app/pulls/9/reviews --jq ".[].state"',
  'gh api -X PATCH repos/acme/app/pulls/9 -F body=@b.md',
  'gh api -X POST repos/acme/app/issues/9/comments -f body=x',
  'git commit -m "post reviews with gh pr review, not gh api"',
]) assert.equal(why(ok), null, ok);
step('gh pr review, a draft, a read and other writes are not');

console.log('reviewform: all passed');
process.exit(0);
