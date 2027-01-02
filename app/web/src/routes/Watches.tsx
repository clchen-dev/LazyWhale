// Settings → Message watcher (docs/CONNECTORS.md): what LazyWhale looks at for new messages, each with its own switch and
// how often, under the connector it belongs to and in the same order. It uses the connectors (routes/Connectors.tsx) and never changes them: off only stops the looks.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Settings, WatchItem } from '@ws/shared';
import { api, errorText } from '../api';
import { Row, Switch } from '../components/SettingsRow';
import { toast } from '../store';
import { AppState, isUnset, useWatching, watchState } from '../components/Watching';
import { tr } from '../lib/i18n';
import { useNow, useSnapshot } from '../queries';
import { useConnectors } from './Connectors';

/** The whole watcher's switch, beside its line in the list and its page's name. */
export function WatchSwitch() {
  const on = useSnapshot().data?.settings?.watching ?? true;
  const [busy, setBusy] = useState(false);
  const flip = async (next: boolean) => {
    setBusy(true);
    try { await api.setSettings({ watching: next }); toast(next ? tr('watches.theMessageWatcherIs') : tr('watches.theMessageWatcherIsOff')); }
    catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <Switch on={on} disabled={busy} label={tr('common.messageWatcher')} onFlip={(x) => void flip(x)} />;
}

const round = (m: number) => (m < 1 ? m : Math.round(m));
const automatic = ({ min, max }: WatchItem['auto']) => (min === max ? tr('watches.automaticMin', { min: round(min) }) : tr('watches.automaticMin2', { min: round(min), max: round(max) }));

function Item({ w, all }: { w: WatchItem; all: boolean }) {
  const now = useNow(15_000);
  const [busy, setBusy] = useState(false);
  const save = async (patch: Partial<Settings>) => { setBusy(true); try { await api.setSettings(patch); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const unset = isUnset(w), state = watchState(w, all, now);
  return (
    <Row label={w.part ?? tr('watches.newMessages')} hint={<>{w.reads.join(tr('common.semicolon'))}{state && <><br />{state}</>}</>}>
      <select value={w.every} disabled={busy || unset || !w.on} aria-label={tr('watches.howOftenToLook', { title: w.title })} onChange={(e) => void save({ watchEvery: { [w.id]: Number(e.target.value) } })}>
        <option value={0}>{automatic(w.auto)}</option>
        {w.choices.map((m) => <option key={m} value={m}>{tr('watches.everyMin', { minutes: m })}</option>)}
      </select>
      <Switch on={w.on} disabled={busy} label={tr('watches.watch', { title: w.title })} onFlip={(on) => void save({ channels: { [w.id]: on } })} />
    </Row>
  );
}

export function Watches() {
  const all = useWatching();
  useConnectors(); // keeps this list fresh too: a look that ended, a switch
  const q = useQuery({ queryKey: ['watches'], queryFn: api.watches, refetchInterval: 60_000 });
  const apps = [...new Set((q.data ?? []).map((w) => w.app))].map((a) => q.data!.filter((w) => w.app === a));
  const paid = (q.data ?? []).filter((w) => w.costs && w.on && !isUnset(w));
  return (
    <>
      {!all && <p className="set-note">{tr('watches.theMessageWatcherIsOffNo')}</p>}
      {q.data ? apps.map((items) => (
        <section key={items[0]!.app} className="plug-group">
          <h3 className="set-group-h watch-g">{items[0]!.appName}<AppState items={items} /></h3>
          <div className="set-card watch-list">{items.map((w) => <Item key={w.id} w={w} all={all} />)}</div>
        </section>
      )) : <p className="empty-note">{q.error ? errorText(q.error) : tr('common.loading')}</p>}
      <p className="dim small watch-foot">{tr('watches.automaticLooksMoreOften')}</p>
      {paid.length > 0 && <p className="dim small watch-foot">{tr('watches.readThroughClaudeEvery', { paid: paid.map((w) => w.title).join(tr('common.and')) })}</p>}
      <p className="small watch-foot"><Link to="/settings/$section" params={{ section: 'connectors' }} className="linky">{tr('watches.manageConnectors')}</Link> · <Link to="/inbox" className="linky">{tr('watches.openTheInbox')}</Link></p>
    </>
  );
}
