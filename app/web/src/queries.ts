// TanStack Query hooks over the API. Live updates arrive through useLiveEvents (api.ts).
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionActivity } from '@ws/shared';
import { api, errorText } from './api';
import { hideItem, qk, toast, unhideItem } from './store';
import { setLang, tr } from './lib/i18n';

export function useSnapshot() {
  return useQuery({ queryKey: qk.snapshot, queryFn: api.snapshot, staleTime: Infinity, retry: true, retryDelay: (n) => Math.min(15000, 1000 * 2 ** n) });
}

/**
 * The language saved on the server wins (another window may have switched it). The server writes some texts itself, like
 * why an agent cannot be used: after a switch all of them are read again.
 */
export function useSavedLanguage(saved: string | undefined) {
  const qc = useQueryClient(), was = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!saved) return;
    const changed = was.current !== undefined && was.current !== saved;
    was.current = saved;
    void setLang(saved).then(() => { if (changed) void qc.invalidateQueries(); });
  }, [saved, qc]);
}

/**
 * Whether a plugin runs on the server (GET /api/plugins): 'off' or 'failed' means its routes answer nothing, so the
 * page hides its controls. undefined while the list loads or when it cannot be read (the controls stay).
 */
export function usePluginState(id: string): 'running' | 'off' | 'failed' | undefined {
  const list = useQuery({ queryKey: ['plugins'], queryFn: api.plugins, staleTime: 30_000 }).data;
  return list?.find((p) => p.id === id)?.state;
}

/** What a new task can run on. Asked once: the server starts an agent to see whether it is signed in. `refetch` asks again. */
export function useExecutors(look = true) {
  return useQuery({ queryKey: ['plugin', 'executors'], queryFn: api.executors, staleTime: Infinity, enabled: look });
}

/** How much of an agent's account is used. null: it cannot tell. */
export function useExecutorUsage(id: string, look = true) {
  return useQuery({ queryKey: ['executor-usage', id], queryFn: () => api.executorUsage(id), staleTime: 60_000, retry: false, enabled: look });
}

export function useTask(id: string) {
  return useQuery({ queryKey: qk.task(id), queryFn: () => api.task(id), staleTime: 2000 });
}

/**
 * What was said in a session: the last `n` things, then each new one as it comes (api.ts applyEvent). It is asked for
 * after the server was told to follow, so nothing falls between the two; told again while the page shows it.
 */
export function useMessages(sessionId: string | undefined, n: number) {
  const q = useQuery({ queryKey: qk.messages(sessionId ?? ''), queryFn: async () => { await api.followMessages(sessionId!); return api.messages(sessionId!, n); }, enabled: !!sessionId, staleTime: Infinity, refetchOnMount: 'always' });
  const { refetch } = q;
  const asked = useRef(n);
  useEffect(() => { if (asked.current !== n) { asked.current = n; void refetch(); } }, [n, refetch]);
  useEffect(() => {
    if (!sessionId) return;
    // A page left in the background stops after a minute; back in front, it asks for what it missed.
    const beat = () => { if (!document.hidden) void api.followMessages(sessionId).catch(() => undefined); };
    const back = () => { if (!document.hidden) void refetch(); };
    const t = window.setInterval(beat, 20_000);
    document.addEventListener('visibilitychange', back);
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', back); };
  }, [sessionId, refetch]);
  return q;
}

export function useSessionActivity(sessionId: string | undefined) {
  const { data } = useQuery({ queryKey: qk.activity, queryFn: () => [] as SessionActivity[], enabled: false, staleTime: Infinity });
  return data?.find((a) => a.sessionId === sessionId)?.text ?? null;
}

/** Resolve a queue item: hide it at once, bring it back if the server refuses. */
export function useResolve() {
  return useMutation({
    mutationFn: (v: { id: string; optionId?: string; text?: string; done?: string; always?: boolean }) => api.resolve(v.id, { optionId: v.optionId, text: v.text, always: v.always }),
    onMutate: (v) => hideItem(v.id),
    onSuccess: (_d, v) => { if (v.done) toast(v.done); },
    onError: (err, v) => { unhideItem(v.id); toast(tr('queries.notSent', { err: errorText(err) }), true); },
  });
}

