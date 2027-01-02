import type { IncomingHttpHeaders } from 'node:http';

/*
 * Which page a browser gets at LazyWhale's address: a phone the phone's own (app/web/src/phone), everything else the full one.
 * An iPad and an Android tablet have room for the full page.
 */

/** Set by the page when its reader chose the full page on a phone (app/web/src/lib/view.ts). */
const FULL_PAGE = /(?:^|;\s*)lazywhale_view=desktop(?:;|$)/;

export function isPhone(h: IncomingHttpHeaders): boolean {
  const ua = String(h['user-agent'] ?? '');
  if (/iPad|Tablet/i.test(ua)) return false;
  // Chrome says it in so many words, also when it asks for the desktop site (?0 then).
  const hint = h['sec-ch-ua-mobile'];
  if (hint === '?1') return true;
  if (hint === '?0') return false;
  return /iPhone|iPod/.test(ua) || /Android.*\bMobile\b/.test(ua);
}

/** `?view=phone`: the same page on a computer, to look at it (Settings → Plugins → Adaptive mobile view). */
export const wantsPhonePage = (h: IncomingHttpHeaders, url = '/'): boolean => /[?&]view=phone(&|$)/.test(url) || (isPhone(h) && !FULL_PAGE.test(String(h.cookie ?? '')));
