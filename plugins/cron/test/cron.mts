// needs: {"claude":"fake","env":{"LAZYWHALE_RUNNING":"0"}}
/*
 * Automations (plugins/cron, in the extension host beside this process), on a throwaway data folder. No session starts
 * (LAZYWHALE_RUNNING=0 keeps every run's task queued), a stand-in answers for the model and nothing is sent:
 * 1. The expression: fields, ranges, steps, names, aliases, errors; a day matches either the day of month or the day of
 *    week when both are set; the next run across a month end, a leap day and both daylight-saving changes; the
 *    schedule in words.
 * 2. The scheduler: a draft never runs; turning it on sets the next time from now; a due time starts one run (a task,
 *    put first in line, tagged cron) and two ticks at once still start one; a time missed by too much is recorded as
 *    missed, a slightly late one still runs; a paused job does not run and, turned on again, does not catch up.
 * 3. Overlap: skip records a skipped run while the last one is open; replace drops the open one and starts.
 * 4. Dry runs through the hook endpoint (POST /api/hooks/PreToolUse): the gate refuses an outward write and
 *    propose_action from a dry run's session with what to do instead, and makes no card; a read is allowed; the same
 *    write from a real run is held as a card.
 * 5. The card: a draft whose dry run is done waits under Your call; a change to what a run does takes it away; on.
 *    The latest dry run of a draft is kept (no cleanup time); once the job is on it is cleaned up, and a dry run whose
 *    cleanup stopped on its own local commit is cleaned up anyway.
 * 7. The plugin's process is killed: its cards stay, a dry run still may send nothing, a run finds its task again, and
 *    a coming time worked out with another clock is worked out again.
 * 6. The routes: you make, change, run and switch jobs; a draft cannot run for real; a session (MCP) makes a draft
 *    with a dry run, cannot turn it on, and a change to an approved job's goal puts it back to draft; bad schedules
 *    are refused with the reason; a wrong secret is refused.
 * 8. Your own words: what the model makes of them comes back without being saved; a time it got wrong is no time; a
 *    change keeps the rest; words it makes nothing of give a question; a model that does not answer is an error.
 * 9. Said to LazyWhale, on the tab or in the chat (automation.ts): it asks for what is missing and makes nothing until
 *    then; the answer is read with what was said before; then a draft is made and tried. A new time leaves one that is
 *    on as it is; a change to what it does makes it a draft again.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-cron LAZYWHALE_RUNNING=0 LAZYWHALE_CLAUDE=<temp>/fake-claude LAZYWHALE_CONFIG=<file with {"signals":{"notify":false}}> npx tsx plugins/cron/test/cron.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
if (process.env.LAZYWHALE_RUNNING !== '0') throw new Error('run with LAZYWHALE_RUNNING=0 so no run starts a session');
if (!process.env.LAZYWHALE_CLAUDE?.endsWith('/fake-claude')) throw new Error('run with LAZYWHALE_CLAUDE set to a fake-claude path');
// Daylight saving needs a zone that has it.
process.env.TZ = 'America/Chicago';

const shared = await import('@ws/shared');
const { parseCron, nextRun, nextRuns, describeCron } = shared;
const { db, now } = await import('../../../app/server/src/db.ts');
const sessions = await import('../../../app/server/src/sessions.ts');
const tasks = await import('../../../app/server/src/tasks.ts');
const ext = await import('../../../app/server/src/core/extensions.ts');
const host = await import('../../../app/server/src/core/plugins.ts');
await import('../../../app/server/src/core/noOutward.ts');
const { mcpRoutes } = await import('../../../app/server/src/mcpRoutes.ts');
const { pluginRoutes } = await import('../../../app/server/src/core/pluginRoutes.ts');
const { openStore } = await import('../src/store.ts');
const { join } = await import('node:path');
const ID = 'lazywhale.cron';
/** The plugin's own calls, over the process boundary. */
const plug = <T,>(kind: 'command' | 'schedule', name: string, args: unknown = null) => ext.callPlugin(ID, kind, name, args) as Promise<T>;
const runner = {
  tick: () => plug<string[]>('schedule', 'tick'),
  tidyDryRuns: () => plug<string[]>('schedule', 'tidy'),
  turnOn: async (id: string) => { await plug('command', 'op', { id, op: 'on' }); return store.getJob(id); },
  /** The run, or why none started. */
  startRun: (job: { id: string }, kind: 'manual' | 'dry') => plug<{ task: string }>('command', 'op', { id: job.id, op: kind === 'dry' ? 'dry' : 'run' }).catch((e: Error) => e.message),
};
const until = async (f: () => unknown, what: string) => { const end = Date.now() + 8000; while (!(await f())) { if (Date.now() > end) throw new Error(`waited too long: ${what}`); await new Promise((x) => setTimeout(x, 25)); } };
const step = (s: string) => console.log(`ok  ${s}`);

