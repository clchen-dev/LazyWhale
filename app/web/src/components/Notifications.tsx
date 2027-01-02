// Settings → Notifications: one switch for this computer, what macOS or the browser still has to allow, and a test.
// In the Mac app macOS shows them as LazyWhale's own (lib/notify.ts), so the switch also asks macOS for it.
import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { NoteTest } from '@ws/shared';
import { api, errorText } from '../api';
import { useSnapshot } from '../queries';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { askNotePermission, inApp, notePermission, onNotePermission, openNoteSettings } from '../lib/notify';
import { Row, Switch } from './SettingsRow';

/** What the test's answer means, and whether the user has to do something. */
function said(r: NoteTest): { ok: boolean; text: string } {
  if (r.via === 'off') return { ok: false, text: tr('notifications.testOff') };
  if (r.via === 'blocked') return { ok: false, text: tr('notifications.testBlocked') };
  if (r.shown === false) return { ok: false, text: tr('notifications.testFailed', { error: r.error ?? '', hasError: !!r.error }) };
  if (r.via !== 'macos' && r.shown === null) return { ok: false, text: tr('notifications.testNoAnswer') };
  return { ok: true, text: r.via === 'macos' ? tr('notifications.testSentPlain') : tr('notifications.testSent') };
}

export function Notifications() {
  const qc = useQueryClient();
  const on = useSnapshot().data?.settings.notify;
  const status = useQuery({ queryKey: ['notify', on], queryFn: api.notifyStatus, staleTime: 2_000 });
  const [perm, setPerm] = useState(notePermission);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<ReturnType<typeof said> | null>(null);
  // Changed in System Settings or the browser's own: seen when you come back to this window.
  useEffect(() => onNotePermission((p) => { setPerm(p); setTest(null); window.setTimeout(() => void qc.invalidateQueries({ queryKey: ['notify'] }), 300); }), [qc]);
  const run = async (f: () => Promise<unknown>) => { setBusy(true); try { await f(); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); void qc.invalidateQueries({ queryKey: ['notify'] }); } };
  const flip = (to: boolean) => void run(async () => {
    setTest(null);
    if (to !== on) await api.setSettings({ notify: to });
    if (!to || !inApp) return;
    if (notePermission() === 'default') await askNotePermission(); else if (notePermission() === 'denied') await openNoteSettings();
  });
  if (on === undefined) return <p className="dim small">{tr('common.loading2')}</p>;
  // In the app nothing shows until macOS allows it, so the switch is not on before that.
  const works = on && (!inApp || perm === 'granted');
  return (
    <>
      <Row label={tr('notifications.onThisComputer')} hint={tr('notifications.whatTheyAre')}>
        <Switch on={works} disabled={busy} label={tr('notifications.onThisComputer')} onFlip={flip} />
      </Row>
      {inApp && on && perm === 'denied' && (
        <Row label={<span className="bad">{tr('notifications.macosSaysNo')}</span>} hint={tr('notifications.macosSaysNoHow')}>
          <button type="button" className="btn sm you" onClick={() => void run(openNoteSettings)}>{tr('notifications.openSystemSettings')}</button>
        </Row>
      )}
      {!inApp && on && (
        <Row label={tr('notifications.thisBrowser')} hint={perm === 'granted' ? tr('notifications.browserAllowed') : perm === 'denied' ? tr('notifications.browserDenied') : perm === 'unsupported' ? tr('notifications.browserCannot') : tr('notifications.browserNotYet')}>
          {perm === 'default' && <button type="button" className="btn sm" disabled={busy} onClick={() => void run(async () => setPerm(await askNotePermission()))}>{tr('notifications.allow')}</button>}
          {perm === 'granted' && <span className="chip ok">{tr('notifications.allowed')}</span>}
        </Row>
      )}
      {works && (
        <Row label={tr('notifications.test')} hint={<span role="status" className={test && !test.ok ? 'bad' : undefined}>{test?.text ?? (status.data?.via === 'macos' ? tr('notifications.testHintPlain') : tr('notifications.testHint'))}</span>}>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void run(async () => { setTest(null); setTest(said(await api.notifyTest())); })}>{busy ? tr('common.sending') : tr('notifications.send')}</button>
        </Row>
      )}
      <Row label={tr('notifications.onYourPhone')} hint={tr('notifications.onYourPhoneHint')}>
        <Link to="/settings/$section" params={{ section: 'tailscale' }} className="btn sm">{tr('common.open')}</Link>
      </Row>
    </>
  );
}
