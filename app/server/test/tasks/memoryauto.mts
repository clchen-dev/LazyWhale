/*
 * Memory in automatic mode (settings.memoryAuto): notes written without asking, on a throwaway data folder AND a
 * throwaway notes folder. No model is called (setModel).
 * 1. On by default. Off, a candidate waits; turning it on writes what waited, and nothing is counted as waiting any more.
 * 2. A stated fact is a note at once, not marked as confirmed by the user; an inferred one waits for a second task.
 * 3. Two changes to one note in one run both hold, the later one last; the old text is kept; a confirmed note that is
 *    rewritten loses its confirmation and no longer answers by itself.
 * 4. A rewrite that drops most of a note is not taken; the change is added at the end.
 * 5. Undo: of an update (only while it is the latest), a new note (not proposed again), a shortened note, an archived one.
 * 6. A long note is shortened at once with its full text kept.
 * 7. Unused notes LazyWhale wrote are archived for good; a session's note never is.
 * 8. A text that looks like it holds a credential is not written.
 * 9. What the user types on the page is written at once; 以后都这样 too, also when the write-up fails.
 * 10. A full index gives up the lines of notes LazyWhale wrote by itself before the ones the user confirmed.
 * 11. A note written while the model was rewriting it (by a session, or by an Undo) keeps that text; the change is added
 *     and the note keeps its description. The same for what the user typed on the page.
 * 12. Undo leaves alone a note written again since, or another note under the same name; a hand-written index line of an
 *     archived note comes back where it was; the old text comes back byte for byte.
 * 13. A shortened note is no longer confirmed; an update to a note that was deleted meanwhile does not bring it back.
 * 14. 以后都这样 being written up is left alone when the mode is turned on, and never writes the card's text.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/tasks/memoryauto.mts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_MEMORY || /\.claude\/projects/.test(process.env.LAZYWHALE_MEMORY)) throw new Error('run with LAZYWHALE_MEMORY set to a temp folder: this test writes notes');
const DIR = process.env.LAZYWHALE_MEMORY;
const { db, now } = await import('../../src/db.ts');
const { setSettings, getSettings } = await import('../../src/settings.ts');
const m = await import('../../src/memory.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const file = (f: string) => readFileSync(join(DIR, f), 'utf8');
const index = () => file('MEMORY.md');
const archive = () => (existsSync(join(DIR, '_archive')) ? readdirSync(join(DIR, '_archive')) : []);
const note = (name: string, body: string, extra = '') => writeFileSync(join(DIR, `${name}.md`), `---\nname: ${name}\ndescription: "about ${name}"\nmetadata:\n  type: feedback\n${extra}---\n\n${body}\n`);
const row = (f: string) => db.prepare('SELECT * FROM memory WHERE file = ?').get(f) as { id: number; state: string; direct: number; confirmed: string | null; origin: string } | undefined;
const changes = () => m.view().changes;

note('land-lines', 'Fixes land on AM3 first.', '  confirmed: 2026-11-01\n');
note('session-note', 'Written by a session.');
writeFileSync(join(DIR, 'MEMORY.md'), '# Memory Index\n\n- [Land lines](land-lines.md) — the lines · [session](session-note.md)\n');
m.scan(true);
let n = 0;
for (const t of ['M-1', 'M-2']) db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(t, Number(t.slice(2)), t, t, 'incident', 'sleeping', now(), now());
/** A rejection with the user's reason, `ms` after the one before. */
let clock = Date.now() + 1000;
const say = (task: string, reason: string) => {
  const id = `A-${++n}`; clock += 1000;
  db.prepare("INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, reject_reason, created_at, decided_at) VALUES (?, ?, ?, 'Bash', 'git.push', 't', 's', 'the draft', ?, 'L1', 'L1', 0, '', 'rejected', ?, ?, ?)")
    .run(id, n, task, id, reason, now(), new Date(clock).toISOString());
  return id;
};
type It = Record<string, unknown>;
let items: It[] = []; let rewrite: (prompt: string) => { description: string; body: string } = () => ({ description: 'd', body: 'b' });
let prompts: string[] = [];
m.setModel(async (p) => { prompts.push(p); return p.includes('Rewrite it so it is true now') ? rewrite(p) : { items, reply: '' }; });