/** Approve / reject an action. */
/** Pick an option of an action's choice: the sending option approves it, the others send the session back. */
export function useChoose() {
  return useMutation({
    mutationFn: (v: { id: string; option: number; label: string; editedPayload?: string; anyway?: boolean }) => api.choose(v.id, v.option, { editedPayload: v.editedPayload, anyway: v.anyway }),
    onMutate: (v) => hideItem(`action:${v.id}`),
    onSuccess: (_d, v) => toast(tr('queries.chose', { label: v.label })),
    onError: (err, v) => { unhideItem(`action:${v.id}`); toast(tr('queries.failed', { err: errorText(err) }), true); },
  });
}

/** "忽略": the card leaves the page; nothing is sent to the session. */
export function useIgnore() {
  return useMutation({
    mutationFn: (id: string) => api.ignore(id),
    onMutate: (id) => hideItem(id),
    onSuccess: () => toast(tr('queries.ignoredTheSessionReceives')),
    onError: (err, id) => { unhideItem(id); toast(tr('queries.failed', { err: errorText(err) }), true); },
  });
}

export function useDecide() {
  return useMutation({
    mutationFn: (v: { id: string; decision: 'approve' | 'reject'; editedPayload?: string; reason?: string; always?: boolean; site?: boolean; anyway?: boolean }) =>
      api.decide(v.id, v.decision, { editedPayload: v.editedPayload, reason: v.reason, always: v.always, site: v.site, anyway: v.anyway }),
    onMutate: (v) => hideItem(`action:${v.id}`),
    onSuccess: (_d, v) => toast(v.always ? tr('queries.yesOtherWhatYou', { id: v.id, approve: v.decision === 'approve' }) : v.decision === 'approve' ? tr('queries.approvedTheSessionWill', { id: v.id }) : tr('common.rejected2', { id: v.id })),
    onError: (err, v) => { unhideItem(`action:${v.id}`); toast(tr('queries.failed', { err: errorText(err) }), true); },
  });
}

/*
 * One clock per period for the whole page ("3 min ago" labels): every card that shows a time shares it instead of
 * running its own timer. It stops while the tab is hidden or nobody reads it, and ticks once when the tab comes back.
 * Each clock has one subscribe function for its life: React re-subscribes whenever it gets a new one, which restarted
 * the interval on every render, so a clock whose only reader re-rendered faster than its period never ticked.
 */
interface Clock { ms: number; now: number; subs: Set<() => void>; timer: number | null; subscribe: (f: () => void) => () => void; read: () => number }
const clocks = new Map<number, Clock>();
const tick = (c: Clock) => { c.now = Date.now(); for (const f of c.subs) f(); };
const runClock = (c: Clock) => {
  if (c.timer != null || document.hidden || !c.subs.size) return;
  // A stopped clock's time is old: bring it up to date before anyone reads it.
  c.now = Date.now();
  c.timer = window.setInterval(() => tick(c), c.ms);
};
const stopClock = (c: Clock) => { if (c.timer != null) { window.clearInterval(c.timer); c.timer = null; } };
function clockOf(ms: number): Clock {
  let c = clocks.get(ms);
  if (!c) {
    const made: Clock = {
      ms, now: Date.now(), subs: new Set(), timer: null,
      subscribe: (f) => { made.subs.add(f); runClock(made); return () => { made.subs.delete(f); if (!made.subs.size) stopClock(made); }; },
      read: () => made.now,
    };
    clocks.set(ms, c = made);
  }
  return c;
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    for (const c of clocks.values()) {
      if (document.hidden) stopClock(c);
      else if (c.subs.size) { runClock(c); tick(c); }
    }
  });
}
export function useNow(ms = 1000): number {
  const clock = clockOf(ms);
  return useSyncExternalStore(clock.subscribe, clock.read);
}
