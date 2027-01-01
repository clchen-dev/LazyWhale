// The Auto rules page (Settings → Auto rules, app/server/src/autoRules.ts): one row per rule with its own switch, what
// went out on it, and what it would have let through beside what you decided. The broad row (Autopilot) stands first.
import { TaskLink } from '../components/TaskLink';
import { taskWords } from '../lib/taskWords';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutoRuleView } from '@ws/shared';
import { api, errorText } from '../api';
import { qk, toast } from '../store';
import { fmtTime } from '../lib/format';
import { tr } from '../lib/i18n';
import { NotAloneButton } from '../components/LookCard';

const DAYS = [7, 14, 30] as const;

/** One line on what turning this rule on would have changed, for the confirmation and the row. */
const wouldLine = (r: AutoRuleView, days: number) => r.would === 0
  ? tr(`最近 ${days} 天没有它能覆盖的卡片。`, `No card in the last ${days} days that it could have covered.`)
  : tr(`最近 ${days} 天它本可以放行 ${r.would} 张卡片（${r.wouldTasks} 个任务）：你批准了 ${r.approved} 张，拒绝或另选了 ${r.differs} 张${r.waiting ? `，${r.waiting} 张还在等你` : ''}。`,
       `In the last ${days} days it would have let ${r.would} card${r.would === 1 ? '' : 's'} through (${r.wouldTasks} task${r.wouldTasks === 1 ? '' : 's'}): you approved ${r.approved} and rejected or answered otherwise ${r.differs}${r.waiting ? `; ${r.waiting} still wait${r.waiting === 1 ? 's' : ''}` : ''}.`);

