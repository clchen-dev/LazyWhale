import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { pushHere, turnPushOff, turnPushOn, type PushHere } from '../lib/push';
import { HomeScreenSteps } from '../components/HomeScreenSteps';
import { Switch } from '../components/SettingsRow';
import { toast } from '../store';
import { tr } from '../lib/i18n';

/** Notifications on this phone: where they stand, and turning them on or off from a tap. */
function usePush() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['push'], queryFn: api.push });
  const at = useQuery({ queryKey: ['push', 'here', data?.phones.map((p) => p.id).join()], queryFn: () => pushHere(data!.phones.map((p) => p.id)), enabled: !!data }).data;
  const [busy, setBusy] = useState(false);
  const flip = async (on: boolean) => {
    setBusy(true);
    try { const s = on ? await turnPushOn(data!.key) : await turnPushOff(); if (s) qc.setQueryData(['push'], s); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); void qc.invalidateQueries({ queryKey: ['push'] }); }
  };
  return { at: data && at, busy, flip };
}

/** On the page More: the switch, or what it still needs. */
export function Notices() {
  const { at, busy, flip } = usePush();
  if (!at) return null;
  const SAY: Record<PushHere, string> = {
    'no-https': tr('phoneView.noticesNeedHttps'), 'home-screen': tr('phoneView.noticesFromHomeScreen'), unsupported: tr('phoneView.noticesNotHere'),
    denied: tr('phoneView.noticesDenied'), off: tr('phoneView.noticesSay'), on: tr('phoneView.noticesSay'),
  };
  return (
    <section className="ph-group ph-pad">
      <div className="ph-set"><span className="ph-row-t"><b>{tr('common.notifications')}</b><small>{SAY[at]}</small>{at === 'home-screen' && <HomeScreenSteps />}</span>
        {(at === 'on' || at === 'off') && <Switch on={at === 'on'} disabled={busy} label={tr('common.notifications')} onFlip={(on) => void flip(on)} />}</div>
    </section>
  );
}

const ASKED = 'lazywhale.push.asked', SHOWN = 'lazywhale.push.homeScreen';
const was = (key: string) => { try { return localStorage.getItem(key) === '1'; } catch { return true; } };
const keep = (key: string) => { try { localStorage.setItem(key, '1'); } catch { /* asked again next time */ } };
/**
 * Once, above the four buttons: in an iPhone's browser the way to the home screen, where it can have them; where it can,
 * whether to turn them on. The phone's own question comes only after a tap.
 */
export function AskNotices() {
  const { at, busy, flip } = usePush();
  const [gone, setGone] = useState(() => was(ASKED)), [shown, setShown] = useState(() => was(SHOWN));
  if (at === 'home-screen' && !shown) return (
    <section className="ph-ask" aria-label={tr('common.notifications')}>
      <b>{tr('phoneView.getNotices')}</b><small>{tr('phoneView.noticesFromHomeScreen')}</small>
      <HomeScreenSteps />
      <div><button type="button" className="btn" onClick={() => { keep(SHOWN); setShown(true); }}>{tr('phoneView.notNow')}</button></div>
    </section>
  );
  if (gone || at !== 'off' || Notification.permission !== 'default') return null;
  const done = () => { keep(ASKED); setGone(true); };
  return (
    <section className="ph-ask" aria-label={tr('common.notifications')}>
      <b>{tr('phoneView.turnOnNotices')}</b><small>{tr('phoneView.noticesSay')}</small>
      <div><button type="button" className="btn" disabled={busy} onClick={done}>{tr('phoneView.notNow')}</button>
        <button type="button" className="btn you" disabled={busy} onClick={() => void flip(true).then(done)}>{tr('phoneView.turnOn')}</button></div>
    </section>
  );
}
