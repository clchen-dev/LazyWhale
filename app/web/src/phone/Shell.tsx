import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Outlet, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { useLiveEvents } from '../api';
import { useSnapshot } from '../queries';
import { linkTrouble, useUi } from '../store';
import { locale, setLang, tr, useLang } from '../lib/i18n';
import { useNewPage } from '../lib/newPage';
import { useUiStyleLink } from '../lib/uiTheme';
import { useWaitCounts } from '../components/Board';
import { Toast, useKeyboardRoom } from '../components/Shell';
import { LostLink, useTrouble } from '../components/Side';
import { withBase } from '../lib/base';
import { AskNotices } from './Notices';
import { PictureViewer } from '../components/Pictures';

const TABS = [
  { to: '/', name: () => tr('task.chat'), d: 'M5 5h14a1.500 1.500 0 0 1 1.500 1.500v9A1.500 1.500 0 0 1 19 17h-7l-4.500 3.500V17H5a1.500 1.500 0 0 1-1.500-1.500v-9A1.500 1.500 0 0 1 5 5z' },
  { to: '/waiting', name: () => tr('phoneView.needsYou'), d: 'M4 13l2.500-8h11L20 13v6H4zM4 13h4.500l1.500 2.500h4l1.500-2.500H20' },
  { to: '/tasks', name: () => tr('common.tasks'), d: 'M9 6.500h11M9 12h11M9 17.500h11M4.500 6.500h.01M4.500 12h.01M4.500 17.500h.01' },
  { to: '/more', name: () => tr('phoneView.more'), d: 'M6 12h.01M12 12h.01M18 12h.01' },
] as const;

/** The address of a page of the phone's own that the full page does not have; <Link>'s types are the full page's. */
export const useGo = () => { const nav = useNavigate(); return (to: string) => void nav({ to: to as '/' }); };

/** The keys are up: the four buttons make room for what you type. Compared with the tallest this width has been. */
function useKeys(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const v = window.visualViewport;
    if (!v) return;
    const tallest = new Map<number, number>();
    const look = () => {
      const w = Math.round(v.width), most = Math.max(tallest.get(w) ?? 0, v.height);
      tallest.set(w, most);
      setUp(v.scale < 1.05 && most - v.height > 120);
    };
    look();
    v.addEventListener('resize', look);
    return () => v.removeEventListener('resize', look);
  }, []);
  return up;
}

export function PhoneShell() {
  useLiveEvents();
  useUiStyleLink();
  useNewPage();
  useKeyboardRoom();
  const { data } = useSnapshot();
  const l = useLang();
  const saved = data?.settings?.lang;
  useEffect(() => { if (saved) void setLang(saved); }, [saved]);
  useEffect(() => {
    document.documentElement.lang = locale();
    // The name it gets on the home screen (app/server/src/core/phoneApp.ts), when the language is switched on an open page.
    document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', tr('common.lazywhale'));
    document.querySelector('link[rel="manifest"]')?.setAttribute('href', withBase(`/phone.webmanifest?l=${l}`));
  }, [l]);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const inTask = /\/(task|waiting)\/./.test(path);
  const keys = useKeys();
  const go = useGo();
  const waiting = useWaitCounts().block, trouble = useTrouble();
  const on = (to: string) => (to === '/' ? path === '/' : path.startsWith(to) || (to === '/more' && /^\/(inbox|settings|background)/.test(path)));
  return (
    <div className={`app phone ${keys ? 'keys-up' : inTask ? 'no-tabs' : ''}`} key={l}>
      <Outlet />
      {!inTask && !keys && <AskNotices />}
      {!inTask && !keys && (
        <nav className="ph-tabs" aria-label="LazyWhale">
          {TABS.map((t) => (
            <button key={t.to} type="button" aria-current={on(t.to) ? 'page' : undefined} onClick={() => go(t.to)}>
              <svg viewBox="0 0 24 24" width="1.5625rem" height="1.5625rem" fill="none" stroke="currentColor" strokeWidth={t.to === '/more' ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={t.d} /></svg>
              <span>{t.name()}</span>
              {t.to === '/waiting' && waiting > 0 && <b className="ph-n" aria-label={tr('shell.waitingForYou', { waiting })}>{waiting > 99 ? '99+' : waiting}</b>}
              {t.to === '/more' && trouble && <i className="ph-dot" role="img" aria-label={tr('shell.somethingNeedsALook')} />}
            </button>
          ))}
        </nav>
      )}
      <PictureViewer />
      <Toast />
    </div>
  );
}

// A list you come back to is where you left it, as an app's is. Only on the way back: a button below opens it at its top.
let poppedAt = 0;
window.addEventListener('popstate', () => { poppedAt = Date.now(); });
export const cameBack = () => Date.now() - poppedAt < 1000;
const places = new Map<string, number>();

/** One page: a bar with its name (and the way back), then its content, which scrolls by itself. */
export function PhonePage({ title, back, right, sub, children, still = false }: { title: ReactNode; back?: string; right?: ReactNode; sub?: ReactNode; children: ReactNode; /** The content scrolls its own parts. */ still?: boolean }) {
  const go = useGo(), router = useRouter();
  const lost = useUi(linkTrouble);
  const main = useRef<HTMLElement>(null);
  const [here] = useState(() => window.location.pathname);
  useLayoutEffect(() => { const y = places.get(here); if (y && cameBack() && main.current) main.current.scrollTop = y; }, [here]);
  return (
    <div className="ph-page">
      <header className="ph-bar">
        {back && (
          <button type="button" className="ph-back" aria-label={tr('phoneView.back')} onClick={() => (router.history.canGoBack() ? router.history.back() : go(back))}>
            <svg viewBox="0 0 24 24" width="1.5rem" height="1.5rem" aria-hidden><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.200" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        )}
        <div className="ph-title"><h1>{title}</h1>{sub}</div>
        {right}
      </header>
      {lost && <LostLink />}
      <main ref={main} className={still ? 'ph-still' : 'ph-scroll'} onScroll={(e) => { if (e.target === e.currentTarget) places.set(here, e.currentTarget.scrollTop); }}>{children}</main>
    </div>
  );
}

export function Loading() {
  const { error } = useSnapshot();
  return <p className="empty-note ph-empty">{error ? tr('inbox.cannotReachTheLazywhale') : tr('common.loading')}</p>;
}
