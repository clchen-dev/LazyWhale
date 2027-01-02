import { useSyncExternalStore } from 'react';
import { BASE, withBase, wsBase } from './base';
import { setLang } from './lang';

/*
 * This browser's key (app/server/src/core/browsers.ts): it goes with every change and with the live connections. The user gives
 * it once, in a dialog on the Mac. It is kept for this address and port only, where no other page can read it; where
 * nothing may be kept (a private window), it lasts as long as the page.
 */
const AT = 'lazywhale.browser';
let key = '';
try { key = localStorage.getItem(AT) ?? ''; } catch { /* nothing may be kept */ }
const keep = (k: string) => { key = k; try { localStorage.setItem(AT, k); } catch { /* for this page only */ } };

// The pet's window is handed its key in the address, by LazyWhale itself (app/desktop/main.cjs).
{
  const given = /^#browser=([0-9a-f]{64})$/.exec(window.location.hash)?.[1];
  if (given) { keep(given); window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search); }
}

export const browserKey = (): Record<string, string> => (key ? { 'x-lazywhale-browser': key } : {});
/** A WebSocket takes no headers: the key goes as its second protocol name. */
export const openSocket = (path: string) => new WebSocket(wsBase() + path.replace(/^\/+/, ''), key ? ['lazywhale', key] : []);

let allowed = true;
const heard = new Set<() => void>();
const say = (v: boolean) => { if (allowed !== v) { allowed = v; for (const f of heard) f(); } };
export const useAllowed = () => useSyncExternalStore((f) => { heard.add(f); return () => { heard.delete(f); }; }, () => allowed);
/** The server did not take this browser's key. */
export const notAllowed = () => say(false);

/** Asks to be let in; the number is on the page and in the dialog on the Mac. Null when it worked, else what happened, in words. */
export async function askIn(number: string): Promise<string | null> {
  try {
    const r = await fetch(withBase('api/browsers/ask'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ number }) });
    const j = await r.json() as { key?: string; error?: string };
    if (!r.ok || !j.key) return j.error ?? String(r.status);
    keep(j.key);
    say(true);
    return null;
  } catch { return ''; }
}
/** Before the page is drawn: may this browser change something? A new LazyWhale lets its first page in by itself. A server that does not answer is not a no. */
export async function checkBrowser(): Promise<void> {
  try {
    const r = await fetch(`${BASE}api/browsers/me`, { headers: browserKey() });
    if (!r.ok) return;
    const me = await r.json() as { ok: boolean; first: boolean; lang: string };
    await setLang(me.lang); // a browser that is new here does not know it yet
    if (me.ok || (me.first && await askIn('0000') === null)) say(true); else say(false);
  } catch { /* away */ }
}
