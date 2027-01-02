// What the Mac app does for the Mac around it (app/mac/src/main.rs `mac`): opening at login, and no sleep while it is open.
// Only in the app's window; an app from before these were there shows nothing.
import { useEffect, useState } from 'react';
import { errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { Row, Switch } from './SettingsRow';

interface State { login: 'on' | 'off' | 'blocked'; awake: boolean }
interface Mac { state(): Promise<State>; awake(on: boolean): Promise<State>; login(on: boolean): Promise<State>; loginSettings(): Promise<void> }
const mac = (window as { lazywhaleApp?: { mac?: Mac } }).lazywhaleApp?.mac;

export function MacApp() {
  const [s, setS] = useState<State | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!mac) return;
    const look = () => void mac.state().then(setS, () => undefined);
    look();
    // Login Items can be changed in System Settings meanwhile.
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, []);
  if (!mac || !s) return null;
  const act = (p: Promise<State>) => { setBusy(true); void p.then(setS, (e) => toast(errorText(e), true)).finally(() => setBusy(false)); };
  return (
    <>
      <Row label={tr('macApp.openAtLogin')} hint={s.login === 'blocked' ? tr('macApp.turnedOffInSystem') : tr('macApp.lazywhaleOpensWhenYou')}>
        {s.login === 'blocked'
          ? <button type="button" className="btn sm" onClick={() => void mac.loginSettings()}>{tr('macApp.openSystemSettings')}</button>
          : <Switch on={s.login === 'on'} disabled={busy} label={tr('macApp.openAtLogin')} onFlip={(on) => act(mac.login(on))} />}
      </Row>
      <Row label={tr('macApp.keepThisMacAwake')} hint={tr('macApp.whileLazywhaleIsOpen')}>
        <Switch on={s.awake} disabled={busy} label={tr('macApp.keepThisMacAwake')} onFlip={(on) => act(mac.awake(on))} />
      </Row>
    </>
  );
}
