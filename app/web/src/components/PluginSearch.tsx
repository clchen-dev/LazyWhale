// Settings → All plugins: looks for plugins on the main branch of LazyWhale's repository (app/server/src/core/pluginCatalog.ts).
// GitHub is asked only once the box is used. It finds and explains; nothing is installed here: a plugin comes with a
// version of LazyWhale.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CatalogPlugin, PluginInfo } from '@ws/shared';
import { api, errorText } from '../api';
import { matches } from '../lib/pluginMatch';
import { fmtAgo } from '../lib/format';
import { pick, tr } from '../lib/i18n';
import { Row } from './SettingsRow';

const KIND: Record<CatalogPlugin['kinds'][number], () => string> = { agent: () => tr('pluginSearch.codingAgent'), connector: () => tr('pluginSearch.connector'), tools: () => tr('pluginSearch.toolsForTasks') };
const MAY: Record<string, () => string> = {
  'tasks.read': () => tr('pluginSearch.readTasks'), 'tasks.create': () => tr('pluginSearch.createTasks'), 'tasks.note': () => tr('pluginSearch.writeNotesOnTasks'),
  'executors.provide': () => tr('pluginSearch.runTasksWithAnother'), 'connectors.provide': () => tr('pluginSearch.bringNewMessagesInto'), 'apps.read': () => tr('pluginSearch.readTheAppIt'),
  'models.use': () => tr('pluginSearch.askTheAiShort'), 'work.read': () => tr('pluginSearch.readYourTicketsPages'), 'remote.open': () => tr('pluginSearch.letYourOwnDevices'), 'conversations.read': () => tr('pluginSearch.readYourKeptConversations'),
};
const PROBLEM = { offline: () => tr('pluginSearch.githubCannotBeReached'), limit: () => tr('pluginSearch.githubAllowsNoMore'), answer: () => tr('pluginSearch.githubDidNotGive') };

export function PluginSearch({ have }: { have: PluginInfo[] }) {
  const [find, setFind] = useState(''), [used, setUsed] = useState(false), [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['pluginCatalog'], queryFn: () => api.pluginCatalog(), enabled: used, staleTime: 60_000, retry: false });
  const again = async () => { setBusy(true); try { qc.setQueryData(['pluginCatalog'], await api.pluginCatalog(true)); } catch { await q.refetch(); } finally { setBusy(false); } };
  const list = q.data, words = find.trim();
  const shown = (list?.plugins ?? []).filter((p) => matches(p, words, p.kinds.map((k) => KIND[k]())));
  const mine = (p: CatalogPlugin) => have.find((h) => h.id === p.id)?.hosted?.version;
  const state = (p: CatalogPlugin) => { const v = mine(p); return v === undefined ? tr('pluginSearch.comesWithANewer') : v === p.version ? tr('pluginSearch.youHaveIt') : tr('pluginSearch.youHaveVersion', { version: v }); };
  const problem = q.error ? errorText(q.error) : list?.problem ? PROBLEM[list.problem]() : null;
  return (
    <section className="plug-group">
      <h3 className="set-group-h">{tr('pluginSearch.findPluginsOnGithub')}</h3>
      <div className="set-card">
        <div className="plug-search">
          <input className="mem-search" type="search" value={find} placeholder={tr('pluginSearch.nameWhatItDoes')} aria-label={tr('pluginSearch.findPluginsOnGithub')} onFocus={() => setUsed(true)} onChange={(e) => { setUsed(true); setFind(e.target.value); }} />
          <p className="dim small">{tr('pluginSearch.searchesThePluginsIn')}</p>
          {used && q.isPending && <p className="dim small" role="status">{tr('common.loading2')}</p>}
          {problem && <p className="small" role="alert"><span className="need">{problem}</span>{list?.at && list.commit && <> {tr('pluginSearch.thisListIsFrom', { when: fmtAgo(list.at) })}</>} <button type="button" className="btn sm" disabled={busy || q.isFetching} onClick={() => void again()}>{tr('common.tryAgain')}</button></p>}
          {list?.commit && !shown.length && <p className="dim small" role="status">{list.plugins.length ? tr('pluginSearch.noPluginMatches') : tr('pluginSearch.thereAreNoPlugins')}</p>}
        </div>
        {shown.map((p) => (
          <Row key={p.id} label={<>{pick(p.name)} <span className="dim small">{p.version}</span></>} hint={<>
            {pick(p.description)}
            <br />{tr('pluginSearch.mayDo')}{p.permissions.length ? p.permissions.map((x) => MAY[x]?.() ?? x).join(tr('pluginSearch.listComma')) : tr('pluginSearch.nothingBeyondItsOwn')}
            {!p.fits && <><br /><span className="need">{tr('pluginSearch.needsANewerLazywhale')}</span></>}
            {(p.kinds.length > 0 || p.tags.length > 0) && <><br />{[...p.kinds.map((k) => KIND[k]()), ...p.tags].map((t) => <button type="button" key={t} className="chip plug-tag" onClick={() => setFind(t)}>{t}</button>)}</>}
          </>}>
            <span className="dim small">{state(p)}</span>
            <a className="btn sm quiet" href={p.url} target="_blank" rel="noreferrer">{tr('pluginSearch.source')}</a>
          </Row>
        ))}
        {list?.commit && shown.length > 0 && <p className="dim small plug-search">{tr('pluginSearch.fromCommit', { repo: list.repo, commit: list.commit.slice(0, 7) })}</p>}
      </div>
    </section>
  );
}