// ---------- 1. the expression ----------
const spec = (e: string) => { const p = parseCron(e); if (!p.ok) throw new Error(`${e}: ${p.error}`); return p.spec; };
const at = (s: string) => new Date(s); // local time, "2026-11-20T10:00"
const local = (d: Date | null) => { if (!d) return null; const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const next = (e: string, from: string) => local(nextRun(spec(e), at(from)));

assert.deepEqual([...spec('*/15 * * * *').minute], [0, 15, 30, 45]);
assert.deepEqual([...spec('0 9-17/4 * * *').hour], [9, 13, 17]);
assert.deepEqual([...spec('0 8 * * MON-FRI').dow].sort(), [1, 2, 3, 4, 5]);
assert.deepEqual([...spec('0 8 * * 7').dow], [0], '7 is Sunday');
assert.deepEqual([...spec('0 0 1 jan,jul *').month], [1, 7]);
assert.deepEqual([...spec('5/20 * * * *').minute], [5, 25, 45]);
assert.equal(shared.normCron('  @daily '), '0 0 * * *');
for (const [bad, why] of [['0 8 * *', /5 fields/], ['60 * * * *', /minute/], ['0 24 * * *', /hour/], ['0 0 0 * *', /day of month/], ['0 0 * 13 *', /month/], ['0 0 * * 8', /day of week/], ['0 0 * * FUN', /day of week/], ['0 5-1 * * *', /backwards/], ['*/0 * * * *', /step/], ['0 0 31 2 *', /never runs/], ['', /5 fields/]] as const) {
  const p = parseCron(bad);
  assert.equal(p.ok, false, `${bad} is refused`);
  if (!p.ok) assert.match(p.error, why, `${bad}: ${p.error}`);
}
assert.equal(next('0 8 * * 1-5', '2026-11-20T08:00'), '2026-11-23T08:00', 'Friday 08:00 exactly: the next is Monday (strictly after)');
assert.equal(next('0 8 * * 1-5', '2026-11-20T07:59'), '2026-11-20T08:00');
assert.equal(next('30 23 31 * *', '2026-11-01T00:00'), '2026-12-31T23:30', 'November has no 31st');
assert.equal(next('0 0 29 2 *', '2026-03-01T00:00'), '2028-02-29T00:00', 'the next leap day');
assert.equal(next('0 12 13 * 5', '2026-11-01T00:00'), '2026-11-06T12:00', 'day of month and day of week both set: either one (Friday the 6th)');
assert.equal(next('0 12 13 * *', '2026-11-01T00:00'), '2026-11-13T12:00');
assert.equal(next('30 2 * * *', '2026-03-07T03:00'), '2026-03-09T02:30', 'spring forward: 02:30 does not exist on 03-08, so that day has no run');
assert.equal(next('0 3 * * *', '2026-03-07T04:00'), '2026-03-08T03:00', 'the hour after the skipped one still runs');
{
  const fall = nextRuns(spec('30 1 * * *'), at('2026-10-31T12:00'), 3).map(local);
  assert.deepEqual(fall, ['2026-11-01T01:30', '2026-11-02T01:30', '2026-11-03T01:30'], 'fall back: the repeated hour runs once');
  const hourly = nextRuns(spec('0 * * * *'), at('2026-10-31T23:30'), 4).map((d) => d.getTime());
  const back = new Date('2026-11-01T07:10:30Z'); // 01:10 for the second time
  for (const e of ['*/5 * * * *', '0 * * * *', '30 1 * * *']) assert.ok(nextRun(spec(e), back)! > back, `${e}: never a time that has passed`);
  assert.equal(nextRun(spec('*/5 * * * *'), back)!.toISOString(), '2026-11-01T08:00:00.000Z', 'the second pass has no runs');
  assert.equal(local(nextRun(spec('30 1 * * *'), new Date('2026-11-01T06:31:00Z'))), '2026-11-02T01:30', 'nor the same time twice');
  const { latestTime } = await import('../src/runner.ts');
  const newest = (e: string, first: string, t: string) => local(new Date(latestTime(e, at(first).toISOString(), at(t))));
  assert.equal(newest('0 8 * * *', '2026-11-21T08:00', '2026-11-23T08:05'), '2026-11-23T08:00', 'off over the weekend: Monday counts, not Saturday');
  assert.equal(newest('0 8 * * *', '2026-11-23T08:00', '2026-11-23T08:05'), '2026-11-23T08:00');
  assert.equal(newest('0 8 1 1 *', '2024-01-01T08:00', '2026-11-23T08:05'), '2026-01-01T08:00');
  assert.equal(newest('* * * * *', '2025-11-23T08:00', '2026-11-23T08:05'), '2026-11-23T08:05', 'a year of minutes');
  assert.ok(hourly.every((t, i) => i === 0 || t > hourly[i - 1]!), 'every next time is later than the one before, across the change');
}
assert.equal(describeCron('0 8 * * 1-5'), 'Weekdays at 08:00');
assert.equal(describeCron('0 8 * * *'), 'Every day at 08:00');
assert.equal(describeCron('30 9 * * 1'), 'Every Monday at 09:30');
assert.equal(describeCron('0 9,17 * * 0,6'), 'Weekends at 09:00 and 17:00');
assert.equal(describeCron('*/15 * * * *'), 'Every 15 minutes');
assert.equal(describeCron('5 * * * *'), 'Every hour at :05');
assert.equal(describeCron('@monthly'), 'Day 1 of every month at 00:00');
assert.equal(describeCron('0 8 1 1 *'), '0 8 1 1 *', 'an uncommon shape stays the expression');
step('1. the expression: fields, errors, next runs across month ends, leap days and daylight saving, the words');

// ---------- the plugin on a test server, with the hook endpoint ----------
const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
await app.register(mcpRoutes);
pluginRoutes(app);
const logs: string[] = [];
ext.loadExtensions({ log: (l, t) => { logs.push(`${l} ${t}`); }, tune: { restartMs: [50] } });
ext.startExtensions();
await until(() => ext.extensionStatus().find((p) => p.id === ID)?.state === 'running', 'the plugin to start');
assert.equal(host.pluginList().find((p) => p.id === ID)?.state, 'running');
// A second connection to the plugin's own database, to read it and to set times.
const store = openStore(join(process.env.LAZYWHALE_DATA!, 'plugins', ID), () => undefined);
const cdb = new (await import('node:sqlite')).DatabaseSync(join(process.env.LAZYWHALE_DATA!, 'plugins', ID, 'cron.db'));
const cards = () => tasks.buildQueue().filter((q) => q.kind === 'cron');
const url = await app.listen({ port: 0, host: '127.0.0.1' });
const post = async (path: string, body: Record<string, unknown> = {}, secret = false) => {
  const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(secret ? { 'x-ws-secret': sessions.hookSecret } : {}) }, body: JSON.stringify(body) });
  return { code: r.status, body: await r.json() as Record<string, unknown> };
};
const cmd = (name: string, args: Record<string, unknown>) => post(`/api/plugins/${ID}/command/${name}`, args);
const tool = (name: string, args: Record<string, unknown>, who: Record<string, unknown>) => post(`/api/mcp/tool/cron_${name}`, { ...who, args }, true);
const taskOf = (id: string) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as { id: string; state: string; tags: string; goal: string; title: string; source_key: string } | undefined;
const runs = (job: string) => store.runsOf(job, 50);
const fake = { name: 'Daily status', schedule: '0 8 * * 1-5', goal: 'Write my daily status from what changed since the last post and post it to my status channel as a draft.' };

