// Settings → Connectors (docs/CONNECTORS.md): every sign-in LazyWhale and its tasks use, one row each, grouped by what it
// is for: is it connected, as whom, what it brings, and what to do when it is not. A press on a row opens it
// (/settings/connectors/<id>). What is looked at for new messages is another page: routes/Watches.tsx.
import { Fragment, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import type { AppConnection, ConnectionTest, ConnectorCategory } from '@ws/shared';
import { api, errorText } from '../api';
import { AddedTools } from '../components/AddedTools';
import { BorrowedApps } from '../components/BorrowedApps';
import { MailConnect } from '../components/MailConnect';
import { SetupForm } from '../components/SetupForm';
import { ConnList } from '../components/Side';
import { toast } from '../store';
import { copyText } from '../lib/clipboard';
import { fmtAgo } from '../lib/format';
import { safeHref } from '../lib/safeHref';
import { tr } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { useNow, useSnapshot } from '../queries';

const WORD: Record<AppConnection['state'], () => string> = {
  ok: () => tr('connectors.connected'), bad: () => tr('common.needsAttention'), retrying: () => tr('common.retrying'), starting: () => tr('common.notCheckedYet'), off: () => tr('common.off'), none: () => tr('common.notConnected'), setup: () => tr('connectors.needsSetup'),
};
const GROUP: Record<ConnectorCategory, () => string> = {
  chat: () => tr('connectors.chat'), mail: () => tr('connectors.mail'), work: () => tr('connectors.workSuites'), code: () => tr('connectors.code'), design: () => tr('connectors.design'), other: () => tr('verb.other'),
};
/** The page with its form for a tool of your own open. */
const ADD = 'add';

/** Every connector, read again when a look ended, a check came in or a switch was flipped. */
export function useConnectors() {
  const { data: snap } = useSnapshot();
  const qc = useQueryClient();
  const news = JSON.stringify([(snap?.watch ?? []).map((w) => [w.source, w.state, w.lastOkAt, w.error, w.running, w.connector?.state]), snap?.settings?.channels, snap?.settings?.watching, snap?.settings?.watchEvery, snap?.settings?.filled]);
  const reload = () => Promise.all([qc.invalidateQueries({ queryKey: ['connectors'] }), qc.invalidateQueries({ queryKey: ['watches'] })]);
  useEffect(() => { void reload(); }, [news]); // eslint-disable-line react-hooks/exhaustive-deps
  return { q: useQuery({ queryKey: ['connectors'], queryFn: api.connections, refetchInterval: 60_000 }), reload };
}

function AppRow({ c, open, onOpen, reload }: { c: AppConnection; open: boolean; onOpen: () => void; reload: () => Promise<unknown> }) {
  const now = useNow(30_000);
  const [busy, setBusy] = useState<'test' | 'drop' | null>(null);
  const [again, setAgain] = useState(false);
  const [tested, setTested] = useState<ConnectionTest | null>(null);
  const run = async (what: 'test' | 'drop', f: () => Promise<unknown>) => {
    setBusy(what);
    try { await f(); await reload(); } catch (e) { toast(errorText(e), true); } finally { setBusy(null); }
  };
  const test = () => run('test', async () => { setTested(null); setTested(await api.testConnection(c.id)); });
  const drop = async () => {
    if (!await confirmed(tr('connectors.disconnectLazywhaleForgetsThe', { name: c.name, code: c.connect!.code }), { yes: tr('connectors.disconnect'), bad: true })) return;
    void run('drop', () => api.disconnectMail(c.id));
  };
  const none = c.state === 'none', unset = c.state === 'setup', asks = unset && c.setup.some((x) => !x.value), bad = c.state === 'bad' && !c.signedOut, many = c.parts.length > 1, seen = c.parts.filter((p) => p.watched);
  const line = [c.account, many ? c.parts.map((p) => p.title).join(' · ') : null].filter(Boolean).join(' · ') || c.via.text;
  const id = `conn-${c.id}`;
  return (
    <section className={`capp ${open ? 'open' : ''}`} aria-label={c.name}>
      <div className="capp-h">
        <button type="button" className="capp-main" aria-expanded={open} aria-controls={id} onClick={onOpen}>
          <i className={`conn-dot ${c.state === 'ok' ? 'ok' : bad ? 'bad' : ''}`} aria-hidden />
          <span className="capp-t">
            <span className="capp-n"><b>{c.name}</b>{c.state !== 'ok' && <span className={`chip ${bad ? 'bad' : 'off'}`}>{c.signedOut ? tr('common.notSignedIn') : WORD[c.state]()}</span>}</span>
            <span className="capp-s">{line}</span>
            {c.text && !open && !c.signedOut && <span className={`capp-why ${bad ? 'bad' : ''}`}>{c.text}</span>}
          </span>
        </button>
        {c.fixUrl && (c.state === 'bad' || none || unset) && <a className="btn sm" href={safeHref(c.fixUrl)} target="_blank" rel="noopener noreferrer">{none ? tr('common.connect') : unset ? tr('connectors.install') : c.signedOut ? tr('connectors.signIn') : tr('common.reconnect')} ↗</a>}
        {none && c.connect && !open && <button type="button" className="btn sm" onClick={onOpen}>{tr('common.connect')}</button>}
        {asks && !open && <button type="button" className="btn sm" onClick={onOpen}>{tr('connectors.setUp')}</button>}
        <button type="button" className="capp-go" tabIndex={-1} aria-hidden onClick={onOpen}><svg className="capp-arrow" viewBox="0 0 24 24" width="1rem" height="1rem" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 6l6 6-6 6" /></svg></button>
      </div>
      {open && (
        <div className="capp-b" id={id}>
          {c.text && <p className={`capp-full ${bad ? 'bad' : ''}`}>{c.text}</p>}
          {c.detail && <pre className="capp-raw">{c.detail}</pre>}
          {c.fixCommand && (
            <p className="capp-cmd"><span>{tr('connectors.runInATerminal')}</span> <code>{c.fixCommand}</code>
              <button type="button" className="btn sm quiet" onClick={async () => toast((await copyText(c.fixCommand!)) ? tr('common.copied') : tr('common.copyFailed'))}>{tr('common.copy')}</button></p>
          )}
          {c.connect && (none || again) && <MailConnect c={c} onDone={async () => { setAgain(false); setTested(null); await reload(); }} onCancel={none ? undefined : () => setAgain(false)} />}
          {!c.connect && (asks || again) && <SetupForm c={c} onDone={async () => { setAgain(false); setTested(null); await reload(); }} onCancel={asks ? undefined : () => setAgain(false)} />}
          {!(none && c.connect) && !asks && !again && <dl className="capp-d">
            <dt>{tr('connectors.connectedWith')}</dt><dd>{c.via.text}</dd>
            {c.account && <><dt>{tr('connectors.account')}</dt><dd>{c.account}</dd></>}
            {c.setup.map((x) => x.value && <Fragment key={x.key}><dt>{x.title}</dt><dd>{x.value}</dd></Fragment>)}
            <dt>{tr('connectors.whatItBrings')}</dt><dd>{c.parts.map((p) => <span key={p.id}>{p.named && <b>{p.title}{tr('common.text')}</b>}{p.reads.join(tr('common.semicolon'))}</span>)}</dd>
            {!none && <><dt>{tr('common.messageWatcher')}</dt><dd><span>{!seen.length ? tr('connectors.notWatched') : seen.length === c.parts.length ? tr('connectors.watched') : tr('connectors.watching', { seen: seen.map((p) => p.title).join(tr('common.and')) })}
              {seen.length > 0 && c.lastOkAt && tr('connectors.lastRead', { lastOkAt: fmtAgo(c.lastOkAt, now) })} · <Link to="/settings/$section" params={{ section: 'messages' }} className="linky">{tr('common.settings')}</Link></span></dd></>}
          </dl>}
          {tested && <p className={`capp-test ${tested.ok ? 'ok' : 'bad'}`} role="status">{tested.text}</p>}
          {c.state !== 'off' && !(none && c.connect) && !asks && !again && (
            <div className="capp-do">
              <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void test()}>{busy === 'test' ? tr('common.testing') : tr('common.test')}</button>
              {c.connect && <><button type="button" className="btn sm" disabled={busy !== null} onClick={() => setAgain(true)}>{tr('common.change')}</button>
                <button type="button" className="btn sm" disabled={busy !== null} onClick={drop}>{busy === 'drop' ? tr('connectors.disconnecting') : tr('connectors.disconnect')}</button></>}
              {!c.connect && c.setup.length > 0 && <button type="button" className="btn sm" disabled={busy !== null} onClick={() => setAgain(true)}>{c.setup.some((x) => !x.value) ? tr('connectors.setUp') : tr('common.change')}</button>}
              {c.manageUrl && <a className="btn sm" href={safeHref(c.manageUrl)} target="_blank" rel="noopener noreferrer" title={tr('connectors.signingInAndDisconnecting')}>{tr('connectors.manageInClaude')} ↗</a>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** ＋ beside the page's name: opens the form for a tool of your own; then the way to close it again. */
export function AddConnector() {
  const { item } = useParams({ strict: false }) as { item?: string };
  return item === ADD ? <Link to="/settings/$section" params={{ section: 'connectors' }} className="btn sm">{tr('common.cancel')}</Link>
    : <Link to="/settings/$section/$item" params={{ section: 'connectors', item: ADD }} className="btn sm">＋ {tr('common.add')}</Link>;
}

export function Connectors() {
  const { data: snap } = useSnapshot();
  const { item } = useParams({ strict: false }) as { item?: string };
  const nav = useNavigate();
  const { q, reload } = useConnectors();
  // The address holds the open row, so a link can lead to it; opening one is not a step to go back over.
  const show = (id: string | null) => void (id ? nav({ to: '/settings/$section/$item', params: { section: 'connectors', item: id }, replace: true }) : nav({ to: '/settings/$section', params: { section: 'connectors' }, replace: true }));
  // What everything needs. The apps' own checks are in their rows below.
  const base = (snap?.status?.access ?? []).filter((a) => a.base).map((a) => (a.own || a.of === 'ai' ? a : { ...a, of: undefined }));
  const [looking, setLooking] = useState(false);
  const look = async () => { setLooking(true); try { await api.reach(); } catch (e) { toast(errorText(e), true); } finally { setLooking(false); } };
  const groups = [...new Set((q.data ?? []).map((c) => c.category))];
  return (
    <div className="capps-in">
      {base.length > 0 && <section className="plug-group">
        <div className="capps-net"><h3 className="set-group-h">{tr('common.network')}</h3>
          <button type="button" className="btn sm" disabled={looking} onClick={() => void look()}>{looking ? tr('common.checking') : tr('common.checkAgain')}</button></div>
        <div className="capps-checks"><ConnList list={base} /></div>
      </section>}
      <BorrowedApps />
      <AddedTools adding={item === ADD} onClose={() => show(null)} before={
        q.data ? groups.map((g) => (
          <section key={g} className="plug-group">
            <h3 className="set-group-h">{GROUP[g]()}</h3>
            <div className="capps-list">{q.data.filter((c) => c.category === g).map((c) => <AppRow key={c.id} c={c} open={item === c.id} onOpen={() => show(item === c.id ? null : c.id)} reload={reload} />)}</div>
          </section>
        )) : <p className="empty-note">{q.error ? tr('connectors.cannotReadTheConnectors', { error: errorText(q.error) }) : tr('common.loading')}</p>
      } />
      <p className="dim small capps-later">{tr('connectors.notSupportedYetLark')}</p>
    </div>
  );
}
