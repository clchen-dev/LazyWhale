// Which of LazyWhale's two pages this is: the full one (index.html), or the phone's own (phone.html, src/phone). The server
// picks by the browser (app/server/src/core/device.ts); a phone's reader may choose the full one, remembered in a cookie
// because the server has to know it before any page is there.
import { stripBase, withBase } from './base';
import { todaysPath } from './taskPath';
import { pageOf } from './pages';

/** This is the phone's own page. */
export const PHONE = typeof document !== 'undefined' && document.documentElement.dataset.view === 'phone';

const NAME = 'lazywhale_view';
/** On a phone, the full page was asked for. */
export const fullPageChosen = () => typeof document !== 'undefined' && document.cookie.split('; ').includes(`${NAME}=desktop`);
/** The full page from now on, or whatever fits the device again. The address stays. */
export function chooseFullPage(yes: boolean) {
  document.cookie = `${NAME}=desktop; path=/; samesite=lax; max-age=${yes ? 31536000 : 0}`;
  window.location.reload();
}

/** An old address (/t/5, /machine, /?tab=now) becomes the one of today, before the router reads it. */
export function fixAddress() {
  const l = window.location, now = stripBase(l.pathname);
  const short = withBase(todaysPath(now));
  if (short !== l.pathname) window.history.replaceState(window.history.state, '', short + l.search + l.hash);
  const to = pageOf(new URLSearchParams(l.search).get('tab'));
  if (to && now === '/') window.history.replaceState(window.history.state, '', withBase(to));
  // A message opened by itself on the phone: here it is in the list.
  if (!PHONE && /^\/waiting\/./.test(now)) window.history.replaceState(window.history.state, '', withBase('/waiting'));
  // The phone's own two pages: the full page shows the tasks beside every page.
  if (!PHONE && /^\/(more|tasks)\/?$/.test(now)) window.history.replaceState(window.history.state, '', withBase('/'));
}