// ---------- 2. the scheduler ----------
{
  const job = store.insertJob({ ...fake, template: 'report' }, 'you');
  assert.equal(job.id, 'C-1');
  assert.equal(job.state, 'draft');
  cdb.prepare('UPDATE cron_jobs SET next_at = ? WHERE id = ?').run(new Date(Date.now() - 60_000).toISOString(), job.id);
  assert.deepEqual(await runner.tick(), [], 'a draft never runs, even with a time set');
  const on = (await runner.turnOn(job.id))!;
  assert.equal(on.state, 'on');
  assert.ok(on.next_at && on.next_at > now() && on.approved_at, 'turned on: the next time counts from now');
  // The time comes: one run, whatever happens around it.
  const slot = new Date(Date.now() - 30_000).toISOString();
  cdb.prepare('UPDATE cron_jobs SET next_at = ? WHERE id = ?').run(slot, job.id);
  const [a, b] = await Promise.all([runner.tick(), runner.tick()]);
  const started = [...a!, ...b!];
  assert.equal(started.length, 1, `two ticks at once start one run (${started.join(', ')})`);
  const t = taskOf(started[0]!)!;
  assert.equal(t.state, 'ready', 'the run is a queued task (LAZYWHALE_RUNNING=0 keeps it from starting)');
  assert.ok(JSON.parse(t.tags).includes('cron'), 'tagged cron');
  assert.match(t.goal, /^Write my daily status/);
  assert.match(t.goal, /run #1 of LazyWhale automation C-1 "Daily status"/);
  assert.match(t.goal, /Schedule nothing yourself/);
  assert.match(t.goal, /Call report_done only when nothing of this run waits/);
  assert.equal(t.source_key, 'plugin:lazywhale.cron:C-1:1');
  assert.ok((await import('../../../app/server/src/core/slots.ts')).upNext().includes(t.id), 'put first in line for the next free session slot');
  const r1 = runs(job.id)[0]!;
  assert.deepEqual([r1.kind, r1.outcome, r1.task, r1.slot], ['scheduled', 'started', t.id, slot]);
  assert.ok(store.getJob(job.id)!.next_at! > now(), 'the next time moved on');
  // The same time can never get a second run.
  assert.equal(store.addRun({ job: job.id, kind: 'scheduled', outcome: 'started', task: null, slot, note: null }), false);
  /** The schedule whose newest time is `min` minutes ago. */
  const ago = (min: number, every = 0) => { const d = new Date(Date.now() - min * 60_000); return every ? `${Array.from({ length: 60 / every }, (_, i) => (d.getMinutes() + i * every) % 60).sort((a, b) => a - b).join(',')} * * * *` : `${d.getMinutes()} ${d.getHours()} * * *`; };
  // Missed by far more than the window: recorded, not run.
  const old = new Date(Date.now() - 9 * 3600_000).toISOString();
  cdb.prepare('UPDATE cron_jobs SET next_at = ?, schedule = ? WHERE id = ?').run(old, ago(540), job.id);
  assert.deepEqual(await runner.tick(), []);
  assert.deepEqual([runs(job.id)[0]!.outcome, runs(job.id)[0]!.task], ['missed', null]);
  assert.match(runs(job.id)[0]!.note!, /not running/);
  // A little late (the Mac slept through 08:00 for 40 minutes): it still runs.
  tasks.dropTask(t.id, 'test');
  cdb.prepare('UPDATE cron_jobs SET next_at = ?, schedule = ? WHERE id = ?').run(new Date(Date.now() - 40 * 60_000).toISOString(), ago(40), job.id);
  assert.equal((await runner.tick()).length, 1, 'late by 40 minutes for a daily job: runs');
  cdb.prepare('UPDATE cron_jobs SET schedule = ? WHERE id = ?').run(job.schedule, job.id);
  // An every-10-minutes job 8 minutes late is more than half its gap: missed.
  const often = store.insertJob({ name: 'Often', schedule: '*/10 * * * *', goal: 'x' }, 'you');
  await runner.turnOn(often.id);
  cdb.prepare('UPDATE cron_jobs SET next_at = ?, schedule = ? WHERE id = ?').run(new Date(Date.now() - 8 * 60_000).toISOString(), ago(8, 10), often.id);
  await runner.tick();
  assert.equal(runs(often.id)[0]!.outcome, 'missed', 'late by more than half the gap: missed');
  // Paused: never runs; turned on again, the time counts from now (no catch-up of what passed while paused).
  store.patchJob(often.id, { state: 'paused', next_at: null });
  assert.deepEqual(await runner.tick(), []);
  await runner.turnOn(often.id);
  assert.ok(store.getJob(often.id)!.next_at! > now());
  store.patchJob(often.id, { deleted_at: now(), state: 'paused', next_at: null });
  assert.equal(store.getJob(often.id), undefined, 'a deleted job is gone from the list');
}
step('2. the scheduler: drafts never run, one run per time, missed vs late, paused');

// ---------- 3. overlap ----------
{
  const job = store.getJob('C-1')!;
  const open = runs(job.id).find((r) => r.outcome === 'started' && r.task && taskOf(r.task)!.state === 'ready')!;
  assert.ok(open, 'a run is still open');
  store.patchJob(job.id, { overlap: 'skip' });
  assert.equal(typeof await runner.startRun(store.getJob(job.id)!, 'manual'), 'string', 'skip: no run while the last is open');
  assert.equal(runs(job.id)[0]!.outcome, 'skipped');
  assert.match(runs(job.id)[0]!.note!, new RegExp(open.task!));
  store.patchJob(job.id, { overlap: 'replace' });
  db.exec("CREATE TRIGGER no_new_tasks BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  assert.equal(typeof await runner.startRun(store.getJob(job.id)!, 'manual'), 'string', 'the new run could not be made');
  assert.equal(taskOf(open.task!)!.state, 'ready', 'so the open one goes on');
  db.exec('DROP TRIGGER no_new_tasks');
  const r = await runner.startRun(store.getJob(job.id)!, 'manual');
  assert.ok(typeof r !== 'string' && r.task);
  assert.equal(taskOf(open.task!)!.state, 'dropped', 'replace: the open run was dropped');
  store.patchJob(job.id, { overlap: 'run' });
  const again = await runner.startRun(store.getJob(job.id)!, 'manual');
  assert.ok(typeof again !== 'string', 'run: starts beside the open one');
  // Clean the board for the next steps.
  for (const x of runs(job.id)) if (x.task && taskOf(x.task)!.state === 'ready') tasks.dropTask(x.task, 'test');
}
step('3. overlap: skip, replace, run');

// ---------- 4. dry runs at the gate ----------
const hook = async (session: string, tool: string, input: Record<string, unknown>) => {
  const before = (db.prepare('SELECT MAX(n) AS n FROM actions').get() as { n: number | null }).n ?? 0;
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: session, tool_name: tool, tool_input: input }) });
  const j = await r.json() as { hookSpecificOutput?: { permissionDecisionReason: string } };
  const card = db.prepare("SELECT class, state FROM actions WHERE n > ? AND state = 'pending' ORDER BY n DESC LIMIT 1").get(before) as { class: string } | undefined;
  return { allowed: !j.hookSpecificOutput, reason: j.hookSpecificOutput?.permissionDecisionReason ?? '', card };
};
const session = (task: string, id: string) => { db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, task, '/tmp', 'working', 't', now(), now()); db.prepare("UPDATE tasks SET state = 'running' WHERE id = ?").run(task); };
let dryTask = '';
{
  const job = store.insertJob({ name: 'Weekly note', schedule: '30 9 * * 1', goal: 'Post a short weekly note to the team channel.' }, 'you');
  const r = await runner.startRun(job, 'dry');
  assert.ok(typeof r !== 'string' && r.task);
  dryTask = (r as { task: string }).task;
  assert.match(taskOf(dryTask)!.goal, /DRY RUN/);
  assert.match(taskOf(dryTask)!.goal, /Make no outward write and do not call propose_action/);
  assert.match(taskOf(dryTask)!.title, /trial run/);
  session(dryTask, 'dry-session');
  const slack = { channel_id: 'C123', message: 'hello team' };
  const w = await hook('dry-session', 'mcp__claude_ai_Slack__slack_send_message', slack);
  assert.equal(w.allowed, false);
  assert.match(w.reason, /dry run of automation C-3/);
  assert.equal(w.card, undefined, 'refused, not held: no card');
  const p = await hook('dry-session', 'mcp__lazywhale__propose_action', { action_class: 'chat.post', target: 'C123', content: 'hello', confidence: 0.9 });
  assert.equal(p.allowed, false, 'propose_action is refused in a dry run');
  const push = await hook('dry-session', 'Bash', { command: 'git push origin HEAD:refs/heads/main' });
  assert.equal(push.allowed, false);
  assert.equal(push.card, undefined);
  assert.equal((await hook('dry-session', 'Bash', { command: 'ls -la' })).allowed, true, 'a read runs');
  assert.equal((await hook('dry-session', 'mcp__lazywhale__report_progress', { title: 'x' })).allowed, true, "LazyWhale's own tools run");
  // The same write from a real run: held as a card, as for any task.
  const real = await runner.startRun(store.getJob('C-1')!, 'manual');
  assert.ok(typeof real !== 'string' && real.task);
  session((real as { task: string }).task, 'real-session');
  const held = await hook('real-session', 'mcp__claude_ai_Slack__slack_send_message', slack);
  assert.equal(held.allowed, false);
  assert.equal(held.card?.class, 'chat.post', 'a real run is held as an ordinary card');
  assert.doesNotMatch(held.reason, /dry run/);
  tasks.dropTask((real as { task: string }).task, 'test');
}
step('4. dry runs: the gate refuses writes and propose_action, allows reads; a real run is held as usual');

