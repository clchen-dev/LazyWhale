// Settings → Claude accounts: the accounts task sessions may run on, how much of each is used, adding one, and the
// switching: automatic by a strategy, or by hand (app/server/src/core/accounts.ts, accountStrategy.ts).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { loginLeft, type AccountMode, type AccountSettings, type AccountSignIn, type AccountsState, type ClaudeAccount } from '@ws/shared';
import { api, errorText } from '../api';
import { useNow, useSnapshot } from '../queries';
import { toast } from '../store';
import { copyText } from '../lib/clipboard';
import { fmtAgo } from '../lib/format';
import { safeHref } from '../lib/safeHref';
import { tr } from '../lib/i18n';
import { Limit, usedPct } from './UsageLimit';
import { LoginChip } from './LoginExpiry';

/** Why tasks pause. Which account they use is a chip on the account itself. */
function pausedText({ choice: c }: AccountsState): string | null {
  if (c?.kind !== 'pause') return null;
  const p = c.picked, at = c.until ? new Date(c.until).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  if (p && !p.signedIn) return tr('accounts.tasksArePausedThe', { email: p.email });
  if (p && !p.primary) return tr('accounts.tasksArePausedTheAccount', { email: p.email, at, hasAt: !!at });
  if (p) return tr('accounts.tasksArePausedThePrimary', { email: p.email, at, hasAt: !!at });
  return tr('accounts.tasksArePausedWhat', { at, hasAt: !!at });
}

function Account({ a, same, only, inUse, signIn, act, busy, now }: { a: ClaudeAccount; same: boolean; only: boolean; inUse: boolean; signIn: AccountSignIn | null; act: Act; busy: boolean; now: number }) {
  const [sure, setSure] = useState<'remove' | 'primary' | null>(null);
  const renew = !a.signedIn || loginLeft(a, now) !== null;
  // The primary goes only where this Mac has no Claude account of its own to go back to.
  const removable = !a.mac && (!a.primary || only);
  return (
    <div className="set-row stacked">
      <div className="acct-h">
        <div className="set-l">
          <div className="set-label">{a.email} {a.primary && <span className="chip ok">{tr('common.primary')}</span>}{' '}{inUse && <span className="chip work">{tr('accounts.inUseByTasks')}</span>}{' '}<LoginChip a={a} now={now} />{' '}{same && <span className="chip off">{tr('accounts.sameAccountAsAnother')}</span>}</div>
          <div className="set-hint">{[a.org, a.plan && a.plan[0]!.toUpperCase() + a.plan.slice(1), a.mac && tr('accounts.thisMacsOwnLogin'), a.usageAt && tr('accounts.updated', { usageAt: fmtAgo(a.usageAt, now) })].filter(Boolean).join(' · ')}</div>
        </div>
        {(!a.primary || renew || removable) && (
          <div className="set-c">
            {renew && !signIn && <button type="button" className="btn sm you" disabled={busy} onClick={() => void act('sign-in', { id: a.id })}>{tr('common.signInAgain')}</button>}
            {!a.primary && a.signedIn && !same && <button type="button" className="btn sm" disabled={busy} aria-expanded={sure === 'primary'} onClick={() => setSure(sure === 'primary' ? null : 'primary')}>{tr('accounts.makePrimary')}</button>}
            {removable && (sure === 'remove'
              ? <><button type="button" className="btn sm danger" disabled={busy} onClick={() => void act(`${a.id}/remove`)}>{tr('accounts.removeIt')}</button><button type="button" className="btn sm quiet" onClick={() => setSure(null)}>{tr('common.cancel')}</button></>
              : <button type="button" className="btn sm" disabled={busy} onClick={() => setSure('remove')}>{tr('common.remove')}</button>)}
            {!a.primary && (
              <label className="switch small">
                <input type="checkbox" role="switch" checked={a.on} disabled={same || busy} onChange={() => void act(`${a.id}/tasks`, { on: !a.on })} />
                <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
                <span className="acct-on" aria-hidden>{a.on ? tr('accounts.enabled') : tr('common.disabled')}</span>
                <span className="sr-only">{tr('accounts.tasksMayUse', { email: a.email })}</span>
              </label>
            )}
          </div>
        )}
      </div>
      {sure === 'primary' && !a.primary && (
        <div className="acct-sign">
          <span>{tr('accounts.makeThePrimary', { email: a.email })}</span>
          <ul>
            <li>{tr('accounts.lazywhaleReadsAndSends')}</li>
            <li>{tr('accounts.newClaudeReportsBelong')}</li>
            <li>{tr('accounts.yourOwnTerminalKeeps')}</li>
          </ul>
          <div className="set-c"><button type="button" className="btn sm you" disabled={busy} onClick={() => { setSure(null); void act(`${a.id}/primary`); }}>{tr('accounts.makePrimary')}</button><button type="button" className="btn sm quiet" onClick={() => setSure(null)}>{tr('common.cancel')}</button></div>
        </div>
      )}
      {signIn && <SignIn s={signIn} a={a} act={act} busy={busy} />}
      <div className="acct-limits"><Limit name={tr('accounts.n5HourWindow')} l={a.five} now={now} /><Limit name={tr('common.thisWeek')} l={a.week} now={now} /></div>
    </div>
  );
}