// 1.
assert.equal(getSettings().memoryAuto, true, 'on unless the user turns it off');
setSettings({ memoryAuto: false });
items = [{ refs: [say('M-1', 'Noah left')], verdict: 'new', kind: 'people', slug: 'noah-left', title: 'Noah left', description: 'Noah left', body: 'Noah left the company.' }];
await m.consolidate('you');
assert.equal(m.status().candidates, 1); assert.ok(!existsSync(join(DIR, 'noah-left.md')));
m.noteWaiting(true); assert.ok(!existsSync(join(DIR, 'noah-left.md')), 'nothing is written while it is off');
assert.equal(m.archiveUnused(), 0);
setSettings({ memoryAuto: true });
m.noteWaiting(true);
assert.ok(existsSync(join(DIR, 'noah-left.md'))); assert.equal(m.status().candidates, 0); assert.equal(m.status().auto, true);
assert.match(index(), /\[Noah left\]\(noah-left\.md\)/);
step('on by default; off, a candidate waits; on again, it is written and nothing waits');

// 2.
const inferred = (ref: string) => ({ refs: [ref], verdict: 'new', inferred: true, kind: 'standard', slug: 'grafana-first', title: 'Grafana first', description: 'Check Grafana first', body: 'Check Grafana before a conclusion.' });
items = [{ refs: [say('M-1', 'Mila approves FP')], verdict: 'new', kind: 'people', slug: 'mila-approves', title: 'Mila approves', description: 'Mila approves FP', body: 'Mila approves FP operations.' }, inferred(say('M-1', 'look at Grafana'))];
await m.consolidate('you');
assert.ok(existsSync(join(DIR, 'mila-approves.md'))); assert.ok(!existsSync(join(DIR, 'grafana-first.md')));
assert.doesNotMatch(file('mila-approves.md'), /confirmed:/); assert.match(file('mila-approves.md'), /noted: \d{4}/);
assert.equal(row('mila-approves.md')!.confirmed, null);
assert.equal(m.view().unseen.length, 0, 'not listed as a session note to look at');
assert.equal(m.setDirect(row('mila-approves.md')!.id, true).ok, false, 'it may not answer for the user before he confirms it');
const w = m.view().watching[0]!;
items = [{ refs: [say('M-2', 'again: Grafana')], verdict: 'covered', note: `c${w.id}` }];
await m.consolidate('you');
assert.ok(existsSync(join(DIR, 'grafana-first.md')), 'seen in a second task');
step('a stated fact is written at once, unconfirmed; an inferred one after a second task');

// 3.
const land = row('land-lines.md')!;
assert.equal(m.setDirect(land.id, true).ok, true);
const original = file('land-lines.md');
const a = say('M-1', '10C too'), b = say('M-2', 'no: 11D only');
items = [{ refs: [b], verdict: 'update', note: 'land-lines', body: '11D only', description: '11D only' }, { refs: [a], verdict: 'update', note: 'land-lines', body: '10C too', description: '10C too' }];
prompts = []; const base = changes().length;
rewrite = (p) => { const old = /<<<\n([\s\S]*?)\n>>>/.exec(p)![1]!.split('\n\n**Evidence')[0]!; const add = /What must change: (.*)/.exec(p)![1]!; return { description: add, body: `${old} ${add}.` }; };
await m.consolidate('you');
assert.match(file('land-lines.md'), /AM3 first\. 10C too\. 11D only\./, 'both changes, the later one last');
assert.equal(row('land-lines.md')!.confirmed, null); assert.equal(row('land-lines.md')!.direct, 0);
assert.match(prompts.at(-1)!, /The latest word holds/);
const [second, first] = changes();
assert.equal(changes().length, base + 2); assert.equal(first!.kind, 'update'); assert.equal(second!.evidence.at(-1)!.ref, b);
assert.equal(archive().filter((f) => f.startsWith('auto-') && f.endsWith('--land-lines.md')).length, 2);
step('two changes to one note both hold, the later last; the old texts are kept; it must be confirmed again to answer');

// 5a.
assert.equal(m.undo(first!.id).ok, false, 'a later change stands on it');
assert.equal(m.undo(second!.id).ok, true); assert.match(file('land-lines.md'), /10C too/); assert.doesNotMatch(file('land-lines.md'), /11D only/);
assert.equal(m.undo(second!.id).ok, false, 'once');
assert.equal(m.undo(first!.id).ok, true);
assert.equal(file('land-lines.md'), original); assert.equal(row('land-lines.md')!.direct, 1); assert.equal(row('land-lines.md')!.confirmed, '2026-11-01');
assert.match(index(), /\[Land lines\]\(land-lines\.md\) — the lines · \[session\]/, 'the line of another section is as it was');
step('undo of an update: latest first, back to the very text, its confirmation and its line');