// ---------- 5. the card ----------
{
  const job = store.getJob('C-3')!;
  const teardownAt = () => (db.prepare('SELECT teardown_at FROM tasks WHERE id = ?').get(dryTask) as { teardown_at: string | null }).teardown_at;
  assert.equal(cards().length, 0, 'no card while the dry run works');
  assert.equal(tasks.reportDone(dryTask, 'Would post to #team: "Weekly note: three PRs merged."'), 'done');
  assert.ok(teardownAt(), 'report_done set a cleanup time, as for any task');
  // The plugin hears that the task ended: its card comes, and the dry run is kept, with no call from here.
  await until(() => cards().length === 1 && !teardownAt(), 'the card');
  const cs = cards();
  assert.equal(cs[0]!.kind, 'cron');
  assert.equal(cs[0]!.task, dryTask);
  assert.match(cs[0]!.body!, /Would post to #team/);
  assert.equal((await plug<{ jobs: { id: string; runs: { summary: string }[] }[] }>('command', 'view')).jobs.find((x) => x.id === job.id)!.runs[0]!.summary, 'Would post to #team: "Weekly note: three PRs merged."', 'the tab shows the output');
  assert.equal(teardownAt(), null, 'the latest dry run of a draft is kept for you to talk to');
  assert.deepEqual(await runner.tidyDryRuns(), [], 'and left alone after that');
  await new Promise((r) => setTimeout(r, 5));
  await plug('command', 'edit', { id: job.id, goal: 'Post a longer weekly note.' });
  await until(() => cards().length === 0, 'what a run does changed: the old dry run no longer counts');
  await plug('command', 'edit', { id: job.id, name: 'Weekly note 2' });
  await runner.turnOn(job.id);
  assert.equal(cards().length, 0, 'on: no card');
  await runner.tidyDryRuns();
  assert.ok(teardownAt(), 'turned on: the dry run is cleaned up after the grace period');
  // Its cleanup stopped on a commit it made to produce the output: a dry run keeps nothing, so that is thrown away.
  db.prepare("UPDATE tasks SET state = 'blocked', teardown_at = NULL WHERE id = ?").run(dryTask);
  assert.deepEqual(await runner.tidyDryRuns(), [dryTask]);
  assert.equal(taskOf(dryTask)!.state, 'archived', 'cleaned up without asking');
}
step('5. the card: a finished dry run waits under Your call until the job changes or is on; dry runs are kept, then cleaned up');

// ---------- 6. the routes ----------
{
  const made = await cmd('create', { name: 'Morning check', schedule: '0 7 * * 1-5', goal: 'Check the overnight alerts.', template: 'nope', overlap: 'weird', tags: ['Ops'] });
  assert.equal(made.code, 200);
  const id = made.body.job as string;
  const j = store.getJob(id)!;
  assert.deepEqual([j.state, j.template, j.overlap, j.created_by, j.tags], ['draft', 'generic', 'run', 'you', '["ops"]'], 'an unknown kind and overlap fall back to the defaults');
  assert.equal((await cmd('create', { name: 'x', schedule: '0 25 * * *', goal: 'y' })).code, 400);
  assert.match(String((await cmd('create', { name: 'x', schedule: '0 25 * * *', goal: 'y' })).body.error), /hour/);
  assert.equal((await cmd('create', { name: '', schedule: '@daily', goal: 'y' })).code, 400);
  assert.equal((await cmd('op', { id, op: 'run' })).code, 409, 'a draft cannot run for real');
  const dry = await cmd('op', { id, op: 'dry' });
  assert.equal(dry.code, 200);
  assert.ok(dry.body.task);
  assert.equal((await cmd('op', { id, op: 'on' })).code, 200);
  assert.equal(store.getJob(id)!.state, 'on');
  assert.equal((await cmd('edit', { id, schedule: '15 7 * * 1-5' })).code, 200);
  assert.equal(new Date(store.getJob(id)!.next_at!).getMinutes(), 15, 'a new schedule sets the next time again');
  assert.equal((await cmd('edit', { id, goal: 'Check the overnight alerts and the queue.' })).code, 200);
  assert.equal(store.getJob(id)!.state, 'on', 'your own change keeps it on');
  assert.equal((await cmd('op', { id, op: 'pause' })).code, 200);
  assert.deepEqual([store.getJob(id)!.state, store.getJob(id)!.next_at], ['paused', null]);
  assert.equal((await cmd('op', { id, op: 'delete' })).code, 200);
  assert.equal(store.getJob(id), undefined);
  assert.equal((await cmd('op', { id: 'C-99', op: 'on' })).code, 404);

  // A session: a draft with a dry run, never on.
  assert.equal((await post('/api/mcp/tool/cron_create', { task: 'M-1', args: { name: 'x', schedule: '@daily', goal: 'y' } })).code, 401, 'MCP calls need the hook secret');
  const fromTask = 'M-1';
  db.prepare('INSERT OR IGNORE INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run(fromTask, 'chat', 'set up a job', 'generic', 'running', now(), now());
  db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('s-m1', fromTask, '/tmp', 'stopped', 't', now(), now());
  const mc = await tool('create', { name: 'Standup notes', schedule: '45 8 * * 1-5', goal: 'Collect what I did yesterday for standup.' }, { session: 's-m1' });
  assert.equal(mc.code, 200);
  assert.match(String(mc.body.text), /as a draft: Weekdays at 08:45/);
  assert.match(String(mc.body.text), /dry run started as M-\d+/);
  const sid = /Created (C-\d+)/.exec(String(mc.body.text))![1]!;
  assert.equal(store.getJob(sid)!.created_by, fromTask);
  assert.ok(runs(sid).some((r) => r.kind === 'dry'), 'its dry run started');
  assert.equal((await tool('create', { name: 'x', schedule: 'every day', goal: 'y' }, { session: 's-m1' })).code, 400);
  const list = await tool('list', {}, {});
  assert.match(String(list.body.text), new RegExp(`${sid} "Standup notes" \\[draft\\]`));
  // You turn it on; a session changes its schedule, then what it does: each puts it back to draft, and it needs you again.
  await runner.turnOn(sid);
  await tool('update', { id: sid, schedule: '50 8 * * 1-5' }, { session: 's-m1' });
  assert.equal(store.getJob(sid)!.state, 'draft', 'a new time needs you again');
  await runner.turnOn(sid);
  const up = await tool('update', { id: sid, goal: 'Collect what I did yesterday and post it to standup.', dry_run: true }, { session: 's-m1' });
  assert.match(String(up.body.text), /back to draft/);
  assert.match(String(up.body.text), /A new dry run started/);
  assert.deepEqual([store.getJob(sid)!.state, store.getJob(sid)!.next_at], ['draft', null]);
  assert.match(store.getJob(sid)!.note!, /M-1/);
  assert.equal((await tool('update', { id: 'C-404' }, { session: 's-m1' })).code, 404);
  // A known session acts for its own task, whatever task its call names.
  db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('s-cron', fromTask, '/tmp', 'stopped', 't', now(), now());
  const other = await tool('create', { name: 'Other', schedule: '@daily', goal: 'Collect the queue.', dry_run: false }, { session: 's-cron', task: 'M-999' });
  const oid = /Created (C-\d+)/.exec(String(other.body.text))![1]!;
  assert.equal(store.getJob(oid)!.created_by, fromTask, 'a session cannot draft a job in another task\'s name');
  const v = await plug<import('@ws/shared').CronView>('command', 'view');
  assert.ok(v.jobs.some((x) => x.id === sid) && v.templates.some((t) => t.id === 'generic') && !v.templates.some((t) => t.id.startsWith('oncall-') || t.id === 'blank'));
}
step('6. the routes: yours and a session\'s; only you turn a job on');

// ---------- 8. your own words ----------
const { writeFileSync, readFileSync } = await import('node:fs');
const claude = process.env.LAZYWHALE_CLAUDE!, asked = `${claude}.asked`, answer = `${claude}.answer`, decision = `${claude}.decision`;
// One stand-in for both: what LazyWhale decides about a chat message, and what an automation's words mean.
writeFileSync(claude, `#!/bin/bash\nlast="\${@: -1}"\ncase "$last" in "You are LazyWhale,"*) printf '%s' "$last" > '${asked}.chat'; cat '${decision}' ;; *) printf '%s' "$last" > '${asked}'; cat '${answer}' ;; esac\n`, { mode: 0o755 });
const out = (file: string, o: Record<string, unknown>) => writeFileSync(file, JSON.stringify({ type: 'result', result: '', structured_output: o }));
const says = (o: Record<string, unknown>) => out(answer, o);
const good = { name: 'New comments', schedule: '0 8 * * *', goal: 'Look at my pull requests and list new comments.', template: 'report', ask: '', note: '' };
const none = { name: '', schedule: '', goal: '', template: '', ask: '', note: '' };
{
  const before = store.liveJobs().length;
  says(good);
  const r = await cmd('understand', { text: 'every morning at eight, um, look at my pull requests' });
  assert.deepEqual([r.code, r.body], [200, good]);
  assert.match(readFileSync(asked, 'utf8'), /Their words:\nevery morning at eight, um, look at my pull requests$/);
  assert.doesNotMatch(readFileSync(asked, 'utf8'), /It exists already/);
  // A time that is not one, and a kind of task that does not exist.
  says({ ...good, schedule: 'every other Friday', template: 'nonsense' });
  const odd = (await cmd('understand', { text: 'every other Friday' })).body;
  assert.deepEqual([odd.schedule, odd.template], ['', 'generic']);
  assert.match(odd.ask, /^How often should I do it/);
  // A change: the model gets the job as it is on the page, and only says what changes.
  says({ ...none, schedule: '0 9 * * *' });
  assert.deepEqual((await cmd('understand', { text: 'make it nine', now: { ...good, tags: [], overlap: 'run' } })).body, { ...good, schedule: '0 9 * * *' });
  assert.match(readFileSync(asked, 'utf8'), /It exists already[\s\S]*"schedule":"0 8 \* \* \*"[\s\S]*Their words:\nmake it nine$/);
  says(none);
  assert.match((await cmd('understand', { text: 'hm', now: { ...good } })).body.ask, /What should I change/);
  assert.match((await cmd('understand', { text: 'hm' })).body.ask, /did not get what should be done/);
  assert.ok((await cmd('understand', { text: '  ' })).code >= 400);
  writeFileSync(answer, 'not logged in');
  const down = await cmd('understand', { text: 'every day, something' });
  assert.ok(down.code >= 400 && /not logged in/.test(JSON.stringify(down.body)), JSON.stringify(down));
  assert.equal(store.liveJobs().length, before, 'understanding saves nothing');
}
step('8. your own words: understood without saving, a wrong time is no time, a change keeps the rest, questions, errors');

// ---------- 9. said to LazyWhale ----------
{
  const { dispatch } = await import('../../../app/server/src/plugins/dispatcher/dispatcher.ts');
  const { listAllChat } = await import('../../../app/server/src/taskChat.ts');
  const tell = async (text: string, as: 'automation' | null = null) => {
    const n = listAllChat(500).length;
    dispatch(text, null, as);
    await until(() => { const c = listAllChat(500); return c.length >= n + 2 && !c.at(-1)!.pending; }, `the answer to ${text}`);
    return listAllChat(500).at(-1)!;
  };
  const count = () => store.liveJobs().length, before = count(), newest = () => store.liveJobs().sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2))).at(-1)!;
  // From the tab: nobody has to decide what it is. Something is missing: a question in the chat, and nothing is made.
  writeFileSync(decision, 'not asked for');
  says({ ...good, schedule: '', ask: 'How often, and at what time?' });
  assert.equal((await tell('look at my pull requests', 'automation')).text, 'How often, and at what time?');
  assert.equal(count(), before, 'nothing is made while a question is open');
  // The answer in the chat is read together with what was said before, word for word.
  out(decision, { intent: 'automation', answers: true, reply: 'ok' });
  says({ ...good, note: 'A note.' });
  const made = await tell('every day at eight');
  assert.match(readFileSync(`${asked}.chat`, 'utf8'), /They had said: look at my pull requests\nYou asked: How often, and at what time\?/);
  assert.match(readFileSync(asked, 'utf8'), /Their words:\nlook at my pull requests\n\(You asked: How often, and at what time\?\)\nevery day at eight$/);
  assert.equal(count(), before + 1);
  const j = newest();
  assert.deepEqual([j.state, j.next_at, j.schedule, j.created_by], ['draft', null, '0 8 * * *', 'you'], 'a draft: only you turn it on');
  const dry = runs(j.id)[0]!;
  assert.deepEqual([dry.kind, made.task], ['dry', dry.task], 'tried at once, and the chat leads to that task');
  assert.match(made.text, /^Here is how I understood it:\n\n\*\*New comments\*\* · Every day at 8|^Here is how I understood it:\n\n\*\*New comments\*\* · Every day at 08:00/);
  assert.match(made.text, /list new comments\.\n\nA note\.\n\nI am trying it once now; nothing is sent\./);
  // The time of one that is on: it stays on, and the next time is said. What it does: back to a draft that is tried.
  await runner.turnOn(j.id);
  out(decision, { intent: 'automation', automation: j.id, reply: 'ok' });
  says({ ...none, schedule: '30 9 * * 1-5' });
  const later = await tell('make it half past nine on weekdays');
  assert.match(readFileSync(`${asked}.chat`, 'utf8'), new RegExp(`${j.id} \\[on\\] New comments`));
  assert.doesNotMatch(readFileSync(`${asked}.chat`, 'utf8'), /You asked .* about an automation/, 'the question is answered');
  assert.deepEqual([store.getJob(j.id)!.state, store.getJob(j.id)!.schedule, store.getJob(j.id)!.goal, runs(j.id).length], ['on', '30 9 * * 1-5', good.goal, 1]);
  assert.match(later.text, /^Changed\. It is now:[\s\S]*Weekdays at 09:30[\s\S]*The next time is \w+ \d+\/\d+ 09:30\.$/);
  says({ ...none, goal: 'List new comments and failed checks.' });
  await tell('also the failed checks');
  assert.deepEqual([store.getJob(j.id)!.state, store.getJob(j.id)!.next_at, runs(j.id).length], ['draft', null, 2], 'what it does changed: you turn it on again');
  // Without an answer from the model: said in the chat, nothing made.
  writeFileSync(answer, 'not logged in');
  assert.match((await tell('every day, something', 'automation')).text, /went wrong|not logged in/);
  assert.equal(count(), before + 1);
}
step('9. said to LazyWhale: it asks first, then makes a draft and tries it; a new time keeps it on, new work does not');

