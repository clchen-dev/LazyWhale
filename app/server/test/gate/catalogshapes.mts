/*
 * The shape of a write that is in no catalog entry (app/server/src/catalogShapes.ts), by code only:
 * 1. generalize: a command with its values taken out, so the same kind of call on another PR is the same text.
 * 2. shapeOf: `wrapped` when one command of the line is a catalog action taken alone (with what keeps the line from
 *    being plain), `unmatched` for a write no entry recognizes (a shell form, a connector, a Jira edit with fields
 *    that are not listed, something proposed and done by hand), `no_write` when no single command is a write.
 * 3. Two calls of the same kind have the same key; different kinds do not.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) npx tsx app/server/test/gate/catalogshapes.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
(await import('../../src/adapters/index.ts')).registerBuiltInActionAdapters();
const { buildCatalog } = await import('../../src/catalog.ts');
const { generalize, shapeOf } = await import('../../src/catalogShapes.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const c = buildCatalog({
  'git.yaml': `version: 1
actions:
  - id: git.push.branch
    title: Push a branch
    class: code.push
    params: { repo: repo, branch: branch }
    object: "{repo}:{branch}"
    effects: { text: false, notifies: false, attests: false, reversible: false }
    grant: step
    run: { cmd: [git, push, origin, "{branch}"] }
    recognize:
      - shell: [git, push]
        args: [remote, refspec]
        switches: [-u]
        target: '^(?<repo>[^:]+):(?<branch>.+)$'
`,
  'github.yaml': `version: 1
actions:
  - id: github.pr.request_changes
    title: Request changes
    class: code.review
    params: { repo: repo, pr: pr_number, body?: text, body_file?: file }
    object: "{repo}#{pr}"
    effects: { text: true, notifies: true, attests: true, reversible: false }
    grant: none
    run: { cmd: [gh, pr, review, "{pr}", -R, "{repo}", --request-changes, --body-file, "{body_file}"] }
    recognize:
      - shell: [gh, pr, review]
        args: [pr]
        require: [--request-changes]
        switches: [--request-changes]
        values: { -R: repo, --body: body, --body-file: body_file }
`,
  'jira-fields.yaml': `version: 1
fields:
  priority: { name: Priority, kind: option }
`,
});
assert.equal(c.rejected.length, 0, JSON.stringify(c.rejected));

// 1. Values out, the act in.
assert.equal(generalize('gh api -X POST repos/acme/app/pulls/3314/reviews -f event=APPROVE -f commit_id=3990a26ab7745fe17d79 -F body=@/tmp/b.md'), 'gh api POST repos/{repo}/pulls/{n}/reviews (body, commit_id, event=APPROVE)');
assert.equal(generalize('gh api repos/acme/app/pulls/12/requested_reviewers -f "reviewers[]=someone"'), 'gh api POST repos/{repo}/pulls/{n}/requested_reviewers (reviewers[])');
assert.equal(generalize('gh api --method PATCH repos/acme/app/pulls/9 -F body=@x.md --jq .html_url'), 'gh api PATCH repos/{repo}/pulls/{n} (body)');
assert.equal(generalize('gh pr review 3695 -R acme/app --request-changes --body "long text here"'), 'gh pr review <1> [--body --request-changes -R]');
assert.equal(generalize('gh pr create --repo acme/app --base L1 --head L1.K-1 --title "t" --body-file b.md'), 'gh pr create [--base --body-file --head --repo --title]');
assert.equal(generalize('git -C /w/app push --force-with-lease origin L1.K-1'), 'git push <2> [--force-with-lease]');
assert.equal(generalize('X=1 /usr/bin/git push'), 'git push');
assert.equal(generalize('curl -s -X POST https://user@api.example.com/v1/things -d @x.json'), 'curl POST api.example.com');
assert.equal(generalize('python3 tools/send.py --to someone'), 'python3 send.py');
step('a command is generalized to its shape');

// 2. The three kinds.
const sh = (command: string, cls: string, target: string | null = null) => shapeOf(c, { tool: 'Bash', cls, target, payload: command, command });
const wrapped = sh('git push -u origin L1.K-1 2>&1 | tail -5', 'code.push', 'acme/app:L1.K-1');
assert.equal(wrapped.why, 'wrapped');
assert.equal(wrapped.would, 'git.push.branch');
assert.deepEqual(wrapped.marks, ['pipe']);
const several = sh('cd /w/app && git fetch origin && git push origin L1.K-1 > /tmp/out.txt', 'code.push', 'acme/app:L1.K-1');
assert.equal(several.would, 'git.push.branch');
assert.ok(several.marks.includes('redirect') && several.marks.includes('several commands'));
const inline = sh('gh pr review 3695 -R acme/app --request-changes --body "The revert is clean (same patch-id), but \`mvn test\` fails | see below"', 'code.review', '3695');
assert.equal(inline.why, 'wrapped');
assert.equal(inline.would, 'github.pr.request_changes');
assert.deepEqual(inline.marks, ['text written inline']);
const api = sh('gh api -X POST repos/acme/app/pulls/7/reviews -f event=APPROVE -f commit_id=abcdef1234 -F body=@/tmp/b.md', 'code.approve', '7');
assert.equal(api.why, 'unmatched');
assert.equal(api.text, 'gh api POST repos/{repo}/pulls/{n}/reviews (body, commit_id, event=APPROVE)');
const none = sh('cd /w/app/.claude/skills && grep -n "gh pr review\\|gh pr comment" SKILL.md | head -30', 'code.review');
assert.equal(none.why, 'no_write');
assert.equal(shapeOf(c, { tool: 'mcp__claude_ai_Atlassian__createConfluenceFooterComment', cls: 'doc.write', target: '123', payload: '{"body":"x"}', command: null }).text, 'connector createConfluenceFooterComment');
assert.equal(shapeOf(c, { tool: 'mcp__claude_ai_Atlassian__editJiraIssue', cls: 'ticket.edit', target: 'K-1', payload: '{"fields":{"priority":{"name":"High"},"labels":["a"],"customfield_1":"x"}}', command: null }).text, 'connector editJiraIssue (fields not listed: customfield_1, labels)');
const hand = shapeOf(c, { tool: 'unseen', cls: 'ci.land', target: 'Quick Land K-1', payload: 'paste these PRs && submit; then check', command: null });
assert.equal(hand.why, 'unmatched');
assert.equal(hand.text, 'proposed, done by hand (ci.land)');
step('wrapped, unmatched and no_write are told apart');

// 3. The key groups calls of one kind.
const other = sh('gh api -X POST repos/acme/web/pulls/99/reviews -f event=APPROVE -f commit_id=0123456789 -F body=@/tmp/c.md', 'code.approve', '99');
assert.equal(other.key, api.key);
assert.notEqual(sh('gh api -X POST repos/acme/web/pulls/99/reviews -f event=REQUEST_CHANGES -f commit_id=0123456789 -F body=@/tmp/c.md', 'code.review', '99').key, api.key);
assert.notEqual(wrapped.key, several.key);
step('calls of one kind share a key');

console.log('catalogshapes: all passed');
process.exit(0);