/** `a`: the account that is signed in again; none for a new one. */
export function SignIn({ s, a, act, busy }: { s: AccountSignIn; a?: ClaudeAccount; act: Act; busy: boolean }) {
  const [code, setCode] = useState('');
  const cancel = <button type="button" className="btn sm quiet" onClick={() => void act('sign-in/cancel')}>{s.state === 'failed' ? tr('common.close') : tr('common.cancel')}</button>;
  if (s.state === 'failed') return <div className="acct-sign"><span className="bad-text">{s.error}</span><div className="set-c"><button type="button" className="btn sm" disabled={busy} onClick={() => void act('sign-in', { id: s.again })}>{tr('common.tryAgain')}</button>{cancel}</div></div>;
  if (s.state !== 'code') return <div className="acct-sign"><span className="dim">{s.state === 'starting' ? tr('accounts.gettingTheSignIn') : tr('common.checking')}</span>{cancel}</div>;
  return (
    <form className="acct-sign" onSubmit={(e) => { e.preventDefault(); void act('sign-in/code', { code }); setCode(''); }}>
      <ol>
        <li>{tr('accounts.copyTheLinkAnd')}<br />
          <button type="button" className="btn sm" onClick={async () => toast((await copyText(s.url!)) ? tr('common.copied') : tr('common.copyFailed'))}>{tr('accounts.copyLink')}</button>{' '}
          <a href={safeHref(s.url!)} target="_blank" rel="noreferrer">{tr('accounts.openItHere')}</a></li>
        <li>{a ? tr('accounts.signInAsAnd', { email: a.email }) : tr('accounts.signInAsThe')}{a?.mac && <span className="dim"> {tr('accounts.thisAlsoRenewsThe')}</span>}</li>
        <li>{tr('accounts.pasteTheCodeThe')}<br />
          <input type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} aria-label={tr('accounts.signInCode')} />{' '}
          <button type="submit" className="btn sm primary" disabled={busy || code.trim().length < 8}>{tr('accounts.finish')}</button> {cancel}</li>
      </ol>
    </form>
  );
}

type Save = (patch: Partial<AccountSettings>) => Promise<void>;
const STEPS = [50, 60, 70, 75, 80, 85, 90, 95, 99];
/** One limit in percent, as a row with a list. */
function Percent({ label, hint, value, from, onChange }: { label: string; hint: string; value: number; from: number; onChange: (n: number) => void }) {
  return (
    <div className="set-row"><div className="set-l"><div className="set-label">{label}</div><div className="set-hint">{hint}</div></div>
      <div className="set-c"><select value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))}>
        {[...new Set([...STEPS, value])].filter((n) => n >= from).sort((x, y) => x - y).map((n) => <option key={n} value={n}>{n}%</option>)}
      </select></div></div>
  );
}

