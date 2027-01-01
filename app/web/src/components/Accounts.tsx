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
  if (p && !p.signedIn) return tr(`任务已全部暂停：你选择的账号 ${p.email} 未登录。请重新登录，或在下方换一个账号。`, `Tasks are paused: ${p.email}, the account you picked, is signed out. Sign it in again, or switch to another below.`);
  if (p && !p.primary) return tr(`任务已全部暂停：你选择的账号 ${p.email} 额度已用完。${at ? `额度将于 ${at} 重置。` : ''}你也可以在下方换一个账号。`, `Tasks are paused: ${p.email}, the account you picked, is used up.${at ? ` It starts over ${at}.` : ''} You can switch to another below.`);
  if (p) return tr(`任务已全部暂停：你选择的主账号 ${p.email} 额度即将用完，剩余部分留给消息和报告。${at ? `额度将于 ${at} 重置。` : ''}你也可以在下方换一个账号。`, `Tasks are paused: ${p.email}, the primary you picked, is nearly used up; what is left is kept for messages and reports.${at ? ` It starts over ${at}.` : ''} You can switch to another below.`);
  return tr(`任务已全部暂停，剩余额度留给消息和报告。${at ? `最早有账号在 ${at} 重置额度。` : ''}`, `Tasks are paused; what is left is kept for messages and reports.${at ? ` One account starts over ${at}.` : ''}`);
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
          <div className="set-label">{a.email} {a.primary && <span className="chip ok">{tr('主账号', 'Primary')}</span>}{' '}{inUse && <span className="chip work">{tr('任务正在使用', 'In use by tasks')}</span>}{' '}<LoginChip a={a} now={now} />{' '}{same && <span className="chip off">{tr('与上面是同一个账号', 'Same account as another here')}</span>}</div>
          <div className="set-hint">{[a.org, a.plan && a.plan[0]!.toUpperCase() + a.plan.slice(1), a.mac && tr('这台 Mac 本身的登录，你的终端也在用它', "this Mac's own login, used by your terminal"), a.usageAt && tr(`${fmtAgo(a.usageAt, now)}更新`, `updated ${fmtAgo(a.usageAt, now)}`)].filter(Boolean).join(' · ')}</div>
        </div>
        {(!a.primary || renew || removable) && (
          <div className="set-c">
            {renew && !signIn && <button type="button" className="btn sm you" disabled={busy} onClick={() => void act('sign-in', { id: a.id })}>{tr('重新登录', 'Sign in again')}</button>}
            {!a.primary && a.signedIn && !same && <button type="button" className="btn sm" disabled={busy} aria-expanded={sure === 'primary'} onClick={() => setSure(sure === 'primary' ? null : 'primary')}>{tr('设为主账号', 'Make primary')}</button>}
            {removable && (sure === 'remove'
              ? <><button type="button" className="btn sm danger" disabled={busy} onClick={() => void act(`${a.id}/remove`)}>{tr('确认移除', 'Remove it')}</button><button type="button" className="btn sm quiet" onClick={() => setSure(null)}>{tr('取消', 'Cancel')}</button></>
              : <button type="button" className="btn sm" disabled={busy} onClick={() => setSure('remove')}>{tr('移除', 'Remove')}</button>)}
            {!a.primary && (
              <label className="switch small">
                <input type="checkbox" role="switch" checked={a.on} disabled={same || busy} onChange={() => void act(`${a.id}/tasks`, { on: !a.on })} />
                <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
                <span className="acct-on" aria-hidden>{a.on ? tr('已启用', 'Enabled') : tr('已停用', 'Disabled')}</span>
                <span className="sr-only">{tr(`任务可以用 ${a.email}`, `Tasks may use ${a.email}`)}</span>
              </label>
            )}
          </div>
        )}
      </div>
      {sure === 'primary' && !a.primary && (
        <div className="acct-sign">
          <span>{tr(`将 ${a.email} 设为主账号？`, `Make ${a.email} the primary?`)}</span>
          <ul>
            <li>{tr('LazyWhale 通过它的连接器收发消息，所以这个账号需要在 claude.ai 上连接好 Slack、Gmail、Jira 和 Confluence。', 'LazyWhale reads and sends messages through its connectors, so it needs its own Slack, Gmail, Jira and Confluence on claude.ai.')}</li>
            <li>{tr('新的 Claude 报告会保存在这个账号里，以前的报告仍留在原来的账号。', 'New Claude reports belong to it; earlier ones stay with the account that made them.')}</li>
            <li>{tr('你自己的终端不受影响，仍使用这台 Mac 的登录。', "Your own terminal keeps using this Mac's login.")}</li>
          </ul>
          <div className="set-c"><button type="button" className="btn sm you" disabled={busy} onClick={() => { setSure(null); void act(`${a.id}/primary`); }}>{tr('设为主账号', 'Make primary')}</button><button type="button" className="btn sm quiet" onClick={() => setSure(null)}>{tr('取消', 'Cancel')}</button></div>
        </div>
      )}
      {signIn && <SignIn s={signIn} a={a} act={act} busy={busy} />}
      <div className="acct-limits"><Limit name={tr('5 小时窗口', '5-hour window')} l={a.five} now={now} /><Limit name={tr('本周', 'This week')} l={a.week} now={now} /></div>
    </div>
  );
}

