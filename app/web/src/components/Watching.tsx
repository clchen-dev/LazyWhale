// What the Message watcher's page (routes/Watches.tsx) and the inbox (Messages.tsx) both say about a watched app, in the same words.
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import type { WatchItem } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { fmtAgo, fmtIn } from '../lib/format';
import { tr } from '../lib/i18n';
import { useSnapshot } from '../queries';

export const useWatching = () => useSnapshot().data?.settings?.watching ?? true;

/** Its app is not connected or not set up, or its plugin is off. */
export const isUnset = (w: WatchItem) => w.appState === 'none' || w.appState === 'setup' || w.appState === 'off';
/** The app itself cannot be read: said once, beside its name (AppState). */
export const isBlocked = (w: WatchItem) => w.signedOut || w.problem === 'sign-in' || w.appState === 'bad';

/** How its looks go: when it last looked and looks next, or what is wrong. Null when AppState says it. */
export function watchState(w: WatchItem, all: boolean, now: number): React.ReactNode {
  return isUnset(w) || (w.on && all && isBlocked(w)) ? null
    : !all || !w.on ? tr('common.paused')
      : w.problem === 'rate-limit' ? <>{tr('watches.itAskedToBe')}{w.nextAt && tr('watches.next', { nextAt: fmtIn(w.nextAt, now) })}</>
      : w.error ? <span className={w.lastOkAt ? 'bad' : undefined}>{tr('watches.theLastLookFailed')}{w.error}</span>
        : w.running ? tr('watches.lookingNow')
          : [w.lastOkAt ? tr('watches.looked', { lastOkAt: fmtAgo(w.lastOkAt, now) }) : tr('watches.notLookedYet'), w.nextAt && tr('watches.next2', { nextAt: fmtIn(w.nextAt, now) })].filter(Boolean).join(' · ');
}

/** What keeps an app from being looked at, beside its name, with the way to it. */
export function AppState({ items }: { items: WatchItem[] }) {
  const w = items[0]!, out = w.signedOut || items.some((x) => x.problem === 'sign-in');
  const [text, go] = w.appState === 'off' ? [tr('watches.pluginOff'), tr('watches.open')]
    : w.appState === 'none' ? [tr('common.notConnected'), tr('watches.connect')]
      : w.appState === 'setup' ? [tr('connectors.needsSetup'), tr('connectors.setUp')]
      : out ? [tr('common.notSignedIn'), tr('watches.signIn')]
        : w.appState === 'bad' ? [tr('watches.cannotBeReached'), tr('watches.open')] : [null, null];
  return text && <span className="watch-app">{text} · <Link to="/settings/$section/$item" params={{ section: 'connectors', item: w.app }} className="linky">{go}</Link></span>;
}

/** Looks at everything at once. */
export function CheckNow() {
  const all = useWatching();
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await api.checkWatch(); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  return all ? <button type="button" className="btn sm" disabled={busy} onClick={() => void go()}>{busy ? tr('common.looking') : tr('common.checkNow')}</button> : null;
}