/** Automatic: which strategy, its steps with the one that applies now marked, and the limit they use. */
function Automatic({ d, set, save }: { d: AccountsState; set: Limits; save: Save }) {
  const now = d.strategies.find((x) => x.id === d.strategy);
  if (!now) return null;
  const c = d.choice, on = d.list.length < 2 || !c ? null : c.kind === 'pause' ? 'pause' : c.step;
  const steps = [...now.steps, { id: 'pause', text: tr('accounts.nothingLeftTasksPause') }];
  return (
    <>
      <div className="set-row stacked">
        <div className="acct-h">
          <div className="set-l"><div className="set-label">{tr('accounts.strategy')}</div><div className="set-hint">{now.about}</div></div>
          <div className="set-c"><select value={now.id} aria-label={tr('accounts.strategy')} onChange={(e) => void save({ strategy: e.target.value })}>{d.strategies.map((x) => <option key={x.id} value={x.id}>{x.name}{x.isDefault ? tr('accounts.default') : ''}</option>)}</select></div>
        </div>
        <ol className="acct-steps">{steps.map((x) => <li key={x.id} aria-current={x.id === on ? 'step' : undefined}>{x.text}{x.id === on && <span className="chip work">{tr('common.now')}</span>}</li>)}</ol>
        <div className="set-hint">{tr('accounts.useIsTheHigher')}</div>
      </div>
      <Percent label={tr('accounts.switchAccountsAt')} hint={tr('accounts.whenAnAccountIs')} value={set.switchAt} from={50} onChange={(n) => void save({ switchAt: n, pauseAt: Math.max(n, set.pauseAt) })} />
    </>
  );
}

/** Manual: the accounts, the one tasks use marked, and a button on each other one to use it instead. */
function Manual({ d, save, now }: { d: AccountsState; save: Save; now: number }) {
  const [busy, setBusy] = useState(false);
  const use = async (id: string) => { setBusy(true); await save({ manual: id }); setBusy(false); };
  return (
    <>
      <p className="set-hint">{tr('accounts.whenTheAccountIn')}</p>
      <ul className="acct-pick">{d.list.map((a) => {
        const on = a.id === d.manual, used = [[tr('common.n5Hour'), a.five], [tr('accounts.week'), a.week]] as const;
        return (
          <li key={a.id} aria-current={on || undefined}>
            <div className="set-l"><div className="set-label">{a.email} {a.primary && <span className="chip ok">{tr('common.primary')}</span>}</div>
              <div className="set-hint">{used.some(([, l]) => l) ? tr('accounts.used') + used.map(([name, l]) => `${name} ${l ? `${Math.round(usedPct(l, now))}%` : '–'}`).join(' · ') : tr('common.noReadingYet')}</div></div>
            {on ? (d.choice?.kind === 'pause' ? <span className="chip off">{tr('accounts.yourPick')}</span> : <span className="chip work">{tr('accounts.inUseByTasks')}</span>)
              : !a.on ? <span className="chip off">{tr('common.disabled')}</span>
                : !a.signedIn ? <span className="chip off">{tr('accounts.signedOut')}</span>
                  : <button type="button" className="btn sm" disabled={busy} aria-label={tr('accounts.useForTasks', { email: a.email })} onClick={() => void use(a.id)}>{tr('accounts.switchToThis')}</button>}
          </li>
        );
      })}</ul>
    </>
  );
}

