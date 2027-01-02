import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountsState, GuideAgent, GuideWork } from '@ws/shared';
import { api, errorText } from '../api';
import { SignIn, type Act as AccountAct } from '../components/Accounts';
import { AskFirst } from '../components/AskFirst';
import { GUIDE } from '../components/GuideButton';
import { AddApi } from '../components/ModelApis';
import { ProjectsFolder } from '../components/ProjectsFolder';
import { SettingsIcon } from '../components/SettingsIcon';
import { copyText } from '../lib/clipboard';
import { locale, tr } from '../lib/i18n';
import { safeHref } from '../lib/safeHref';
import { usePluginState } from '../queries';
import { toast, useUi } from '../store';
import { InUseNow } from './Models';

/*
 * The setup guide (plugins/guide, app/server/src/core/guide.ts): three short pages a new user is led through, and anyone
 * can open again from Settings. Every agent shows one state and one button, which is the next step for it.
 */

const CLAUDE = 'claude', KEY = ['guide'], WORK = ['guide-work'];
const ABOUT: Record<string, () => string> = { claude: () => tr('guide.aboutClaude'), codex: () => tr('guide.aboutCodex'), 'opencode-go': () => tr('guide.aboutOpencodeGo'), opencode: () => tr('guide.aboutOpencode'), grok: () => tr('guide.aboutGrok') };
/** As they are shown; one this page does not know comes after them. */
const GO = 'opencode-go', ORDER = ['codex', CLAUDE, GO, 'opencode', 'grok'];
const place = (a: GuideAgent) => { const i = ORDER.indexOf(a.id); return i < 0 ? ORDER.length : i; };
const size = (bytes: number) => new Intl.NumberFormat(locale(), { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 }).format(bytes / 1e6);
const going = (w: GuideWork | null) => !!w && !w.error;
/** `checking`: its install or sign-in has just ended, and what that changed is not known yet. */
type Shown = GuideAgent & { checking?: boolean };

/** The agents, looked at again when the page comes back to the front, and each second only what goes on. */
function useGuide() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: api.guide, staleTime: 5000, refetchOnWindowFocus: true });
  const w = useQuery({ queryKey: WORK, queryFn: api.guideWork, enabled: !!q.data?.agents.some((a) => going(a.work)), refetchInterval: 1000, refetchIntervalInBackground: true });
  const newer = w.data && w.dataUpdatedAt > q.dataUpdatedAt ? w.data : null;
  // Until then the state is the one from before, and "not on this Mac" right after an install would look like a failure.
  const agents = q.data?.agents.map((a): Shown => (newer && a.id in newer ? { ...a, work: newer[a.id]!, checking: going(a.work) && !newer[a.id] && !q.isError } : a)).sort((a, b) => place(a) - place(b));
  const again = () => qc.invalidateQueries({ queryKey: KEY });
  // Something has just ended: what it changed is asked for.
  const ended = !!newer && !!q.data?.agents.some((a) => going(a.work) && !going(newer[a.id] ?? null));
  useEffect(() => { if (ended) void qc.invalidateQueries({ queryKey: KEY }); }, [ended, qc]);
  return { agents, git: q.data?.git ?? true, failed: q.isError, asking: q.isFetching, again };
}
type Act = (a: GuideAgent, what: 'install' | 'sign-in' | 'cancel' | 'on') => Promise<void>;