/** `a`: the account that is signed in again; none for a new one. */
function SignIn({ s, a, act, busy }: { s: AccountSignIn; a?: ClaudeAccount; act: Act; busy: boolean }) {
  const [code, setCode] = useState('');
  const cancel = <button type="button" className="btn sm quiet" onClick={() => void act('sign-in/cancel')}>{s.state === 'failed' ? tr('关闭', 'Close') : tr('取消', 'Cancel')}</button>;
  if (s.state === 'failed') return <div className="acct-sign"><span className="bad-text">{s.error}</span><div className="set-c"><button type="button" className="btn sm" disabled={busy} onClick={() => void act('sign-in', { id: s.again })}>{tr('重试', 'Try again')}</button>{cancel}</div></div>;
  if (s.state !== 'code') return <div className="acct-sign"><span className="dim">{s.state === 'starting' ? tr('正在向 Claude Code 获取登录链接…', 'Getting the sign-in link from Claude Code…') : tr('正在检查…', 'Checking…')}</span>{cancel}</div>;
  return (
    <form className="acct-sign" onSubmit={(e) => { e.preventDefault(); void act('sign-in/code', { code }); setCode(''); }}>
      <ol>
        <li>{tr('复制链接，在浏览器的无痕窗口中打开。普通窗口会直接使用你已登录的账号。', 'Copy the link and open it in a private window. A normal window signs in as the account you already use there.')}<br />
          <button type="button" className="btn sm" onClick={async () => toast((await copyText(s.url!)) ? tr('已复制', 'Copied') : tr('复制失败', 'Copy failed'))}>{tr('复制链接', 'Copy link')}</button>{' '}
          <a href={safeHref(s.url!)} target="_blank" rel="noreferrer">{tr('直接打开', 'Open it here')}</a></li>
        <li>{a ? tr(`用 ${a.email} 登录并同意授权。`, `Sign in as ${a.email}, and allow access.`) : tr('登录要添加的账号并同意授权。', 'Sign in as the account to add, and allow access.')}{a?.mac && <span className="dim"> {tr('这也会更新你终端里 claude 的登录。', 'This also renews the login of the claude in your terminal.')}</span>}</li>
        <li>{tr('把页面上显示的授权码粘贴到这里：', 'Paste the code the page shows:')}<br />
          <input type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} aria-label={tr('授权码', 'Sign-in code')} />{' '}
          <button type="submit" className="btn sm primary" disabled={busy || code.trim().length < 8}>{tr('完成', 'Finish')}</button> {cancel}</li>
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
  const steps = [...now.steps, { id: 'pause', text: tr('所有账号的额度都已用完：任务暂停，额度恢复后自动继续。', 'Nothing left: tasks pause and carry on by themselves when there is quota again.') }];
  return (
    <>
      <div className="set-row stacked">
        <div className="acct-h">
          <div className="set-l"><div className="set-label">{tr('策略', 'Strategy')}</div><div className="set-hint">{now.about}</div></div>
          <div className="set-c"><select value={now.id} aria-label={tr('策略', 'Strategy')} onChange={(e) => void save({ strategy: e.target.value })}>{d.strategies.map((x) => <option key={x.id} value={x.id}>{x.name}{x.isDefault ? tr('（默认）', ' (default)') : ''}</option>)}</select></div>
        </div>
        <ol className="acct-steps">{steps.map((x) => <li key={x.id} aria-current={x.id === on ? 'step' : undefined}>{x.text}{x.id === on && <span className="chip work">{tr('当前', 'Now')}</span>}</li>)}</ol>
        <div className="set-hint">{tr('用量取 5 小时窗口与本周用量中较高的一个。', 'Use is the higher of the 5-hour window and the week.')}</div>
      </div>
      <Percent label={tr('换账号', 'Switch accounts at')} hint={tr('账号用量达到这个比例后，任务会换到下一个账号。', 'When an account is used this far, tasks move on to the next one.')} value={set.switchAt} from={50} onChange={(n) => void save({ switchAt: n, pauseAt: Math.max(n, set.pauseAt) })} />
    </>
  );
}

