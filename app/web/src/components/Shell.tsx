import { PictureViewer } from './Pictures';
import { taskWords } from '../lib/taskWords';
import { setChatBox, useChatBox, type ChatBox } from '../lib/chatBox';
import { useUiStyleLink } from '../lib/uiTheme';
import { useNewPage } from '../lib/newPage';
import { useShortcutSync } from '../lib/shortcuts';
import { useEffect } from 'react';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { setTheme, useTheme, type Theme } from '../lib/theme';
import { api, errorText, useLiveEvents } from '../api';
import { useSnapshot } from '../queries';
import { useWaitCounts } from './Board';
import { FeedbackBack } from './FeedbackButton';
import { useGuideFirst } from './GuideButton';
import { linkTrouble, feedbackFrom, leftFrom, openDrawer, toast, useUi } from '../store';
import { useQuery } from '@tanstack/react-query';
import { locale, setLang, useLang, tr } from '../lib/i18n';
import { Board } from './Board';
import { Pet } from './Pet';
import { LostLink, useTrouble } from './Side';
import { chooseFullPage, fullPageChosen } from '../lib/view';

/** Only on a phone: a menu button (the left column as a drawer), and where you are. Elsewhere the column has it all (Side.tsx). */
function PhoneBar() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const open = useUi((s) => s.drawer);
  const waiting = useWaitCounts().block, trouble = useTrouble();
  const lost = useUi(linkTrouble);
  const inTask = /^\/task\//.test(path);
  const name = path === '/' ? tr('common.mainChat') : path === '/waiting' ? tr('common.waiting') : path === '/inbox' ? tr('common.inbox') : path === '/feedback' ? tr('feedback.requestsFeedback')
    : path.startsWith('/background') ? tr('common.background') : path.startsWith('/settings') ? tr('common.settings') : '';
  const label = [tr('shell.openTheMenu'), waiting > 0 && tr('shell.waitingForYou', { waiting }), trouble && tr('shell.somethingNeedsALook')].filter(Boolean).join(tr('common.text2'));
  return (
    <header className="top">
      <button type="button" className="menu-btn" aria-label={label} aria-expanded={open} aria-controls="board" onClick={() => openDrawer(!open)}>
        <svg viewBox="0 0 20 20" width="1.25rem" height="1.25rem" aria-hidden><path d="M3 6h14M3 13h9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        {(waiting > 0 || trouble) && <i />}
      </button>
      {inTask ? <Link to="/" className="to-main">{tr('common.mainChat')}</Link> : <b className="phone-name">{name}</b>}
      {path === '/feedback' && <FeedbackBack />}
      {lost ? <LostLink /> : fullPageChosen() && <button type="button" className="to-phone" onClick={() => chooseFullPage(false)}>{tr('shell.phoneView')}</button>}
    </header>
  );
}

/**
 * A phone's keyboard covers the page instead of shrinking it (iOS): the page is made as tall as what is left, so the
 * box you type in stays above the keys.
 */
export function useKeyboardRoom() {
  useEffect(() => {
    const v = window.visualViewport;
    if (!v) return;
    const fit = () => {
      const up = v.scale < 1.05 && window.innerHeight - v.height > 120;
      if (up) { document.documentElement.style.setProperty('--app-h', `${Math.round(v.height)}px`); window.scrollTo(0, 0); }
      else document.documentElement.style.removeProperty('--app-h');
    };
    // An iPhone also slides the page up under its top bar to show the box, sometimes after the keys are up.
    const stay = () => { if (v.scale < 1.05 && (v.offsetTop > 0 || window.scrollY > 0)) window.scrollTo(0, 0); };
    v.addEventListener('resize', fit);
    v.addEventListener('scroll', stay);
    return () => { v.removeEventListener('resize', fit); v.removeEventListener('scroll', stay); document.documentElement.style.removeProperty('--app-h'); };
  }, []);
}


