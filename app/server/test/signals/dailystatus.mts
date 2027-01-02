// needs: {"config":{"signals":{"notify":false,"jiraSite":"example.atlassian.net"},"status":{"repoAliases":{"web-platform":"fp"},"areas":[{"id":"prod","label":"Production issues","projects":["INC","OPS"]},{"id":"app","label":"App","projects":["APP"]},{"id":"qa","label":"QA","projects":["QA"]}]}}}
/*
 * The daily status (app/server/src/plugins/daily-status/dailyStatus.ts) on a throwaway data folder, with a stand-in writer instead of Claude:
 * 1. Local days: a date's midnight, the day before and after, across a month end.
 * 2. A finished day is what got done; today is what is open, by whose move it is (a card or question makes it yours).
 * 3. When: the first day (yesterday) at once; then yesterday's at 08:00, not before, replacing its "open" file; a missed
 *    day within 7 days, never before the first file; off: nothing; a failure waits 30 minutes.
 * 4. Today: written when there is none; again after 30 minutes only when something is new; after 10 when a card or
 *    question arrived (the change feed); the tab refreshes it when older than 10 minutes and something is new.
 * 5. What the model returns is checked against the records: unknown tasks dropped, URLs not in the records dropped,
 *    chips get kind and label from the URL, a Jira key the records name gets a ticket chip, LazyWhale's own ids do not.
 * 6. The file: one per day under agents/daily-status, schema + version, mode 600; pages newest first; the calendar
 *    index; a file from a newer LazyWhale or a broken one is skipped and never overwritten; an empty day costs no call.
 * 7. Settings: dailyStatusAt is 8 by default; the old evening key is dropped.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false LAZYWHALE_CONFIG=<file with {"signals":{"notify":false}}> npx tsx app/server/test/signals/dailystatus.mts
 */
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, kv } = await import('../../src/db.ts');
// An older LazyWhale stored the evening hour; it must not come back.
kv.set('settings', { lang: 'en', dailyStatus: true, dailyStatusHour: 20 });
const { setSettings, getSettings } = await import('../../src/settings.ts');
const { changed } = await import('../../src/bus.ts');
const ds = await import('../../src/plugins/daily-status/dailyStatus.ts');
// Never the real Jira: priorities come from stand-ins below.
ds._setLookup(async () => new Map());
const { DAILY_STATUS_SCHEMA, DAILY_STATUS_VERSION } = await import('@ws/shared');
const local = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const M = 60_000;

// 7.
assert.equal(getSettings().dailyStatusAt, 8, '8 a.m. by default');
assert.ok(!('dailyStatusHour' in getSettings()), 'the old key is dropped');
assert.equal(getSettings().dailyStatus, true, 'on by default');

// 1.
assert.equal(ds.dayOf(local(2026, 11, 18, 23, 59)), '2026-11-18');
assert.equal(ds.addDays('2026-11-30', 1), '2026-12-01');
assert.equal(ds.addDays('2026-03-01', -1), '2026-02-28');
assert.equal(ds.startOf('2026-11-18'), local(2026, 11, 18, 0));

// Records: M-1 opened and closed on the 17th with a PR; M-2 running with a Jira key and a Slack link; M-3 waits on others.
const iso = (ms: number) => new Date(ms).toISOString();
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at, closed_at, summary) VALUES ('M-1', 1, 'Cache review', 'g', 'pr-review', 'done', ?, ?, ?, 'Approved fp#12')")
  .run(iso(local(2026, 11, 17, 9)), iso(local(2026, 11, 17, 15)), iso(local(2026, 11, 17, 15)));
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-2', 2, 'MySQL upgrade', 'g', 'own-fix', 'running', ?, ?)")
  .run(iso(local(2026, 11, 10, 9)), iso(local(2026, 11, 17, 12)));
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-3', 3, 'Release check', 'g', 'own-fix', 'sleeping', ?, ?)")
  .run(iso(local(2026, 11, 10, 9)), iso(local(2026, 11, 17, 12)));
const ev = (task: string, kind: string, title: string, at: number, url: string | null = null, next: string | null = null, owner: string | null = null) =>
  db.prepare('INSERT INTO events (task, kind, title, text, url, next, owner, at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)').run(task, kind, title, url, next, owner, iso(at));
