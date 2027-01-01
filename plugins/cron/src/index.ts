import { parseCron, type CronOverlap } from '@lazywhale/cron-contract';
import { definePlugin, PluginError, type Caller } from '@lazywhale/plugin-sdk';
import { makeRunner, needsApproval, nextTime, scheduleText } from './runner.ts';
import { normTags, openStore, toRun, type JobFields, type JobRow } from './store.ts';

/*
 * Automations: work LazyWhale starts on a schedule, each run a fresh task. A job is made by you on the Automations tab
 * (the commands), or by any session (the tools). It starts as a draft; a dry run shows what a run would send; only you
 * turn it on: no tool does.
 */

type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

export default definePlugin({
  async activate(ctx) {
    const L = ctx.l;
    const ME = () => ctx.env.me;

    // The page and the cards follow a change, a moment later and once for a burst of them.
    let timer: NodeJS.Timeout | null = null;
    let stopped = false;
    const push = async () => { timer = null; if (stopped) return; await ctx.cards.set(await runner.cards()); ctx.changed(); };
    const soon = (ms = 50) => { if (!stopped) timer ??= setTimeout(() => void push().catch((e) => ctx.log.error(e)), ms); };
    const store = openStore(ctx.dataDir, () => soon());
    ctx.subscriptions.push({ dispose: () => { stopped = true; if (timer) clearTimeout(timer); store.close(); } });
    const runner = makeRunner(ctx, store);

    const fieldsOf = async (b: Args): Promise<Partial<JobFields>> => {
      const type = str(b.template);
      return {
        name: str(b.name), schedule: str(b.schedule), goal: str(b.goal),
        template: type === undefined ? undefined : (await ctx.tasks.types()).some((t) => t.id === type) ? type : 'generic',
        overlap: str(b.overlap) as CronOverlap | undefined, tags: Array.isArray(b.tags) ? normTags(b.tags.map(String)) : undefined,
      };
    };
    /** `whole`: a new job, so name, schedule and goal are all needed. */
    const checked = async (b: Args, whole: boolean) => {
      const f = await fieldsOf(b);
      if ((whole || f.name !== undefined) && !f.name?.trim()) throw new PluginError(L('请填写名称', 'A name is needed'));
      if ((whole || f.goal !== undefined) && !f.goal?.trim()) throw new PluginError(L('请填写每次运行做什么', 'Say what each run does'));
      if (whole || f.schedule !== undefined) {
        const p = parseCron(f.schedule ?? '');
        if (!p.ok) throw new PluginError(L(`无法识别时间表：${p.error}`, `Cannot read the schedule: ${p.error}`));
      }
      return f;
    };
    const jobOf = (id: unknown, missing = L('没有找到这个自动任务', 'No such automation')): JobRow => { const j = store.getJob(str(id) ?? ''); if (!j) throw new PluginError(missing, 404); return j; };
    /** Writes an edit; a changed schedule of a job that is on gets its next time again. */
    const edit = (job: JobRow, f: Partial<JobFields>, extra: Partial<JobRow> = {}): JobRow => {
      const patch: Partial<JobRow> = { ...defined({ name: f.name?.trim(), schedule: f.schedule?.trim(), goal: f.goal?.trim(), template: f.template, overlap: f.overlap }), ...extra };
      if (f.tags) patch.tags = JSON.stringify(f.tags);
      if (patch.schedule && patch.schedule !== job.schedule && (patch.state ?? job.state) === 'on') patch.next_at = nextTime(patch.schedule);
      return store.patchJob(job.id, patch) ?? job;
    };

    // ----- the Automations tab: you make, change, run and turn jobs on and off -----
    ctx.commands.handle('view', () => runner.view());
    ctx.commands.handle('create', async (b: Args) => {
      const job = store.insertJob(await checked(b, true) as JobFields, 'you');
      if (b.dryRun === true) await runner.startRun(job, 'dry');
      return { job: job.id };
    });
    ctx.commands.handle('edit', async (b: Args) => { const job = jobOf(b.id); edit(job, await checked(b, false)); return { ok: true }; });
    ctx.commands.handle('op', async (b: Args) => {
      const job = jobOf(b.id);
      if (b.op === 'on') runner.turnOn(job.id);
      else if (b.op === 'pause') store.patchJob(job.id, { state: 'paused', next_at: null });
      else if (b.op === 'delete') store.patchJob(job.id, { deleted_at: new Date().toISOString(), state: 'paused', next_at: null });
      else if (b.op === 'run' || b.op === 'dry') {
        // A draft has not been approved: it can only be tried, never run for real.
        if (b.op === 'run' && job.state === 'draft') throw new PluginError(L('草稿只能试运行；开启后才能正式运行', 'A draft can only be dry run; turn it on to run it for real'), 409);
        const r = await runner.startRun(job, b.op === 'run' ? 'manual' : 'dry');
        if (typeof r === 'string') throw new PluginError(r, 409);
        return { ok: true, task: r.task };
      } else throw new PluginError(`Unknown operation ${String(b.op)}`, 404);
      return { ok: true };
    });

    // ----- what a session may do: never turn a job on -----
    const noteOn = (c: Caller, title: string, text: string) => { if (c.task) void ctx.tasks.note(c.task, title, text).catch((e) => ctx.log.warn((e as Error).message)); };
    ctx.tools.handle('cron_create', async (b: Args, caller) => {
      const job = store.insertJob(await checked(b, true) as JobFields, caller.task ?? 'you');
      let dry = '';
      if (b.dry_run !== false) {
        const r = await runner.startRun(job, 'dry');
        dry = typeof r === 'string' ? ` The dry run could not start: ${r}` : ` Its dry run started as ${r.task}: when it finishes, its output waits on ${ME()}'s page with a button to turn the job on.`;
      }
      noteOn(caller, L(`起草了自动任务 ${job.id}「${job.name}」`, `Drafted automation ${job.id} "${job.name}"`), scheduleText(job.schedule));
      return `Created ${job.id} "${job.name}" as a draft: ${scheduleText(job.schedule)}. Only ${ME()} turns it on (on LazyWhale's page: Background → Automations).${dry}`;
    });
    ctx.tools.handle('cron_update', async (b: Args, caller) => {
      const job = jobOf(b.id, `No automation ${str(b.id) ?? ''}. cron_list shows them.`);
      const f = await checked(b, false);
      // A session changed what an approved job does: it waits for you again.
      const back = job.state !== 'draft' && needsApproval(job, { goal: f.goal, template: f.template, tags: f.tags });
      const after = edit(job, f, back ? { state: 'draft', next_at: null, note: L(`${caller.task ?? '一个会话'} 修改了每次运行的内容，等你查看后重新开启`, `${caller.task ?? 'A session'} changed what each run does; check it and turn it on again`) } : {});
      let dry = '';
      if (b.dry_run === true) {
        const r = await runner.startRun(after, 'dry');
        dry = typeof r === 'string' ? ` The dry run could not start: ${r}` : ` A new dry run started as ${r.task}.`;
      }
      noteOn(caller, L(`修改了自动任务 ${job.id}「${after.name}」`, `Changed automation ${job.id} "${after.name}"`), back ? L('已退回草稿，等你重新开启', 'It is back to draft until you turn it on again') : scheduleText(after.schedule));
      return `Updated ${job.id}: ${scheduleText(after.schedule)}; state ${after.state}${back ? ` (back to draft: what a run does changed, so ${ME()} has to turn it on again)` : ''}.${dry}`;
    });
    ctx.tools.handle('cron_list', async () => {
      const jobs = store.liveJobs().map((j) => ({ j, runs: store.runsOf(j.id, 3) }));
      if (!jobs.length) return 'No automations yet.';
      const t = await runner.infoOf(jobs.flatMap((x) => x.runs));
      return jobs.map(({ j, runs }) => {
        const said = runs.map((x) => toRun(x, t)).map((r) => `#${r.n} ${r.kind} ${r.outcome}${r.task ? ` ${r.task} (${r.taskState ?? '?'})` : ''}${r.note ? `: ${r.note}` : ''}`);
        return `${j.id} "${j.name}" [${j.state}] ${scheduleText(j.schedule)}; kind ${j.template}; overlap ${j.overlap}${j.next_at && j.state === 'on' ? `; next run ${j.next_at}` : ''}\n  goal: ${j.goal.replace(/\s+/g, ' ').slice(0, 300)}\n  runs: ${said.join(' · ') || 'none'}`;
      }).join('\n');
    });

    // ----- the timers, and what follows a change to the tasks -----
    ctx.schedules.handle('tick', () => runner.tick());
    ctx.schedules.handle('tidy', () => runner.tidyDryRuns());
    ctx.on('tasks', async () => { await runner.tidyDryRuns(); soon(); });
    ctx.on('settings', () => soon());
    await runner.recover();
    soon(0);
  },
});
