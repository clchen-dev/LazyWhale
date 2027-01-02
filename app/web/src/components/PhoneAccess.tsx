// Remote access (plugins/tailscale): a checklist from "Tailscale is not here" to the code the phone scans. Each step does
// itself as soon as the one before it is done; only the step that waits for the user is open. Read again every few
// seconds while the page is up, so that signing in on the phone ticks its step.
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import qrcode from 'qrcode-generator';
import type { PhoneAccessState } from '@ws/shared';
import { api, errorText } from '../api';
import { useNow } from '../queries';
import { toast } from '../store';
import { copyText } from '../lib/clipboard';
import { fmtAgo } from '../lib/format';
import { tr } from '../lib/i18n';
import { HomeScreenSteps } from './HomeScreenSteps';
import { Row, Switch } from './SettingsRow';

const KEY = ['plugin', 'lazywhale.tailscale'];
const PUSH = ['push'];
const MAC_APP = 'https://tailscale.com/download/mac';
const IPHONE_APP = 'https://apps.apple.com/app/tailscale/id1470499037';
const ANDROID_APP = 'https://play.google.com/store/apps/details?id=com.tailscale.ipn';
const ADMIN = 'https://console.tailscale.com/admin/';
const HTTPS_GUIDE = 'https://tailscale.com/kb/1153/enabling-https';

/** Always dark on white, with its quiet margin: cameras do not read every inverted one. */
function Code({ text, label, size }: { text: string; label: string; size: number }) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return <svg className="pa-code" role="img" aria-label={label} width={size} height={size} viewBox={`-3 -3 ${n + 6} ${n + 6}`} shapeRendering="crispEdges"><rect x="-3" y="-3" width={n + 6} height={n + 6} fill="#fff" /><path d={d} fill="#000" /></svg>;
}

const Out = ({ href, children }: { href: string; children: ReactNode }) => <a className="btn sm" href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
/** The address itself, to read or to open on another device. */
const Address = ({ href }: { href: string }) => <a className="pa-url" href={href} target="_blank" rel="noopener noreferrer">{href.replace('https://', '')}</a>;

/** How a phone gets its notifications, for both kinds of phone. */
const PhoneSteps = () => (
  <div className="pa-phones">
    <p>{tr('phoneAccess.scanAgainFirst')}</p>
    <b>{tr('phoneAccess.iphoneNeeds')}</b><HomeScreenSteps />
    <b>{tr('phoneAccess.androidNeeds')}</b><p>{tr('phoneAccess.onAndroid')}</p>
    <p>{tr('phoneAccess.ifNothingArrives')}</p>
  </div>
);