const card = (id: string, n: number, task: string, summary: string, at: number) =>
  db.prepare(`INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at)
    VALUES (?, ?, ?, 'Bash', 'git.push', 'x', ?, '{}', ?, 'L0', 'L0', 0, 'held', 'pending', ?)`).run(id, n, task, summary, `fp-${id}`, iso(at));
const PR = 'https://github.com/acme/web-platform/pull/12';
const SLACK = 'https://example.slack.com/archives/C1/p123';
ev('M-1', 'action', 'A-7 you approved it: approve PR 12', local(2026, 11, 17, 14), PR);
ev('M-1', 'resource', 'worktree /tmp/x', local(2026, 11, 17, 13));
ev('M-2', 'progress', 'Scoped APP-2003 for the fp changes', local(2026, 11, 17, 11), SLACK, 'Approve the plan', 'you');
ev('M-2', 'progress', 'On the 16th', local(2026, 11, 16, 11));
ev('M-3', 'progress', 'Waiting for the land', local(2026, 11, 16, 12), null, 'Mila lands the PRs', 'others');

// 2.
const day17 = ds.facts(local(2026, 11, 17, 0), local(2026, 11, 18, 0), 'done');
assert.match(day17.text, /Tasks opened:\n- M-1 Cache review \(pr-review\)/);
assert.match(day17.text, /Tasks closed:\n- M-1 Cache review: done — Approved fp#12/);
assert.ok(day17.text.includes(`(${PR})`));
assert.ok(!/Open now/.test(day17.text), 'a finished day has no "open now"');
assert.ok(!/worktree \/tmp\/x/.test(day17.text), 'resources are left out');
assert.ok(!/On the 16th/.test(day17.text), 'only the day');
assert.equal(day17.count, 4, 'two events, M-1 opened, M-1 closed');
card('A-9', 9, 'M-3', 'push the fix', local(2026, 11, 17, 16));
const open17 = ds.facts(local(2026, 11, 17, 0), local(2026, 11, 17, 18), 'open');
assert.match(open17.text, /Open now[^\n]*\n- M-2 MySQL upgrade: running; latest: Scoped APP-2003 for the fp changes; next: Approve the plan \(you\)/);
assert.match(open17.text, /- M-3 Release check: sleeping; latest: Waiting for the land; next: Mila lands the PRs \(others\); waiting for the user: card A-9: push the fix/);
assert.ok(!/M-1 Cache review:/.test(open17.text.split('What happened')[0]!), 'a closed task is not open');
assert.match(open17.text, /What happened today, by task:/);

// 5.
assert.deepEqual(ds.linkOf(PR), { kind: 'pr', label: 'fp #12', url: PR }, 'a short repo name from status.repoAliases');
assert.deepEqual(ds.linkOf('https://example.atlassian.net/browse/APP-1'), { kind: 'ticket', label: 'APP-1', url: 'https://example.atlassian.net/browse/APP-1' });
assert.equal(ds.linkOf('https://example.atlassian.net/wiki/spaces/X/pages/1').kind, 'doc');
assert.equal(ds.linkOf(SLACK).kind, 'slack');
assert.equal(ds.linkOf('https://claude.ai/artifact/abc').kind, 'page');
assert.deepEqual(ds.linkOf('https://example.com/a'), { kind: 'link', label: 'example.com', url: 'https://example.com/a' });
const done = ds.normalize({
  headline: '  Approved the cache PR.  ',
  items: [
    { task: 'M-1', title: 'Cache review', text: 'Approved PR 12 (A-7) and APP-999.', urls: [PR, `${PR}.`, 'https://github.com/made/up/pull/1'] },
    { task: 'M-404', title: 'Scoped APP-2003', text: '', urls: [SLACK] },
  ],
}, day17.text, 'done');
assert.equal(done.headline, 'Approved the cache PR.');
assert.deepEqual(done.items.map((i) => i.section), ['done', 'done']);
assert.equal(done.items[0]!.owner, undefined, 'a done item has no owner');
assert.deepEqual(done.items.find((i) => i.task === 'M-1')!.links, [{ kind: 'pr', label: 'fp #12', url: PR }], 'a made-up URL is dropped, a repeated one kept once; A-7 and APP-999 get no chip');
const fpItem = done.items.find((i) => i.ticket === 'APP-2003')!;
assert.deepEqual(fpItem.links.map((l) => [l.kind, l.label]), [['ticket', 'APP-2003'], ['slack', 'Slack']], 'tickets first, then Slack');
assert.equal(fpItem.task, null, 'an unknown task is dropped');
assert.equal(fpItem.area, 'app');
assert.deepEqual(done.items.map((i) => i.area), ['app', 'other'], 'by area: App before Other');
const open = ds.normalize({
  headline: 'Two things wait on you.',
  items: [
    { owner: 'others', task: 'M-2', title: 'MySQL plan', text: 'Waiting for review.', urls: [] },
    { owner: 'nobody', task: '', title: 'Something', text: 'x', urls: [] },
    { owner: 'claude', task: 'M-3', title: 'Release check', text: 'Push waiting.', urls: [] },
  ],
}, open17.text, 'open');
assert.deepEqual(open.items.map((i) => [i.task, i.owner]), [['M-3', 'you'], [null, 'claude'], ['M-2', 'others']],
  'a task with a card waiting is yours; an unknown owner is claude; sorted you, claude, others');
assert.ok(open.items.every((i) => i.section === 'open'));

// Areas and priority: a task's source ticket, area order, the project's place in its area, Jira priority, whose move.
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at, source_key) VALUES ('M-4', 4, 'Oncall alert', 'g', 'triage', 'running', ?, ?, 'jira:OPS-5')").run(iso(local(2026, 11, 10, 9)), iso(local(2026, 11, 10, 9)));
const recs = `${open17.text}\nINC-7 INC-8 QA-3 APP-4`;
const mixed = ds.normalize({ headline: 'h', items: [
  { owner: 'claude', task: '', title: 'QA thing QA-3', text: '', urls: [] },
  { owner: 'claude', task: '', title: 'Feature APP-4', text: '', urls: [] },
  { owner: 'others', task: 'M-4', title: 'Oncall alert', text: '', urls: [] },
  { owner: 'claude', task: '', title: 'Low INC-8', text: '', urls: [] },
  { owner: 'claude', task: '', title: 'High INC-7', text: '', urls: [] },
  { owner: 'you', task: '', title: 'No ticket', text: '', urls: [] },
] }, recs, 'open');
assert.equal(mixed.items.find((i) => i.task === 'M-4')!.ticket, 'OPS-5', "the task's own ticket");
assert.equal(mixed.items.find((i) => i.task === 'M-4')!.links[0]!.label, 'OPS-5', 'and its chip');
assert.deepEqual(mixed.items.map((i) => i.ticket), ['INC-8', 'INC-7', 'OPS-5', 'APP-4', 'QA-3', null], 'production (INC before OPS), App, QA, then Other');
ds._setLookup(async () => new Map([['INC-7', { name: 'High', rank: 2 }], ['INC-8', { name: 'Low', rank: 4 }]]));
const ranked = await ds.prioritize(mixed.items);
assert.deepEqual(ranked.map((i) => i.ticket), ['INC-7', 'INC-8', 'OPS-5', 'APP-4', 'QA-3', null], 'a High ticket before a Low one');
assert.equal(ranked[0]!.priority, 'High');
// Acme's Jira names priorities P0, P1, P1.5, P2: P1.5 ranks above P2.
ds._setLookup(async () => new Map([['INC-7', { name: 'P2', rank: 10 }], ['INC-8', { name: 'P1.5', rank: 11 }]]));
assert.deepEqual((await ds.prioritize(mixed.items)).slice(0, 2).map((i) => [i.ticket, i.priority]), [['INC-8', 'P1.5'], ['INC-7', 'P2']], 'P1.5 before P2');
const { priorityRank, urgentPriority } = await import('@ws/shared');
assert.deepEqual(['Highest', 'High', 'P0', 'P1', 'P1.5', 'P2', 'Medium', 'whatever'].map(priorityRank), [1, 2, 1, 2, 2.5, 3, 3, 50]);
assert.deepEqual(['P1.5', 'P2', 'High', 'Medium'].map(urgentPriority), [true, false, true, false]);
ds._setLookup(async () => { throw new Error('no Jira token'); });
assert.deepEqual((await ds.prioritize(mixed.items.map((i) => ({ ...i, priority: null })))).map((i) => i.ticket), ['INC-8', 'INC-7', 'OPS-5', 'APP-4', 'QA-3', null], 'without Jira the area order stands');
ds._setLookup(async () => new Map());
assert.deepEqual(ds.view().areas.map((a) => a.id), ['prod', 'app', 'qa', 'other']);

