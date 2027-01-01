// Settings → This computer: CPU, memory, disk, what builds or tests now, and leftovers no live task owns. And About →
// Diagnostics: LazyWhale's own slots, health, budgets, model calls, gate classifier and action catalog.
import { TaskLink } from '../components/TaskLink';
import { taskWords } from '../lib/taskWords';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api, errorText } from '../api';
import { useSnapshot } from '../queries';
import { toast } from '../store';
import { fmtAgo, fmtTime, home, LOW_DISK_GB } from '../lib/format';
import { copyText } from '../lib/clipboard';
import { byLang, tr } from '../lib/i18n';
import { useState } from 'react';
import type { BudgetId, BudgetStatus, CatalogShape, HeavyRun, Status } from '@ws/shared';

const KIND: Record<string, string> = byLang<Record<string, string>>(
  { worktree: 'worktree', 'wt-dir': 'WT__ 目录', tmux: 'tmux 窗口', claude: 'Claude 进程', 'task-dir': '任务目录' },
  { worktree: 'worktree', 'wt-dir': 'WT__ directory', tmux: 'tmux window', claude: 'Claude process', 'task-dir': 'Task directory' },
);

const BUDGET_LABEL: Record<BudgetId, () => string> = {
  cpu: () => tr('LazyWhale 的 CPU', "LazyWhale's CPU"), rss: () => tr('LazyWhale 的内存', "LazyWhale's memory"), loop: () => tr('事件循环延迟 (p99)', 'Event-loop delay (p99)'),
  snapshot: () => tr('页面快照', 'Page snapshot'), push: () => tr('实时更新（平均）', 'Live update (average)'), llm: () => tr('后台模型调用', 'Background model calls'),
  children: () => tr('子进程', 'Child processes'), db: () => tr('数据库', 'Database'),
};
const BUDGET_HINT: Record<BudgetId, () => string> = {
  cpu: () => tr('最近一分钟。没有打开页面时上限更低。', 'Over the last minute. The limit is lower while no LazyWhale page is open.'),
  rss: () => tr('服务器进程本身，不含它启动的程序。', 'The server process itself, not the programs it starts.'),
  loop: () => tr('服务器因繁忙而来不及响应的时间。', 'How long the server was too busy to answer.'),
  snapshot: () => tr('打开页面时一次发出的全部数据。', 'Everything the page gets when it opens.'),
  push: () => tr('之后每次变化所发送的数据，取最近 10 分钟的平均值。', 'What each later change sends, averaged over 10 minutes.'),
  llm: () => tr('同时运行的后台 claude 调用。', 'Background claude calls running at once.'),
  children: () => tr('服务器自己的子进程。', "The server's own child processes."),
  db: () => tr('数据库和它的写前日志。', 'The database and its write-ahead log.'),
};

/**
 * The gate's two classifiers side by side (app/server/src/core/gateShadow.ts): every tool call is classified by the old
 * classifier and by the action adapters; one of them decides (gate.classifier, sent as `classifier`); how often they
 * agree, and the last differences.
 */
