/*
 * Memory on a throwaway data folder AND a throwaway notes folder: reading the folder, choosing notes for a text, the
 * consolidation (new / update / covered / one-off / an inferred preference seen twice), what the user does with
 * candidates and notes, the index file, 以后都这样, the suggested answer to a question, and the daily timer.
 * No model is called (setModel) and nothing outside the two folders is touched.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/tasks/memory.mts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_MEMORY || /\.claude\/projects/.test(process.env.LAZYWHALE_MEMORY)) throw new Error('run with LAZYWHALE_MEMORY set to a temp folder: this test writes notes');
const DIR = process.env.LAZYWHALE_MEMORY;
const { db, kv, now } = await import('../../src/db.ts');
const m = await import('../../src/memory.ts');
const mcp = await import('../../src/mcpApi.ts');
// Manual mode: what the user confirms. Automatic mode is test memoryauto.
(await import('../../src/settings.ts')).setSettings({ memoryAuto: false });
const step = (s: string) => console.log(`ok  ${s}`);
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const file = (f: string) => readFileSync(join(DIR, f), 'utf8');
const index = () => file('MEMORY.md');

// Two notes a session wrote before LazyWhale looked, and the index that lists them.
writeFileSync(join(DIR, 'land-code-needs-port-prs.md'), `---
name: land-code-needs-port-prs
description: "A hotfix lands on AM1 hotfix and needs port PRs to AM3 and 10C"
metadata:
  node_type: memory
  type: project
  modified: 2026-10-01T00:00:00.000Z
---

A hotfix lands on REL.202602AM1.External.stabilization.hotfix first, then port PRs go to AM3 and 10C.

**Why:** release lines diverge.
`);
writeFileSync(join(DIR, 'kafka-lag-baseline.md'), `---
name: kafka-lag-baseline
description: "velocity consumer lag on preprod is normally under 5k"
metadata:
  node_type: memory
  type: reference
---

Consumer lag of the velocity topic stays under 5k on preprod; a burst heals by itself.
`);
writeFileSync(join(DIR, 'MEMORY.md'), `# Memory Index

## Releases
- Landing — [hotfix needs port PRs](land-code-needs-port-prs.md) · [lag baseline](kafka-lag-baseline.md)
- [lag baseline again](kafka-lag-baseline.md) — under 5k
`);

// 1. The folder is read; what was already there is not listed as new.
m.scan(true);
let v = m.view();
assert.equal(v.all.length, 2);
assert.equal(v.unseen.length, 0, 'the notes that were there the first time are the baseline');
assert.equal(v.all.find((n) => n.name === 'kafka-lag-baseline')!.kind, 'reference');
writeFileSync(join(DIR, 'session-wrote-this.md'), `---\nname: session-wrote-this\ndescription: "e2e-tests E2E PRs need not wait for the FP land"\nmetadata:\n  type: feedback\n---\n\nOpen the e2e-tests PR at once.\n`);
m.scan(true);
v = m.view();
assert.deepEqual(v.unseen.map((n) => n.name), ['session-wrote-this']);
step('the folder is read; a note written afterwards is listed as new from a session');

// 2. Choosing notes: distinctive shared words, nothing for an unrelated text.
const got = m.pick('git.push of the hotfix to REL.202610C.External only, port PRs for AM3 missing', { floor: 5 });
assert.equal(got[0]?.name, 'land-code-needs-port-prs');
assert.equal(m.pick('what is the weather today', { floor: 5 }).length, 0);
assert.ok(m.tokens('REL.202602AM3.External and REL.202610C.External lines').has('am3'));
assert.ok(m.tokens('REL.202610C.External lines').has('10c') && m.tokens('release lines').has('line'));
step('notes are chosen by the distinctive words they share with the text');

// 3. What the user corrected: a reject with a reason, an answer, an edit; LazyWhale's own question and a port that followed are not.
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('M-1', 1, 'port the fix', 'port OPS-1', 'port-land', 'sleeping', now(), now());
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('M-2', 2, 'incident', 'look at the alert', 'incident', 'sleeping', now(), now());
let n = 0;
const act = (task: string, cls: string, state: string, o: { reason?: string; edited?: string; follows?: string; payload?: string } = {}) => {
  const id = `A-${++n}`;
  db.prepare("INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, edited_payload, reject_reason, follows, created_at, decided_at) VALUES (?, ?, ?, 'Bash', ?, 't', ?, ?, ?, 'L1', 'L1', 0, '', ?, ?, ?, ?, ?, ?)")
    .run(id, n, task, cls, `${cls} for ${task}`, o.payload ?? 'the draft', id, state, o.edited ?? null, o.reason ?? null, o.follows ?? null, now(), now());
  return id;
};
const ask = (task: string, question: string, answer: string | null, source = 'session') => {
  const id = `ask-${++n}`;
  db.prepare('INSERT INTO asks (id, task, question, options, blocking, source, answer, status, created_at, answered_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)').run(id, task, question, '[]', source, answer, answer == null ? 'open' : 'answered', now(), answer == null ? null : now());
  return id;
};
const rej = act('M-1', 'git.push', 'rejected', { reason: 'AM1 hotfix 已经 retire 了，只 land 到 AM3、10C、11D' });
const left = act('M-2', 'slack.dm', 'rejected', { reason: 'Noah Kent 已经离职了' });
const once = act('M-2', 'jira.comment', 'rejected', { reason: '去掉第二段再发' });
const infer = act('M-2', 'slack.post', 'rejected', { reason: '先查 Grafana 再给结论' });
const ans = ask('M-1', 'Which release lines?', 'AM3 + 10C + 11D');
act('M-1', 'gh.pr.approve', 'approved', { follows: rej, edited: 'x' });
ask('M-1', 'Keep following this task?', '继续跟进', 'LazyWhale');
act('M-1', 'gh.pr.review', 'rejected');
let cs = m.corrections();
assert.deepEqual(cs.map((c) => c.ref).sort(), [rej, left, once, infer, ans].sort(), 'a reject with no reason, a followed port and an answer to LazyWhale are not corrections');
assert.equal(cs.find((c) => c.ref === ans)!.kind, 'answer');
step('corrections are the user\'s own words: rejections with a reason and answers to sessions');

// 4. Consolidation: update an old note, a new fact, a repeat of what a note says, a one-off, an inferred preference.
let calls: string[] = [];
m.setModel(async (prompt) => {
  calls.push(prompt);
  if (prompt.includes('Rewrite it so it is true now')) return { description: 'Since 2026-11-12 fixes land only on AM3, 10C and 11D', body: 'Since 2026-11-12 AM1 hotfix is retired. Fixes land on AM3, 10C and 11D.\n\n**Why:** Robin said so.' };
  assert.match(prompt, /land-code-needs-port-prs \| project/);
  assert.match(prompt, /in full:[\s\S]*hotfix first/, 'the closest notes are given in full');
  return { items: [
    { refs: [rej, ans], verdict: 'update', note: 'land-code-needs-port-prs', body: 'AM1 hotfix is retired; land on AM3, 10C, 11D', description: 'land on AM3, 10C, 11D' },
    { refs: [left], verdict: 'new', kind: 'people', slug: 'noah-kent-left', title: 'Noah Kent left', description: 'Noah Kent left Acme (said 2026-11-16)', body: 'Noah Kent no longer works at Acme.', why: 'Robin said so.', how: 'Do not address messages or review requests to them.', terms: ['Noah Kent'], classes: ['slack.dm'] },
    { refs: [once], verdict: 'oneoff' },
    { refs: [infer], verdict: 'new', inferred: true, kind: 'standard', slug: 'grafana-before-conclusion', title: 'Grafana before a conclusion', description: 'Check Grafana before posting a conclusion', body: 'Check the Grafana logs before posting a conclusion.' },
  ] };
});
let last = await m.consolidate('you');
assert.equal(last!.error, null);
assert.deepEqual([last!.corrections, last!.read, last!.candidates, last!.oneoff, last!.watch], [5, 5, 2, 1, 1]);
assert.equal(calls.length, 2, 'one call to sort, one to rewrite the outdated note');
v = m.view();
assert.equal(v.candidates.length, 2);
const upd = v.candidates.find((c) => c.target === 'land-code-needs-port-prs.md')!;
assert.match(upd.body!, /AM1 hotfix is retired/);
assert.match(upd.oldBody!, /hotfix first/, 'the old text is shown beside the new one');
assert.deepEqual(upd.evidence.map((e) => e.ref).sort(), [rej, ans].sort());
assert.equal(v.watching.length, 1, 'a preference seen in one task waits');
assert.equal(m.corrections().length, 0, 'what was read is not read again');
assert.ok(kv.get<string>('memory.upto'));
step('consolidation: an update with old and new text, a new fact, a one-off, and an inferred preference kept back');

// 5. The same preference in a second task: it becomes a candidate. A repeat of a note counts against that note.
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('M-3', 3, 'another', 'x', 'incident', 'sleeping', now(), now());
await settle(1100);
const infer2 = act('M-3', 'slack.post', 'rejected', { reason: '没看日志就下结论，先通过 grafana 查清楚' });
const again = act('M-3', 'jira.comment', 'rejected', { reason: 'lag 这么点是正常的' });
kv.set('memory.upto', new Date(Date.now() - 5000).toISOString());
const watchId = v.watching[0]!.id;
m.setModel(async (prompt) => { assert.match(prompt, new RegExp(`c${watchId} \\| Grafana before a conclusion`)); return { items: [{ refs: [infer2], verdict: 'covered', note: `c${watchId}` }, { refs: [again], verdict: 'covered', note: 'kafka-lag-baseline' }] }; });
last = await m.consolidate('timer');
assert.deepEqual([last!.candidates, last!.covered], [1, 1]);
v = m.view();
assert.equal(v.watching.length, 0);
assert.equal(v.candidates.length, 3);
assert.deepEqual(v.review.map((r) => [r.name, r.missedNew]), [['kafka-lag-baseline', 1]]);
assert.equal(m.stats().repeats.at(-1)!.covered, 1);
step('seen in a second task, the preference becomes a candidate; a repeat is counted on the note that did not work');

// 6. 记下 on a new note: a file with the user's words as evidence, a line in LazyWhale's section of the index.
const noah = v.candidates.find((c) => c.draft?.slug === 'noah-kent-left')!;
let r = m.accept(noah.id);
assert.equal(r.ok, true); assert.equal(r.file, 'noah-kent-left.md');
let t = file('noah-kent-left.md');
assert.match(t, /^---\nname: noah-kent-left\ndescription: "Noah Kent left Acme/);
assert.match(t, /\n {2}kind: people\n/); assert.match(t, /\n {2}confirmed: \d{4}-\d\d-\d\d\n/); assert.match(t, /\n {2}source: lazywhale\n/);
assert.match(t, /\*\*How to apply:\*\* Do not address/); assert.match(t, new RegExp(`\\*\\*Evidence:\\*\\*\\n- .*\\(${left}, M-2\\): "Noah Kent 已经离职了"`));
assert.match(index(), /## Confirmed in LazyWhale\n- \[Noah Kent left\]\(noah-kent-left\.md\) — Noah Kent left Acme/);
v = m.view();
const hn = v.all.find((x) => x.name === 'noah-kent-left')!;
assert.ok(hn.confirmed && !hn.unseen && hn.kind === 'people' && hn.origin === 'lazywhale');
assert.deepEqual([hn.applies.classes, hn.applies.terms], [['slack.dm'], ['Noah Kent']]);
assert.match(m.people(), /Noah Kent left Acme/);
assert.equal(m.accept(noah.id).ok, false, 'a candidate is accepted once');
step('记下 writes the note with its evidence and adds it to the index; people notes reach the judging prompts');

// 7. 记下 on an update: the old file gets the new text and keeps its other front matter; its index line stays where it was.
r = m.accept(upd.id, { description: 'Since 2026-11-12 land only on AM3, 10C, 11D' });
assert.equal(r.file, 'land-code-needs-port-prs.md');
t = file('land-code-needs-port-prs.md');
assert.match(t, /description: "Since 2026-11-12 land only on AM3, 10C, 11D"/);
assert.match(t, /\n {2}type: project\n/); assert.match(t, /\n {2}confirmed: /);
assert.ok(!t.includes('hotfix first')); assert.match(t, /AM1 hotfix is retired/);
assert.match(index(), /\[hotfix needs port PRs\]\(land-code-needs-port-prs\.md\)/);
assert.ok(!index().split('## Confirmed in LazyWhale')[1]!.includes('land-code-needs-port-prs'), 'a note another section lists is not listed twice');
assert.equal(m.view().all.length, 4);
step('an accepted update replaces the old note\'s text in place');

// 8. 不记, 确认, 修改, 没问题, 删除.
const graf = m.view().candidates[0]!;
assert.equal(m.refuse(graf.id).ok, true);
assert.equal(m.view().candidates.length, 0);
const sw = m.view().unseen[0]!;
assert.equal(m.confirm(sw.id).ok, true);
assert.match(file('session-wrote-this.md'), /metadata:\n {2}confirmed: \d{4}/);
assert.equal(m.view().unseen.length, 0);
const lag = m.view().review[0]!;
assert.equal(m.setDirect(lag.id, true).ok, false, 'an unconfirmed note cannot answer by itself');
assert.equal(m.edit(lag.id, { body: 'Velocity lag under 5k on preprod is normal.', description: 'velocity lag under 5k is normal' }).ok, true);
assert.match(file('kafka-lag-baseline.md'), /description: "velocity lag under 5k is normal"[\s\S]*\n\nVelocity lag under 5k on preprod is normal\.\n$/);
assert.equal(m.view().review.length, 0, 'editing a note is also looking at it');
assert.equal(m.remove(lag.id).ok, true);
assert.ok(!existsSync(join(DIR, 'kafka-lag-baseline.md')));
// The deleted note, its text from before the edit above, and the one the accepted update replaced.
assert.equal(readdirSync(join(DIR, '_archive')).length, 3);
assert.ok(readdirSync(join(DIR, '_archive')).some((f) => /^\d{4}-\d\d-\d\d--kafka-lag-baseline\.md$/.test(f)));
assert.ok(!index().includes('kafka-lag-baseline'), 'every link to a removed note leaves the index');
assert.match(index(), /- Landing — \[hotfix needs port PRs\]\(land-code-needs-port-prs\.md\)\n/);
assert.equal(m.view().all.length, 3);
step('refuse, confirm, edit and delete (to _archive, out of the index)');

// 9. A refused candidate is named to the next consolidation so it is not proposed again.
const again2 = act('M-3', 'slack.post', 'rejected', { reason: '还是要先查 grafana' });
m.setModel(async (prompt) => { assert.match(prompt, /already said no[\s\S]*Grafana before a conclusion/); return { items: [{ refs: [again2], verdict: 'oneoff' }] }; });
await m.consolidate('you');
step('what the user refused is not proposed again');

// 10. 以后都这样: a candidate at once in the user's own words, then written up by the model.
const alw = act('M-1', 'gh.pr.create', 'rejected', { reason: '要让 Morgan 给权限，我没法授权' });
let release!: () => void;
const gate = new Promise<void>((res) => { release = res; });
m.setModel(async () => { await gate; return { items: [{ refs: [alw], verdict: 'new', kind: 'process', slug: 'repo-access-is-morgan', title: 'Repo access: Morgan', description: 'Repo access is granted by Morgan, not Robin', body: 'Ask Morgan for repo access.' }] }; });
const cid = m.propose(alw)!;
assert.ok(cid);
let c = m.detail(cid)!;
assert.equal(c.state, 'candidate'); assert.match(c.body!, /要让 Morgan 给权限/);
assert.equal(m.corrections().some((x) => x.ref === alw), false, 'the consolidation does not read it a second time');
release(); await settle();
c = m.detail(cid)!;
assert.equal(c.draft!.slug, 'repo-access-is-morgan'); assert.equal(c.evidence[0]!.ref, alw);
assert.equal(m.propose(alw), null);
step('以后都这样 makes a candidate immediately and the write-up fills it in');

// 11. A session's question a note answers: the card carries the answer; the user takes it as it is.
m.accept(cid);
m.setModel(async (prompt) => { assert.match(prompt, /\[land-code-needs-port-prs\] \(confirmed by/); return { match: true, note: 'land-code-needs-port-prs', answer: 'AM3、10C、11D 各一个 PR', option: 1, why: '笔记说只 land 这三条线' }; });
const q1 = mcp.ask({ task: 'M-1', question: 'Which release lines should the hotfix port PRs land on: AM3, 10C?', options: [{ label: 'AM1 only' }, { label: 'AM3 + 10C + 11D' }], source: 'M-1 session' });
await settle(300);
let item = mcp.askQueue().find((x) => x.meta?.askId === q1)!;
assert.equal(item.suggest?.name, 'land-code-needs-port-prs'); assert.equal(item.suggest?.option, 1);
assert.equal(mcp.getAsk(q1)!.status, 'open', 'a suggestion never answers by itself');
mcp.resolveAskItem(`ask:${q1}`, '1');
await settle();
assert.equal((db.prepare("SELECT outcome FROM memory_use WHERE place = 'ask' AND ref = ? AND flag = 1").get(q1) as { outcome: string }).outcome, 'taken');
assert.deepEqual([m.stats().suggestTaken, m.stats().suggestDecided], [1, 1]);
// No note fits: no suggestion, and the model is not asked when nothing is picked.
let asked = 0;
m.setModel(async () => { asked++; return { match: false }; });
const q2 = mcp.ask({ task: 'M-2', question: 'Shall I book the meeting room?', source: 'M-2 session' });
await settle(300);
assert.equal(asked, 0); assert.equal(mcp.askQueue().find((x) => x.meta?.askId === q2)!.suggest, null);
step('a question a note answers gets a suggested answer; taking it is recorded');

// 12. 以后直接回答: only then LazyWhale answers, and the timeline says so.
const land = m.view().all.find((x) => x.name === 'land-code-needs-port-prs')!;
assert.equal(m.setDirect(land.id, true).ok, true);
m.setModel(async () => ({ match: true, note: 'land-code-needs-port-prs', answer: 'AM3、10C、11D', option: -1, why: 'x' }));
const q3 = mcp.ask({ task: 'M-1', question: 'Port PRs for the hotfix: which release lines, AM3 and 10C?', source: 'M-1 session' });
await settle(400);
assert.equal(mcp.getAsk(q3)!.status, 'answered'); assert.equal(mcp.getAsk(q3)!.answer, 'AM3、10C、11D');
assert.match((db.prepare("SELECT title FROM events WHERE task = 'M-1' AND kind = 'answer' ORDER BY id DESC LIMIT 1").get() as { title: string }).title, /LazyWhale/);
step('a note marked 以后直接回答 lets LazyWhale answer, on the record');

// 13. The brief: the notes for a card, the contradiction it found, and what the user then did.
const card = act('M-1', 'git.push', 'pending', { payload: 'git push origin hotfix to REL.202610C.External only, the port PRs for the hotfix release lines' });
const fb = m.forBrief({ id: card, class: 'git.push', target: 'origin', summary: 'push the hotfix to 10C', payload: 'git push origin hotfix to REL.202610C.External only, the port PRs for the hotfix release lines AM3', why: null }, 'port the hotfix');
assert.equal(fb.notes[0]?.name, 'land-code-needs-port-prs'); assert.match(fb.text, /confirmed by/);
const bu = m.briefUsed(card, fb.notes, [{ note: 'land-code-needs-port-prs', text: '只推了 10C' }, { note: 'no-such-note', text: 'x' }]);
assert.deepEqual(bu.conflicts.map((x) => x.name), ['land-code-needs-port-prs']);
m.decided(card, 'reject');
assert.deepEqual([m.stats().conflicts, m.stats().conflictsHeeded], [1, 1]);
assert.ok(m.detail(land.id)!.used >= 2);
step('a card is checked against the notes; a contradiction the user then rejects counts as heeded');

// 14. The first message of a task names the notes that bear on its goal.
const ko = m.forKickoff('M-9', { title: 'port the hotfix', goal: 'open the port PRs for the hotfix on the release lines AM3 and 10C', template: 'port-land' });
assert.match(ko, /- land-code-needs-port-prs: Since 2026-11-12/);
assert.equal(m.forKickoff('M-9', { title: 'weather', goal: 'what is the weather', template: 'quick' }), '');
step('a task starts with the notes that bear on its goal');

// 15. The daily timer: weekdays, past the set time, once a day; it goes through the inbox.
kv.set('memory.day', '2000-01-01');
assert.equal(m.due(new Date(2026, 10, 16, 8, 0)), false, 'before 08:30');
assert.equal(m.due(new Date(2026, 10, 16, 9, 0)), true, 'a Monday morning');
assert.equal(m.due(new Date(2026, 10, 15, 9, 0)), false, 'a Sunday');
m.setModel(async () => { throw new Error('no model call when nothing is new'); });
assert.equal(await m.request('timer'), true);
assert.equal(m.due(new Date()), false, 'once a day');
const inbox = await import('../../src/inbox.ts');
await inbox.tick(true); await settle(400);
const ev = db.prepare("SELECT state, outcome FROM inbox WHERE kind = 'consolidate'").get() as { state: string; outcome: string };
assert.equal(ev.state, 'done'); assert.match(ev.outcome, /^0\/0 corrections/);
assert.equal(m.status().last!.corrections, 0);
step('the daily run is due on weekday mornings, once, runs through the inbox, and calls no model with nothing new');

// The user says what to change. About one note: one model call rewrites it; a candidate waits, nothing is written yet.
const tgt = m.view().all.find((n) => n.file && existsSync(join(DIR, n.file)))!;
const before = file(tgt.file!);
m.setModel(async (prompt) => { assert.match(prompt, /says: "drop the last sentence"/); return { applies: true, description: 'changed on request', body: 'The note after the change.', change: 'Dropped the last sentence' }; });
let said = await m.instruct('drop the last sentence', tgt.id);
assert.deepEqual([said.ok, said.made], [true, 1]);
assert.equal(file(tgt.file!), before, 'nothing is written before the user confirms');
let sc = m.view().candidates.find((n) => n.target === tgt.file && n.evidence.some((e) => e.kind === 'say'))!;
assert.equal(sc.draft!.body, 'The note after the change.'); assert.equal(sc.draft!.change, 'Dropped the last sentence'); assert.equal(sc.oldBody, m.parse(before).body.trim());
assert.equal(m.accept(sc.id).ok, true);
assert.match(file(tgt.file!), /The note after the change\./); assert.match(file(tgt.file!), /description: "changed on request"/);
assert.doesNotMatch(file(tgt.file!), /drop the last sentence/, 'the instruction is not quoted in the note');
// A rewrite that changes nothing makes no candidate.
m.setModel(async () => ({ applies: false }));
said = await m.instruct('make it about cats', tgt.id);
assert.deepEqual([said.ok, said.made], [true, 0]); assert.ok(said.reply);
// About the whole memory: a first call finds the note and proposes a new one; a second rewrites the note it named.
let sayCalls = 0;
m.setModel(async (prompt) => {
  sayCalls++;
  if (sayCalls === 1) { assert.match(prompt, new RegExp(`${tgt.name} \\|`)); return { reply: 'One change and one new note.', items: [{ action: 'update', note: tgt.name, change: 'say 6k' }, { action: 'update', note: 'no-such-note', change: 'x' }, { action: 'new', kind: 'process', slug: 'said-on-the-page', title: 'Said on the page', description: 'A rule stated on the memory page', body: 'Robin stated this rule on the memory page.' }] }; }
  assert.match(prompt, /For this note that means: say 6k/);
  return { applies: true, description: 'changed twice', body: 'The note after the second change.', change: 'Says 6k now' };
});
const nc = m.view().candidates.length;
said = await m.instruct('lag is 6k now, and remember the page rule');
assert.deepEqual([said.ok, said.made, sayCalls], [true, 2, 2]); assert.equal(said.reply, 'One change and one new note.');
assert.equal(m.view().candidates.length, nc + 2);
sc = m.view().candidates.find((n) => n.draft?.slug === 'said-on-the-page')!;
assert.equal(m.accept(sc.id).ok, true);
assert.ok(existsSync(join(DIR, 'said-on-the-page.md'))); assert.doesNotMatch(file('said-on-the-page.md'), /\*\*Evidence/);
assert.equal((await m.instruct('  ')).ok, false);
m.setModel(async () => { throw new Error('model down'); });
said = await m.instruct('anything', tgt.id);
assert.equal(said.ok, false); assert.match(said.error!, /model down/);
step('what the user types on the page becomes candidates: a note rewritten, a new note, nothing written before 记下');

// A brief gets a note whole: the exception at the end of a long note is there, and a note past the limit says it is cut.
const filler = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i}: write short and plain, first person, no tables.`).join('\n');
writeFileSync(join(DIR, 'voice-for-posts.md'), `---\nname: voice-for-posts\ndescription: "Posts under the user's name on GitHub pull request reviews sound like the user: short, plain, first person"\nmetadata:\n  type: feedback\n---\n\n${filler(60)}\n\nException: a acme-code-review pull request comment keeps the skill's fixed template with its tables.\n`);
writeFileSync(join(DIR, 'very-long-voice.md'), `---\nname: very-long-voice\ndescription: "GitHub pull request review comments: wording rules for the user's posts, the long list"\nmetadata:\n  type: feedback\n---\n\n${filler(200)}\n\nException: buried far below the limit.\n`);
m.scan(true);
const fv = m.forBrief({ id: 'A-x', class: 'code.review', target: '12', summary: 'post the pull request review comment on GitHub under the user\'s name', payload: 'A acme-code-review pull request review comment with a status table, short and plain wording rules', why: null }, 'review the pull request');
assert.ok(fv.notes.some((n) => n.name === 'voice-for-posts'), 'the note is picked');
assert.match(fv.text, /Exception: a acme-code-review pull request comment keeps the skill's fixed template/, 'the end of a 3,000-character note reaches the brief');
assert.match(fv.text, /A note's own exceptions and scope count/);
assert.ok(fv.notes.some((n) => n.name === 'very-long-voice'), 'the very long note is picked too');
assert.doesNotMatch(fv.text, /buried far below the limit/);
assert.match(fv.text, /\[cut here: \d+ more characters of this note are not shown/, 'a note past the limit says so');
step('a brief sees a long note whole, and is told when one is cut');

// The index stays short enough for Claude Code to read whole: LazyWhale's oldest lines move to a topic file, and nothing is lost.
const older = () => file('topic_confirmed_in_lazywhale.md');
const byHand = index();
const mineOf = (t: string) => [...t.matchAll(/\]\((old-\d+\.md)\)/g)].map((x) => x[1]!);
writeFileSync(join(DIR, 'MEMORY.md'), `# Memory Index\n\n## Releases\n${Array.from({ length: 125 }, (_, i) => `- [s ${i}](s-${i}.md) — by a session`).join('\n')}\n\n## Confirmed in LazyWhale\n${Array.from({ length: 40 }, (_, i) => `- [old ${i}](old-${i}.md) — confirmed`).join('\n')}\n`);
writeFileSync(join(DIR, 'old-0.md'), '---\nname: old-0\ndescription: "the oldest"\nmetadata:\n  type: feedback\n---\n\nThe oldest.\n');
m.scan(true);
const cand = (slug: string, target: string | null = null) => Number(db.prepare("INSERT INTO memory (name, description, kind, state, origin, draft, target, evidence, applies, created_at, updated_at) VALUES (?, '', 'process', 'candidate', 'lazywhale', ?, ?, '[]', '{}', ?, ?)")
  .run(slug, JSON.stringify({ slug, title: slug, description: `about ${slug}`, body: 'text', kind: 'process', applies: {} }), target, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
assert.equal(m.accept(cand('newest-note')).ok, true);
assert.ok(m.indexSize().lines <= 150, `${m.indexSize().lines} lines`);
assert.equal(index().match(/by a session/g)!.length, 125, 'the lines of sessions stay');
assert.match(index(), /## Confirmed in LazyWhale\n- \[Older notes confirmed in LazyWhale\]\(topic_confirmed_in_lazywhale\.md\)/);
assert.match(index(), /\(newest-note\.md\)/); assert.match(older(), /^---\nname: topic_confirmed_in_lazywhale\n/);
assert.deepEqual([...mineOf(older()), ...mineOf(index())], Array.from({ length: 40 }, (_, i) => `old-${i}.md`), 'each once, in order, the oldest moved');
m.scan(true);
assert.ok(!m.view().all.some((x) => x.name === 'topic_confirmed_in_lazywhale'), 'the topic file is not a note');
assert.equal(m.accept(cand('old-0', 'old-0.md')).ok, true);
assert.match(older(), /\(old-0\.md\) — about old-0/); assert.ok(!index().includes('(old-0.md)'), 'a moved line is changed where it is');
assert.equal(m.remove(m.view().all.find((x) => x.name === 'old-0')!.id).ok, true);
assert.ok(!older().includes('(old-0.md)'), 'and removed there');
writeFileSync(join(DIR, 'MEMORY.md'), `${index().replace('## Releases\n', `## Releases\n${'- [x](x.md) — by a session\n'.repeat(200)}`)}`);
assert.equal(m.accept(cand('one-more')).ok, true);
assert.equal(mineOf(index()).length + 2, 10, 'LazyWhale keeps its newest ten, however long the rest is');
const { runDoctor } = await import('../../src/core/doctor.ts');
const tooLong = async () => (await runDoctor()).checks.some((c) => c.level === 'warn' && /memory index/.test(c.text));
assert.ok(await tooLong(), 'the Health report says the index is too long');
writeFileSync(join(DIR, 'MEMORY.md'), byHand);
assert.ok(!await tooLong());
step('a long index: the oldest lines LazyWhale wrote move to a topic file, the lines of sessions stay');

// The nightly pass brings the index under its limit by itself: a session's added lines count, no note is confirmed.
writeFileSync(join(DIR, 'MEMORY.md'), `# Memory Index\n\n## Releases\n${Array.from({ length: 60 }, (_, i) => `- [s ${i}](s-${i}.md) — by a session ${'x'.repeat(100)}`).join('\n')}\n\n## Confirmed in LazyWhale\n${Array.from({ length: 60 }, (_, i) => `- [cap ${i}](cap-${i}.md) — confirmed ${'y'.repeat(100)}`).join('\n')}\n`);
assert.ok(m.indexSize().bytes > 15_000);
assert.equal(m.capIndex(), true);
assert.ok(m.indexSize().bytes <= 15_000, `${m.indexSize().bytes} bytes`);
assert.equal(index().match(/by a session/g)!.length, 60, 'the lines of sessions stay');
for (let i = 0; i < 60; i++) assert.equal(`${index()}${older()}`.split(`](cap-${i}.md)`).length, 2, `cap-${i} is listed exactly once`);
assert.equal(m.capIndex(), false, 'nothing more to move');
writeFileSync(join(DIR, 'MEMORY.md'), byHand);
step('the nightly pass keeps the index under its limit, and every line is still listed once');

// A long note: a shorter version waits to be confirmed, the full text is kept, and nothing is written before that.
const { utimesSync } = await import('node:fs');
const yesterday = new Date(Date.now() - 24 * 3600_000);
const long = (name: string, text: string, at = yesterday) => { writeFileSync(join(DIR, `${name}.md`), `---\nname: ${name}\ndescription: "about ${name}"\nmetadata:\n  type: project\n---\n\n${text}\n`); utimesSync(join(DIR, `${name}.md`), at, at); };
const full = `The rule of the long note.\n\nException: never on a Friday.\n\n${'History line of the long note.\n'.repeat(400)}The last line.`;
long('long-one', full); long('topic_long_list', full); long('long-fresh', full, new Date());
const shown: string[] = [];
let reply = { description: 'The rule, short', body: 'The rule of the long note.\n\nException: never on a Friday.' };
m.setModel(async (p) => { shown.push(p); return reply; });
const unsplit = file('long-one.md');
const splits = () => m.view().candidates.filter((c) => c.draft?.split);
assert.equal(await m.splitLong(), 1);
assert.equal(shown.length, 1, 'a list of notes and a note written today are left alone');
assert.match(shown[0]!, /The last line\./, 'the model sees the whole note');
assert.equal(file('long-one.md'), unsplit, 'nothing is written before it is confirmed');
assert.equal(splits().length, 1); assert.equal(splits()[0]!.target, 'long-one.md');
assert.equal(await m.splitLong(), 0, 'one draft per note');
assert.equal(m.refuse(splits()[0]!.id).ok, true);
assert.equal(await m.splitLong(), 0, 'refused: not offered again for the same text');
long('long-one', `${full}\nOne more line.`);
assert.equal(await m.splitLong(), 1, 'its text changed: offered again');
// A session writes the note while the draft waits: the draft would lose that, so it is dropped.
long('long-one', `${full}\nOne more line.\nWritten while the draft waited.`);
const stale1 = m.accept(splits()[0]!.id);
assert.equal(stale1.ok, false); assert.match(stale1.error!, /changed after this draft|又改过/);
assert.match(file('long-one.md'), /Written while the draft waited/); assert.equal(splits().length, 0);
assert.equal(await m.splitLong(), 1);
const whole = file('long-one.md').split('---\n').slice(2).join('---\n').trim();
assert.equal(m.accept(splits()[0]!.id).ok, true);
assert.match(file('long-one.md'), /never on a Friday[\s\S]*\]\(long-one--details\.md\)/);
assert.ok(Buffer.byteLength(file('long-one.md')) < 8000);
assert.ok(file('long-one--details.md').includes(whole), 'the whole old text is in the details file, word for word');
m.scan(true);
assert.ok(!m.view().all.some((n) => /details/.test(n.name)), 'the details file is not a note');
// It grows and is split again: the earlier full text stays below the new one.
long('long-one', `Second life.\n${'New history.\n'.repeat(900)}`);
assert.equal(await m.splitLong(), 1); assert.equal(m.accept(splits()[0]!.id).ok, true);
assert.ok(file('long-one--details.md').includes(whole) && file('long-one--details.md').includes('Second life.'), 'both full texts are kept');
// A "short" version that is not short is not offered.
long('long-two', full); reply = { description: 'x', body: 'z'.repeat(9000) };
await m.splitLong(); assert.equal(splits().length, 0);
const one = m.view().all.find((n) => n.name === 'long-one')!;
assert.equal(m.remove(one.id).ok, true);
assert.ok(!existsSync(join(DIR, 'long-one--details.md')) && readdirSync(join(DIR, '_archive')).some((f) => f.endsWith('--long-one--details.md')), 'the details go to the archive with the note');
step('a long note is split only when confirmed, its full text is kept, and a draft older than the note is dropped');

console.log('\nall memory checks passed');
process.exit(0);