// 5b.
const noah = changes().find((c) => c.name === 'noah-left')!;
assert.equal(m.undo(noah.id).ok, true);
assert.ok(!existsSync(join(DIR, 'noah-left.md'))); assert.doesNotMatch(index(), /noah-left/);
prompts = []; items = [{ refs: [say('M-1', 'x')], verdict: 'oneoff' }];
await m.consolidate('you');
assert.match(prompts[0]!, /already said no[\s\S]*Noah left/i, 'the next run is told not to propose it again');
step('undo of a new note: gone, out of the index, and not proposed again');

// 4.
note('big-note', Array.from({ length: 60 }, (_, i) => `Rule ${i}: keep this sentence as it is.`).join('\n'));
m.scan(true);
items = [{ refs: [say('M-1', 'rule 3 is off')], verdict: 'update', note: 'big-note', body: 'Rule 3 no longer holds', description: 'rules' }];
rewrite = () => ({ description: 'rules', body: 'Rule 3 no longer holds.' });
await m.consolidate('you');
assert.match(file('big-note.md'), /Rule 59: keep/); assert.match(file('big-note.md'), /\*\*Update \d{4}-\d\d-\d\d:\*\* Rule 3 no longer holds/);
step('a rewrite that drops most of a note is not taken: the change is added');

// 6 and 5c.
note('long-one', `The rule.\n${'Evidence and history of the rule. '.repeat(400)}`);
const old = new Date(Date.now() - 24 * 3600_000); utimesSync(join(DIR, 'long-one.md'), old, old);
m.scan(true);
const whole = file('long-one.md');
m.setModel(async () => ({ description: 'The rule', body: 'The rule, short.' }));
assert.equal(await m.splitLong(), 1);
assert.match(file('long-one.md'), /The rule, short\./); assert.match(file('long-one--details.md'), /Evidence and history/);
const split = changes()[0]!; assert.equal(split.kind, 'split');
assert.equal(m.undo(split.id).ok, true);
assert.equal(file('long-one.md'), whole); assert.ok(!existsSync(join(DIR, 'long-one--details.md')));
utimesSync(join(DIR, 'long-one.md'), old, old); m.scan(true);
assert.equal(await m.splitLong(), 0, 'not shortened again after an undo');
step('a long note is shortened at once with its full text kept; undo brings it back for good');

// 7 and 5d.
const past = new Date(Date.now() - 200 * 864e5);
for (const f of ['mila-approves.md', 'session-note.md']) {
  utimesSync(join(DIR, f), past, past); m.scan(true);
  db.prepare('UPDATE memory SET created_at = ?, updated_at = ?, last_used = NULL, reviewed_at = NULL WHERE file = ?').run(past.toISOString(), past.toISOString(), f);
}
const mila = file('mila-approves.md');
assert.equal(m.archiveUnused(), 1);
assert.ok(!existsSync(join(DIR, 'mila-approves.md'))); assert.ok(existsSync(join(DIR, 'session-note.md')), "a session's note stays");
assert.doesNotMatch(index(), /mila-approves/);
assert.ok(archive().some((f) => /^auto-.*--mila-approves\.md$/.test(f)), 'under a name the 30-day clean-up leaves alone');
const gone = changes()[0]!; assert.equal(gone.kind, 'archive'); assert.equal(gone.note, null);
assert.equal(m.undo(gone.id).ok, true);
assert.equal(file('mila-approves.md'), mila); assert.match(index(), /mila-approves/);
assert.equal(row('mila-approves.md')!.state, 'active'); assert.equal(m.archiveUnused(), 0, 'and it is left alone for another round');
step('an unused note LazyWhale wrote is archived for good, never a session\'s; undo puts it back');