/** Manual: the accounts, the one tasks use marked, and a button on each other one to use it instead. */
function Manual({ d, save, now }: { d: AccountsState; save: Save; now: number }) {
  const [busy, setBusy] = useState(false);
  const use = async (id: string) => { setBusy(true); await save({ manual: id }); setBusy(false); };
  return (
    <>
      <p className="set-hint">{tr('所选账号的额度用完后，任务会暂停，直到额度恢复或你换一个账号；LazyWhale 不会自动切换。切换后，正在工作的会话会先完成当前这一轮。', 'When the account in use is used up, tasks pause until it has quota again or you switch to another; LazyWhale does not switch by itself. After a switch, a session that is working finishes its turn first.')}</p>
      <ul className="acct-pick">{d.list.map((a) => {
        const on = a.id === d.manual, used = [[tr('5 小时', '5-hour'), a.five], [tr('本周', 'week'), a.week]] as const;
        return (
          <li key={a.id} aria-current={on || undefined}>
            <div className="set-l"><div className="set-label">{a.email} {a.primary && <span className="chip ok">{tr('主账号', 'Primary')}</span>}</div>
              <div className="set-hint">{used.some(([, l]) => l) ? tr('已用：', 'Used: ') + used.map(([name, l]) => `${name} ${l ? `${Math.round(usedPct(l, now))}%` : '–'}`).join(' · ') : tr('暂无数据', 'No reading yet')}</div></div>
            {on ? (d.choice?.kind === 'pause' ? <span className="chip off">{tr('你的选择', 'Your pick')}</span> : <span className="chip work">{tr('任务正在使用', 'In use by tasks')}</span>)
              : !a.on ? <span className="chip off">{tr('已停用', 'Disabled')}</span>
                : !a.signedIn ? <span className="chip off">{tr('未登录', 'Signed out')}</span>
                  : <button type="button" className="btn sm" disabled={busy} aria-label={tr(`任务已改用 ${a.email}`, `Use ${a.email} for tasks`)} onClick={() => void use(a.id)}>{tr('切换到此账号', 'Switch to this')}</button>}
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
    { id: 'auto', name: tr('自动', 'Automatic'), about: tr('LazyWhale 按所选策略自动切换账号。', 'LazyWhale switches accounts by a strategy.') },
    { id: 'manual', name: tr('手动', 'Manual'), about: tr('由你选择任务使用哪个账号，切换也由你决定。', 'You pick the account tasks use, and switch it yourself.') },
  ];
  return (
    <section className="acct-strategy">
      <h3>{tr('账号切换', 'Switching accounts')}</h3>
      <p className="set-hint">{several ? tr('由谁决定任务使用哪个账号。', 'Who decides which account tasks use.') : tr('由谁决定任务使用哪个账号。添加第二个账号后生效。', 'Who decides which account tasks use. It applies once you add a second account.')}</p>
      {paused && <p className="acct-stop bad-text">{paused}</p>}
      <div className="acct-modes" role="radiogroup" aria-label={tr('账号切换', 'Switching accounts')}>
        {modes.map((m) => (
          <label key={m.id} className={`acct-mode ${d.mode === m.id ? 'on' : ''}`}>
            <input type="radio" name="acct-mode" checked={d.mode === m.id} onChange={() => to(m.id)} />
            <span><span className="set-label">{m.name}{m.id === 'auto' && <> <span className="chip off">{tr('默认', 'Default')}</span></>}</span><span className="set-hint">{m.about}</span></span>
          </label>
        ))}
      </div>
      <div className="acct-under">{d.mode === 'manual' ? <Manual d={d} save={save} now={now} /> : <Automatic d={d} set={set} save={save} />}</div>
      <Percent label={tr('主账号为消息预留的额度', 'Stop using the primary at')} hint={tr('自动和手动模式都适用：主账号用量达到这个比例后，任务不再使用它，剩余部分留给消息和报告。', 'In both modes: when the primary is used this far, tasks leave it alone; the rest is kept for messages and reports.')} value={set.pauseAt} from={set.switchAt} onChange={(n) => void save({ pauseAt: n })} />
    </section>
  );
}

type Act = (what: Parameters<typeof api.accountsDo>[0], body?: unknown) => Promise<void>;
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
      {d.list.length === 0 && <div className="set-row"><div className="set-hint">{tr('这台 Mac 上没有找到 Claude 账号。在终端运行 claude 并登录，该账号就会成为主账号。如果 Claude Code 使用的是 API key，则无需处理，LazyWhale 会沿用。', 'No Claude account found on this Mac. Run claude in a terminal and sign in: that is the primary account. If your Claude Code uses an API key, you need nothing here: LazyWhale uses it too.')}</div></div>}
      {d.list.length > 0 && !d.list.some((a) => a.primary) && <div className="set-row"><div className="set-hint">{tr('这台 Mac 本身没有登录 Claude 账号，LazyWhale 和任务仍在使用它的 API key 或云服务商。要使用添加的账号，请将它设为主账号。', 'This Mac has no Claude account of its own, so LazyWhale and its tasks still use its API key or cloud provider. To use an account you added, make it the primary.')}</div></div>}
      {!d.list.some((a) => a.id === d.signIn?.again) && <div className="set-row stacked">
        {d.signIn ? <SignIn s={d.signIn} act={act} busy={busy} /> : <div className="set-c"><button type="button" className="btn sm" disabled={busy} onClick={() => void act('sign-in')}>{tr('添加账号', 'Add account')}</button><span className="set-hint">{tr('登录信息由 Claude Code 自己保存，LazyWhale 看不到 token。', 'Claude Code keeps the login itself; LazyWhale never sees a token.')}</span></div>}
      </div>}
      <Switching d={d} save={save} now={now} />
    </>
  );
}
