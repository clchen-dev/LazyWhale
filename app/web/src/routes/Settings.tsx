import { GuideRow } from '../components/GuideButton';
import { taskWords } from '../lib/taskWords';
// Settings: one page for every setting, in sections (/settings/<section>). A section is a list of rows
// (components/SettingsRow.tsx); a plugin's section is in routes/PluginSettings.tsx. Page settings save at once (app/server/src/settings.ts); settings
// that live in lazywhale.config.json are shown read-only, with that file's path. Adding a setting:.
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AllowedBrowser, PluginInfo, ReleaseNote, Settings } from '@ws/shared';
import { ENGINE_NAMES, type VoiceChoice, type VoiceEngine, type VoiceStatus } from '@ws/shared';
import { api, errorText, recordingUrl } from '../api';
import { usePluginState, useSnapshot } from '../queries';
import { withBase } from '../lib/base';
import { toast, useUi } from '../store';
import { copyText } from '../lib/clipboard';
import { fmtTime, home } from '../lib/format';
import { tr, pick } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { FootRow, SideAlerts, SideHead } from '../components/Side';
import { ChatBoxSwitch, LangSwitch, ThemeSwitch } from '../components/Shell';
import { TERM_THEME_HINT, TermThemeCards } from '../components/TermThemePicker';
import { MacApp } from '../components/MacApp';
import { ProjectsFolder } from '../components/ProjectsFolder';
import { UiThemePicker } from '../components/UiThemePicker';
import { PetPicker, tomorrowMorning, usePets } from '../components/Pet';
import { useUiThemes } from '../lib/uiTheme';
import { Logs } from '../components/Logs';
import { InConfig, Row, useAbout, Value } from '../components/SettingsRow';
import { PluginPage, Plugins, PluginSwitch, canFlip, elsewhere, isAgent, sectionOf, usePlugins } from './PluginSettings';
import { SettingsIcon } from '../components/SettingsIcon';
import { DictReview } from '../components/DictReview';
import { AutoRules } from './AutoRules';
import { AutopilotPage, AutopilotSwitch, useAutopilot } from '../components/Autopilot';
import { AddConnector, Connectors } from './Connectors';
import { Watches, WatchSwitch } from './Watches';
import { CheckNow, useWatching } from '../components/Watching';
import { Notifications } from '../components/Notifications';
import { ShortcutsPage, TalkKey } from '../components/Shortcuts';
import { Accounts } from '../components/Accounts';
import { Models, modelsWords } from './Models';
import { History, PastTalkView } from './History';
import { PhoneAccess } from '../components/PhoneAccess';
import { composing } from '../lib/composing';

function General() {
  const about = useAbout();
  const themesDir = home(useUiThemes().data?.dir ?? '~/.local/state/lazywhale/themes');
  return (
    <>
      <Row label={tr('settings.language')} hint={<>{tr('settings.theLanguageOfThe')}<br />{tr('settings.moreLanguages')}<code>{`${home(about?.dataDir ?? '~/.local/state/lazywhale')}/languages`}</code>{tr('settings.seeDocsLanguagesMd')}</>}>
        <LangSwitch />
      </Row>
      <ProjectsFolder />
      <MacApp />
      <GuideRow fresh />
      <Row stacked label={tr('common.uiStyle')} hint={<>{tr('settings.howTheWholePage')}<code>{themesDir}</code>{tr('settings.seeDocsThemesMd')}</>}>
        <UiThemePicker />
      </Row>
      <Row label={tr('settings.lightOrDark')} hint={tr('settings.thePagesLightOr')}>
        <ThemeSwitch />
      </Row>
      <Row label={tr('common.chatBox')} hint={tr('settings.whereTheBoxSits')}>
        <ChatBoxSwitch />
      </Row>
      <Row label={tr('common.outgoingActions')} hint={<>{tr('settings.slackMessagesJiraWrites')} {tr('settings.letSomeGoBy')}</>}>
        <Link to="/settings/$section" params={{ section: 'auto' }} className="btn sm">{tr('common.autoRules')}</Link>
      </Row>
    </>
  );
}

function Terminal() {
  return (
    <>
      <Row stacked label={tr('settings.colors')} hint={TERM_THEME_HINT()}><TermThemeCards /></Row>
      <Row label={tr('settings.newLine')} hint={tr('settings.inTheTerminalShift')}>
        <span className="small"><kbd className="key">Shift</kbd>+<kbd className="key">Enter</kbd></span>
      </Row>
      <Row label={tr('settings.voiceInput')} hint={tr('settings.theVoiceButtonAt')}>
        <Link to="/settings/$section" params={{ section: 'voice' }} className="linky small">{tr('settings.voiceSettings')}</Link>
      </Row>
    </>
  );
}

/**
 * The pet's size slider: it moves freely while you drag and saves once when you let go (or per arrow key), and is
 * not disabled by its own save, so a drag is never cut short. Until the saved value comes back, it shows yours.
 */