/** HTTPS, and under it the two things a phone gives only over HTTPS, each with where it stands. */
function Https({ s, busy, flip }: { s: PhoneAccessState; busy: boolean; flip: (on: boolean) => void }) {
  const qc = useQueryClient(), now = useNow();
  const { data: push } = useQuery({ queryKey: PUSH, queryFn: api.push, refetchInterval: 4000 });
  const [sending, setSending] = useState(false);
  const { able, on } = s.https, joined = push?.phones ?? [];
  const test = async () => {
    setSending(true);
    try { const r = await api.pushTest(); toast(r.sent ? tr('phoneAccess.testSent') : tr('phoneAccess.testFailed', { error: r.error ?? '' }), !r.sent); } catch (e) { toast(errorText(e), true); } finally { setSending(false); }
  };
  const leave = async (id: string) => { try { qc.setQueryData(PUSH, await api.pushLeave(id)); } catch (e) { toast(errorText(e), true); } };
  const needs = <span className="chip off">{tr('phoneAccess.needsHttps')}</span>;
  return (
    <div className="set-card">
      <Row label={tr('phoneAccess.enableHttps')} hint={<>
        {tr('phoneAccess.twoThingsNeedHttps')}
        {able || on ? <> {tr('phoneAccess.theNameBecomesPublic', { device: s.device ?? '' })}</> : <><br />{tr('phoneAccess.firstTurnOnHttps')}<br />{tr('phoneAccess.httpsPage')}<Address href={`${ADMIN}dns`} /><br />{tr('phoneAccess.httpsGuide')}<Address href={HTTPS_GUIDE} /></>}
        {on && <><br />{tr('phoneAccess.theAddressChanged')}</>}
      </>}>
        {able || on ? <Switch on={on} disabled={busy} label={tr('phoneAccess.enableHttps')} onFlip={flip} /> : <Out href={`${ADMIN}dns`}>{tr('phoneAccess.openTheAdminPage')}</Out>}
      </Row>
      <div className="pa-gives">
        <Row label={tr('phoneAccess.microphone')} hint={tr('phoneAccess.talkInsteadOfTyping')}>{on ? <span className="chip ok">{tr('phoneAccess.ready')}</span> : needs}</Row>
        <Row label={tr('phoneAccess.notifications')} hint={<>
          {tr('phoneAccess.yourPhoneTellsYou')}
          {on && !!push && !joined.length && <PhoneSteps />}
          {on && joined.map((p) => <span key={p.id} className="pa-joined">{tr('phoneAccess.joined', { phone: p.name, time: fmtAgo(p.addedAt, now) })} <button type="button" className="btn sm quiet" onClick={() => void leave(p.id)}>{tr('phoneAccess.remove')}</button></span>)}
          {on && joined.length > 0 && <details className="pa-more"><summary>{tr('phoneAccess.anotherPhone')}</summary><PhoneSteps /></details>}
        </>}>
          {!on ? needs : joined.length ? <button type="button" className="btn sm" disabled={sending} onClick={() => void test()}>{tr('phoneAccess.sendATest')}</button> : <span className="chip off">{tr('phoneAccess.setUpOnThePhone')}</span>}
        </Row>
      </div>
    </div>
  );
}

