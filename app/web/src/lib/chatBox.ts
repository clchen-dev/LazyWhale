// Where the box you type in sits in the main chat: 'bottom', the
// usual chat layout with the history oldest first above it, or 'top', with the newest turn first below it.
// Settings → General. Kept in this browser (localStorage), like the theme.
import { useSyncExternalStore } from 'react';

export type ChatBox = 'bottom' | 'top';
const KEY = 'lazywhale.chatBox';
const read = (): ChatBox => { try { return localStorage.getItem(KEY) === 'top' ? 'top' : 'bottom'; } catch { return 'bottom'; } };

let current: ChatBox = read();
const subs = new Set<() => void>();
export function setChatBox(v: ChatBox) {
  current = v;
  try { if (v === 'bottom') localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch { /* private window */ }
  subs.forEach((f) => f());
}
const sub = (f: () => void) => { subs.add(f); return () => subs.delete(f); };
export const useChatBox = (): ChatBox => useSyncExternalStore(sub, () => current);
