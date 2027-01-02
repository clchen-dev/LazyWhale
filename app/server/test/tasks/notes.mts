/*
 * Release notes from commit messages (scripts/commit-msg.mjs): reading a message into sections, and the check the
 * commit-msg hook runs. No data folder, no git.
 *
 *   npx tsx app/server/test/tasks/notes.mts
 */
import assert from 'node:assert/strict';
import { lint, parseNote } from '../../../../scripts/commit-msg.mjs';

const good = `Memory: tell LazyWhale what to change in a note

New:
- An input box on the Memory tab takes your words;
  LazyWhale drafts the change and you confirm it.
Fixed:
- A recheck result no longer loses the start of its sentence.
After updating:
- Add voice.model to lazywhale.config.json.
Internal:
- One function builds a card from a proposal.

Co-Authored-By: Someone <a@b.c>
`;
const n = parseNote(good);
assert.equal(n.subject, 'Memory: tell LazyWhale what to change in a note');
assert.deepEqual(n.new, ['An input box on the Memory tab takes your words; LazyWhale drafts the change and you confirm it.']);
assert.deepEqual([n.changed.length, n.fixed.length, n.after.length, n.internal.length, n.plain.length], [0, 1, 1, 1, 0]);
assert.deepEqual(lint(good), []);
console.log('ok  a message in the format reads into sections and passes');

// Git's own lines are not part of the message.
assert.deepEqual(lint(`${good}# Please enter the commit message\n# ------------------------ >8 ------------------------\ndiff --git a b\n+- 中文`), []);
// An older commit and a squash merge are shown as plain lines, and fail the check.
const old = parseNote('The inbox, task follow-up, and memory\n\n- Inbox: every source lands in one place\n* Add voice input (#2)\nA loose line\nthat wraps.');
assert.deepEqual(old.plain, ['Inbox: every source lands in one place', 'Add voice input (#2)', 'A loose line that wraps.']);
assert.ok(lint('The inbox, task follow-up, and memory\n\n- Inbox: every source lands in one place').some((e) => /under no section/.test(e)));
const errs = (m: string) => lint(m).join('\n');
assert.match(errs('fix: thing\n\nFixed:\n- It works.'), /type prefix/);
assert.match(errs(`${'A'.repeat(80)}\n\nFixed:\n- It works.`), /limit is 72/);
assert.match(errs('Memory page gets a box\n\nNew:\n- 记忆页有输入框'), /English/);
assert.match(errs('Memory page gets a box'), /at least one section/);
assert.match(errs('Memory page gets a box\n\nNew:\n\nFixed:\n- It works.'), /"New:" has no bullet/);
assert.match(errs(`Memory page gets a box\n\nNew:\n${Array.from({ length: 11 }, (_, i) => `- Thing ${i}.`).join('\n')}`), /too many/);
assert.deepEqual(lint('Memory page gets a box\n\nInternal:\n- Tests only.'), [], 'internal only is fine');
assert.deepEqual(lint('Merge branch master into x'), []);
assert.deepEqual(lint('Revert "Memory page gets a box"'), []);
console.log('ok  the check names what is wrong: prefix, length, language, no section, empty heading, too many bullets');
console.log('\nall release-note checks passed');
