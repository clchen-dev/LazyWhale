// "Connected in your agents' accounts" on the Connectors page (docs/CONNECTORS.md): the apps each account of Claude Code,
// Codex and so on is connected to, by agent and by account. Read from the agents, which takes a while the first time.
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BorrowedAccount, BorrowedApp } from '@ws/shared';
import { api, errorText } from '../api';
import { fmtAgo } from '../lib/format';
import { safeHref } from '../lib/safeHref';
import { tr } from '../lib/i18n';
import { useNow } from '../queries';
import { toast } from '../store';

const KEY = ['borrowed'];
const Names = ({ of }: { of: BorrowedApp[] }) => <ul className="bor-apps">{of.map((a) => <li key={a.id}><i className={`conn-dot ${a.state === 'ok' ? 'ok' : a.state === 'failed' ? 'bad' : ''}`} aria-hidden />{a.name}
  {a.state === 'failed' && <span className="chip bad">{tr('borrowed.doesNotAnswer')}</span>}{a.state === 'off' && <span className="chip off">{tr('common.off')}</span>}{a.own && <span className="chip off">MCP</span>}</li>)}</ul>;

function Account({ a, title, looking }: { a: BorrowedAccount; title: string; looking: boolean }) {
  const now = useNow(30_000), has = a.apps.filter((x) => x.state !== 'signIn'), could = a.apps.filter((x) => x.state === 'signIn');
  return (
    <section className="bor-acc" aria-label={a.who ?? title}>
      <h4>{a.who ?? title}{a.at && <small>{fmtAgo(a.at, now)}</small>}</h4>
      {a.problem && <p className="bor-note bad">{a.problem}</p>}
      {has.length > 0 && <Names of={has} />}
      {!has.length && !a.problem && <p className="bor-note">{a.at ? tr('borrowed.noneConnected') : looking ? tr('common.loading') : tr('common.notCheckedYet')}</p>}
      {could.length > 0 && <details className="bor-more"><summary>{tr('borrowed.notSignedInTo', { n: could.length })}</summary><p className="bor-note">{could.map((x) => x.name).join(' · ')}</p></details>}
    </section>
  );
}

export function BorrowedApps() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: api.borrowed, refetchInterval: (q) => (q.state.data?.looking ? 2000 : 60_000) });
  const check = async () => { try { qc.setQueryData(KEY, await api.checkBorrowed()); } catch (e) { toast(errorText(e), true); } };
  return (
    <section className="plug-group">
      <div className="capps-net"><h3 className="set-group-h">{tr('borrowed.title')}</h3>
        <button type="button" className="btn sm" disabled={!data || data.looking} onClick={() => void check()}>{data?.looking ? tr('common.checking') : tr('common.checkAgain')}</button></div>
      {!data && <p className="empty-note">{error ? errorText(error) : tr('common.loading')}</p>}
      {data && <div className="capps-list">{data.agents.map((g) => (
        <div key={g.id} className="bor-agent">
          <h3>{g.title}{g.manageUrl && <a className="btn sm" href={safeHref(g.manageUrl)} target="_blank" rel="noopener noreferrer">{tr('borrowed.connectMore')} ↗</a>}</h3>
          {!g.lists ? <p className="bor-note">{tr('borrowed.hasNoList', { title: g.title })}</p>
            : g.accounts.length ? g.accounts.map((a) => <Account key={a.id} a={a} title={g.title} looking={data.looking} />) : <p className="bor-note">{tr('borrowed.signInFirst')}</p>}
        </div>))}</div>}
      <p className="small watch-foot"><Link to="/settings/$section" params={{ section: 'messages' }} className="linky">{tr('messages.watcherSettings')}</Link></p>
    </section>
  );
}