function PetSize({ value, disabled, save }: { value: number; disabled: boolean; save: (n: number) => Promise<void> }) {
  const [v, setV] = useState<number | null>(null);
  useEffect(() => { if (v != null && v === value) setV(null); }, [value, v]);
  const commit = () => {
    if (v == null) return;
    if (v === value) { setV(null); return; }
    // The new value arrives over /ws; when it does not (a refused save), go back to the saved one.
    void save(v).finally(() => window.setTimeout(() => setV(null), 3000));
  };
  const shown = v ?? value;
  return (
    <>
      <input type="range" min={60} max={160} step={10} value={shown} disabled={disabled} aria-label={tr('common.size')}
        onChange={(e) => setV(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <span className="dim small">{shown}%</span>
    </>
  );
}

/** Pets (beta): LazyWhale as a small character. Its look, where it shows, how it behaves (components/Pet.tsx, docs/PETS.md). */
/** Settings → Plugins → Adaptive mobile view: how a phone gets there, and a look at it in a window of a phone's size. */
function MobileView() {
  const access = usePluginState('lazywhale.tailscale');
  return (
    <>
      <Row label={tr('mobileView.openItOnYour')} hint={access === 'running' ? tr('mobileView.scanTheCodeOn') : tr('mobileView.phoneAccessMakesThis')}>
        <Link className="btn sm" to="/settings/$section" params={{ section: 'tailscale' }}>{tr('mobileView.phoneAccess')}</Link>
      </Row>
      <Row label={tr('mobileView.lookAtItHere')} hint={tr('mobileView.aSmallWindowOn')}>
        <button type="button" className="btn sm" onClick={() => window.open(withBase('/?view=phone'), 'lazywhale-phone', 'popup,width=390,height=780')}>{tr('common.open')}</button>
      </Row>
    </>
  );
}

function Pets() {
  const { data } = useSnapshot();
  const s = data?.settings;
  const view = usePets().data;
  const desk = view?.desktop;
  const petsDir = home(view?.dir ?? '~/.local/state/lazywhale/pets');
  const [busy, setBusy] = useState(false);
  const save = async (patch: Partial<Settings>) => { setBusy(true); try { await api.setSettings(patch); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  if (!s) return <p className="dim small">{tr('common.loading2')}</p>;
  const off = busy;
  const hiddenUntil = s.petHiddenUntil && Date.parse(s.petHiddenUntil) > Date.now() ? s.petHiddenUntil : null;
  const deskText = !desk ? '' : desk.state === 'running' ? tr('settings.theDesktopWindowIs')
    : desk.state === 'installing' ? tr('settings.firstUseInstallingThe')
    : desk.state === 'missing' ? tr('settings.theDesktopWindowCould', { error: desk.error, hasError: desk.error != null })
    : desk.state === 'failed' ? tr('settings.theDesktopWindowKeeps', { error: desk.error, hasError: desk.error != null })
    : desk.state === 'starting' ? tr('settings.theDesktopWindowIsStarting') : '';
  return (
    <>
      <Row stacked label={tr('common.lazywhalesLook')} hint={tr('settings.lazywhaleAsASmall')}>
        <PetPicker />
      </Row>
      <Row label={tr('settings.whereItShows')} hint={<>{tr('settings.desktopASmallSee')} {deskText}</>}>
        <span className="seg" role="group" aria-label={tr('settings.whereItShows')}>
          <button type="button" aria-pressed={s.petWhere === 'desktop'} disabled={off} onClick={() => void save({ petWhere: 'desktop' })}>{tr('settings.desktop')}</button>
          <button type="button" aria-pressed={s.petWhere === 'page'} disabled={off} onClick={() => void save({ petWhere: 'page' })}>{tr('settings.inThePage')}</button>
        </span>
        {s.petWhere === 'desktop' && desk?.state === 'installing' && <span className="chip work" role="status">{tr('settings.installing')}</span>}
        {s.petWhere === 'desktop' && (desk?.state === 'failed' || desk?.state === 'missing') && <button type="button" className="btn sm" onClick={() => void api.retryDesktopPet().catch((e) => toast(errorText(e), true))}>{tr('common.tryAgain')}</button>}
      </Row>
      {s.petWhere === 'desktop' && (
        <Row label={tr('settings.macosPermissions')} hint={<>
          {tr('settings.theDesktopWindowNeeds')}{' '}
          {tr('settings.itNeedsNoScreen')}
        </>}>
          <a className="btn sm" href="x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone">{tr('settings.openMicrophoneSettings')}</a>
        </Row>
      )}
      <Row label={tr('common.size')} hint={tr('settings.youCanAlsoScroll')}>
        <span className="pet-size">
          <PetSize value={s.petScale} disabled={false} save={(petScale) => save({ petScale })} />
        </span>
      </Row>
      <Row label={tr('settings.talking')} hint={tr('settings.howMuchItTalks')}>
        <span className="seg" role="group" aria-label={tr('settings.talking')}>
          {([['chatty', tr('settings.chatty')], ['normal', tr('settings.nowAndThen')], ['quiet', tr('settings.onlyWhenNeeded')], ['off', tr('settings.off2')]] as const).map(([k, l]) => (
            <button key={k} type="button" aria-pressed={s.petSpeech === k} disabled={off} onClick={() => void save({ petSpeech: k })}>{l}</button>
          ))}
        </span>
      </Row>
      <Row label={tr('settings.motion')} hint={tr('settings.aSmallMoveNow')}>
        <label className="switch small">
          <input type="checkbox" role="switch" checked={s.petMotion} disabled={off} onChange={() => void save({ petMotion: !s.petMotion })} />
          <span className="switch-track" aria-hidden><span className="switch-knob" /></span>
          <span className="sr-only">{tr('settings.motion')}</span>
        </label>
      </Row>
      <Row label={tr('settings.hidden')} hint={hiddenUntil ? tr('settings.hiddenUntil', { hiddenUntil: fmtTime(hiddenUntil) }) : tr('settings.rightClickItTo')}>
        {hiddenUntil
          ? <button type="button" className="btn sm" disabled={busy} onClick={() => void save({ petHiddenUntil: null })}>{tr('settings.showItNow')}</button>
          : <span className="row-btns">
              <button type="button" className="btn sm" disabled={off} onClick={() => void save({ petHiddenUntil: new Date(Date.now() + 3600_000).toISOString() })}>{tr('common.hideForAnHour')}</button>
              <button type="button" className="btn sm" disabled={off} onClick={() => void save({ petHiddenUntil: tomorrowMorning() })}>{tr('common.hideForToday')}</button>
            </span>}
      </Row>
      <Row label={tr('settings.yourOwnLooks')} hint={<>{tr('settings.aLookIsA')}<code>{petsDir}</code>{tr('settings.andReloadItShows')}</>}>
        <Value text={petsDir} copy />
      </Row>
    </>
  );
}

/** What each recognizer is good at, in plain words; the numbers behind it are in docs/ARCHITECTURE.md. */
const ENGINE_WORDS: Record<VoiceEngine, () => string> = {
  tiny: () => tr('settings.comesWithLazywhale'), xasr: () => tr('settings.hearsMuchBetterThan'), qwen: () => tr('settings.asGoodAsX'), whisper: () => tr('settings.theWhisperYouInstalled'),
};

/** The speech recognizers this Mac can run: what each is good at, which one is in use, and getting the others. Until a download is done another one does the recordings. */
function VoiceModels({ v }: { v: VoiceStatus }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try { await f(); await qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'status'] }); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const use = (voiceEngine: VoiceChoice) => void act(() => api.setSettings({ voiceEngine }));
  // Whisper is installed by hand: without it there is nothing to pick.
  return v.models.filter((m) => m.id !== 'whisper' || m.ready || v.engine === 'whisper').map((m) => {
    const on = v.engine === m.id, { state, percent, error } = m.install, name = ENGINE_NAMES[m.id];
    return (
      <Row key={m.id} label={<>{name}{m.id === 'tiny' && <> <span className="chip off">{tr('settings.builtIn')}</span></>}</>} hint={<>{ENGINE_WORDS[m.id]()}
        {!m.ready && !m.canInstall && <> <b>{tr('settings.missing')}{m.missing.join(tr('common.and'))}</b></>}
        {state === 'failed' && <> <b>{tr('settings.theDownloadFailed', { error })}</b></>}
        {on && !m.ready && v.ready && <> {tr('settings.untilItIsHere')}</>}
        {state === 'running' && <div className="meter-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={tr('settings.downloadOf', { name })}><i style={{ width: `${percent}%` }} /></div>}</>}>
        {state === 'running' ? <><span className="dim small">{percent}%</span><button type="button" className="btn sm" disabled={busy} onClick={() => use('auto')}>{tr('common.stop')}</button></>
          : m.ready ? (on ? <span className="chip work">{tr('common.inUse')}</span> : <button type="button" className="btn sm" disabled={busy} onClick={() => use(m.id)}>{tr('settings.useThisOne')}</button>)
          : m.canInstall && <button type="button" className="btn sm" disabled={busy} onClick={() => (on ? void act(api.voiceInstall) : use(m.id))}>{state === 'failed' ? tr('common.tryAgain') : tr('settings.downloadAndUse', { size: m.size })}</button>}
      </Row>
    );
  });
}

function Voice() {
  const v = useQuery({ queryKey: ['plugin', 'lazywhale.voice', 'status'], queryFn: api.voiceStatus, staleTime: 60_000, refetchInterval: (q) => (q.state.data?.models.some((m) => m.install.state === 'running') ? 2000 : false) }).data;
  if (!v) return <p className="dim small">{tr('common.loading2')}</p>;
  return (
    <>
      <Row label={tr('common.status')} hint={!v.enabled ? <InConfig keyName="voice.enabled" /> : v.ready ? tr('settings.recordingsBecomeTextOn') : v.downloads ? tr('settings.theModelIsNot') : <>{tr('settings.missing')}{v.missing.join(tr('common.semicolon'))}{tr('settings.seeDocsInstallMd')}</>}>
        <span className={`chip ${!v.enabled ? 'off' : v.ready ? 'ok' : v.downloads ? 'you' : 'bad'}`}>{!v.enabled ? tr('common.off') : v.ready ? tr('settings.ready') : v.downloads ? tr('settings.notDownloaded') : tr('settings.notReady')}</span>
      </Row>
      <VoiceModels v={v} />
      <Row label={tr('common.holdToTalk')} hint={tr('settings.holdItToTalk')}>
        <TalkKey /><Link to="/settings/$section" params={{ section: 'shortcuts' }} className="linky small">{tr('settings.change')}</Link>
      </Row>
      {(v.engine === 'whisper' || v.better) && <Row label={tr('settings.whisperModel')} hint={v.better ? tr('settings.theDefaultModelWhich', { better: home(v.better) }) : v.vad ? tr('settings.silenceDetectionVadIs') : undefined}><Value text={v.model.split('/').pop()!} /></Row>}
      <VoiceDictionary />
      <RecentRecordings />
    </>
  );
}

/**
 * The last recordings, kept on this Mac (voice.keep, 20): what came of each, its audio to play, Copy, and recognizing
 * it again, so a recording whose text never reached its box (the server restarted, the paste was lost) is not lost.
 */
function RecentRecordings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['plugin', 'lazywhale.voice', 'recordings'], queryFn: api.voiceRecordings, staleTime: 10_000 });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const list = q.data ?? [];
  const again = async (id: string) => {
    setBusy(id);
    try { const r = await api.voiceRetry(id, null); toast(r.text ? tr('settings.recognized') : tr('settings.stillNoWords')); void qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'recordings'] }); }
    catch (e) { toast(errorText(e), true); void qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'recordings'] }); } finally { setBusy(null); }
  };
  return (
    <>
      <Row label={tr('settings.recentRecordings')} hint={tr('settings.theLast20Recordings')}>
        <button type="button" className="btn sm quiet" disabled={!list.length} onClick={() => setOpen(!open)}>{open ? tr('settings.hide') : tr('settings.show', { n: list.length })}</button>
      </Row>
      {open && (
        <ul className="rec-list">
          {list.map((r) => {
            const text = r.text ?? r.raw;
            return (
              <li key={r.id} className={r.error && !text ? 'failed' : ''}>
                <div className="rec-h">
                  <span className="dim small">{fmtTime(r.at)}{r.task ? ` · ${taskWords(r.task)}` : ''}{r.tries > 1 ? tr('settings.tries', { tries: r.tries }) : ''}{r.engine ? ` · ${ENGINE_NAMES[r.engine]}` : ''}{r.fallback ? tr('settings.text', { fallback: r.fallback }) : ''}{r.engine && r.ms != null ? ` · ${(r.ms / 1000).toFixed(1)} s` : ''}</span>
                  <span className="grow" />
                  {text && <button type="button" className="btn sm quiet" onClick={() => void copyText(text).then(() => toast(tr('common.copied')))}>{tr('common.copy')}</button>}
                  <button type="button" className="btn sm" disabled={busy === r.id} onClick={() => void again(r.id)}>{busy === r.id ? tr('common.recognizing') : tr('settings.recognizeAgain')}</button>
                </div>
                {text ? <p className="rec-text">{text}</p> : <p className="rec-err small">{r.error ?? tr('settings.notRecognizedYet')}</p>}
                <audio controls preload="none" src={recordingUrl(r.id)} />
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

const DAY = 864e5;
/**
 * The team dictionary: how many terms voice input uses, building a new list (Jira, Confluence, Slack, the workspace
 * docs; a few minutes, in the background), and reviewing it before it is used.
 */
function VoiceDictionary() {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['plugin', 'lazywhale.voice', 'dictionary'], queryFn: api.dictStatus, refetchInterval: (q) => (q.state.data?.build.state === 'running' ? 3000 : false) }).data;
  const [review, setReview] = useState<'draft' | 'active' | null>(null);
  const [busy, setBusy] = useState(false);
  if (!st) return null;
  const b = st.build;
  const running = b.state === 'running';
  const start = async () => {
    setBusy(true);
    try { await api.dictBuild(); toast(tr('settings.buildingReadingJiraConfluence')); void qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'dictionary'] }); }
    catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const age = st.active?.builtAt ? Math.floor((Date.now() - Date.parse(st.active.builtAt)) / DAY) : null;
  const stale = age != null && age >= 30;
  return (
    <>
      <Row label={tr('settings.teamDictionary')} hint={<>
        {tr('settings.theTeamsOwnWords')}
        {' '}{tr('settings.keptOnThisMac')}<code>{home(st.dir)}</code>
        {stale && <span className="you-ink">{tr('settings.builtDaysAgoRebuild', { age })}</span>}
      </>}>
        <span className={`chip ${st.active ? 'ok' : 'off'}`}>{st.active ? tr('settings.terms', { count: st.active.count }) : tr('common.noneYet')}</span>
        {st.active && <button type="button" className="btn sm quiet" onClick={() => setReview(review === 'active' ? null : 'active')}>{tr('settings.viewAndEdit')}</button>}
        <button type="button" className="btn sm" disabled={busy || running} onClick={() => void start()}>
          {running ? tr('settings.building') : st.active || st.draft ? tr('settings.rebuild') : tr('settings.buildFromJiraConfluence')}
        </button>
      </Row>
      {(running || b.state === 'failed') && (
        <p className={b.state === 'failed' ? 'rel-err' : 'dim small'}>
          {running ? <><span className="spin" aria-hidden>◐</span> {b.step}</> : tr('settings.theBuildFailed', { error: b.error })}
        </p>
      )}
      {st.draft && (
        <Row label={tr('settings.aNewListTo')} hint={<>
          {tr('settings.built', { builtAt: fmtTime(st.draft.builtAt) })}{Object.keys(st.draft.collected).length ? ` (${Object.entries(st.draft.collected).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}.
          {' '}{tr('settings.strikeWhatIsWrong')}
          {b.state === 'done' && b.step && b.step !== 'Done' ? <span className="dim"> {b.step}</span> : null}
        </>}>
          <button type="button" className="btn sm you" onClick={() => setReview(review === 'draft' ? null : 'draft')}>{tr('settings.reviewTerms', { count: st.draft.count })}</button>
        </Row>
      )}
      {review && <DictReview which={review} onClose={() => setReview(null)} />}
    </>
  );
}

const NOTE_PARTS = [['new', () => tr('common.new')], ['changed', () => tr('settings.changed')], ['fixed', () => tr('settings.fixed')], ['internal', () => tr('settings.internal')]] as const;

/** One commit as a release note: what it is about, then what is new, changed and fixed. */
function NoteCard({ n }: { n: ReleaseNote }) {
  const empty = !n.new.length && !n.changed.length && !n.fixed.length && !n.internal.length && !n.after.length && !n.plain.length;
  return (
    <article className={`rel ${n.fresh ? 'rel-fresh' : ''}`}>
      <header className="rel-h">
        <h3>{n.subject}</h3>
        {n.fresh && <span className="chip ok">{tr('settings.fromYourLastUpdate')}</span>}
        <span className="grow" />
        <span className="dim small"><span className="mono">{n.sha}</span> · {n.author} · {fmtTime(n.at)}</span>
      </header>
      {n.after.length > 0 && (
        <div className="rel-after"><b>{tr('settings.afterUpdatingYouNeed')}</b><ul>{n.after.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
      )}
      {NOTE_PARTS.map(([k, label]) => n[k].length > 0 && (
        <div key={k} className={`rel-part rel-${k}`}><span className="rel-k">{label()}</span><ul>{n[k].map((x, i) => <li key={i}>{x}</li>)}</ul></div>
      ))}
      {n.plain.length > 0 && <ul className="rel-plain">{n.plain.map((x, i) => <li key={i}>{x}</li>)}</ul>}
      {empty && <p className="dim small rel-none">{tr('settings.thisCommitHasNo')}</p>}
    </article>
  );
}

/** Settings → Updates: what origin has that is not installed, the button that installs it, and what is installed. */
function Updates() {
  const { data } = useSnapshot();
  const u = data?.status.update;
  const [busy, setBusy] = useState(false);
  const notes = useQuery({ queryKey: ['update-notes', u?.version, u?.behind, u?.mainBehind, u?.checkedAt], queryFn: api.updateNotes, enabled: !!u, placeholderData: (old) => old }).data;
  const check = async () => { setBusy(true); try { await api.checkUpdate(); toast(tr('common.checked')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const apply = async (from: 'branch' | 'main' = 'branch') => { setBusy(true); try { await api.applyUpdate(from); toast(tr('settings.restartingLazywhaleThePage')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  if (!u) return <p className="dim small">{tr('common.loading')}</p>;
  if (u.inApp) return <div className="set-card"><Row label={tr('settings.installedVersion')} hint={tr('settings.theAppUpdatesWith')}><Value text={u.version} /></Row></div>;
  if (u.copy) return <div className="set-card"><Row label={tr('settings.installedVersion')} hint={tr('settings.aCopyUpdatesWith')}><Value text={tr('settings.builtOn', { at: u.version })} /></Row></div>;
  const pending = notes?.pending ?? [];
  const todo = pending.flatMap((n) => n.after);
  const updating = u.state === 'updating';
  // Commits on both sides: a fast-forward update cannot work, so the page says so instead of offering the button.
  const split = u.tracked && u.behind > 0 && u.ahead > 0;
  const follows = !u.branch ? tr('settings.onNoBranchDetached')
    : !u.tracked ? tr('settings.isOnlyOnThis', { branch: u.branch })
    : tr('settings.followsOriginCommitOne', { branch: u.branch, ahead: u.ahead ? u.ahead : '', hasAhead: !!u.ahead });
  return (
    <>
      <Row label={tr('settings.installedVersion')} hint={<>{follows}{u.checkedAt ? tr('settings.lastChecked', { checkedAt: fmtTime(u.checkedAt) }) : tr('settings.notCheckedYet')}{notes?.lastUpdate ? tr('settings.lastUpdated', { at: fmtTime(notes.lastUpdate.at), from: notes.lastUpdate.from, to: notes.lastUpdate.to }) : ''}</>}>
        {/* "latest" only when there was a branch on origin to compare with. */}
        {u.checkedAt && !u.error && u.branch && u.tracked
          ? u.behind > 0
            ? split
              ? <span className="ver-tag bad"><code>{u.version}</code>{tr('settings.splitFromOrigin')}</span>
              : <span className="ver-tag you"><code>{u.version}</code>{tr('common.behind', { behind: u.behind })}</span>
            : <span className="ver-tag ok" title={tr('settings.checkedOriginHasNothing', { checkedAt: fmtTime(u.checkedAt), branch: u.branch })}><code>{u.version}</code>{tr('settings.latest')}</span>
          : <Value text={u.version || '…'} />}
        <button type="button" className="btn sm" disabled={busy || updating} onClick={() => void check()}>{tr('settings.checkForUpdates')}</button>
      </Row>
      {u.error && <p className="rel-err">{u.error}</p>}
      {u.last && <p className={u.lastOk ? 'rel-ok' : 'rel-err'}>{u.last}</p>}
      {u.behind > 0 ? (
        <section className="rel-box">
          <div className="rel-top">
            <div>
              <h3 className="rel-title">{tr('settings.updateOneOtherAvailable', { behind: u.behind })}</h3>
              <p className="dim small">{tr('settings.updatingPullsTheCode')}</p>
            </div>
            {split
              ? <p className="rel-err">{tr('settings.hereHasCommitOne', { branch: u.branch, ahead: u.ahead })}</p>
              : <button type="button" className="btn you" disabled={busy || updating} onClick={() => void apply()}>{updating ? tr('common.updating') : tr('settings.updateNow')}</button>}
          </div>
          {todo.length > 0 && <div className="rel-after"><b>{tr('settings.afterThisUpdateYou')}</b><ul>{todo.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          {pending.map((n) => <NoteCard key={n.sha} n={n} />)}
          {u.behind > pending.length && notes && <p className="dim small">{tr('settings.olderCommitOneOther', { behind: u.behind - pending.length })}</p>}
        </section>
      ) : null}
      {u.mainBehind > 0 && u.branch !== u.main ? (
        <section className="rel-box">
          <div className="rel-top">
            <div>
              <h3 className="rel-title">{tr('common.hasUpdateOneOther', { main: u.main, mainBehind: u.mainBehind, branch: u.branch })}</h3>
              <p className="dim small">{tr('settings.youAreOnBranch', { branch: u.branch, main: u.main })}</p>
            </div>
            <button type="button" className="btn you" disabled={busy || updating} onClick={() => void apply('main')}>{updating ? tr('common.updating') : tr('settings.mergeIntoThisBranch', { main: u.main })}</button>
          </div>
          {(notes?.pendingMain ?? []).flatMap((n) => n.after).length > 0 && <div className="rel-after"><b>{tr('settings.afterThisUpdateYou')}</b><ul>{(notes?.pendingMain ?? []).flatMap((n) => n.after).map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          {(notes?.pendingMain ?? []).map((n) => <NoteCard key={n.sha} n={n} />)}
        </section>
      ) : null}
      <h3 className="rel-title rel-installed">{tr('settings.whatIsInThe')}</h3>
      <p className="dim small">{tr('settings.theLast30Commits')}</p>
      {(notes?.installed ?? []).map((n) => <NoteCard key={n.sha} n={n} />)}
    </>
  );
}

/** A file or folder of LazyWhale's own: where it is, and a button that shows it in Finder. */
function Place({ at, what }: { at: string; what: Parameters<typeof api.reveal>[0] }) {
  return <><Value text={home(at)} copy /><button type="button" className="btn sm" onClick={() => void api.reveal(what).catch((e) => toast(errorText(e), true))}>{tr('about.showInFinder')}</button></>;
}

/** The browsers that may change something: one you no longer use, or a lost phone, is taken off here. */
function Browsers() {
  const qc = useQueryClient(), { data } = useQuery({ queryKey: ['browsers'], queryFn: api.browsers });
  const drop = async (b: AllowedBrowser) => {
    if (!await confirmed(tr('browsersPage.removeIt', { name: b.name, here: !!b.here }), { yes: tr('common.remove'), bad: true })) return;
    try { qc.setQueryData(['browsers'], await api.removeBrowser(b.id)); if (b.here) window.location.reload(); } catch (e) { toast(errorText(e), true); }
  };
  return <>{data?.map((b) => (
    <Row key={b.id} label={b.here ? tr('browsersPage.thisOne', { name: b.name }) : b.name} hint={tr('browsersPage.since', { at: fmtTime(b.at), seen: fmtTime(b.seen) })}>
      <button type="button" className="btn sm" onClick={() => void drop(b)}>{tr('common.remove')}</button>
    </Row>
  ))}</>;
}

function About() {
  const { data } = useSnapshot();
  const about = useAbout();
  const u = data?.status.update;
  return (
    <>
      <Row label={tr('common.version')} hint={<Link to="/settings/$section" params={{ section: 'updates' }} className="linky">{tr('settings.updatesAndReleaseNotes')}</Link>}>
        <Value text={u?.copy ? tr('settings.builtOn', { at: u.version }) : u ? (u.branch ? `${u.branch} · ${u.version}` : u.version) : '…'} />
      </Row>
      <Row label={tr('settings.configHome')} hint={tr('settings.yourOwnSetupOutside')}>
        {about && <Place at={about.configHome} what="configHome" />}
      </Row>
      <Row label={tr('settings.generalSettings')} hint={about?.legacyConfig ? tr('settings.stillTheOlderLazywhale') : tr('settings.whoYouAreThe')}>
        {about && <Place at={about.configFile} what="configFile" />}
      </Row>
      <Row label={tr('settings.pluginSettings')} hint={tr('settings.eachPluginsOwnFile')}>
        {about && <Value text={Object.keys(about.pluginFiles).length ? Object.entries(about.pluginFiles).map(([k, f]) => `${k}: ${home(f)}`).join('\n') : tr('common.noneYet')} />}
      </Row>
      <Row label={tr('settings.secretsFolder')} hint={tr('settings.tokensLiveOnlyHere')}>
        {about && <Place at={about.secretsDir} what="secretsDir" />}
      </Row>
      <Row label={tr('settings.dataFolder')} hint={tr('settings.tasksCardsTranscriptsThe')}>
        {about && <Place at={about.dataDir} what="dataDir" />}
      </Row>
      <Row label={tr('settings.serverStarted')}>{about && <Value text={fmtTime(about.startedAt)} />}</Row>
      <Row label={tr('browsersPage.title')} hint={tr('browsersPage.intro')}><Link to="/settings/$section" params={{ section: 'browsers' }} className="btn sm">{tr('common.open')}</Link></Row>
      <Row label={tr('logs.title')} hint={tr('logs.intro')}><Link to="/settings/$section" params={{ section: 'logs' }} className="btn sm">{tr('common.open')}</Link></Row>
      <Row label={tr('settings.diagnostics')} hint={tr('settings.healthSessionSlotsBudgets')}><Link to="/settings/$section" params={{ section: 'diagnostics' }} className="btn sm">{tr('common.open')}</Link></Row>
    </>
  );
}

/** Settings → Automations: they themselves are on the LazyWhale page. */
function Cron() {
  return <Row label={tr('settings.yourAutomations')} hint={tr('settings.createTurnOnAnd')}><Link to="/background/$tab" params={{ tab: 'cron' }} className="btn sm">{tr('common.open')}</Link></Row>;
}

/** Settings → This computer, and About → Diagnostics: big, and seldom opened, so they load when they are. */
const Machine = lazy(() => import('./Machine').then((m) => ({ default: m.Machine })));
const Diagnostics = lazy(() => import('./Machine').then((m) => ({ default: m.Diagnostics })));
const later = (Body: typeof Machine) => () => <Suspense fallback={<p className="dim small">{tr('common.loading2')}</p>}><Body /></Suspense>;
const MachineBody = later(Machine), DiagnosticsBody = later(Diagnostics);

interface Section { id: string; label: () => string; intro: () => string; Body: () => ReactNode; /** Draws boxes of its own: no card around it. */ bare?: boolean; /** Not in the list: a page below this one, which stays marked and has the way back. */ under?: string; /** Stands among the plugins: a tool of its own, not how LazyWhale is set up. */ tool?: boolean; /** More to find it by. */ words?: () => string; /** Its own switch, beside its line in the list and its page's name. */ Flip?: () => ReactNode; /** A button beside its page's name. */ Act?: () => ReactNode }

/** LazyWhale's own sections, in the order the list on the left shows them. The plugins follow them (routes/PluginSettings.tsx). */
const autopilotWords = () => tr('settings.tasksAutoReviewHeavy');
const SECTIONS: Section[] = [
  { id: 'general', label: () => tr('settings.general'), intro: () => tr('settings.languageThemeChatBox'), Body: General },
  { id: 'models', label: () => tr('settings.models'), intro: () => tr('settings.theCodingAgentsA'), Body: Models, words: modelsWords, bare: true },
  { id: 'connectors', label: () => tr('settings.connectors'), intro: () => tr('settings.theAccountsAndApps'), Body: Connectors, Act: AddConnector, bare: true, words: () => tr('settings.connectionsAccountsSignIn') },
  { id: 'messages', label: () => tr('common.messageWatcher'), intro: () => tr('settings.looksAtTheConnected'), Body: Watches, Flip: WatchSwitch, Act: CheckNow, tool: true, bare: true, words: () => tr('settings.messagesPollingIntervalHow') },
  { id: 'autopilot', label: () => tr('common.autopilot'), intro: () => tr('settings.whatLazywhaleDoesWithout'), Body: AutopilotPage, Flip: AutopilotSwitch, tool: true, bare: true, words: autopilotWords },
  { id: 'auto', label: () => tr('common.autoRules'), intro: () => tr('settings.whichOutwardWritesGo'), Body: AutoRules, under: 'autopilot', bare: true },
  { id: 'accounts', label: () => tr('settings.claudeAccounts'), intro: () => tr('settings.runTasksOnSeveral'), Body: Accounts, under: 'models', bare: true },
  { id: 'notifications', label: () => tr('common.notifications'), intro: () => tr('settings.whoShowsDesktopNotifications'), Body: Notifications },
  { id: 'shortcuts', label: () => tr('settings.shortcuts'), intro: () => tr('settings.everyKeyThatDoes'), Body: ShortcutsPage, bare: true, words: () => tr('settings.keyboardKeysHotkeyRecord') },
  { id: 'terminal', label: () => tr('common.terminal'), intro: () => tr('settings.theTaskPagesTerminal'), Body: Terminal, tool: true },
  { id: 'updates', label: () => tr('settings.updates'), intro: () => tr('settings.whatIsNewAnd'), Body: Updates, bare: true },
  { id: 'about', label: () => tr('common.about'), intro: () => tr('settings.versionAndWhereThe'), Body: About },
  { id: 'browsers', label: () => tr('browsersPage.title'), intro: () => tr('browsersPage.intro'), Body: Browsers, under: 'about', words: () => tr('browsersPage.words') },
  { id: 'logs', label: () => tr('logs.title'), intro: () => tr('logs.intro'), Body: () => <Logs />, under: 'about', words: () => tr('logs.words') },
  { id: 'machine', label: () => tr('common.thisComputer'), intro: () => tr('settings.howBusyThisComputer'), Body: MachineBody, bare: true, tool: true },
  { id: 'diagnostics', label: () => tr('settings.diagnostics'), intro: () => tr('settings.howLazywhaleItselfIs'), Body: DiagnosticsBody, under: 'about', bare: true, words: () => tr('settings.healthSlotsBudgetsModel') },
];
/** The plugins' order, on the left and on their own page. What is not named here comes last. */
const TOOL_ORDER = ['machine', 'terminal', 'cron', 'messages', 'history', 'voice', 'feedback', 'guide', 'pets', 'autopilot', 'mobile', 'tailscale'];
const placeOf = (id: string) => { const i = TOOL_ORDER.indexOf(id); return i < 0 ? TOOL_ORDER.length : i; };
const PLUGINS: Section = { id: 'plugins', label: () => tr('settings.allPlugins'), intro: () => tr('settings.turnEachPluginOn'), Body: () => <Plugins place={placeOf} tools={SECTIONS.filter((s) => s.tool).map((s) => ({ id: s.id, name: s.label(), intro: s.intro(), Flip: s.Flip }))} />, bare: true };
/** Plugins with more on their page than the settings their manifest lists. */
const BODY: Record<string, () => ReactNode> = { pets: Pets, voice: Voice, cron: Cron, history: History, mobile: MobileView, tailscale: PhoneAccess, guide: () => <GuideRow fresh /> };
/** Those that draw their own cards. */
const BARE = ['history', 'tailscale'];
/** More words the search finds a plugin by. */
const WORDS: Record<string, () => string> = { cron: () => tr('settings.cronJobsScheduleScheduled'), history: () => tr('settings.historyChatPastExport'), mobile: () => tr('settings.phoneMobileIphoneAndroid'), tailscale: () => tr('settings.phoneMobileIphoneAndroid') };

/** The settings take the whole page: their list stands where the tasks are (Shell.tsx), and turns into one menu on top when it is narrow. */
export function SettingsPage() {
  const { section: asked, item } = useParams({ strict: false }) as { section?: string; item?: string };
  // 任务 / Tasks was a page of its own once.
  const section = asked === 'tasks' ? 'autopilot' : asked;
  const nav = useNavigate();
  const back = useUi((s) => s.beforeSettings);
  const plugins = usePlugins();
  // The first press of a new section starts at its top.
  const main = useRef<HTMLElement>(null);
  useEffect(() => { main.current?.scrollTo(0, 0); }, [section, item]);
  const plugin = plugins?.find((p) => sectionOf(p) === section);
  const own = [...SECTIONS, PLUGINS].find((s) => s.id === section) ?? (plugin || (section && !plugins) ? null : SECTIONS[0]!);
  // A page below another one: the list marks that one, and the page has the way back to it.
  const parent = SECTIONS.find((s) => s.id === (plugin ? (isAgent(plugin) ? 'models' : undefined) : own?.under));
  const at = parent?.id ?? (plugin ? sectionOf(plugin) : own?.id ?? section);
  const [find, setFind] = useState('');
  // Every switch in the plugins' group, the autopilot's and the message watcher's too.
  const switches = [useAutopilot().on, useWatching(), ...(plugins ?? []).filter((p) => canFlip(p) && !elsewhere(p)).map((p) => p.on)], on = switches.filter(Boolean).length;
  const itemsOf = (tool: boolean): Item[] => SECTIONS.filter((s) => !s.under && !!s.tool === tool).map((s) => ({ id: s.id, name: s.label(), words: [s, ...SECTIONS.filter((x) => x.under === s.id)].map((x) => `${x.label()} ${x.intro()} ${x.words?.() ?? ''}`).join(' '), Flip: s.Flip }));
  type Item = { id: string; name: string; words: string; plugin?: PluginInfo; Flip?: () => ReactNode };
  const flips = (i: Item) => !!i.Flip || (!!i.plugin && canFlip(i.plugin));
  const all: [string, Item[]][] = [
    ['LazyWhale', itemsOf(false)],
    // The tools that are part of LazyWhale, then every plugin with something to set or a switch, which is right here.
    [tr('settings.plugins'), [
      { id: 'plugins', name: PLUGINS.label(), words: '' },
      ...[...itemsOf(true), ...(plugins ?? []).filter((p) => (p === plugin && !isAgent(p)) || !elsewhere(p)).filter((p) => !p.core || BODY[sectionOf(p)] || p === plugin).map((p) => ({
        id: sectionOf(p), name: pick(p.name), plugin: p,
        words: [p.description, ...(p.settings ?? []).map((d) => d.title)].map((t) => pick(t)).join(' ') + ` ${WORDS[sectionOf(p)]?.() ?? ''}`,
      }))].sort((a: Item, b: Item) => Number(flips(a)) - Number(flips(b)) || placeOf(a.id) - placeOf(b.id)),
    ]],
  ];
  const q = find.trim().toLowerCase();
  const found = all.map(([g, items]) => [g, items.filter((i) => `${i.name} ${i.words}`.toLowerCase().includes(q))] as const).filter(([, items]) => items.length > 0);
  const open = (id: string) => void nav({ to: '/settings/$section', params: { section: id } });
  const Body = own?.Body, More = plugin && BODY[sectionOf(plugin)];
  return (
    <>
      <nav className="set-side" aria-label={tr('settings.settingsSections')}>
        <SideHead />
        <SideAlerts />
        <button type="button" className="set-back" onClick={() => void nav({ to: back ?? '/' })}><span aria-hidden>←</span> {tr('settings.back')}</button>
        <select className="set-pick" value={at} aria-label={tr('settings.settingsSections')} onChange={(e) => open(e.target.value)}>
          {all.map(([g, items]) => <optgroup key={g} label={g}>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</optgroup>)}
        </select>
        <input type="search" className="set-find" value={find} placeholder={tr('settings.searchSettingsAndPlugins')} aria-label={tr('settings.searchSettingsAndPlugins')}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => { const first = found[0]?.[1][0]; if (e.key === 'Enter' && !composing(e.nativeEvent) && q && first) open(first.id); else if (e.key === 'Escape' && find) { e.stopPropagation(); setFind(''); } }} />
        <div className="set-nav">
          {found.map(([g, items]) => (
            <div key={g} className="set-nav-g">
              {g !== 'LazyWhale' && <h2 className="set-nav-h">{g}<span>{tr('settings.ofOn', { on, n: switches.length })}</span></h2>}
              {items.map((i) => (
                <div key={i.id} className={`set-nav-item ${i.id === at ? 'on' : ''}`}>
                  <Link to="/settings/$section" params={{ section: i.id }} aria-current={i.id === at ? 'page' : undefined}><SettingsIcon id={i.id} /><span>{i.name}</span></Link>
                  {i.plugin && canFlip(i.plugin) && <PluginSwitch p={i.plugin} />}
                  {i.Flip && <i.Flip />}
                </div>
              ))}
            </div>
          ))}
          {!found.length && <p className="dim small set-none">{tr('settings.nothingFound')}</p>}
        </div>
        <FootRow feedback={false} />
      </nav>
      {section === 'history' && item && (!plugins || plugin?.state === 'running') ? <PastTalkView key={item} id={item} /> : <main className="main wide settings" ref={main} aria-label={tr('common.settings')}>
        <section className="set-body" aria-labelledby="set-h">
          {parent && <Link to="/settings/$section" params={{ section: parent.id }} className="set-back set-up"><span aria-hidden>←</span> {parent.label()}</Link>}
          {plugin ? <PluginPage key={plugin.id} p={plugin} body={More && <More />} bare={BARE.includes(sectionOf(plugin))} />
            : own && Body ? <>
              <header className="set-head"><SettingsIcon id={own.id} big /><div><h1 id="set-h" className="set-h">{own.label()}</h1><p className="set-intro">{own.intro()}</p></div>{(own.Act || own.Flip) && <div className="set-state">{own.Act && <own.Act />}{own.Flip && own.id !== 'autopilot' && <own.Flip />}</div>}</header>
              <div className={own.bare ? 'set-bare' : 'set-card'}><Body /></div>
            </>
            : <p className="dim small">{tr('common.loading2')}</p>}
        </section>
      </main>}
    </>
  );
}
