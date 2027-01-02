/*
 * A card's first line, "verb · object" (app/server/src/core/actionWhat.ts): one fixed verb per act and an object a person
 * reads, for every kind of action the gate holds. No data folder is needed: the function only reads what it is given.
 *
 *   npx tsx app/server/test/gate/actionwhat.mts
 */
import assert from 'node:assert/strict';
import { ACTION_VERBS } from '@ws/shared';
import { actionWhat, type WhatInput } from '../../src/core/actionWhat.ts';

const names = (s: string) => ({ C0PLATFORM: '#web-platform', U0ANASILVA: 'Ana Silva', D0ANASILVA: 'Ana Silva' }[s] ?? s);
const of = (a: Partial<WhatInput> & { class: string }) => {
  const w = actionWhat({ tool: 'Bash', target: null, command: null, payload: '', names, ...a });
  assert.ok(w.verb in ACTION_VERBS, `${w.verb} is a known verb`);
  return [w.verb, w.object, w.extra, w.url] as const;
};
const gh = 'gh pr review 3565 --repo acme/web-platform';

// A pull request: the repo and the number, with its link; the verb from the command.
assert.deepEqual(of({ class: 'code.approve', target: '3565', command: `${gh} --approve --body ok` }), ['approve', 'web-platform #3565', null, 'https://github.com/acme/web-platform/pull/3565']);
assert.deepEqual(of({ class: 'code.approve', target: '3565', command: 'gh api -X POST repos/acme/web-platform/pulls/3565/reviews -f event=APPROVE' }).slice(0, 2), ['approve', 'web-platform #3565']);
assert.deepEqual(of({ class: 'code.review', target: '3961', command: 'gh pr review 3961 -R acme/e2e-tests --request-changes --body-file x.md' }).slice(0, 2), ['request_changes', 'e2e-tests #3961']);
assert.deepEqual(of({ class: 'code.review', target: '3961', command: 'gh pr review 3961 -R acme/e2e-tests --comment --body x' }).slice(0, 2), ['review_comment', 'e2e-tests #3961']);
assert.deepEqual(of({ class: 'code.comment', target: '3316', command: 'gh pr comment 3316 --repo o/infra --body x' }).slice(0, 2), ['pr_comment', 'infra #3316']);
assert.deepEqual(of({ class: 'code.comment', target: '306', command: 'gh pr close 306 -R o/infra' }).slice(0, 2), ['pr_close', 'infra #306']);
// A command with no content taken out of it is kept as the content (command is null): read from there.
assert.deepEqual(of({ class: 'code.comment', target: '306', command: null, payload: 'gh pr close 306 -R o/infra --comment "retired"' }).slice(0, 2), ['pr_close', 'infra #306']);
assert.deepEqual(of({ class: 'code.comment', target: '306', command: null, payload: 'gh pr comment 306 -R o/infra --body "then run gh pr close"' }).slice(0, 2), ['pr_comment', 'infra #306']);
// No repo in the command: the number alone, never a guessed repo; the looked-up PR URL fills it in when there is one.
assert.deepEqual(of({ class: 'code.approve', target: '12', command: 'gh pr review 12 --approve' }), ['approve', '#12', null, null]);
assert.deepEqual(of({ class: 'code.approve', target: '12', command: 'gh pr review 12 --approve', pr: 'https://github.com/o/charts/pull/12' }), ['approve', 'charts #12', null, 'https://github.com/o/charts/pull/12']);
assert.deepEqual(of({ class: 'code.review', target: '3602', command: 'gh pr review 3602 --request-changes -F r.md', pr: 'acme/web-platform#3602' }), ['request_changes', 'web-platform #3602', null, 'https://github.com/acme/web-platform/pull/3602']);
// One class, several acts.
assert.deepEqual(of({ class: 'code.edit', target: '306', command: 'gh pr edit 306 -R o/infra --add-reviewer alice,bob' }).slice(0, 3), ['pr_reviewers', 'infra #306', 'alice,bob']);
assert.deepEqual(of({ class: 'code.edit', target: '306', command: 'gh pr edit 306 -R o/infra --title "x" --body-file b.md' }).slice(0, 3), ['pr_edit', 'infra #306', 'title, body']);
assert.deepEqual(of({ class: 'code.edit', target: '306', command: 'gh pr ready 306 -R o/infra' }).slice(0, 2), ['pr_ready', 'infra #306']);
assert.deepEqual(of({ class: 'code.edit', target: '306', command: 'gh pr reopen 306 -R o/infra' }).slice(0, 2), ['pr_reopen', 'infra #306']);
assert.deepEqual(of({ class: 'code.open', target: 'REL.202602AM3.External', command: 'gh pr create --repo o/web-platform --base REL.202602AM3.External --head fix-1 --title t' }).slice(0, 3), ['pr_open', 'web-platform', 'fix-1 → REL.202602AM3.External']);
assert.deepEqual(of({ class: 'code.open', target: 'o/web-platform:REL.202602AM3.External', command: 'gh pr create --repo o/web-platform --base REL.202602AM3.External --head fix-1 --title t' }).slice(0, 3), ['pr_open', 'web-platform', 'fix-1 → REL.202602AM3.External'], 'the repository in the target is not repeated');
assert.deepEqual(of({ class: 'code.push', target: 'HEAD:refs/heads/lazywhale-smoke' }).slice(0, 2), ['push', 'lazywhale-smoke']);
assert.deepEqual(of({ class: 'code.push.force', target: 'port-11D:refs/heads/REL.202611D.External.OPS-1' }).slice(0, 2), ['force_push', 'REL.202611D.External.OPS-1']);
assert.deepEqual(of({ class: 'code.api', target: 'repos/o/r/issues/7', command: 'gh api -X PATCH repos/o/r/issues/7 -f state=closed' }).slice(0, 3), ['code_api', 'repos/o/r/issues/7', 'PATCH']);