// 3. + 6.
const calls: { p: string; mode: string }[] = [];
const writer = async (p: string, mode: string) => {
  calls.push({ p, mode });
  return mode === 'done'
    ? { headline: 'Approved the cache PR.', items: [{ task: 'M-1', title: 'Cache review', text: 'Approved PR 12.', urls: [PR] }] }
    : { headline: 'One push waits on you.', items: [{ owner: 'claude', task: 'M-3', title: 'Release check', text: 'Push waiting.', urls: [] }] };
};
const morning18 = local(2026, 11, 18, 6, 30);
assert.deepEqual(ds.due(morning18), { date: '2026-11-17', by: 'first' }, 'the first one at once, before 08:00 too');
const first = await ds.tick(writer, morning18);
assert.equal(first?.date, '2026-11-17');
assert.equal(first?.complete, true);
assert.equal(calls[0]!.mode, 'done');
assert.match(calls[0]!.p, /Write what the user got done on Tuesday, November 17, 2026/);
assert.match(calls[0]!.p, /Write in English\./);
assert.match(calls[0]!.p, /write in the first person as the user \("I approved…", "waiting on me"; 我 in Chinese\) and never name the user/);
const file = join(ds.dir(), '2026-11-17.json');
const stored = JSON.parse(readFileSync(file, 'utf8'));
assert.equal(stored.schema, DAILY_STATUS_SCHEMA);
assert.equal(stored.version, DAILY_STATUS_VERSION);
assert.equal(stored.records, 4);
assert.equal(statSync(file).mode & 0o777, 0o600);
assert.ok(!readdirSync(ds.dir()).some((x) => x.endsWith('.tmp')), 'no temp file left');