export function PhoneAccess() {
  const qc = useQueryClient(), now = useNow();
  const { data: s, error } = useQuery({ queryKey: KEY, queryFn: api.phoneAccess, refetchInterval: 4000 });
  const [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<PhoneAccessState>) => { setBusy(true); try { qc.setQueryData(KEY, await f()); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  if (!s) return <div className="set-card"><p className={error ? 'small bad' : 'dim small'}>{error ? errorText(error) : tr('common.loading2')}</p></div>;
  const Do = ({ f, children }: { f: () => Promise<PhoneAccessState>; children: ReactNode }) => <button type="button" className="btn sm" disabled={busy} onClick={() => void act(f)}>{children}</button>;

  /** What keeps this Mac from being connected, and the way out. */
  const MAC: Partial<Record<PhoneAccessState['mac'], [string, ReactNode]>> = {
    closed: [tr('phoneAccess.tailscaleIsNotRunning'), <Do f={api.phoneApp}>{tr('phoneAccess.openTailscale')}</Do>],
    'signed-out': [tr('phoneAccess.signInOnThisMac'), <Do f={api.phoneApp}>{tr('phoneAccess.signIn')}</Do>],
    off: [tr('phoneAccess.tailscaleIsTurnedOff'), <Do f={api.phoneConnect}>{tr('phoneAccess.connect')}</Do>],
    starting: [tr('phoneAccess.tailscaleIsStarting'), null],
    approval: [tr('phoneAccess.anAdminMustApprove'), <Out href={`${ADMIN}machines`}>{tr('phoneAccess.openTheAdminPage')}</Out>],
    tagged: [tr('phoneAccess.thisMacHasNoAccount'), <Out href={`${ADMIN}machines`}>{tr('phoneAccess.openTheAdminPage')}</Out>],
    'no-names': [tr('phoneAccess.turnOnMagicDns'), <Out href={`${ADMIN}dns`}>{tr('phoneAccess.openTheAdminPage')}</Out>],
  };
  const ready = s.mac === 'ready', phone = s.phones.length > 0, online = s.phones.some((p) => p.online);
  const used = s.phones.filter((p) => p.openedAt).sort((a, b) => b.openedAt!.localeCompare(a.openedAt!));
  const steps: { name: string; done: boolean; said?: ReactNode; body?: ReactNode; act?: ReactNode }[] = [
    { name: tr('phoneAccess.installTailscale'), done: s.mac !== 'missing', body: tr('phoneAccess.aFreeAppThat'), act: <Out href={MAC_APP}>{tr('phoneAccess.download')}</Out> },
    { name: tr('phoneAccess.connectThisMac'), done: ready, said: s.login, body: MAC[s.mac]?.[0], act: MAC[s.mac]?.[1] },
    {
      name: tr('phoneAccess.letThePhoneIn'), done: ready && !!s.address, said: tr('phoneAccess.onlyYourOwnDevices'),
      body: s.problem === 'busy' ? tr('phoneAccess.everyPortIsTaken') : s.problem === 'gone' ? tr('phoneAccess.itWasClosedOutside') : s.problem ? tr('phoneAccess.itCouldNotBe', { error: s.error ?? '' }) : tr('phoneAccess.lazywhaleDoesThis'),
      act: s.problem && <Do f={api.phoneRetry}>{s.problem === 'gone' ? tr('phoneAccess.openItAgain') : tr('common.tryAgain')}</Do>,
    },
    {
      name: tr('phoneAccess.installItOnThe'), done: phone, said: s.phones.slice(0, 3).map((p) => p.name).join(', '),
      body: <>
        {tr('phoneAccess.scanWithTheCamera', { account: s.login ?? '' })}
        <span className="pa-codes">
          <span><Code text={IPHONE_APP} label={tr('phoneAccess.codeForIphone')} size={112} />iPhone</span>
          <span><Code text={ANDROID_APP} label={tr('phoneAccess.codeForAndroid')} size={112} />Android</span>
        </span>
        {s.strangers && <span className="pa-warn">{tr('phoneAccess.aPhoneWithAnother')}</span>}
      </>,
    },
  ];
  const at = steps.findIndex((x) => !x.done);
  return (
    <>
      <ol className="set-card pa-steps">
        {steps.map((x, i) => (
          <li key={x.name} className={x.done && i !== at ? 'done' : i === at ? 'now' : 'later'} aria-current={i === at ? 'step' : undefined}>
            <span className="pa-dot" aria-hidden>{x.done ? '✓' : i + 1}</span>
            <div className="pa-text">
              <b>{x.name}</b>{x.done && <span className="sr-only">{tr('phoneAccess.done')}</span>}
              {x.done && x.said && <span className="set-hint">{x.said}</span>}
              {i === at && <div className="set-hint">{x.body}</div>}
            </div>
            {i === at && x.act}
          </li>
        ))}
        <li className={at >= 0 ? 'later' : used.length ? 'now ok' : 'now'} aria-current={at < 0 ? 'step' : undefined}>
          <span className="pa-dot" aria-hidden>{used.length && at < 0 ? '✓' : steps.length + 1}</span>
          <div className="pa-text">
            <b>{tr('phoneAccess.openLazywhaleOnThe')}</b>
            {at < 0 && s.address && (
              <div className="set-hint">
                {tr('phoneAccess.scanThisWithThe')}
                <div className="pa-open">
                  <Code text={s.address} label={tr('phoneAccess.codeForLazywhale')} size={188} />
                  <div>
                    <code className="set-val">{s.address}</code>
                    <button type="button" className="btn sm quiet" onClick={async () => toast((await copyText(s.address!)) ? tr('common.copied') : tr('common.copyFailed'))}>{tr('common.copy')}</button>
                    
                    {used[0] ? <p className="pa-ok">{tr('phoneAccess.openedIt', { phone: used[0].name, time: fmtAgo(used[0].openedAt!, now) })}</p>
                      : !online ? <p className="pa-warn">{tr('phoneAccess.thePhoneIsOffline')}</p> : null}
                    <p>{tr('phoneAccess.thisMacMustBe')}</p>
                    {s.full && <p>{tr('phoneAccess.ifItDoesNot')}<code>{s.full}</code><br />{tr('phoneAccess.theBrowserMayAsk')}</p>}
                  </div>
                </div>
              </div>
            )}
          </div>
        </li>
      </ol>
      {ready && s.address && (
        <Https s={s} busy={busy} flip={(on) => void act(() => api.phoneHttps(on))} />
      )}
    </>
  );
}