type Limits = Pick<AccountSettings, 'switchAt' | 'pauseAt'>;
/** Who switches accounts: LazyWhale (Automatic, with its strategy) or you (Manual, with the account to use). What belongs to the one in use is shown under it. */
function Switching({ d, save, now }: { d: AccountsState; save: Save; now: number }) {
  const set = useSnapshot().data?.settings?.accounts ?? { switchAt: 80, pauseAt: 95 };
  const several = d.list.length > 1, paused = several ? pausedText(d) : null;
  // Manual starts with the account tasks are on now, so choosing it changes nothing by itself.
  const to = (mode: AccountMode) => void save(mode === 'manual' ? { mode, manual: d.choice?.kind === 'use' ? d.choice.id : d.list.find((a) => a.primary)?.id ?? '' } : { mode });
  const modes: { id: AccountMode; name: string; about: string }[] = [
    { id: 'auto', name: tr('accounts.automatic'), about: tr('accounts.lazywhaleSwitchesAccountsBy') },
    { id: 'manual', name: tr('accounts.manual'), about: tr('accounts.youPickTheAccount') },
  ];
  return (
    <section className="acct-strategy">
      <h3>{tr('accounts.switchingAccounts')}</h3>
      <p className="set-hint">{several ? tr('accounts.whoDecidesWhichAccount') : tr('accounts.whoDecidesWhichAccountTasks')}</p>
      {paused && <p className="acct-stop bad-text">{paused}</p>}
      <div className="acct-modes" role="radiogroup" aria-label={tr('accounts.switchingAccounts')}>
        {modes.map((m) => (
          <label key={m.id} className={`acct-mode ${d.mode === m.id ? 'on' : ''}`}>
            <input type="radio" name="acct-mode" checked={d.mode === m.id} onChange={() => to(m.id)} />
            <span><span className="set-label">{m.name}{m.id === 'auto' && <> <span className="chip off">{tr('accounts.default2')}</span></>}</span><span className="set-hint">{m.about}</span></span>
          </label>
        ))}
      </div>
      <div className="acct-under">{d.mode === 'manual' ? <Manual d={d} save={save} now={now} /> : <Automatic d={d} set={set} save={save} />}</div>
      <Percent label={tr('accounts.stopUsingThePrimary')} hint={tr('accounts.inBothModesWhen')} value={set.pauseAt} from={set.switchAt} onChange={(n) => void save({ pauseAt: n })} />
    </section>
  );
}

export type Act = (what: Parameters<typeof api.accountsDo>[0], body?: unknown) => Promise<void>;
export function Accounts() {
  const qc = useQueryClient();
  const d = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 30_000,
    // While a sign-in is open the page also asks by itself, behind other windows too: the user is on the sign-in page then.
    refetchInterval: (q) => (q.state.data?.signIn && q.state.data.signIn.state !== 'failed' ? 3000 : false), refetchIntervalInBackground: true }).data;
  const now = useNow(60_000);
  const [busy, setBusy] = useState(false);
  const act: Act = async (what, body) => {
    setBusy(true);
    try { qc.setQueryData<AccountsState>(['accounts'], await api.accountsDo(what, body)); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const save: Save = async (patch) => {
    try { await api.setSettings({ accounts: patch }); await qc.invalidateQueries({ queryKey: ['accounts'] }); } catch (e) { toast(errorText(e), true); }
  };
  if (!d) return null;
  const several = d.list.length > 1;
  return (
    <>
      {d.list.map((a) => <Account key={a.id} a={a} only={!d.list.some((x) => x.mac)} inUse={several && d.choice?.kind === 'use' && d.choice.id === a.id} same={!a.primary && d.list.some((x) => x !== a && (x.primary || x.mac) && x.email.toLowerCase() === a.email.toLowerCase() && !(a.mac && !x.primary))} signIn={d.signIn?.again === a.id ? d.signIn : null} act={act} busy={busy} now={now} />)}
      {d.list.length === 0 && <div className="set-row"><div className="set-hint">{tr('accounts.noClaudeAccountFound')}</div></div>}
      {d.list.length > 0 && !d.list.some((a) => a.primary) && <div className="set-row"><div className="set-hint">{tr('accounts.thisMacHasNo')}</div></div>}
      {!d.list.some((a) => a.id === d.signIn?.again) && <div className="set-row stacked">
        {d.signIn ? <SignIn s={d.signIn} act={act} busy={busy} /> : <div className="set-c"><button type="button" className="btn sm" disabled={busy} onClick={() => void act('sign-in')}>{tr('accounts.addAccount')}</button><span className="set-hint">{tr('accounts.claudeCodeKeepsThe')}</span></div>}
      </div>}
      <Switching d={d} save={save} now={now} />
    </>
  );
}