// 4. Today: none yet. The timer writes only in work hours, at most once an hour, and only when something is new.
assert.equal(ds.due(morning18), null);
assert.equal(ds.todayDue(morning18), false, 'not before work hours (06:30)');
const nine = local(2026, 11, 18, 9, 0);
assert.equal(ds.todayDue(nine), true, 'work hours and no today yet');
const t1 = await ds.tick(writer, nine);
assert.equal(t1?.date, '2026-11-18');
assert.equal(t1?.complete, false);
assert.equal(calls[1]!.mode, 'open');
assert.match(calls[1]!.p, /Write where the user's work stands right now \(Wednesday, November 18, 2026/);
assert.deepEqual(t1?.items.map((i) => [i.task, i.owner]), [['M-3', 'you']], 'the card makes it yours');
assert.equal(ds.todayDue(nine + 70 * M), false, 'nothing new: no rewrite, however long it has been');
ev('M-2', 'progress', 'Plan approved', nine + 41 * M);
assert.equal(ds.todayDue(nine + 42 * M), false, 'something new, but the file is not an hour old');
assert.equal(ds.todayDue(nine + 61 * M), true, 'something new and an hour passed');
assert.equal(ds.todayStale(nine + 5 * M), false, 'the tab: fresher than 10 minutes');
assert.equal(ds.todayStale(nine + 42 * M), true, 'the tab: older than 10 minutes and something new');
const at2 = nine + 61 * M;
await ds.tick(writer, at2);
// A card arrives: it is on the page by itself, so it does not hurry the timer; opening the tab still refreshes.
card('A-10', 10, 'M-2', 'push the plan', at2 + 2 * M);
changed('actions');
assert.equal(ds.todayDue(at2 + 12 * M), false, 'a card does not hurry the timer');
assert.equal(ds.todayStale(at2 + 12 * M), true, 'the tab sees it');
assert.equal(ds.todayDue(local(2026, 11, 18, 21, 30)), false, 'not at night, whatever is new');
assert.equal(ds.todayDue(local(2026, 11, 21, 11, 0)), false, 'not at the weekend');

// The morning run turns yesterday's "open" file into what got done.
assert.equal(ds.due(local(2026, 11, 19, 7, 59)), null, 'not before 08:00');
assert.equal(ds.readDay('2026-11-18')?.complete, false);
assert.deepEqual(ds.due(local(2026, 11, 19, 8, 0)), { date: '2026-11-18', by: 'schedule' });
await ds.tick(writer, local(2026, 11, 19, 8, 0));
const final18 = ds.readDay('2026-11-18')!;
assert.equal(final18.complete, true);
assert.deepEqual(final18.items.map((i) => i.section), ['done']);
assert.equal(ds.due(local(2026, 11, 19, 20, 0)), null, 'done for the day');
assert.throws(() => ds.writeOnRequest('2026-11-20', writer, local(2026, 11, 19, 9)), /Only today/);

// LazyWhale off for three days: the missed days come one by one, never before the first file.
const back = local(2026, 11, 23, 9);
const order: string[] = [];
const callsBefore = calls.length;
for (let i = 0; i < 6; i++) { const d = ds.due(back); if (!d) break; order.push(d.date); await ds.tick(writer, back); }
assert.deepEqual(order, ['2026-11-22', '2026-11-21', '2026-11-20', '2026-11-19']);
assert.ok(!ds.readDay('2026-11-16'), 'nothing before the first file');
assert.equal(calls.length, callsBefore, 'the missed days had no records: no Claude call');
assert.equal(ds.readDay('2026-11-21')!.headline, 'Nothing was recorded on this day.');

// A failure waits 30 minutes.
setSettings({ dailyStatusAt: 9 });
const failing = async () => { throw new Error('claude down'); };
const at24 = local(2026, 11, 24, 9, 5);
ev('M-2', 'progress', 'More work', local(2026, 11, 23, 15));
await assert.rejects(() => ds.tick(failing, at24), /claude down/);
assert.equal(ds.due(at24 + 10 * M), null, 'not again within 30 minutes');
assert.deepEqual(ds.due(at24 + 31 * M)?.date, '2026-11-23');
await ds.tick(writer, at24 + 31 * M);

// Pages, the index, a newer or broken file.
writeFileSync(join(ds.dir(), '2026-11-15.json'), JSON.stringify({ schema: DAILY_STATUS_SCHEMA, version: 99, date: '2026-11-15', items: [] }));
writeFileSync(join(ds.dir(), '2026-11-14.json'), '{ broken');
mkdirSync(join(ds.dir(), 'notes'), { recursive: true });
const p1 = ds.view(undefined, 3, local(2026, 11, 24, 12));
assert.equal(p1.today, '2026-11-24');
assert.deepEqual(p1.days.map((d) => d.date), ['2026-11-23', '2026-11-22', '2026-11-21']);
assert.equal(p1.next, '2026-11-21');
const p2 = ds.view(p1.next!, 3);
assert.deepEqual(p2.days.map((d) => d.date), ['2026-11-20', '2026-11-19', '2026-11-18']);
const p3 = ds.view(p2.next!, 3);
assert.deepEqual(p3.days.map((d) => d.date), ['2026-11-17'], 'the newer and the broken file are skipped');
assert.equal(p3.next, null);
assert.throws(() => ds.writeOnRequest('2026-11-15', writer, local(2026, 11, 24, 12)), /newer LazyWhale/);
const idx = ds.index();
assert.equal(idx.length, 7);
assert.deepEqual((({ done: d, open: o }) => ({ d, o }))(idx.find((d) => d.date === '2026-11-17')!), { d: 1, o: 0 });

// Off: no timer; the tab and Refresh still work.
setSettings({ dailyStatus: false });
assert.equal(ds.due(local(2026, 11, 30, 12)), null);
assert.equal(ds.todayDue(local(2026, 11, 30, 12)), false);
assert.equal(ds.view().enabled, false);
setSettings({ dailyStatusAt: 25 });
assert.equal(getSettings().dailyStatusAt, 9, 'an hour outside 0-23 is ignored');

console.log('dailystatus: all passed');
process.exit(0);
