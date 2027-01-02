#!/usr/bin/env node
// Commit messages are LazyWhale's release notes: the Update page (Settings → Updates) shows them to every user before they
// update. This file is both the reader (parseNote, used by app/server/src/update.ts) and the check (lint, run by the
// commit-msg hook in scripts/hooks). The format is in AGENTS.md, "Commit messages".
//
//   node scripts/commit-msg.mjs <file>            check one message (what the hook does)
//   node scripts/commit-msg.mjs --range A..B      check commits already made
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Section headings, in the order the page shows them. `internal` is shown last and more quietly: detail for engineers. */
export const SECTIONS = [['new', 'New'], ['changed', 'Changed'], ['fixed', 'Fixed'], ['after', 'After updating'], ['internal', 'Internal']];
const HEAD = new RegExp(`^(${SECTIONS.map((s) => s[1]).join('|')}):\\s*$`, 'i');
const KEY = Object.fromEntries(SECTIONS.map(([k, label]) => [label.toLowerCase(), k]));
const TRAILER = /^(Co-Authored-By|Signed-off-by|Reviewed-by|Refs|Closes|Fixes):\s/i;
const CJK = /[぀-ヿ㐀-鿿가-힯＀-￯]/;
const EXEMPT = /^(Merge |Revert "|fixup! |squash! |amend! )/;
const MAX_SUBJECT = 72; const MAX_BULLET = 200; const MAX_SHOWN = 10;

/** What git itself adds: comment lines, and everything under the scissors line of `git commit -v`. */
const clean = (text) => {
  const cut = text.split(/^# -+ >8 -+\s*$/m)[0];
  return cut.split(/\r?\n/).filter((l) => !l.startsWith('#')).join('\n').trim();
};

/**
 * A message as release notes: the subject, the bullets of each section, and `plain` for lines that follow no section
 * (commits from before the format, or a squash merge GitHub wrote). Never throws: a message in any shape is shown.
 */
export function parseNote(message) {
  const lines = clean(message).split('\n');
  const note = { subject: (lines[0] ?? '').trim(), new: [], changed: [], fixed: [], after: [], internal: [], plain: [] };
  let at = 'plain'; let last = null; let prose = false;
  for (const raw of lines.slice(1)) {
    const line = raw.replace(/\s+$/, '');
    const wasProse = prose; prose = false;
    if (!line.trim()) { last = null; continue; }
    if (TRAILER.test(line) || /Generated with \[Claude Code\]/.test(line)) continue;
    const h = HEAD.exec(line);
    if (h) { at = KEY[h[1].toLowerCase()]; last = null; continue; }
    const b = /^\s*[-*]\s+(.*)$/.exec(line);
    if (b) { note[at].push(b[1].trim()); last = at; continue; }
    // A wrapped bullet: the indented line under it is the same bullet.
    if (last && /^\s+\S/.test(line)) { const list = note[last]; list[list.length - 1] += ` ${line.trim()}`; continue; }
    // Prose outside the format: wrapped lines of one paragraph stay one entry.
    if (wasProse) note.plain[note.plain.length - 1] += ` ${line.trim()}`; else note.plain.push(line.trim());
    at = 'plain'; last = null; prose = true; continue;
  }
  return note;
}

/** What is wrong with a message, as lines a person (or a model) can act on. Empty when it is fine. */
export function lint(message) {
  const text = clean(message);
  const lines = text.split('\n');
  const subject = (lines[0] ?? '').trim();
  if (EXEMPT.test(subject)) return [];
  const errors = [];
  if (subject.length < 10) errors.push(`The subject is too short (${subject.length} characters): say what changed for the person using LazyWhale.`);
  if (subject.length > MAX_SUBJECT) errors.push(`The subject is ${subject.length} characters; the limit is ${MAX_SUBJECT}. Move the detail into bullets.`);
  if (/[.。]$/.test(subject)) errors.push('The subject ends with a period: drop it.');
  if (/^(feat|fix|chore|refactor|docs|test|style|perf|build|ci|wip)(\([^)]*\))?!?:/i.test(subject)) errors.push('The subject starts with a type prefix (feat:, fix:, …). Write what changed for the user instead, e.g. "Memory: tell LazyWhale what to change in a note".');
  if (/^(wip|fix|fixes|update|updates|changes|misc|cleanup|tweaks?)$/i.test(subject)) errors.push('The subject says nothing: name the thing that changed.');
  if (subject && !/^[A-Z0-9`"'#]/.test(subject)) errors.push('The subject starts with a capital letter.');
  if (lines.length > 1 && lines[1].trim()) errors.push('The second line must be empty.');
  const body = lines.slice(2).filter((l) => !TRAILER.test(l) && !/Generated with \[Claude Code\]/.test(l));
  if (CJK.test([subject, ...body].join('\n'))) errors.push('Release notes are in English: no Chinese (or other CJK) text. Use the English name of a button or tab.');
  const note = parseNote(text);
  if (note.plain.length) errors.push(`These lines are under no section heading: ${note.plain.slice(0, 3).map((l) => `"${l.slice(0, 60)}"`).join(', ')}. Every body line is a "- " bullet under New:, Changed:, Fixed:, After updating: or Internal:.`);
  const shown = [...note.new, ...note.changed, ...note.fixed, ...note.after];
  if (!shown.length && !note.internal.length) errors.push('The body needs at least one section (New:, Changed:, Fixed:, After updating:, Internal:) with at least one "- " bullet.');
  if (shown.length > MAX_SHOWN) errors.push(`${shown.length} bullets is too many to read before an update; the limit is ${MAX_SHOWN}. Keep what a user would notice, move the engineering detail under Internal:, or split the commit.`);
  for (const b of [...shown, ...note.internal]) if (b.length > MAX_BULLET) errors.push(`This bullet is ${b.length} characters (limit ${MAX_BULLET}): "${b.slice(0, 60)}…"`);
  // A heading with nothing under it.
  for (let i = 2; i < lines.length; i++) if (HEAD.test(lines[i]) && !/^\s*[-*]\s+\S/.test(lines.slice(i + 1).find((l) => l.trim()) ?? '')) errors.push(`"${lines[i].trim()}" has no bullet under it.`);
  return errors;
}

export const FORMAT = `Commit messages are LazyWhale's release notes (AGENTS.md, "Commit messages"). The shape:

  Memory: tell LazyWhale what to change in a note

  New:
  - An input box on the Memory tab takes your words; LazyWhale drafts the change for you to confirm.
  Fixed:
  - A recheck result on a card no longer loses the start of its sentence.
  After updating:
  - (only when the user must do something by hand)
  Internal:
  - (what changes nothing in use but an engineer wants to know: refactors, tests, how it is built)

English, from the user's point of view, at most ${MAX_SUBJECT} characters in the subject and ${MAX_SHOWN} user-facing bullets.`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  let bad = 0;
  const report = (name, errors) => { if (!errors.length) return; bad++; console.error(`\n✗ ${name}\n${errors.map((e) => `  - ${e}`).join('\n')}`); };
  if (args[0] === '--range') {
    const out = execFileSync('git', ['log', '--no-merges', '--format=%h%x1f%B%x1e', args[1] ?? 'origin/master..HEAD'], { encoding: 'utf8' });
    for (const rec of out.split('\x1e')) { const [sha, msg] = rec.trim().split('\x1f'); if (sha) report(`${sha} ${msg.split('\n')[0]}`, lint(msg)); }
  } else if (args[0]) report('commit message', lint(readFileSync(args[0], 'utf8')));
  else { console.error('usage: commit-msg.mjs <message file> | --range A..B'); process.exit(2); }
  if (bad) { console.error(`\n${FORMAT}\n`); process.exit(1); }
}