function GateShadowPanel() {
  const s = useQuery({ queryKey: ['gate-shadow'], queryFn: api.gateShadow, staleTime: 60_000, refetchInterval: 60_000 }).data;
  const [all, setAll] = useState(false);
  if (!s) return null;
  const adapters = s.classifier === 'adapters';
  const shown = all ? s.last : s.last.filter((d) => !d.expected);
  return (
    <>
      <h2 className="sub-h">{adapters ? tr('审批分类器（新版决定）', 'Gate classifier (adapters decide)') : tr('审批新分类器（影子模式）', 'Gate classifier (shadow)')} <span className="dim small">{tr(`自 ${fmtTime(s.since)} 起`, `since ${fmtTime(s.since)}`)}</span></h2>
      <p className="dim small">{adapters
        ? tr('已切换：每次工具调用由新版分类器决定，旧版同时判断并比对，差异仅用于排查问题。', 'Switched: the adapter classifier decides every tool call; the old classifier answers beside it and the two are still compared, to find problems.')
        : tr('每次工具调用仍由旧版分类器决定，新版同时判断并比对。连续两天没有意外差异就会切换。', 'The old classifier still decides every tool call; the new adapter classifier answers beside it and the two are compared. The switch comes after two days with no unexpected difference.')}</p>
      <p className="small">
        <span className="chip">{tr(`已比对 ${s.compared}`, `${s.compared} compared`)}</span>{' '}
        <span className={`chip ${s.diffs ? 'bad' : 'ok'}`}>{tr(`意外差异 ${s.diffs}`, `${s.diffs} unexpected`)}</span>{' '}
        <span className="chip">{tr(`预期差异 ${s.expected}（未知连接器的写入操作现在会被拦截）`, `${s.expected} expected (an unknown connector write is now held)`)}</span>{' '}
        {s.last.some((d) => d.expected) && <button type="button" className="linky small plainbtn" onClick={() => setAll((v) => !v)}>{all ? tr('只看意外差异', 'Unexpected only') : tr('全部显示', 'Show all')}</button>}
      </p>
      {shown.length > 0 && (
        <table className="tbl">
          <thead><tr><th>{tr('时间', 'When')}</th><th>{tr('工具', 'Tool')}</th><th>{tr('旧', 'Old')}</th><th>{tr('新', 'New')}</th></tr></thead>
          <tbody>
            {shown.map((d) => (
              <tr key={d.at + d.tool}>
                <td className="small">{fmtTime(d.at)}{d.task ? ` · ${taskWords(d.task)}` : ''}</td>
                <td className="mono small">{d.tool}</td>
                <td className="mono small">{d.legacy.answer}{d.legacy.target ? ` → ${d.legacy.target}` : ''}</td>
                <td className="mono small">{d.adapters.answer}{d.adapters.adapter ? ` · ${d.adapters.adapter}` : ''}{d.adapters.target ? ` → ${d.adapters.target}` : ''}{d.fields?.length ? <span className="dim">{tr(`（不同：${d.fields.join('、')}）`, ` (differs: ${d.fields.join(', ')})`)}</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/** LazyWhale against its budgets (app/server/src/core/budget.ts), read with the machine status every minute. */
function Budgets({ b }: { b: BudgetStatus }) {
  const backups = useQuery({ queryKey: ['backups'], queryFn: api.backups, staleTime: 60_000 }).data ?? [];
  return (
    <>
      <h2 className="sub-h">{tr('资源预算', 'Budgets')} <span className="dim small">{tr(`${fmtTime(b.at)} · 打开了 ${b.viewers} 个页面`, `${fmtTime(b.at)} · ${b.viewers} page${b.viewers === 1 ? '' : 's'} open`)}</span></h2>
      <p className="dim small">{tr('LazyWhale 自身占用的资源。超过上限 10 分钟会发送一条通知。', 'How much LazyWhale itself uses. Over a limit for 10 minutes sends one notification.')}</p>
      <table className="tbl">
        <thead><tr><th>{tr('项目', 'What')}</th><th>{tr('当前', 'Now')}</th><th>{tr('上限', 'Limit')}</th><th>{tr('状态', 'State')}</th></tr></thead>
        <tbody>
          {b.readings.map((r) => (
            <tr key={r.id}>
              <td><div>{BUDGET_LABEL[r.id]()}</div><div className="dim small">{BUDGET_HINT[r.id]()}</div></td>
              <td className="mono small">{r.value}{r.unit === '%' ? '%' : r.unit ? ` ${r.unit}` : ''}</td>
              <td className="mono small">{r.limit}{r.unit === '%' ? '%' : r.unit ? ` ${r.unit}` : ''}</td>
              <td>{r.overSince ? <span className="chip bad">{tr(`超出上限，自 ${fmtTime(r.overSince)} 起`, `Over since ${fmtTime(r.overSince)}`)}</span> : <span className="chip ok">{tr('正常', 'OK')}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="dim small">{tr('数据库备份（每天一份，升级前一份，保留最新 3 份）：', 'Database copies (one a day and one before each upgrade, newest 3 kept): ')}{backups.length ? backups.map((x) => `${fmtTime(x.at)} (${x.mb} MB)`).join(' · ') : tr('暂无', 'none yet')}</p>
    </>
  );
}

/**
 * Session slots (app/server/src/core/slots.ts): how many task sessions are awake and hold a slot, the tasks you lined up
 * next, the messages kept for sleeping sessions, and whether low memory holds automatic starts.
 */
function Slots() {
  const s = useQuery({ queryKey: ['slots'], queryFn: api.slots, staleTime: 5_000, refetchInterval: 15_000 }).data;
  if (!s) return null;
  return (
    <section className="slots" aria-label={tr('会话名额', 'Session slots')}>
      <h2 className="sub-h">{tr('会话名额', 'Session slots')} <span className="dim small">{tr(`已用 ${s.active} / ${s.max} · ${s.awake} 个活跃 · 内存 ${s.memoryPct}%`, `${s.active} of ${s.max} in use · ${s.awake} awake · memory ${s.memoryPct}%`)}</span></h2>
      {s.memoryBrake && <p className="small bad">{tr('内存即将用满：自动启动和唤醒已暂停，你自己的操作不受影响。', 'Memory is nearly full: automatic starts and wakes are paused. What you do yourself still goes through.')}</p>}
      {s.slots.length > 0 && (
        <p className="small slots-row"><span className="dim">{tr('占用名额：', 'Holding a slot: ')}</span>
          {s.slots.map((x) => <TaskLink key={x.session} id={x.task} after={x.handsOn ? ' ✋' : ''} />)}
        </p>
      )}
      {s.upNext.length > 0 && (
        <p className="small slots-row"><span className="dim">{tr('你指定的下一个：', 'Lined up next: ')}</span>
          {s.upNext.map((t, i) => (
            <span key={t} className="chip">
              <Link to="/task/$id" params={{ id: t }} className="link">{i + 1}. {taskWords(t)}</Link>
              <button type="button" className="x" aria-label={tr(`将 ${t} 移出队列`, `Take ${t} out of the line`)} onClick={() => void api.upNext(t, 'remove').then(() => toast(tr('已移出队列', 'Taken out of the line')), (e) => toast(errorText(e)))}>×</button>
            </span>
          ))}
        </p>
      )}
      {s.queued.length > 0 && (
        <p className="small slots-row"><span className="dim">{tr('等待名额的消息：', 'Messages waiting for a slot: ')}</span>
          {s.queued.map((x) => (x.task ? <TaskLink key={x.session} id={x.task} after={` × ${x.n}`} /> : null))}
        </p>
      )}
    </section>
  );
}

/**
 * Health (app/server/src/core/doctor.ts): what is wrong with the settings, what LazyWhale needs on this Mac, its sign-ins, and
 * the plugins that are off or failed with the reason. Everything fine: one line.
 */
function Health() {
  const d = useQuery({ queryKey: ['doctor'], queryFn: api.doctor, staleTime: 60_000, refetchInterval: 5 * 60_000 }).data;
  if (!d) return null;
  const issues = [...d.config.map((c) => ({ level: c.level === 'error' ? 'bad' : 'warn', text: c.text, fix: undefined as string | undefined })), ...d.checks.filter((c) => c.level !== 'ok')];
  const down = d.plugins.filter((p) => p.state !== 'running');
  return (
    <section className="health" aria-label={tr('健康检查', 'Health')}>
      <h2 className="sub-h">{tr('健康检查', 'Health')} <span className={`chip ${d.bad ? 'bad' : d.warn ? 'work' : 'ok'}`}>{d.bad ? tr(`${d.bad} 个问题`, `${d.bad} problem${d.bad === 1 ? '' : 's'}`) : d.warn ? tr(`${d.warn} 个提醒`, `${d.warn} warning${d.warn === 1 ? '' : 's'}`) : tr('一切正常', 'All good')}</span>
        <span className="dim small"> {home(d.configFile)}{d.observe ? tr(' · 只读模式', ' · watch only') : ''}</span></h2>
      {issues.length > 0 && (
        <ul className="health-list small">
          {issues.map((c, i) => <li key={i} className={c.level}><span className="dot" aria-hidden /> {c.text}{c.fix ? <span className="dim"> → {c.fix}</span> : null}</li>)}
        </ul>
      )}
      <p className="small slots-row"><span className="dim">{tr('正常：', 'OK: ')}</span>{d.checks.filter((c) => c.level === 'ok').map((c, i) => <span key={i} className="chip">{taskWords(c.text ?? '')}</span>)}</p>
      {down.length > 0 && (
        <ul className="health-list small">
          {down.map((p) => <li key={p.id} className={p.state === 'failed' ? 'bad' : 'off'}><span className="dot" aria-hidden /> {tr(`插件 ${p.name.zh}`, `Plugin ${p.name.en}`)}: {p.state === 'failed' ? tr('启动失败', 'failed to start') : tr('未运行', 'not running')}{p.why ? <span className="dim"> · {p.why}</span> : null}</li>)}
        </ul>
      )}
    </section>
  );
}

/** LazyWhale's own one-shot model calls, by who made them: where the background tokens go. */
/** A heading of the page's layers: what you look at most comes first. */
const Group = ({ title, note }: { title: string; note?: React.ReactNode }) => <h2 className="mach-group">{title}{note && <span className="dim small">{note}</span>}</h2>;

/** A part of the page that is seldom read: one line until it is opened. `open`: opened from the start (something in it needs a look). */
function Fold({ title, note, tone, open = false, children }: { title: string; note?: string; tone?: 'ok' | 'bad' | 'work'; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="fold" open={open}>
      <summary><span className="fold-t">{title}</span>{note && <span className={`chip ${tone ?? 'off'}`}>{note}</span>}</summary>
      <div className="fold-b">{children}</div>
    </details>
  );
}

/** One reading as a card: the number, a bar, and two lines of what it is made of. Past its line, the card turns red. */
function Meter({ label, pct, bad, lines }: { label: string; pct: number; bad: boolean; lines: React.ReactNode[] }) {
  return (
    <div className={`meter ${bad ? 'bad' : ''}`}>
      <div className="meter-h"><span className="meter-l">{label}</span><span className="meter-n">{pct}%</span></div>
      <div className="meter-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}><i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>
      {lines.map((l, i) => <div key={i} className="small dim">{l}</div>)}
    </div>
  );
}

/** CPU, memory and disk of this machine, now (the status collector reads them every minute). */
function Resources({ m, leftoverGb }: { m: NonNullable<Status['machine']>; leftoverGb: number }) {
  const diskPct = m.diskTotalGb ? Math.round(((m.diskTotalGb - m.diskFreeGb) / m.diskTotalGb) * 100) : 0;
  const memUsedGb = Math.round((m.memTotalGb * m.memUsedPct) / 100);
  return (
    <div className="meters">
      <Meter label="CPU" pct={m.cpuPct} bad={m.cpuPct >= 85} lines={[
        m.load !== undefined ? tr(`负载 ${m.load} / ${m.cores} 核`, `Load ${m.load} on ${m.cores} cores`) : '',
        tr(`${m.claudeProcs} 个 Claude 进程`, `${m.claudeProcs} Claude process${m.claudeProcs === 1 ? '' : 'es'}`),
      ]} />
      <Meter label={tr('内存', 'Memory')} pct={m.memUsedPct} bad={m.memUsedPct >= 88} lines={[
        tr(`${memUsedGb} / ${m.memTotalGb} GB`, `${memUsedGb} of ${m.memTotalGb} GB`),
        m.swapGb !== undefined ? tr(`swap ${m.swapGb} GB`, `Swap ${m.swapGb} GB`) : '',
      ]} />
      <Meter label={tr('磁盘', 'Disk')} pct={diskPct} bad={m.diskFreeGb < LOW_DISK_GB} lines={[
        tr(`剩 ${m.diskFreeGb} / ${m.diskTotalGb} GB`, `${m.diskFreeGb} of ${m.diskTotalGb} GB free`),
        leftoverGb >= 0.1 ? <a className="linky" href="#leftovers" onClick={() => { const d = document.getElementById('leftovers') as HTMLDetailsElement | null; if (d) d.open = true; }}>{tr(`可清理 ${leftoverGb.toFixed(1)} GB →`, `${leftoverGb.toFixed(1)} GB can be cleaned up →`)}</a> : tr('没有需要清理的内容', 'Nothing to clean up'),
      ]} />
    </div>
  );
}

/**
 * Builds and test runs in their line (the heavy plugin): which run now and which wait, each with its task and command.
 */
function HeavySection({ titleOf }: { titleOf: (task: string) => string | undefined }) {
  const h = useQuery({ queryKey: ['heavy'], queryFn: api.heavy, refetchInterval: (q) => (q.state.data ? 5000 : false), retry: false }).data;
  if (!h) return null;
  const row = (r: HeavyRun, i: number, waiting: boolean) => (
    <div key={`${waiting ? 'w' : 'r'}${i}`} className="heavy-run">
      <span className={`chip ${waiting ? 'off' : 'work'}`}>{waiting ? tr(`第 ${i + 1} 位`, `${i + 1} in line`) : tr('运行中', 'Running')}</span>
      {r.task ? <TaskLink id={r.task} /> : <span className="chip">{tr('不是任务', 'No task')}</span>}
      <span className="heavy-t">{(r.task && titleOf(r.task)) || ''}</span>
      <code className="heavy-cmd" title={r.cmd}>{r.cmd}</code>
      <span className="small dim">{waiting ? tr(`${fmtAgo(r.since)}开始等待`, `joined ${fmtAgo(r.since)}`) : tr(`${fmtAgo(r.since)}开始`, `started ${fmtAgo(r.since)}`)}</span>
    </div>
  );
  return (
    <>
      <Group title={tr('本地编译和测试', 'Heavy runs (builds and tests)')} note={<>{tr(`最多同时运行 ${h.limit} 个 · 运行中 ${h.running.length} 个 · 排队 ${h.waiting.length} 个 ·`, `at most ${h.limit} at once · ${h.running.length} running · ${h.waiting.length} waiting · `)}<Link to="/settings/$section" params={{ section: 'autopilot' }} className="linky">{tr('修改上限', 'change the limit')}</Link></>} />
      <div className={`runs-box ${h.running.length ? 'held' : ''}`}>
        {h.running.length + h.waiting.length === 0
          ? <div className="runs-box-h"><span className="chip ok">{tr('空闲', 'Free')}</span><span className="dim small">{tr('没有任务在编译或测试。', 'No task is building or running tests.')}</span></div>
          : <>{h.running.map((r, i) => row(r, i, false))}{h.waiting.map((r, i) => row(r, i, true))}</>}
      </div>
    </>
  );
}

function LlmUsagePanel() {
  const [hours, setHours] = useState(24);
  const u = useQuery({ queryKey: ['llm-usage', hours], queryFn: () => api.llmUsage(hours), staleTime: 30_000, refetchInterval: 60_000 }).data;
  if (!u) return null;
  const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  const total = u.rows.reduce((a, r) => ({ calls: a.calls + r.calls, cost: a.cost + r.costUsd }), { calls: 0, cost: 0 });
  return (
    <>
      <h2 className="sub-h">{tr('LazyWhale 自身的模型调用', "LazyWhale's own model calls")} <span className="dim small">
        {tr(`最近 ${hours} 小时 · ${total.calls} 次 · 折合 $${total.cost.toFixed(2)}`, `last ${hours} h · ${total.calls} calls · about $${total.cost.toFixed(2)}`)}
        {' '}<button type="button" className="plainbtn linky" onClick={() => setHours(hours === 24 ? 168 : 24)}>{hours === 24 ? tr('查看 7 天', 'show 7 days') : tr('查看 24 小时', 'show 24 hours')}</button></span></h2>
      {u.held && <p className="src-err small">{u.held.text}</p>}
      <p className="dim small">{tr('后台的 claude -p 调用（读取消息、生成摘要、卡片说明、对话框等），不含任务会话。费用是 CLI 报告的 API 折算价，订阅不按此计费，仅供比较。', 'The background claude -p calls (message readers, summaries, card briefs, the chat box and so on), not the task sessions. The cost is the API price the CLI reports; a subscription is not billed this way, so use it to compare.')}</p>
      {u.rows.length ? (
        <table className="tbl">
          <thead><tr><th>{tr('发起方', 'Caller')}</th><th>{tr('模型', 'Model')}</th><th>{tr('次数', 'Calls')}</th><th>{tr('失败', 'Failed')}</th><th>{tr('折合费用', 'Cost')}</th><th>{tr('输入', 'Input')}</th><th>{tr('缓存写入', 'Cache write')}</th><th>{tr('缓存读取', 'Cache read')}</th><th>{tr('输出', 'Output')}</th><th>{tr('平均耗时', 'Avg time')}</th></tr></thead>
          <tbody>{u.rows.map((r) => (
            <tr key={`${r.who}/${r.model}`}><td className="mono">{r.who}</td><td>{r.model}</td><td>{r.calls}</td><td>{r.failed || ''}</td><td>${r.costUsd.toFixed(2)}</td><td>{k(r.input)}</td><td>{k(r.cacheWrite)}</td><td>{k(r.cacheRead)}</td><td>{k(r.output)}</td><td>{(r.avgMs / 1000).toFixed(0)} s</td></tr>
          ))}</tbody>
        </table>
      ) : <p className="dim small">{tr('这段时间没有调用记录。', 'No call in this time.')}</p>}
    </>
  );
}

/** The action catalog in use: where it was read, what was not loaded, and how many actions each entry took in 30 days. */
function CatalogPanel() {
  const q = useQuery({ queryKey: ['gate-catalog'], queryFn: api.catalog, staleTime: 30_000 });
  const c = q.data;
  if (!c) return <p className="dim small">{tr('读取中…', 'Loading…')}</p>;
  const GRANT: Record<string, string> = { none: tr('始终需要你批准', 'Always waits'), step: tr('可作为中间步骤', 'May be a step'), named: tr('指定后一次', 'Once when named') };
  const inCat = c.writes - c.custom;
  return (
    <>
      <p className="dim small">
        {tr('每个对外写入操作在工作区仓库的 .claude/actions 中都有一条定义。目前仅用于标注，不影响任何审批。', 'Every outward write has an entry in .claude/actions of the workspace repo. For now actions are only labelled; no approval changes.')}
        {' '}{c.commit ? tr(`读取自 ${c.ref} @ ${c.commit.slice(0, 9)}。`, `Read at ${c.ref} @ ${c.commit.slice(0, 9)}.`) : ''}
        {' '}<button className="btn sm" type="button" onClick={async () => { try { await api.catalogReload(); await q.refetch(); } catch (e) { toast(errorText(e), true); } }}>{tr('重新读取', 'Read again')}</button>
      </p>
      {c.problem && <p className="small you-ink">{tr(`无法读取目录：${c.problem}。所有操作仍需你批准。`, `No catalog was read: ${c.problem}. Every action waits for you as before.`)}</p>}
      {c.writes > 0 && <p className="small">{tr(`最近 30 天有 ${c.writes} 个写入操作，${inCat} 个（${Math.round(inCat / c.writes * 100)}%）在目录中，${c.custom} 个在目录外。`, `${c.writes} writes in the last 30 days: ${inCat} (${Math.round(inCat / c.writes * 100)}%) in the catalog, ${c.custom} outside it.`)}</p>}
      {c.rejected.length > 0 && (
        <table className="tbl">
          <thead><tr><th>{tr('未能加载的定义', 'Not loaded')}</th><th>{tr('文件', 'File')}</th><th>{tr('原因', 'Why')}</th></tr></thead>
          <tbody>{c.rejected.map((r) => <tr key={`${r.file}:${r.id}`}><td className="mono small">{r.id}</td><td className="mono small">{r.file}</td><td className="small">{taskWords(r.why ?? '')}</td></tr>)}</tbody>
        </table>
      )}
      {c.actions.length > 0 && (
        <table className="tbl">
          <thead><tr><th>{tr('操作', 'Action')}</th><th>id</th><th>{tr('类别', 'Class')}</th><th>{tr('能否免批准', 'Without a card')}</th><th>{tr('30 天次数', '30 days')}</th><th>{tr('拒绝', 'Rejected')}</th></tr></thead>
          <tbody>
            {c.actions.map((a) => (
              <tr key={a.id}>
                <td className="small">{taskWords(a.title ?? '')}</td><td className="mono small">{a.id}</td><td className="mono small">{a.cls}</td>
                <td className="small" title={tr(`发送文字：${a.effects.text ? '是' : '否'}；通知他人：${a.effects.notifies ? '是' : '否'}；代你表态：${a.effects.attests ? '是' : '否'}；可撤回：${a.effects.reversible ? '是' : '否'}`, `Writes text: ${a.effects.text}; notifies: ${a.effects.notifies}; attests: ${a.effects.attests}; reversible: ${a.effects.reversible}`)}>{GRANT[a.grant]}</td>
                <td className="mono small">{a.n || ''}</td><td className="mono small">{a.rejected || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {c.commit && <ShapesPanel />}
    </>
  );
}

/**
 * The writes of the last 30 days that are in no catalog entry, by shape (step 2 of the catalog plan). Three kinds,
 * told apart by code: candidates for the catalog, catalog actions written in a way that cannot be read with
 * certainty, and lines the gate held that contain no write.
 */
function ShapesPanel() {
  const q = useQuery({ queryKey: ['gate-catalog-shapes'], queryFn: api.catalogShapes, staleTime: 30_000 });
  const [busy, setBusy] = useState('');
  const [showIgnored, setShowIgnored] = useState(false);
  const all = q.data;
  if (!all) return <p className="dim small">{tr('正在读取目录外的写入操作…', 'Reading the writes outside the catalog…')}</p>;
  if (!all.length) return <p className="dim small">{tr('最近 30 天没有目录外的写入操作。', 'No write outside the catalog in the last 30 days.')}</p>;
  const act = async (key: string, f: () => Promise<unknown>) => { setBusy(key); try { await f(); await q.refetch(); } catch (e) { toast(errorText(e), true); } finally { setBusy(''); } };
  const sum = (rows: CatalogShape[]) => rows.reduce((s, r) => s + r.n, 0);
  const KIND: { why: CatalogShape['why']; title: string; note: string }[] = [
    { why: 'unmatched', title: tr('可加入目录的候选', 'Candidates for the catalog'), note: tr('没有任何条目能识别的写入操作：可能是新操作，也可能是已有操作的新写法。「7 天」为 0 的是已不再出现的旧写法，可以忽略。', 'Writes no entry recognizes: a new action, or a new form of a known one. One with 0 in "7 days" is an old form that no longer occurs and can be left alone.') },
    { why: 'wrapped', title: tr('属于目录中的操作，但写法无法准确解析', 'Catalog actions written in a way that cannot be read'), note: tr('单独来看是目录中的操作，但这一行带有管道、重定向、变量或多条命令，程序无法完全确定它会做什么，所以仍需批准。目录无需修改。', 'Taken alone the command is a catalog action, but the line has a pipe, a redirect, a variable or several commands, so code cannot be certain what it does and it keeps its card. The catalog needs no change.') },
    { why: 'no_write', title: tr('被拦下，但其中没有写入操作', 'Held by the gate, with no write in it'), note: tr('这一行中没有任何命令单独构成对外写入（只是在 heredoc、grep 等内容中提到了某条命令）。这是审批分类的问题，不是目录的问题。', 'No single command in the line is an outward write (a heredoc that quotes one, a grep for one). A matter of the gate\'s classifier, not of the catalog.') },
  ];
  const shown = all.filter((s) => showIgnored || !s.ignored);
  const nIgnored = all.filter((s) => s.ignored).length;
  return (
    <>
      <h3 className="small">{tr(`目录外的写入操作（${sum(all)} 个，${all.length} 种形式）`, `Writes outside the catalog (${sum(all)}, ${all.length} shapes)`)}</h3>
      {KIND.map((k) => {
        const rows = shown.filter((s) => s.why === k.why);
        if (!rows.length) return null;
        return (
          <div key={k.why}>
            <p className="small"><b>{k.title}</b> · {tr(`${sum(rows)} 个，${rows.length} 种`, `${sum(rows)} in ${rows.length} shapes`)}<br /><span className="dim">{k.note}</span></p>
            <table className="tbl">
              <thead><tr><th>{tr('形式', 'Shape')}</th><th>{tr('30 天', '30 days')}</th><th>{tr('7 天', '7 days')}</th><th>{tr('已执行', 'Ran')}</th><th>{tr('最近', 'Last')}</th><th></th></tr></thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.key} className={s.ignored || (k.why === 'unmatched' && !s.n7) ? 'dim' : ''}>
                    <td className="small">
                      <details>
                        <summary className="mono">{s.would ? <>{s.would} <span className="dim">· {s.text}</span></> : s.text}</summary>
                        {s.examples.map((e) => (
                          <p key={e.id} className="mono small dim" style={{ wordBreak: 'break-all' }}>
                            {e.id}{e.task && <> · <Link to="/task/$id" params={{ id: e.task }} className="linky">{taskWords(e.task)}</Link></>} · {e.state} · {fmtTime(e.at)}<br />{e.line}
                          </p>
                        ))}
                      </details>
                    </td>
                    <td className="mono small">{s.n}</td><td className="mono small">{s.n7 || ''}</td><td className="mono small">{s.executed || ''}</td><td className="small">{fmtAgo(s.last)}</td>
                    <td className="small">
                      {k.why === 'unmatched' && !s.ignored && (s.draftTask
                        ? <Link to="/task/$id" params={{ id: s.draftTask }} className="chip link">{tr(`起草中 ${s.draftTask}`, `Drafting in ${s.draftTask}`)}</Link>
                        : <button className="btn sm" type="button" disabled={busy === s.key} title={tr('新建一个任务：由 Agent 为这种形式起草目录条目，并在工作区仓库创建 PR。PR 仍需你批准，合并后目录才会改变。', 'Opens a task: its session drafts the catalog entry for this shape and opens a pull request in the workspace repo. The PR waits for you as usual, and the catalog changes only when you merge it.')} onClick={() => act(s.key, () => api.catalogShapeDraft(s.key))}>{tr('起草条目', 'Draft an entry')}</button>)}
                      {' '}{k.why === 'unmatched' && <button className="btn sm" type="button" disabled={busy === s.key} title={tr('标记为不加入目录：它仍然每次都需要你批准，只是不再列入候选。', 'Mark as not for the catalog: it still waits for you every time, it only leaves the list of candidates.')} onClick={() => act(s.key, () => api.catalogShapeIgnore(s.key, !s.ignored))}>{s.ignored ? tr('恢复', 'Restore') : tr('不加入目录', 'Not for the catalog')}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
      {nIgnored > 0 && <p className="small"><button className="btn sm" type="button" onClick={() => setShowIgnored(!showIgnored)}>{showIgnored ? tr('收起已标记的', 'Hide the marked ones') : tr(`显示已标记的 ${nIgnored} 种`, `Show the ${nIgnored} marked as not for the catalog`)}</button></p>}
    </>
  );
}

/** Settings → This computer (routes/Settings.tsx draws its title). */
export function Machine() {
  const { data } = useSnapshot();
  const [sweeping, setSweeping] = useState(false);
  const orphans = data?.orphans ?? [];
  const totalMb = orphans.reduce((s, o) => s + (o.sizeMb ?? 0), 0);
  // The disk the leftovers sit on (status collector, every minute): how much is free, out of how much.
  const m = data?.status.machine ?? null;
  return (
    <div className="mach">
      {m && <><Group title={tr('本机资源', 'Resources')} note={tr('每分钟更新一次', 'read every minute')} /><Resources m={m} leftoverGb={totalMb / 1024} /></>}
      <HeavySection titleOf={(id) => data?.tasks.find((t) => t.id === id)?.title} />
      <Group title={tr('清理', 'Clean-up')} />
      <details className="fold" id="leftovers" open={orphans.length > 0}>
        <summary><span className="fold-t">{tr('可以清理的内容', 'Can be cleaned up')}</span><span className={`chip ${orphans.length ? 'work' : 'off'}`}>{tr(`${orphans.length} 项 · ${(totalMb / 1024).toFixed(1)} GB`, `${orphans.length} items · ${(totalMb / 1024).toFixed(1)} GB`)}</span></summary>
        <div className="fold-b">
      <p className="dim small">{tr('以前的任务留下、现已没有任务使用的内容。LazyWhale 自己留下的可以一键删除；不是 LazyWhale 创建的只提供命令，由你决定。每 30 分钟扫描一次。', 'Things no running task claims. What LazyWhale left behind can be deleted in one click; for things LazyWhale did not create you only get the command, and you decide. Scanned every 30 minutes.')}</p>
      <div className="btns">
        <button className="btn" type="button" disabled={sweeping} onClick={async () => { setSweeping(true); try { await api.sweep(); } catch (e) { toast(errorText(e), true); } finally { setSweeping(false); } }}>{sweeping ? tr('正在扫描…', 'Scanning…') : tr('立即扫描', 'Scan now')}</button>
      </div>
      <table className="tbl">
        <thead><tr><th>{tr('类型', 'Type')}</th><th>{tr('路径', 'Path')}</th><th>{tr('说明', 'Details')}</th><th>{tr('大小', 'Size')}</th><th>{tr('天数', 'Age (days)')}</th><th /></tr></thead>
        <tbody>
          {orphans.map((o) => (
            <tr key={o.id}>
              <td>{KIND[o.kind] ?? o.kind}</td>
              <td className="mono small">{home(o.path)}</td>
              <td className="small">{o.detail}</td>
              <td className="mono small">{o.sizeMb != null ? `${o.sizeMb} MB` : ''}</td>
              <td className="mono small">{o.ageDays ?? ''}</td>
              <td>
                {o.removable ? (
                  <button className="btn sm" type="button" onClick={async () => { const r = await api.removeOrphan(o.id); toast(r.ok ? tr('已删除', 'Deleted') : r.error ?? tr('删除失败', 'Could not delete it'), !r.ok); }}>{tr('删除', 'Delete')}</button>
                ) : o.command ? (
                  <button className="btn sm" type="button" title={o.command} onClick={async () => toast((await copyText(o.command!)) ? tr('命令已复制', 'Command copied') : tr('复制失败', 'Copy failed'), false)}>{tr('复制命令', 'Copy command')}</button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {orphans.length === 0 && <p className="dim small">{tr('（尚未扫描，或没有需要清理的内容）', '(Not scanned yet, or nothing to clean up)')}</p>}
        </div>
      </details>
    </div>
  );
}

/** Settings → About → Diagnostics: how LazyWhale itself is doing, for when something seems off. */
export function Diagnostics() {
  const b = useSnapshot().data?.status.budget;
  const over = b?.readings.filter((r) => r.overSince).length ?? 0;
  return (
    <div className="mach">
      <div className="mach-two"><Slots /><Health /></div>
      {b && <Fold title={tr('资源预算', 'Budgets')} note={over ? tr(`${over} 项超出上限`, `${over} over`) : tr('正常', 'OK')} tone={over ? 'bad' : 'ok'} open={over > 0}><Budgets b={b} /></Fold>}
      <Fold title={tr('LazyWhale 自身的模型调用', "LazyWhale's own model calls")}><LlmUsagePanel /></Fold>
      <Fold title={tr('审批分类器', 'Gate classifier')}><GateShadowPanel /></Fold>
      <Fold title={tr('操作目录', 'Action catalog')}><CatalogPanel /></Fold>
    </div>
  );
}