// Messages: the channel or the person by name; a thread reply is told from a new message.
const slack = 'mcp__claude_ai_Slack__slack_send_message';
assert.deepEqual(of({ class: 'chat.post', tool: slack, target: 'C0PLATFORM/1793698338.918709' }).slice(0, 2), ['reply_thread', '#web-platform']);
assert.deepEqual(of({ class: 'chat.post', tool: slack, target: 'C0PLATFORM' }).slice(0, 2), ['post', '#web-platform']);
assert.deepEqual(of({ class: 'chat.dm', tool: slack, target: 'U0ANASILVA' }).slice(0, 2), ['dm', 'Ana Silva']);
assert.deepEqual(of({ class: 'mail.send', tool: 'mcp__claude_ai_Gmail__reply_to_message', target: 'a@example.com', payload: 'Subject: Re: quota\nTo: a@example.com\nbody' }).slice(0, 3), ['mail_reply', 'a@example.com', 'Re: quota']);

// A name as the page writes it is cut down to the name.
assert.equal(actionWhat({ class: 'chat.dm', tool: slack, target: 'D1', command: null, payload: '', names: () => '和 Lee Park 的私信' }).object, 'Lee Park');
assert.equal(actionWhat({ class: 'chat.dm', tool: slack, target: 'U1', command: null, payload: '', names: () => '@Max Hill' }).object, 'Max Hill');

// Tickets and pages.
assert.deepEqual(of({ class: 'ticket.comment', tool: 'mcp__claude_ai_Atlassian__addCommentToJiraIssue', target: 'PID-181' }).slice(0, 2), ['ticket_comment', 'PID-181']);
assert.deepEqual(of({ class: 'ticket.transition', tool: 'mcp__claude_ai_Atlassian__transitionJiraIssue', target: 'OPS-2017', payload: 'Transition OPS-2017 to Done (transition id 281)' }).slice(0, 3), ['ticket_transition', 'OPS-2017', '→ Done']);
assert.deepEqual(of({ class: 'ticket.create', tool: 'mcp__claude_ai_Atlassian__createJiraIssue', target: 'OPS', payload: '[acme] datasource missing\nmore' }).slice(0, 3), ['ticket_create', 'OPS', '[acme] datasource missing']);
assert.deepEqual(of({ class: 'doc.write', tool: 'mcp__claude_ai_Atlassian__createConfluenceFooterComment', target: '' }).slice(0, 2), ['doc_comment', 'Confluence']);

// The rest, and a class nobody listed: never nothing.
assert.deepEqual(of({ class: 'ci.land', tool: 'unseen', target: 'o/r#77 (master)' }).slice(0, 2), ['land', 'o/r#77 (master)']);
assert.deepEqual(of({ class: 'unknown.write', tool: 'mcp__notion__create_page' }).slice(0, 2), ['unknown_write', 'create_page']);
assert.deepEqual(of({ class: 'something.new', target: null }).slice(0, 2), ['other', 'something.new']);

console.log('actionwhat: all passed');
process.exit(0);
