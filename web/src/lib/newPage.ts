import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useSnapshot } from '../queries';
import { anyVoiceRecording, subscribeAnyVoice } from './voice';

/** The page was open from before an update, so it may ask for addresses that are gone. Never in the middle of a recording. */
export const mustReload = (first: string | undefined, now: string | undefined, recording: boolean): boolean => !!first && !!now && first !== now && !recording;

/** Loads the page again once LazyWhale was updated under it. What is typed stays (lib/drafts.ts). */
export function useNewPage() {
  const now = useSnapshot().data?.status?.page;
  const recording = useSyncExternalStore(subscribeAnyVoice, anyVoiceRecording);
  const first = useRef(now);
  useEffect(() => { if (mustReload(first.current, now, recording)) window.location.reload(); if (!first.current) first.current = now; }, [now, recording]);
}
