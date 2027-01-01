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
import { leftFrom, openDrawer, toast, useUi } from '../store';
import { setLang, tr, useLang, type Lang } from '../lib/i18n';
import { Board } from './Board';
import { Pet } from './Pet';
import { LostLink, useTrouble } from './Side';

/** Only on a phone: a menu button (the left column as a drawer), and where you are. Elsewhere the column has it all (Side.tsx). */
function PhoneBar() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const open = useUi((s) => s.drawer);
  const waiting = useWaitCounts().block, trouble = useTrouble();
  const conn = useUi((s) => s.connection);
  const inTask = /^\/task\//.test(path);
  const name = path === '/' ? tr('主会话', 'Main chat') : path === '/waiting' ? tr('待处理', 'Waiting') : path === '/inbox' ? tr('收件箱', 'Inbox') : path === '/connections' ? tr('连接', 'Connections')
    : path.startsWith('/background') ? tr('后台', 'Background') : path.startsWith('/settings') ? tr('设置', 'Settings') : '';
  const label = [tr('打开菜单', 'Open the menu'), waiting > 0 && tr(`${waiting} 件待处理`, `${waiting} waiting for you`), trouble && tr('有问题需要查看', 'something needs a look')].filter(Boolean).join(tr('，', ', '));
  return (
    <header className="top">
      <button type="button" className="menu-btn" aria-label={label} aria-expanded={open} aria-controls="board" onClick={() => openDrawer(!open)}>
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden><path d="M3 6h14M3 13h9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        {(waiting > 0 || trouble) && <i />}
      </button>
      {inTask ? <Link to="/" className="to-main">{tr('主会话', 'Main chat')}</Link> : <b className="phone-name">{name}</b>}
      {conn !== 'open' && <LostLink />}
    </header>
  );
}

/**
 * A phone's keyboard covers the page instead of shrinking it (iOS): the page is made as tall as what is left, so the
 * box you type in stays above the keys.
 */
function useKeyboardRoom() {
  useEffect(() => {
    const v = window.visualViewport;
    if (!v) return;
    const fit = () => {
      const up = v.scale < 1.05 && window.innerHeight - v.height > 120;
      if (up) { document.documentElement.style.setProperty('--app-h', `${Math.round(v.height)}px`); window.scrollTo(0, 0); }
      else document.documentElement.style.removeProperty('--app-h');
    };
    v.addEventListener('resize', fit);
    return () => { v.removeEventListener('resize', fit); document.documentElement.style.removeProperty('--app-h'); };
  }, []);
}


/** Settings → General: follow the system, or fix the page light or dark. */
export function ThemeSwitch() {
  const t = useTheme();
  const opts: [Theme, string][] = [['system', tr('跟随系统', 'System')], ['light', tr('浅色', 'Light')], ['dark', tr('深色', 'Dark')]];
  return (
    <span className="seg" role="group" aria-label={tr('主题', 'Theme')}>
      {opts.map(([k, label]) => <button key={k} type="button" aria-pressed={t === k} onClick={() => setTheme(k)}>{label}</button>)}
    </span>
  );
}

/** Settings → General: the box of a LazyWhale chat at the bottom (the usual chat layout) or on top. */
export function ChatBoxSwitch() {
  const v = useChatBox();
  const opts: [ChatBox, string][] = [['bottom', tr('在底部', 'Bottom')], ['top', tr('在顶部', 'Top')]];
  return (
    <span className="seg" role="group" aria-label={tr('对话输入框', 'Chat box')}>
      {opts.map(([k, label]) => <button key={k} type="button" aria-pressed={v === k} onClick={() => setChatBox(k)}>{label}</button>)}
    </span>
  );
}

/** EN / 中文. Kept in the server's settings: LazyWhale and its Claude calls write to you in the same language. */
export function LangSwitch() {
  const l = useLang();
  const pick = (next: Lang) => { if (next === l) return; setLang(next); void api.setSettings({ lang: next }).catch((e) => toast(errorText(e), true)); };
  return (
    <span className="seg" role="group" aria-label="Language">
      <button type="button" title="English" aria-pressed={l === 'en'} onClick={() => pick('en')}>EN</button>
      <button type="button" title="中文" aria-label="中文" aria-pressed={l === 'zh'} onClick={() => pick('zh')}>ZH</button>
    </span>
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
  useEffect(() => { if (saved) setLang(saved); }, [saved]);
  useShortcutSync(data?.settings?.shortcuts);
  // In the settings their own list takes the place of the tasks; "Back" returns to where you were.
  const path = useRouterState({ select: (s) => s.location.pathname });
  const inSettings = /^\/settings(\/|$)/.test(path);
  useEffect(() => { if (!inSettings) leftFrom(path); }, [inSettings, path]);
  useEffect(() => { document.documentElement.lang = l === 'zh' ? 'zh-CN' : 'en'; }, [l]);
  return (
    // Keyed by language: switching remounts the page, so every tr() is read again.
    <div className="app" key={l}>
      <PhoneBar />
      <div className={`body ${inSettings ? 'in-settings' : ''}`}>
        <Board />
        <Outlet />
      </div>
      <Pet />
      <Toast />
    </div>
  );
}

function Toast() {
  const t = useUi((s) => s.toast);
  return <div aria-live="polite">{t && <div key={t.id} className={t.bad ? 'toast bad' : 'toast'} role={t.bad ? 'alert' : 'status'}>{taskWords(t.text ?? '')}</div>}</div>;
}

export function NotFound() {
  return <main className="main"><p className="empty-note">{tr('没有找到这个页面。', 'No such page. ')}<Link to="/" className="linky">{tr('返回主会话', 'Back to the main chat')}</Link></p></main>;
}