/** Settings → General: follow the system, or fix the page light or dark. */
export function ThemeSwitch() {
  const t = useTheme();
  const opts: [Theme, string][] = [['system', tr('shell.system')], ['light', tr('common.light')], ['dark', tr('common.dark')]];
  return (
    <span className="seg" role="group" aria-label={tr('shell.theme')}>
      {opts.map(([k, label]) => <button key={k} type="button" aria-pressed={t === k} onClick={() => setTheme(k)}>{label}</button>)}
    </span>
  );
}

/** Settings → General: the box of a LazyWhale chat at the bottom (the usual chat layout) or on top. */
export function ChatBoxSwitch() {
  const v = useChatBox();
  const opts: [ChatBox, string][] = [['bottom', tr('shell.bottom')], ['top', tr('shell.top')]];
  return (
    <span className="seg" role="group" aria-label={tr('common.chatBox')}>
      {opts.map(([k, label]) => <button key={k} type="button" aria-pressed={v === k} onClick={() => setChatBox(k)}>{label}</button>)}
    </span>
  );
}

/** The languages there are (docs/LANGUAGES.md). Kept in the server's settings: LazyWhale and its Claude calls write to you in the same one. */
export function LangSwitch() {
  const l = useLang();
  const { data } = useQuery({ queryKey: ['languages'], queryFn: api.languages });
  const choice = useSnapshot().data?.settings?.langChoice ?? l;
  const list = data ?? [{ code: 'zh', name: '简体中文', own: false }, { code: 'en', name: 'English', own: false }];
  // The server says which language "System" is.
  const choose = (next: string) => void (next === 'system' ? Promise.resolve() : setLang(next)).then(() => api.setSettings({ langChoice: next })).then((r) => setLang(r.settings.lang)).catch((e) => toast(errorText(e), true));
  return (
    <select aria-label={tr('settings.language')} value={choice} onChange={(e) => choose(e.target.value)}>
      <option value="system">{tr('shell.system')}</option>
      {list.map((x) => <option key={x.code} value={x.code}>{x.own ? tr('settings.ownLanguage', { name: x.name }) : x.name}</option>)}
    </select>
  );
}

export function Shell() {
  useLiveEvents();
  useUiStyleLink();
  useNewPage();
  useKeyboardRoom();
  const { data } = useSnapshot();
  const l = useLang();
  // The server's setting wins (another tab may have switched it).
  const saved = data?.settings?.lang;
  useEffect(() => { if (saved) void setLang(saved); }, [saved]);
  useShortcutSync(data?.settings?.shortcuts);
  // In the settings their own list takes the place of the tasks; "Back" returns to where you were.
  const path = useRouterState({ select: (s) => s.location.pathname });
  const inSettings = /^\/settings(\/|$)/.test(path);
  useEffect(() => { if (path === '/feedback' || path === '/guide') return; feedbackFrom(path); if (!inSettings) leftFrom(path); }, [inSettings, path]);
  const guide = path === '/guide';
  useGuideFirst(guide);
  useEffect(() => { document.documentElement.lang = locale(); }, [l]);
  return (
    // Keyed by language: switching remounts the page, so every tr() is read again.
    <div className="app" key={l}>
      {!guide && <PhoneBar />}
      <div className={`body ${inSettings ? 'in-settings' : guide ? 'in-guide' : ''}`}>
        {!guide && <Board />}
        <Outlet />
      </div>
      <Pet />
      <PictureViewer />
      <Toast />
    </div>
  );
}

export function Toast() {
  const t = useUi((s) => s.toast);
  return <div aria-live="polite">{t && <div key={t.id} className={t.bad ? 'toast bad' : 'toast'} role={t.bad ? 'alert' : 'status'}>{taskWords(t.text ?? '')}</div>}</div>;
}

export function NotFound() {
  return <main className="main"><p className="empty-note">{tr('shell.noSuchPage')}<Link to="/" className="linky">{tr('common.backToTheMain')}</Link></p></main>;
}