function RuleRow({ r, days, refresh }: { r: AutoRuleView; days: number; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    const next = !r.on;
    // Before a rule is turned on, what it would have changed is on the screen: its own numbers, and where it differs from you.
    if (next && !confirm(`${tr(`开启「${r.title}」？`, `Turn on "${r.title}"?`)}\n\n${r.covers}\n\n${wouldLine(r, days)}${r.differs ? `\n\n${tr('与你的决定不一致的卡片：', 'Where it differs: ')}${r.differ.slice(0, 5).map((d) => `${d.id}${d.reason ? `（${d.reason.slice(0, 60)}）` : ''}`).join('；')}` : ''}`)) return;
    setBusy(true);
    try {
      await api.setAutoRule(r.id, next);
      toast(next ? tr(`「${r.title}」已开启：它覆盖的操作不再需要批准`, `"${r.title}" is on: what it covers no longer makes a card`) : tr(`「${r.title}」已关闭：这类操作都需要你批准`, `"${r.title}" is off: these writes wait for your approval`));
      refresh();
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <div className={`auto-rule ${r.on ? 'on' : ''}`}>
      <div className="auto-rule-h">
        <label className="switch small">
          <input type="checkbox" role="switch" checked={r.on} disabled={busy} onChange={() => void flip()} aria-label={r.title} />
          <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
        </label>
        <b>{taskWords(r.title ?? '')}</b>
        <span className="mono small dim">{r.id}</span>
        {r.ready && <span className="chip ok" title={tr(`关闭期间，它已覆盖 ${r.wouldTasks} 个不同的任务（按任务而不是卡片计数），没有一张与你的决定不一致。是否开启由你决定。`, `While off it covered ${r.wouldTasks} different tasks (the bar counts tasks, not cards) and never differed from what you decided. Turning it on is your call.`)}>{tr('可以开启', 'Could be turned on')}</span>}
        {r.differs > 0 && <span className="chip bad">{tr(`${r.differs} 张不一致`, `${r.differs} differ`)}</span>}
        {r.bad > 0 && <span className="chip bad" title={tr('它放行或本可放行的操作中，事后被撤回或被你标记的数量', 'How many of the writes it let through, or would have, were undone afterwards or marked by you')}>{tr(`${r.bad} 次事后发现问题`, `${r.bad} went wrong after`)}</span>}
        <span className="grow" />
        <span className="small dim">{r.ran > 0 ? tr(`${days} 天内自动执行 ${r.ran} 次`, `ran ${r.ran} time${r.ran === 1 ? '' : 's'} in ${days} days`) : r.on ? tr(`${days} 天内没有自动执行`, `nothing ran in ${days} days`) : ''}</span>
      </div>
      {r.narrowed && (
        <p className="small auto-narrowed">
          <b>{tr(`LazyWhale 在 ${fmtTime(r.narrowed.at)} 关闭了它：`, `LazyWhale turned it off at ${fmtTime(r.narrowed.at)}: `)}</b>{r.narrowed.why}
          <span className="dim"> {tr(`（${r.narrowed.action}）查看后是否重新开启，由你决定。`, `(${r.narrowed.action}) Whether it goes on again is your call.`)}</span>
        </p>
      )}
      <p className="small auto-rule-c">{r.covers}{r.templates.length > 0 && <span className="dim"> {tr(`仅适用于这些任务类型：${r.templates.join('、')}。`, `Only in tasks of these kinds: ${r.templates.join(', ')}.`)}</span>}</p>
      {r.judged && <p className="small dim auto-rule-c">{wouldLine(r, days)}{r.approved > 0 && r.waitHours > 0 ? tr(` 这些批准共等待了 ${r.waitHours} 小时。`, ` Those approvals waited ${r.waitHours} hours in all.`) : ''}</p>}
      {r.recent.length > 0 && (
        <details className="auto-differ">
          <summary className="small">{tr(`最近自动执行的 ${r.recent.length} 条`, `The last ${r.recent.length} that went out on it`)}</summary>
          <table className="tbl">
            <tbody>
              {r.recent.map((d) => (
                <tr key={d.id}>
                  <td className="mono small">{d.id}</td>
                  <td>{d.task ? <TaskLink id={d.task} /> : null}</td>
                  <td className="small">{d.summary}</td>
                  <td className="small dim">{fmtTime(d.at)}</td>
                  <td className="small">{d.bad ? <span className="bad-ink">{d.bad}</span> : <NotAloneButton id={d.id} done={refresh} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {r.differs > 0 && (
        <details className="auto-differ" open={!r.on}>
          <summary className="small">{tr(`规则会放行、但你没有批准的 ${r.differs} 张`, `The ${r.differs} it would have let through and you did not approve`)}</summary>
          <table className="tbl">
            <tbody>
              {r.differ.map((d) => (
                <tr key={d.id}>
                  <td className="mono small">{d.id}</td>
                  <td>{d.task ? <TaskLink id={d.task} /> : null}</td>
                  <td className="small">{d.summary}</td>
                  <td className="small">{d.reason || <span className="dim">{tr('未写原因', 'no reason given')}</span>}</td>
                  <td className="small dim">{fmtTime(d.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

export function AutoRules() {
  const [days, setDays] = useState<number>(14);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: qk.autoRules(days), queryFn: () => api.autoRules(days), staleTime: 15_000 });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['auto-rules'] }); void qc.invalidateQueries({ queryKey: ['snapshot'] }); };
  const v = q.data;
  const act = async (p: Promise<unknown>, ok: string) => { try { await p; toast(ok); refresh(); } catch (e) { toast(errorText(e), true); } };
  if (!v) return <p className="dim small">{q.isError ? errorText(q.error) : tr('读取中…', 'Loading…')}</p>;
  const off = v.rules.filter((r) => !r.on && r.judged);
  const would = off.reduce((n, r) => n + r.would, 0), differs = off.reduce((n, r) => n + r.differs, 0), hours = Math.round(off.reduce((n, r) => n + r.waitHours, 0));
  return (
    <div className="auto-rules">
      <div className="auto-top">
        <b>Auto {v.on}/{v.total}</b>
        <span className="small dim">{tr('已开启的规则所覆盖的对外操作无需批准，直接执行。每条规则可以单独开关；范围最大的一条是「自动驾驶」。', 'An outward write covered by a rule that is on goes out with no card. Each rule decides for itself; the broadest is Autopilot.')}</span>
        <span className="grow" />
        <span className="seg" role="group" aria-label={tr('时间范围', 'Time range')}>
          {DAYS.map((d) => <button key={d} type="button" aria-pressed={d === days} onClick={() => setDays(d)}>{tr(`${d} 天`, `${d} d`)}</button>)}
        </span>
        {v.canRestore
          ? <button type="button" className="btn sm" onClick={() => void act(api.autoRestore(), tr('已恢复到全部关闭之前的状态', 'The switches are back as they were before All off'))}>{tr('恢复之前的开关', 'Put the switches back')}</button>
          : <button type="button" className="btn sm" disabled={v.on === 0} title={tr('一次关闭所有规则，并记住之前哪些是开启的，可以一键恢复。适合出问题时使用。', 'Turns every rule off at once and remembers which were on, so one click puts them back. For when something goes wrong.')} onClick={() => { if (confirm(tr(`关闭已开启的 ${v.on} 条规则？之后表中的每一类对外操作都需要你批准，可以一键恢复。配置文件 gate.ownBranches 中列出的分支不受影响，仍然免批准。`, `Turn all ${v.on} rules that are on off? Every kind of outward write in this table then waits for your approval. One click puts them back. Branches listed in gate.ownBranches in the config file are not part of this table and still go out with no card.`))) void act(api.autoAllOff(), tr('已全部关闭：表中的对外操作都需要你批准', 'All off: the outward writes of this table wait for your approval')); }}>{tr('全部关闭', 'All off')}</button>}
      </div>
      <p className="small auto-sum">
        {would === 0
          ? tr(`最近 ${v.days} 天，没有可由已关闭的规则放行的卡片。`, `In the last ${v.days} days the rules that are off had no card they could have let through.`)
          : tr(`最近 ${v.days} 天，如果开启所有已关闭的规则：本可自动处理 ${would} 张卡片，其中 ${would - differs} 张与你的决定一致或仍在等你，${differs} 张不一致；这些卡片总共让任务等待了约 ${hours} 小时。`,
               `In the last ${v.days} days, with every rule that is off turned on: ${would} card${would === 1 ? '' : 's'} would have been handled alone, ${would - differs} as you decided or still waiting and ${differs} not; together they kept tasks waiting about ${hours} hours.`)}
        <span className="dim"> {tr(`已关闭的规则覆盖满 ${v.readyTasks} 个不同的任务、且没有一张不一致时，会标记为「可以开启」。`, `A rule that is off is marked "Could be turned on" once it has covered ${v.readyTasks} different tasks and never differed.`)} {tr('如果规则放行的操作事后被撤回（工单被改回、推送被覆盖、评论被删改、PR 未合并就关闭），或你标记了「不应该自动执行」，这条规则会立即自动关闭（「自动驾驶」只在你标记时关闭）。', 'When a write a rule let through is undone afterwards (the ticket moved back, the push forced over, the comment deleted or edited, the PR closed unmerged), or you mark one as "should not have run alone", that rule is turned off at once (Autopilot only by your mark).')}</span>
      </p>
      {v.rules.map((r) => <RuleRow key={r.id} r={r} days={v.days} refresh={refresh} />)}
    </div>
  );
}