// 8. A made-up token, put together here so no token-shaped string is in the repo.
const token = ['gh', 'p_', 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5'].join('');
m.setModel(async () => ({ items }));
items = [{ refs: [say('M-1', `use ${token}`)], verdict: 'new', kind: 'process', slug: 'the-token', title: 'Token', description: 'A token', body: 'Use the token.' }];
await m.consolidate('you');
assert.ok(!existsSync(join(DIR, 'the-token.md')));
assert.equal(changes()[0]!.kind, 'skipped'); assert.ok(!JSON.stringify(changes()[0]).includes(token));
assert.equal(m.undo(changes()[0]!.id).ok, false);
step('a text that looks like it holds a credential is not written, and the list does not show it');

// 9.
m.setModel(async () => ({ reply: 'ok', items: [{ action: 'new', slug: 'typed-note', title: 'Typed', description: 'Typed by the user', body: 'As typed.' }] }));
const typed = await m.instruct('note this down');
assert.equal(typed.written, true); assert.equal(typed.made, 1); assert.ok(existsSync(join(DIR, 'typed-note.md')));
m.setModel(async () => { throw new Error('no model'); });
const always = say('M-1', 'Always run the narrow test first');
assert.ok(m.propose(always)); await settle();
const kept = changes()[0]!;
assert.equal(kept.kind, 'new'); assert.match(file(`${kept.name}.md`), /Always run the narrow test first/); assert.doesNotMatch(file(`${kept.name}.md`), /the draft/, 'without the context, which holds other text');
step('what the user types is written at once, and so is 以后都这样 when the write-up fails');

// 10.
const line = (i: number) => `- [rule ${i}](rule-${i}.md) — ${'x'.repeat(449)}`;
writeFileSync(join(DIR, 'MEMORY.md'), `# Memory Index\n\n## Confirmed in LazyWhale\n${Array.from({ length: 31 }, (_, i) => line(i)).join('\n')}\n`);
assert.ok(m.indexSize().bytes < 15_000 && m.indexSize().bytes > 14_650);
m.setModel(async () => ({ reply: '', items: [{ action: 'new', slug: 'one-more', title: 'One more', description: 'y'.repeat(300), body: 'One more.' }] }));
await m.instruct('one more');
assert.ok(m.indexSize().bytes <= 15_000);
assert.match(file('topic_confirmed_in_lazywhale.md'), /one-more\.md/); assert.doesNotMatch(index(), /one-more\.md/);
for (let i = 0; i < 31; i++) assert.ok(index().includes(`](rule-${i}.md)`), `rule ${i} stays in view`);
step("a full index gives up LazyWhale's own lines before the ones the user confirmed");

// 11.
writeFileSync(join(DIR, 'MEMORY.md'), '# Memory Index\n\n## Others\n- [first](first.md) · [by hand](by-hand.md) — two notes\n- [alone](alone.md) — the only one\n\n## More\n- x\n');
note('racy', 'The first line.'); m.scan(true);
items = [{ refs: [say('M-1', '10C as well')], verdict: 'update', note: 'racy', body: '10C as well' }];
m.setModel(async (p) => {
  if (!p.includes('Rewrite it so it is true now')) return { items };
  note('racy', 'The first line.\nWritten by a session meanwhile.');
  return { description: 'only the change', body: 'The first line. 10C as well.' };
});
await m.consolidate('you');
assert.match(file('racy.md'), /Written by a session meanwhile\./); assert.match(file('racy.md'), /\*\*Update [\d-]+:\*\* 10C as well/);
assert.match(file('racy.md'), /description: "about racy"/);
const racy = changes()[0]!;
items = [{ refs: [say('M-1', '11D too')], verdict: 'update', note: 'racy', body: '11D too' }];
m.setModel(async (p) => {
  if (!p.includes('Rewrite it so it is true now')) return { items };
  assert.equal(m.undo(racy.id).ok, true);
  return { description: 'd', body: 'The first line. 10C as well. 11D too.' };
});
await m.consolidate('you');
assert.doesNotMatch(file('racy.md'), /10C as well/, 'what was undone meanwhile stays undone'); assert.match(file('racy.md'), /11D too/);
m.setModel(async () => { note('racy', 'Typed over by a session.'); return { applies: true, description: 'd', body: 'From the old text.', change: 'say 12' }; });
await m.instruct('say 12', row('racy.md')!.id);
assert.match(file('racy.md'), /Typed over by a session\.[\s\S]*say 12/);
step('a note written while the model was at it keeps that text and its description');

// 12.
m.setModel(async () => ({ items }));
items = [{ refs: [say('M-1', 'a')], verdict: 'new', kind: 'process', slug: 'mine-a', title: 'A', description: 'A', body: 'A.' }, { refs: [say('M-1', 'b')], verdict: 'new', kind: 'process', slug: 'mine-b', title: 'B', description: 'B', body: 'B.' }];
await m.consolidate('you');
const ofA = changes().find((c) => c.name === 'mine-a')!, ofB = changes().find((c) => c.name === 'mine-b')!;
assert.equal(m.edit(row('mine-a.md')!.id, { body: 'Rewritten by the user.' }).ok, true);
assert.equal(m.undo(ofA.id).ok, false); assert.match(file('mine-a.md'), /Rewritten by the user/);
assert.equal(m.remove(row('mine-b.md')!.id).ok, true); m.scan(true); note('mine-b', 'A session wrote this one.'); m.scan(true);
assert.equal(m.undo(ofB.id).ok, false); assert.match(file('mine-b.md'), /A session wrote this one/);
for (const f of ['by-hand', 'alone']) {
  writeFileSync(join(DIR, `${f}.md`), `---\nname: ${f}\ndescription: "${f}"\nmetadata:\n  source: lazywhale\n---\n\nNo newline at the end`);
  utimesSync(join(DIR, `${f}.md`), past, past); m.scan(true);
  // As if LazyWhale had written it: a file that turns up counts as a session's, whatever it says about itself.
  db.prepare("UPDATE memory SET created_at = ?, updated_at = ?, origin = 'lazywhale', seen_hash = hash WHERE file = ?").run(past.toISOString(), past.toISOString(), `${f}.md`);
}
const before = index(), text = file('alone.md');
assert.equal(m.archiveUnused(), 2); assert.doesNotMatch(index(), /by-hand|alone/); assert.match(index(), /\[first\]/);
for (const c of changes().filter((x) => x.kind === 'archive' && !x.undoneAt)) assert.equal(m.undo(c.id).ok, true);
assert.equal(index(), before, 'the lines somebody wrote by hand are back where they were');
assert.equal(file('alone.md'), text, 'byte for byte');
step("undo takes away only LazyWhale's own text, and puts hand-written index lines back");

// 13.
writeFileSync(join(DIR, 'mine-long.md'), `---\nname: mine-long\ndescription: "x"\nmetadata:\n  confirmed: 2026-11-01\n---\n\nRule.\n${'History. '.repeat(1200)}`);
utimesSync(join(DIR, 'mine-long.md'), old, old); m.scan(true);
assert.equal(row('mine-long.md')!.confirmed, null, 'not on its own word');
db.prepare("UPDATE memory SET confirmed = '2026-11-01' WHERE file = 'mine-long.md'").run();
m.setModel(async () => ({ description: 'Rule', body: 'Rule.' }));
assert.equal(await m.splitLong(), 1);
assert.equal(row('mine-long.md')!.confirmed, null); assert.equal(m.setDirect(row('mine-long.md')!.id, true).ok, false);
assert.equal(m.undo(changes()[0]!.id).ok, true); assert.equal(row('mine-long.md')!.confirmed, '2026-11-01');
setSettings({ memoryAuto: false });
note('to-delete', 'Old text.'); m.scan(true);
items = [{ refs: [say('M-1', 'c')], verdict: 'update', note: 'to-delete', body: 'c' }];
m.setModel(async (p) => (p.includes('Rewrite it so it is true now') ? { description: 'd', body: 'Old text. c.' } : { items }));
await m.consolidate('you'); assert.equal(m.status().candidates, 1);
assert.equal(m.remove(row('to-delete.md')!.id).ok, true);
setSettings({ memoryAuto: true }); m.noteWaiting(true);
assert.ok(!existsSync(join(DIR, 'to-delete.md'))); assert.equal(changes()[0]!.kind, 'skipped');
step('a shortened note must be confirmed again; a deleted note does not come back');

// 14.
setSettings({ memoryAuto: false });
let finish = (_: unknown) => {};
m.setModel(() => new Promise((r) => { finish = r; }));
const w1 = say('M-1', 'Always say which cluster');
const slow = m.propose(w1)!;
setSettings({ memoryAuto: true }); m.noteWaiting(true);
assert.equal(m.status().auto, true); assert.equal((db.prepare('SELECT state FROM memory WHERE id = ?').get(slow) as { state: string }).state, 'candidate', 'left to its write-up');
finish({ items: [{ refs: [w1], verdict: 'new', kind: 'process', slug: 'say-the-cluster', title: 'Say the cluster', description: 'Say the cluster', body: 'Written up.' }] });
await settle(); assert.match(file('say-the-cluster.md'), /Written up\./);
// A write-up LazyWhale never finished (it was restarted): the nightly pass writes the user's words alone.
setSettings({ memoryAuto: false });
m.setModel(async () => { throw new Error('no model'); });
assert.ok(m.propose(say('M-1', 'Always name the ticket'))); await settle();
setSettings({ memoryAuto: true }); m.noteWaiting(true);
const words = file(`${changes()[0]!.name}.md`); assert.match(words, /Always name the ticket/); assert.doesNotMatch(words, /the draft|Context:/);
step("以后都这样 is left to its write-up, and the card's own text never becomes a note");
setSettings({ memoryAuto: false });
assert.equal(m.status().auto, false);
console.log('memoryauto: ok');
process.exit(0);
