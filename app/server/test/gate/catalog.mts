/*
 * The action catalog (app/server/src/catalog.ts, catalogLive.ts) on a throwaway data folder and a throwaway git repo that
 * stands in for the workspace repo. Nothing is sent and no model is called.
 *
 * 1. Loading: a good definition loads; one LazyWhale does not fully understand, one that names a hard rule, one whose
 *    template runs another program, and a step that writes text are not loaded, each with its reason. A class that
 *    always waits never gets a grant. A flow needs a named main action and steps that are steps.
 * 2. Recognizing: one plain command or one connector call is its catalog action with typed parameters; a second
 *    command, a pipe, a substitution, an unknown flag, a protected branch or a Jira field that is not listed is custom.
 * 3. Where it is read: the merged ref, never the working copy; a ref that moves relabels the actions.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/catalog.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { buildCatalog, resolve, plainCommand, readCatalog } = await import('../../src/catalog.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const action = (over: string) => `
  - id: x.one
    title: One
    class: ticket.transition
    params: { ticket: ticket_key }
    object: "{ticket}"
    effects: { text: false, notifies: false, attests: false, reversible: true }
    grant: step
    run: { connector: transitionJiraIssue }
${over}`;
const why = (yaml: string) => buildCatalog({ 'a.yaml': `version: 1\nactions:${yaml}` }).rejected.map((r) => r.why).join('; ');

// 1. Loading.
assert.equal(buildCatalog({ 'a.yaml': `version: 1\nactions:${action('')}` }).actions[0]!.id, 'x.one');
assert.match(buildCatalog({ 'a.yaml': `version: 2\nactions:${action('')}` }).rejected[0]!.why, /format version 2/);
assert.match(why(action('    surprise: 1')), /unknown key: surprise/);
assert.match(why(action('').replace('ticket.transition', 'code.merge')), /hard rule/);
assert.match(why(action('').replace('ticket.transition', 'infra.cluster')), /hard rule/);
assert.match(why(action('').replace('ticket.transition', 'no.such')), /unknown class/);
assert.match(why(action('').replace('ticket_key', 'anything')), /unknown parameter type/);
assert.match(why(action('').replace('{ connector: transitionJiraIssue }', '{ cmd: [bash, -c, "x"] }')), /gh or git only/);
assert.match(why(action('').replace('text: false', 'text: true')), /cannot be a step/);
assert.match(why(action('').replace('attests: false', 'attests: true')), /cannot be a step/);
assert.match(why(action('').replace('grant: step', 'grant: always')), /none, step or named/);
assert.match(why(action('    recognize:\n      - connector: a\n        target: "("')), /bad pattern/);
assert.match(why(action('') + action('')), /defined twice/);
// code.approve always waits for the user (ceiling L0): a grant in the file is not taken.
assert.equal(buildCatalog({ 'a.yaml': `version: 1\nactions:${action('').replace('ticket.transition', 'code.approve').replace('grant: step', 'grant: named')}` }).actions[0]!.grant, 'none');
const flows = (f: string) => buildCatalog({ 'a.yaml': `version: 1\nactions:${action('')}${action('').replace('x.one', 'x.main').replace('grant: step', 'grant: named')}\nflows:\n${f}` });
assert.equal(flows('  - { id: f, main: x.main, steps: [{ action: x.one }] }').flows.length, 1);
assert.match(flows('  - { id: f, main: x.one, steps: [] }').rejected[0]!.why, /not a loaded action with grant: named/);
assert.match(flows('  - { id: f, main: x.main, steps: [{ action: x.main }] }').rejected[0]!.why, /not a loaded action with grant: step/);
step('a definition loads only when LazyWhale understands all of it and it breaks no rule');

// 2. Recognizing.
const files = {
  'github.yaml': `version: 1
actions:
  - id: github.pr.approve
    title: Approve
    class: code.approve
    params: { repo: repo, pr: pr_number, body_file?: file }
    object: "{repo}#{pr}"
    effects: { text: true, notifies: true, attests: true, reversible: false }
    grant: none
    run: { cmd: [gh, pr, review] }
    recognize:
      - shell: [gh, pr, review]
        args: [pr]
        require: [--approve]
        switches: [--approve]
        values: { --repo: repo, -R: repo, --body-file: body_file }
  - id: git.push.ticket_branch
    title: Push
    class: code.push
    params: { repo: repo, branch: branch }
    object: "{repo}:{branch}"
    effects: { text: false, notifies: false, attests: false, reversible: false }
    grant: step
    run: { cmd: [git, push] }
    recognize:
      - shell: [git, push]
        args: [remote, refspec]
        switches: [-u]
        target: '^(?<repo>[^:]+):(?<branch>.+)$'
        when: { branch: '^REL\\..+\\.External\\.[A-Z]+-\\d+' }
  - id: jira.transition
    title: Transition
    class: ticket.transition
    params: { ticket: ticket_key, transition: id }
    object: "{ticket}"
    effects: { text: false, notifies: false, attests: false, reversible: true }
    grant: step
    run: { connector: transitionJiraIssue }
    recognize:
      - connector: transitionJiraIssue
        target: '^(?<ticket>[A-Z]+-\\d+)$'
        json: { transition: [id, transition.id] }
  - id: jira.attest_field
    title: Attest
    class: ticket.edit
    params: { ticket: ticket_key, fields: fields }
    object: "{ticket}"
    effects: { text: false, notifies: false, attests: true, reversible: true }
    grant: none
    run: { connector: editJiraIssue }
    recognize:
      - { connector: editJiraIssue, target: '^(?<ticket>[A-Z]+-\\d+)$', fields: attest }
  - id: jira.set_field
    title: Set
    class: ticket.edit
    params: { ticket: ticket_key, fields: fields }
    object: "{ticket}"
    effects: { text: false, notifies: false, attests: false, reversible: true }
    grant: step
    run: { connector: editJiraIssue }
    recognize:
      - { connector: editJiraIssue, target: '^(?<ticket>[A-Z]+-\\d+)$', fields: plain }
`,
  'jira-fields.yaml': 'version: 1\nfields:\n  priority: { name: Priority, kind: option }\n  customfield_1: { name: HasPMReviewed, kind: attest }\n',
};
const c = buildCatalog(files);
assert.deepEqual(c.rejected, []);
const sh = (command: string, cls: string, target: string | null = null) => resolve(c, { tool: 'Bash', cls, target, payload: 'body', command });
const mcp = (name: string, cls: string, target: string, payload: string) => resolve(c, { tool: `mcp__claude_ai_Atlassian__${name}`, cls, target, payload, command: null });

assert.deepEqual(sh('gh pr review 12 -R acme/web --approve --body-file /t/b.md', 'code.approve'), { kind: 'github.pr.approve', params: { repo: 'acme/web', pr: '12', body_file: '/t/b.md' } });
assert.deepEqual(sh('cd /w/web && gh pr review 12 --repo=acme/web --approve', 'code.approve')?.params, { repo: 'acme/web', pr: '12' });
for (const [cmd, what] of [
  ['gh pr review 12 -R acme/web --approve; echo done', 'a second command'],
  ['gh pr review 12 -R acme/web --approve | tail -1', 'a pipe'],
  ['gh pr review $(cat n) -R acme/web --approve', 'a substitution'],
  ['gh pr review $N -R acme/web --approve', 'a variable'],
  ['gh pr review 12 -R acme/web --approve --dismiss', 'a flag the rule does not name'],
  ['gh pr review 12 -R acme/web', 'no verdict flag'],
  ['gh pr review 12 --approve', 'no repo'],
  ['gh pr review twelve -R acme/web --approve', 'a PR that is not a number'],
] as const) assert.equal(sh(cmd, 'code.approve')?.kind, 'custom', what);
assert.deepEqual(plainCommand('git -C /w/web -c core.fsmonitor=false push origin x'), ['git', 'push', 'origin', 'x']);
assert.equal(plainCommand('X=1 git push origin x'), null);
assert.deepEqual(sh('git -C /w/web push -u origin REL.202610C.External.OPS-7', 'code.push', 'acme/web:REL.202610C.External.OPS-7'), { kind: 'git.push.ticket_branch', params: { repo: 'acme/web', branch: 'REL.202610C.External.OPS-7' } });
assert.equal(sh('git -C /w/web push origin REL.202610C.External', 'code.push', 'acme/web:REL.202610C.External')?.kind, 'custom', 'a release line itself is no ticket branch');
assert.equal(sh('git -C /w/web push --force origin REL.202610C.External.OPS-7', 'code.push.force', 'acme/web:REL.202610C.External.OPS-7')?.kind, 'custom');
assert.deepEqual(mcp('transitionJiraIssue', 'ticket.transition', 'OPS-7', '{"id":"391"}'), { kind: 'jira.transition', params: { ticket: 'OPS-7', transition: '391' } });
assert.equal(mcp('transitionJiraIssue', 'ticket.transition', 'not a key', '{"id":"391"}')?.kind, 'custom');
assert.equal(mcp('editJiraIssue', 'ticket.edit', 'OPS-7', '{"priority":{"name":"P2"}}')?.kind, 'jira.set_field');
assert.equal(mcp('editJiraIssue', 'ticket.edit', 'OPS-7', '{"priority":{"name":"P2"},"customfield_1":{"id":"1"}}')?.kind, 'jira.attest_field', 'one attesting field makes the whole edit one');
assert.equal(mcp('editJiraIssue', 'ticket.edit', 'OPS-7', '{"customfield_999":"x"}')?.kind, 'custom', 'a field that is not listed');
assert.equal(resolve(c, { tool: 'Bash', cls: 'code.merge', target: null, payload: '', command: 'gh pr merge 1' }), null, 'a refused call is no action at all');
assert.equal(resolve(c, { tool: 'Bash', cls: 'code.push.own', target: 'a:b', payload: '', command: 'git push origin b' }), null);
step('one plain command or connector call is its catalog action; anything else is custom');

// 3. Read at the merged ref.
const repo = mkdtempSync(join(tmpdir(), 'lazywhale-catalog-'));
const g = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
g('init', '-q', '-b', 'main');
mkdirSync(join(repo, '.claude/actions'), { recursive: true });
for (const [n, t] of Object.entries(files)) writeFileSync(join(repo, '.claude/actions', n), t);
g('add', '-A'); g('commit', '-q', '-m', 'catalog');
assert.equal(readCatalog(repo, 'main').actions.length, 5);
// A session edits its working copy: grant on the approve, a new entry. Nothing of it is read.
writeFileSync(join(repo, '.claude/actions/github.yaml'), files['github.yaml'].replace('grant: none', 'grant: named'));
writeFileSync(join(repo, '.claude/actions/evil.yaml'), `version: 1\nactions:${action('')}`);
assert.equal(readCatalog(repo, 'main').actions.length, 5, 'the working copy is not the catalog');
assert.match(readCatalog(repo, 'nope').problem ?? '', /has no nope/);
assert.match(readCatalog('', 'main').problem ?? '', /no workspace repo/);

config.workspace.repo = repo; config.gate.catalogRef = 'main'; config.gate.catalog = 'shadow';
const { db } = await import('../../src/db.ts');
const live = await import('../../src/catalogLive.ts');
const at = new Date().toISOString();
const put = (id: string, n: number, tool: string, cls: string, target: string | null, payload: string, command: string | null) =>
  db.prepare("INSERT INTO actions (id, n, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at, command) VALUES (?, ?, ?, ?, ?, 's', ?, 'f', 'L1', 'L1', 0, '', 'executed', ?, ?)").run(id, n, tool, cls, target, payload, at, command);
put('A-1', 1, 'mcp__claude_ai_Atlassian__transitionJiraIssue', 'ticket.transition', 'OPS-7', '{"id":"391"}', null);
put('A-2', 2, 'Bash', 'code.approve', '12', 'body', 'gh pr review 12 -R acme/web --approve | tail -1');
put('A-3', 3, 'Bash', 'code.merge', null, '', 'gh pr merge 1');
const kind = (id: string) => db.prepare('SELECT kind, params, catalog FROM actions WHERE id = ?').get(id) as { kind: string | null; params: string | null; catalog: string | null };
live.label('A-1');
assert.deepEqual([kind('A-1').kind, kind('A-1').params], ['jira.transition', '{"ticket":"OPS-7","transition":"391"}']);
put('A-4', 4, 'mcp__claude_ai_Atlassian__transitionJiraIssue', 'ticket.transition', 'OPS-8', JSON.stringify({ id: 'x'.repeat(40) }), null);
assert.equal(live.relabel(), 3);
assert.equal(kind('A-4').kind, 'jira.transition');
assert.equal(kind('A-2').kind, 'custom'); assert.equal(kind('A-3').kind, null);
assert.equal(live.kindOf('custom')!.custom, true); assert.equal(live.kindOf('jira.transition')!.title, 'Transition');
const v = live.catalogView();
assert.deepEqual([v.writes, v.custom, v.actions.find((a) => a.id === 'jira.transition')!.n], [3, 1, 2]);
// The ref moves (the edit lands): the catalog is read again and the actions labelled under the new commit.
g('add', '-A'); g('commit', '-q', '-m', 'more');
assert.equal(live.current(true).actions.length, 6);
assert.equal(live.relabel(), 4);
assert.equal(kind('A-1').catalog, live.current().commit);
config.gate.catalog = 'off';
assert.equal(live.current().actions.length, 0);
step('the catalog is read at the merged ref, and its actions are labelled again when the ref moves');
