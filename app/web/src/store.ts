// Query keys plus a tiny external store for UI-only state shared across components.
import { useSyncExternalStore } from 'react';
import type { Leaving } from '@ws/shared';

export const qk = {
  snapshot: ['snapshot'] as const,
  task: (id: string) => ['task', id] as const,
  messages: (sessionId: string) => ['session-messages', sessionId] as const,
  activity: ['session-activity'] as const,
  autoRules: (days: number) => ['auto-rules', days] as const,
  history: ['history'] as const,
  memory: (q = '') => ['memory', 'view', q] as const,
  memoryNote: (id: number) => ['memory', 'note', id] as const,
};

export type Connection = 'connecting' | 'open' | 'down';

interface UiState {
  /** Queue items resolved here; hidden until the server's queue push drops them. */
  hidden: ReadonlySet<string>;
  connection: Connection;
  /** The server said why it stops, until it is back. */
  leaving: Leaving | null;
  /** LazyWhale has another page than this one, since an update. */
  older: boolean;
  toast: { id: number; text: string; bad: boolean } | null;
  /** A note to show on the memory tab (set by a link on a card). */
  memoryFocus: number | null;
  /** On a phone: the left column is open over the page. */
  drawer: boolean;
  /** A part of a task you are asking LazyWhale about: it rides along with your next message in the main chat. */
  asking: { task: string; label: string; text: string } | null;
  /** Pictures shown large over the page, from the `i`th (components/Pictures.tsx). */
  pictures: { urls: string[]; i: number } | null;
  /** Up to when you have read the main chat (null: never opened in this browser). */
  chatSeen: string | null;
  /** A view of the Waiting page to show (set by a link on a message's record); the page clears it once shown. */
  callFocus: 'suggest' | 'active' | 'read' | null;
  /** The page the settings were opened from: where their "Back" goes. */
  beforeSettings: string | null;
  /** The page Requests & feedback was opened from, for its "Back". */
  beforeFeedback: string | null;
}
/** The page the settings were opened from. */
export const leftFrom = (beforeSettings: string) => set({ beforeSettings });
export const feedbackFrom = (beforeFeedback: string) => set({ beforeFeedback });

function readSeen() { try { return localStorage.getItem('lazywhale.chatSeen'); } catch { return null; } }
let state: UiState = { hidden: new Set(), connection: 'connecting', leaving: null, older: false, toast: null, memoryFocus: null, drawer: false, beforeFeedback: null, asking: null, pictures: null, chatSeen: readSeen(), callFocus: null, beforeSettings: null };
const listeners = new Set<() => void>();

function set(patch: Partial<UiState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useUi<T>(select: (s: UiState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

export const setLeaving = (leaving: Leaving | null) => { if (state.leaving !== leaving) set({ leaving }); };
export const setOlder = () => { if (!state.older) set({ older: true }); };
/** Is there something to say about the link to the server? */
export const linkTrouble = (s: UiState) => s.connection !== 'open' || s.older;
export const setConnection = (connection: Connection) => { if (state.connection !== connection) set({ connection }); };

export const focusMemory = (id: number | null) => set({ memoryFocus: id });
export const openDrawer = (drawer: boolean) => set({ drawer });
export const showPictures = (pictures: UiState['pictures']) => set({ pictures });
export const askAbout = (asking: UiState['asking']) => set({ asking });
export const seenChat = (at: string) => { set({ chatSeen: at }); try { localStorage.setItem('lazywhale.chatSeen', at); } catch { /* private window */ } };
export const focusCall = (view: UiState['callFocus']) => set({ callFocus: view });

export function hideItem(id: string) { const hidden = new Set(state.hidden); hidden.add(id); set({ hidden }); }
/** What the server no longer lists is not hidden any more either: the same card may come back later (a paused plan, a card put back after a recheck). */
export function keepHidden(listed: (id: string) => boolean) {
  const hidden = new Set([...state.hidden].filter(listed));
  if (hidden.size !== state.hidden.size) set({ hidden });
}
export const hiddenNow = (): ReadonlySet<string> => state.hidden;
export function unhideItem(id: string) { const hidden = new Set(state.hidden); hidden.delete(id); set({ hidden }); }

let toastTimer: number | undefined;
export function toast(text: string, bad = false) {
  set({ toast: { id: Date.now(), text, bad } });
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => set({ toast: null }), bad ? 5000 : 2800);
}
