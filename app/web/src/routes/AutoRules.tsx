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
import { confirmed } from '../lib/confirmed';
import { NotAloneButton } from '../components/LookCard';

const DAYS = [7, 14, 30] as const;

/** One line on what turning this rule on would have changed, for the confirmation and the row. */
const wouldLine = (r: AutoRuleView, days: number) => r.would === 0
  ? tr('autoRules.noCardInThe', { days })
  : tr('autoRules.inTheLastDays', { days, would: r.would, wouldTasks: r.wouldTasks, approved: r.approved, differs: r.differs, waiting: r.waiting ? r.waiting : '', hasWaiting: !!r.waiting });

function RuleRow({ r, days, refresh }: { r: AutoRuleView; days: number; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    const next = !r.on;
    // Before a rule is turned on, what it would have changed is on the screen: its own numbers, and where it differs from you.
    if (next && !await confirmed(`${tr('autoRules.turnOn', { title: r.title })}\n\n${r.covers}\n\n${wouldLine(r, days)}${r.differs ? `\n\n${tr('autoRules.whereItDiffers')}${r.differ.slice(0, 5).map((d) => `${d.id}${d.reason ? `（${d.reason.slice(0, 60)}）` : ''}`).join('；')}` : ''}`, { yes: tr('cron.turnOn') })) return;
    setBusy(true);
    try {
      await api.setAutoRule(r.id, next);
      toast(next ? tr('autoRules.isOnWhatIt', { title: r.title }) : tr('autoRules.isOffTheseWrites', { title: r.title }));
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
        {r.ready && <span className="chip ok" title={tr('autoRules.whileOffItCovered', { wouldTasks: r.wouldTasks })}>{tr('autoRules.couldBeTurnedOn')}</span>}
        {r.differs > 0 && <span className="chip bad">{tr('autoRules.differ', { differs: r.differs })}</span>}
        {r.bad > 0 && <span className="chip bad" title={tr('autoRules.howManyOfThe')}>{tr('autoRules.wentWrongAfter', { bad: r.bad })}</span>}
        <span className="grow" />
        <span className="small dim">{r.ran > 0 ? tr('autoRules.ranTimeOneOther', { ran: r.ran, days }) : r.on ? tr('autoRules.nothingRanInDays', { days }) : ''}</span>
      </div>
      {r.narrowed && (
        <p className="small auto-narrowed">
          <b>{tr('autoRules.lazywhaleTurnedItOff', { at: fmtTime(r.narrowed.at) })}</b>{r.narrowed.why}
          <span className="dim"> {tr('autoRules.whetherItGoesOn', { action: r.narrowed.action })}</span>
        </p>
      )}
      <p className="small auto-rule-c">{r.covers}{r.templates.length > 0 && <span className="dim"> {tr('autoRules.onlyInTasksOf', { templates: r.templates.join(tr('common.and')) })}</span>}</p>
      {r.judged && <p className="small dim auto-rule-c">{wouldLine(r, days)}{r.approved > 0 && r.waitHours > 0 ? tr('autoRules.thoseApprovalsWaitedHours', { waitHours: r.waitHours }) : ''}</p>}
      {r.recent.length > 0 && (
        <details className="auto-differ">
          <summary className="small">{tr('autoRules.theLastThatWent', { n: r.recent.length })}</summary>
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
          <summary className="small">{tr('autoRules.theItWouldHave', { differs: r.differs })}</summary>
          <table className="tbl">
            <tbody>
              {r.differ.map((d) => (
                <tr key={d.id}>
                  <td className="mono small">{d.id}</td>
                  <td>{d.task ? <TaskLink id={d.task} /> : null}</td>
                  <td className="small">{d.summary}</td>
                  <td className="small">{d.reason || <span className="dim">{tr('autoRules.noReasonGiven')}</span>}</td>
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
  if (!v) return <p className="dim small">{q.isError ? errorText(q.error) : tr('common.loading2')}</p>;
  const off = v.rules.filter((r) => !r.on && r.judged);
  const would = off.reduce((n, r) => n + r.would, 0), differs = off.reduce((n, r) => n + r.differs, 0), hours = Math.round(off.reduce((n, r) => n + r.waitHours, 0));
  return (
    <div className="auto-rules">
      <div className="auto-top">
        <b>Auto {v.on}/{v.total}</b>
        <span className="small dim">{tr('autoRules.anOutwardWriteCovered')}</span>
        <span className="grow" />
        <span className="seg" role="group" aria-label={tr('autoRules.timeRange')}>
          {DAYS.map((d) => <button key={d} type="button" aria-pressed={d === days} onClick={() => setDays(d)}>{tr('autoRules.d', { days: d })}</button>)}
        </span>
        {v.canRestore
          ? <button type="button" className="btn sm" onClick={() => void act(api.autoRestore(), tr('autoRules.theSwitchesAreBack'))}>{tr('autoRules.putTheSwitchesBack')}</button>
          : <button type="button" className="btn sm" disabled={v.on === 0} title={tr('autoRules.turnsEveryRuleOff')} onClick={async () => { if (await confirmed(tr('autoRules.turnAllRulesThat', { on: v.on }), { yes: tr('autoRules.allOff') })) void act(api.autoAllOff(), tr('autoRules.allOffTheOutward')); }}>{tr('autoRules.allOff')}</button>}
      </div>
      <p className="small auto-sum">
        {would === 0
          ? tr('autoRules.inTheLastDaysThe', { days: v.days })
          : tr('autoRules.inTheLastDaysWith', { days: v.days, would, would2: would - differs, differs, hours })}
        <span className="dim"> {tr('autoRules.aRuleThatIs', { readyTasks: v.readyTasks })} {tr('autoRules.whenAWriteA')}</span>
      </p>
      {v.rules.map((r) => <RuleRow key={r.id} r={r} days={v.days} refresh={refresh} />)}
    </div>
  );
}