// ---------- 7. the plugin's process dies ----------
{
  const pid = () => ext.extensionStatus().find((p) => p.id === ID)!;
  const draft = store.liveJobs().find((j) => j.state === 'draft')!;
  await cmd('op', { id: draft.id, op: 'dry' });
  const task = runs(draft.id)[0]!.task!;
  session(task, 'dry-2');
  tasks.reportDone(task, 'Would post.');
  await until(() => cards().some((q) => q.task === task), 'its card');
  // A run whose task was made just before the crash, and not written down.
  cdb.prepare('UPDATE cron_runs SET task = NULL WHERE task = ?').run(task);
  // A job whose coming time was worked out an hour off (another time zone, or older rules for this one).
  const shifted = store.insertJob({ ...fake, name: 'Shifted', template: 'generic' }, 'you').id;
  const right = (await runner.turnOn(shifted))!.next_at!;
  cdb.prepare('UPDATE cron_jobs SET next_at = ? WHERE id = ?').run(new Date(Date.parse(right) + 3600_000).toISOString(), shifted);
  const was = pid().pid!;
  process.kill(was, 'SIGKILL');
  await until(() => pid().pid !== was, 'the crash to be seen');
  assert.ok(cards().some((q) => q.task === task), 'the card stays while the plugin is down');
  const w = await hook('dry-2', 'mcp__claude_ai_Slack__slack_send_message', { channel_id: 'C123', message: 'hi' });
  assert.equal(w.allowed, false, 'a dry run still may send nothing: the gate holds that, not the plugin');
  assert.match(w.reason, /dry run of automation/);
  await until(() => pid().state === 'running', 'the restart');
  assert.equal(runs(draft.id)[0]!.task, task, 'the run found its task again');
  await until(() => store.getJob(shifted)!.next_at === right, 'its time to be worked out again');
  assert.equal((await cmd('view', {})).code, 200);
}
step('7. the plugin crashes: its card and the dry-run limit stay, it comes back and finds its run');

await ext.stopExtensions();
await app.close();
console.log('all passed');
process.exit(0);
