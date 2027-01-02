import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useSnapshot } from '../queries';
import { useUi } from '../store';
import { isKept } from './drafts';
import { typingUnkept } from './newer';
import { anyVoiceRecording, subscribeAnyVoice } from './voice';

/** The page was open from before an update, so it may ask for addresses that are gone. Never in the middle of a recording. */
export const mustReload = (first: string | undefined, now: string | undefined, recording: boolean): boolean => !!first && !!now && first !== now && !recording;

/** A page that stays "older" after it loaded again must not go round in circles: then the button is left to the user. */
const AT = 'lazywhale.reloadedAt', AGAIN_MS = 60_000;
function reloadOnce() {
  try {
    if (Date.now() - Number(sessionStorage.getItem(AT) ?? 0) < AGAIN_MS) return;
    sessionStorage.setItem(AT, String(Date.now()));
  } catch { return; }
  window.location.reload();
}

/**
 * Loads the page again once LazyWhale was updated under it: seen in the status, or in the page the server has now when
 * this one cannot connect any more (`older`, api.ts). What is typed stays (lib/drafts.ts); a box without a draft is waited for.
 */
export function useNewPage() {
  const now = useSnapshot().data?.status?.page, older = useUi((s) => s.older);
  const recording = useSyncExternalStore(subscribeAnyVoice, anyVoiceRecording);
  const first = useRef(now);
  useEffect(() => {
    if (!first.current) first.current = now;
    const changed = mustReload(first.current, now, recording);
    if (!changed && (!older || recording)) return;
    const go = () => { if (!typingUnkept(document.activeElement as HTMLInputElement | null, isKept)) { if (changed) window.location.reload(); else reloadOnce(); } };
    go();
    const timer = window.setInterval(go, 2000);
    return () => window.clearInterval(timer);
  }, [now, older, recording]);
}