function Working({ a, w, act }: { a: GuideAgent; w: GuideWork; act: Act }) {
  const [code, setCode] = useState('');
  const cancel = <button type="button" className="btn sm quiet" onClick={() => void act(a, 'cancel')}>{w.error ? tr('common.close') : tr('common.cancel')}</button>;
  if (w.error) return <div className="gd-work"><span className="bad" role="alert">{w.error}</span><span className="gd-do"><button type="button" className="btn sm" onClick={() => void act(a, w.doing === 'install' ? 'install' : 'sign-in')}>{tr('common.tryAgain')}</button>{cancel}</span></div>;
  if (w.doing === 'install') {
    const n = w.percent ?? 0;
    return (
      <div className="gd-work">
        <span className="gd-bar" role="progressbar" aria-label={tr('guide.installing', { name: a.title })} aria-valuenow={n} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${n}%` }} /></span>
        <span className="dim small">{n < 97 ? tr('guide.downloading', { n }) : tr('guide.almostDone')}</span>{cancel}
      </div>
    );
  }
  return (
    <div className="gd-work">
      <span className="dim">{w.url ? tr('guide.finishInTheBrowser') : tr('guide.openingTheSignIn')}</span>
      <span className="gd-do">
        {w.url && <><a className="btn sm" href={safeHref(w.url)} target="_blank" rel="noreferrer">{tr('guide.openThePageAgain')}</a>
          <button type="button" className="btn sm quiet" onClick={async () => toast((await copyText(w.url!)) ? tr('common.copied') : tr('common.copyFailed'))}>{tr('accounts.copyLink')}</button></>}
        {cancel}
      </span>
      {a.id === CLAUDE && w.url && (
        <form className="gd-code" onSubmit={(e) => { e.preventDefault(); void api.accountsDo('sign-in/code', { code }).catch((x) => toast(errorText(x), true)); setCode(''); }}>
          <label htmlFor="gd-code" className="dim small">{tr('guide.itShowsACode')}</label>
          <input id="gd-code" className="input" type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
          <button type="submit" className="btn sm" disabled={code.trim().length < 8}>{tr('accounts.finish')}</button>
        </form>
      )}
    </div>
  );
}

const ByHand = ({ command, again, asking }: { command: string; again: () => void; asking: boolean }) => (
  <details className="gd-hand">
    <summary>{tr('guide.byHand')}</summary>
    <p className="dim small">{tr('guide.runThisInTerminal')}</p>
    <pre><code>{command}</code></pre>
    <button type="button" className="btn sm quiet" onClick={async () => toast((await copyText(command)) ? tr('common.copied') : tr('common.copyFailed'))}>{tr('common.copy')}</button>
    <button type="button" className="btn sm quiet" disabled={asking} onClick={again}>{tr('common.checkAgain')}</button>
  </details>
);

/** What an agent's state means, in one line. */
function says(a: GuideAgent): ReactNode {
  const mb = a.bytes ? size(a.bytes) : '';
  switch (a.state) {
    case 'ready': return <span className="gd-ok">{[tr('guide.ready'), a.free && tr('guide.freeModels'), a.who, a.version].filter(Boolean).join(' · ')}</span>;
    case 'none': return tr('guide.cannotBeInstalled');
    case 'install': return tr('guide.notOnThisMac', { mb });
    case 'version': return tr('guide.anotherVersion', { version: a.version ?? '?', tested: a.tested ?? '', mb });
    case 'signIn': return a.plugin ? tr('guide.notSignedInHere', { name: a.title }) : tr('guide.notSignedIn');
    case 'needsApi': return tr('guide.needsAnApi');
    case 'off': return tr('guide.turnedOff');
    default: return <span className="bad">{a.problem ?? tr('models.cannotBeUsedNow')}</span>;
  }
}

function AgentCard({ a, act, toApi, again, asking, lead, children }: { a: Shown; /** Its button is the one that stands out. */ lead?: boolean; act: Act; toApi: () => void; again: () => void; asking: boolean; children?: ReactNode }) {
  const first = lead ? 'btn sm you' : 'btn sm';
  const button = a.work || a.checking ? null
    : a.state === 'install' ? <button type="button" className={first} onClick={() => void act(a, 'install')}>{tr('guide.install')}</button>
      : a.state === 'version' ? <button type="button" className={first} onClick={() => void act(a, 'install')}>{tr('guide.getIt', { version: a.tested ?? '' })}</button>
        : (a.state === 'signIn' || (a.state === 'ready' && a.free)) && a.canSignIn ? <button type="button" className={a.free ? 'btn sm' : first} onClick={() => void act(a, 'sign-in')}>{tr('guide.signIn')}</button>
          : a.state === 'needsApi' ? <button type="button" className="btn sm" onClick={toApi}>{tr('guide.addAKey')}</button>
            : a.state === 'off' ? <button type="button" className="btn sm" onClick={() => void act(a, 'on')}>{tr('guide.turnOn')}</button>
              : a.state === 'ready' || a.state === 'none' ? null : <button type="button" className="btn sm" disabled={asking} onClick={again}>{tr('common.checkAgain')}</button>;
  return (
    <li className="gd-agent">
      <SettingsIcon id={a.id} big />
      <div className="gd-main">
        <div className="gd-name"><b>{a.title}</b></div>
        <p className="dim">{ABOUT[a.id]?.()}</p>
        {a.work ? <Working a={a} w={a.work} act={act} /> : <p className="gd-state" role={a.checking ? 'status' : undefined}>{a.checking ? tr('common.checking') : says(a)}</p>}
        {!a.work && !a.checking && (a.state === 'install' || a.state === 'version') && a.command && <ByHand command={a.command} again={again} asking={asking} />}
        {a.free && !a.work && !a.checking && <p className="dim small">{tr(a.who ? 'guide.accountWithoutGo' : 'guide.freeWithoutAccount')}</p>}
        {children}
      </div>
      <div className="gd-button">{button}{a.state === 'ready' && !button && !a.work && !a.checking && <span className="gd-tick" role="img" aria-label={tr('guide.ready')}>✓</span>}</div>
    </li>
  );
}

const anyReady = (agents: GuideAgent[]) => agents.some((a) => a.state === 'ready');

/** A second Claude account, with the same steps as in Settings → Claude accounts. */
function MoreAccounts() {
  const qc = useQueryClient(), [busy, setBusy] = useState(false);
  const d = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 30_000, refetchInterval: (q) => (q.state.data?.signIn && q.state.data.signIn.state !== 'failed' ? 3000 : false), refetchIntervalInBackground: true }).data;
  const act: AccountAct = async (what, body) => {
    setBusy(true);
    try { qc.setQueryData<AccountsState>(['accounts'], await api.accountsDo(what, body)); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  if (!d) return null;
  const others = d.list.filter((a) => !a.primary);
  return (
    <div className="gd-more">
      {others.length > 0 && <p className="dim small">{tr('guide.alsoSignedIn', { who: others.map((a) => a.email).join(', ') })}</p>}
      {d.signIn && !d.signIn.again ? <SignIn s={d.signIn} act={act} busy={busy} /> : <button type="button" className="linky" disabled={busy || !!d.signIn} onClick={() => void act('sign-in')}>{tr('guide.addAnotherAccount')}</button>}
    </div>
  );
}

function Agents({ g, act, toApi }: { g: ReturnType<typeof useGuide>; act: Act; toApi: (provider?: string) => void }) {
  // OpenCode is there once, on its own models. With a key it is the next page's, and only said here once it works.
  const shown = g.agents!.filter((a) => a.id !== 'opencode' || a.state === 'ready');
  // They are all equal. Until one is connected, the first that has a next step is the filled button on the page.
  const lead = anyReady(g.agents!) ? undefined : shown.find((a) => a.state === 'install' || a.state === 'version' || (a.state === 'signIn' && a.canSignIn))?.id;
  return (<>
    <ul className="gd-list set-card">
      {shown.map((a) => <AgentCard key={a.id} a={a} lead={a.id === lead} act={act} toApi={() => toApi()} again={() => void g.again()} asking={g.asking}>{a.id === CLAUDE && a.state === 'ready' && !a.work && <MoreAccounts />}
        {a.id === GO && a.state !== 'ready' && !a.work && <div className="gd-more"><button type="button" className="linky" onClick={() => toApi()}>{tr('guide.orWithAKey')}</button></div>}</AgentCard>)}
      <li className="gd-agent">
        <SettingsIcon id="models" big />
        <div className="gd-main"><div className="gd-name"><b>{tr('guide.geminiAndOthers')}</b></div><p className="dim">{tr('guide.aboutGemini')}</p></div>
        <div className="gd-button"><button type="button" className="btn sm" onClick={() => toApi('gemini')}>{tr('guide.useAKey')}</button></div>
      </li>
    </ul>
    <p className="gd-foot-note"><button type="button" className="linky" disabled={g.asking} onClick={() => void g.again()}>{g.asking ? tr('common.checking') : tr('common.checkAgain')}</button></p>
  </>);
}

function Api({ g, act, provider }: { g: ReturnType<typeof useGuide>; act: Act; provider?: string }) {
  const qc = useQueryClient(), { data } = useQuery({ queryKey: ['model-apis'], queryFn: api.modelApis });
  const [adding, setAdding] = useState(!!provider);
  const open = g.agents!.find((a) => a.id === 'opencode');
  if (!data) return <p className="empty-note">{tr('common.checking')}</p>;
  const form = adding || data.list.length === 0;
  return (<>
    {data.list.length > 0 && <ul className="gd-list set-card">{data.list.map((a) => (
      <li key={a.id} className="gd-agent">
        <SettingsIcon id="models" big />
        <div className="gd-main"><div className="gd-name"><b>{a.name}</b></div><p className={a.error || !a.tools ? 'bad' : 'dim'}>{a.error ?? (a.tools ? a.model : tr('guide.modelCannotDoTasks', { model: a.model }))}</p></div>
        <div className="gd-button">{!a.error && a.tools && <span className="gd-tick" role="img" aria-label={tr('guide.ready')}>✓</span>}</div>
      </li>))}</ul>}
    {form ? <div className="gd-api"><AddApi providers={data.providers} start={provider} onAdded={() => { setAdding(false); void qc.invalidateQueries({ queryKey: ['model-apis'] }); void g.again(); }} /></div>
      : <p className="gd-foot-note"><button type="button" className="linky" onClick={() => setAdding(true)}>{tr('guide.addAnotherApi')}</button></p>}
    {/* The main chat asks an API itself; a task needs OpenCode to work with it. */}
    {open && open.state !== 'ready' && open.state !== 'needsApi' && data.list.length > 0 && <>
      <h2 className="set-group-h">{tr('guide.oneMoreThing')}</h2>
      <ul className="gd-list set-card"><AgentCard a={open} lead={!anyReady(g.agents!)} act={act} toApi={() => undefined} again={() => void g.again()} asking={g.asking} /></ul></>}
  </>);
}

function Ready({ g, to }: { g: ReturnType<typeof useGuide>; to: (step: number) => void }) {
  const ready = g.agents!.filter((a) => a.state === 'ready'), [asked, setAsked] = useState(false);
  const apis = useQuery({ queryKey: ['model-apis'], queryFn: api.modelApis }).data?.list.filter((a) => !a.error && a.tools) ?? [];
  // Asked anew: with the old one gone, the server has changed to one that works by now.
  const use = useQuery({ queryKey: ['in-use'], queryFn: api.inUse, staleTime: 0 }).data;
  return (<>
    <div className={`gd-sum ${ready.length ? 'ok' : 'wait'}`}>
      <p><b>{ready.length ? tr('guide.connected', { names: ready.map((a) => a.title).join(', ') }) : apis.length ? tr('guide.connected', { names: apis.map((a) => a.name).join(', ') }) : tr('guide.nothingConnected')}</b></p>
      {!ready.length && <p>{apis.length ? tr('guide.withoutOpencode') : tr('guide.withoutAny')} <button type="button" className="linky" onClick={() => to(apis.length ? 1 : 0)}>{apis.length ? tr('guide.goBackToOpencode') : tr('guide.goBackToConnect')}</button></p>}
    </div>
    {(use?.choices.filter((c) => !c.problem).length ?? 0) > 1 && <InUseNow />}
    <section className="plug-group"><div className="set-card">
      {!g.git && <div className="set-row"><div className="set-l"><div className="set-label">Git</div><div className="set-hint">{asked ? tr('guide.gitAsked') : tr('guide.gitIsMissing')}</div></div>
        <div className="set-c">{asked ? <button type="button" className="btn sm" disabled={g.asking} onClick={() => void g.again()}>{tr('common.checkAgain')}</button>
          : <button type="button" className="btn sm" onClick={() => { setAsked(true); void api.guideGit().catch((e) => toast(errorText(e), true)); }}>{tr('guide.install')}</button>}</div></div>}
      <ProjectsFolder />
    </div></section>
    {ready.some((a) => a.id === CLAUDE) && <AskFirst />}
    <p className="dim small gd-foot-note">{tr('guide.whereItGoes', { names: [...ready.filter((a) => a.id !== 'opencode').map((a) => a.title), ...apis.map((a) => a.name)].join(', ') || tr('guide.theAiYouConnect') })}</p>
    <p className="dim small gd-foot-note">{tr('guide.changeItLater')}</p>
  </>);
}

const STEPS = [
  () => [tr('guide.connectAnAgent'), tr('guide.connectIntro')],
  () => [tr('guide.addAnApi'), tr('guide.apiIntro')],
  () => [tr('guide.allSet'), tr('guide.allSetIntro')],
] as const;

export function GuidePage() {
  const on = usePluginState(GUIDE);
  if (on && on !== 'running') return <main className="main"><p className="empty-note">{tr('guide.isOff')} <Link to="/settings/$section" params={{ section: 'plugins' }} className="linky">{tr('settings.allPlugins')}</Link></p></main>;
  return <Steps />;
}
function Steps() {
  const g = useGuide(), qc = useQueryClient(), nav = useNavigate(), back = useUi((s) => s.beforeFeedback) ?? '/';
  const first = qc.getQueryData<{ first: boolean }>(['guide-first'])?.first;
  const [step, setStep] = useState(0), [provider, setProvider] = useState<string>();
  const top = useRef<HTMLHeadingElement>(null), moved = useRef(false);
  const to = (n: number) => { moved.current = true; setStep(n); };
  // The next page begins at its heading, also for who listens to it.
  useEffect(() => { if (moved.current) top.current?.focus(); }, [step]);
  const leave = async (where: string) => {
    await api.guideDone().catch((e) => toast(errorText(e), true));
    qc.setQueryData(['guide-first'], { first: false });
    void qc.invalidateQueries({ queryKey: ['ai-works'] }); void qc.invalidateQueries({ queryKey: ['plugin', 'executors'] });
    void nav({ to: where });
  };
  /** Installed from here, so the sign-in that is always next begins by itself. */
  const chain = useRef(new Set<string>());
  const act: Act = async (a, what) => {
    try {
      if (what === 'install') chain.current.add(a.id);
      if (what === 'cancel') chain.current.delete(a.id);
      if (what === 'on') await api.setPluginOn(a.plugin!, true); else await api.guideDo(a.id, what);
    } catch (e) { toast(errorText(e), true); }
    await g.again();
  };
  // One sign-in page at a time: a second one on top of the first would only confuse.
  const next = g.agents?.some((a) => a.work?.doing === 'signIn' && !a.work.error) ? undefined : g.agents?.find((a) => a.state === 'signIn' && a.canSignIn && !a.work && !a.checking && chain.current.has(a.id));
  useEffect(() => { if (next && !g.asking) { chain.current.delete(next.id); void act(next, 'sign-in'); } });
  const last = step === STEPS.length - 1;
  // Until an AI is connected, the button that connects one stands out.
  const ready = !!g.agents && anyReady(g.agents), lead = step > 0 || ready;
  // It does not call itself ready with nothing that can do a task.
  const [title, intro] = last && g.agents && !ready ? [tr('guide.notReady'), tr('guide.notReadyIntro')] : STEPS[step]!();
  return (
    <main className="main gd">
      <div className="gd-page">
        <div className="gd-top">
          <span className="dim small">{tr('guide.stepOf', { n: step + 1, of: STEPS.length })}</span>
          {!(first && last) && <button type="button" className="btn quiet sm" onClick={() => void leave(first ? '/' : back)}>{first ? tr('guide.skipForNow') : tr('common.close')}</button>}
        </div>
        <div className="gd-steps" aria-hidden>{STEPS.map((_, i) => <i key={i} className={i <= step ? 'on' : ''} />)}</div>
        <h1 tabIndex={-1} ref={top}>{title}</h1>
        <p className="gd-intro">{intro}</p>
        {g.agents ? step === 0 ? <Agents g={g} act={act} toApi={(p) => { setProvider(p); to(1); }} />
          : step === 1 ? <Api g={g} act={act} provider={provider} /> : <Ready g={g} to={to} />
          : g.failed ? <p className="empty-note">{tr('guide.cannotBeRead')} <button type="button" className="linky" onClick={() => void g.again()}>{tr('common.tryAgain')}</button></p>
            : <p className="empty-note" role="status">{tr('guide.lookingAtThisMac')}</p>}
        <div className="gd-nav">
          {step > 0 && <button type="button" className="btn" onClick={() => to(step - 1)}>{tr('guide.previous')}</button>}
          <button type="button" className={lead ? 'btn you' : 'btn'} onClick={() => (last ? void leave('/') : to(step + 1))}>{last ? tr('guide.start') : tr('guide.next')}</button>
        </div>
      </div>
    </main>
  );
}
