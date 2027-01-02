// The shortcuts in use on this page (app/shared/src/shortcuts.ts has the rules). Kept outside React, so a key handler reads
// the newest; the page's settings fill it (useShortcutSync, in Shell and the pet's window).
import { useEffect, useSyncExternalStore } from 'react';
import { HELD, SHORTCUTS, letGo, plain, pressed, type ShortcutId, type Shortcuts } from '@ws/shared';
import { tr } from './i18n';

export const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
let now: Shortcuts = { ...SHORTCUTS };
const subs = new Set<() => void>();
export const shortcuts = () => now;
export function setShortcuts(next: Shortcuts) {
  if ((Object.keys(SHORTCUTS) as ShortcutId[]).every((id) => now[id] === next[id])) return;
  now = { ...now, ...next };
  subs.forEach((f) => f());
}
export const useShortcuts = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, shortcuts);
export function useShortcutSync(saved: Shortcuts | undefined) { useEffect(() => { if (saved) setShortcuts(saved); }, [saved]); }

/** While new keys are being recorded, no shortcut does anything. */
let recording = false;
export const setRecording = (on: boolean) => { recording = on; };
export const isShortcut = (e: KeyboardEvent, id: ShortcutId) => !recording && pressed(e, now[id], MAC);
export const isLetGo = (e: KeyboardEvent, id: ShortcutId) => letGo(e, now[id], MAC);

const SIGN: Record<string, string> = {
  Space: 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`', PageUp: 'Page Up', PageDown: 'Page Down',
};
const IN_WORDS: Record<string, () => string> = {
  AltRight: () => (MAC ? tr('shortcuts.theRightOption') : tr('shortcuts.theRightAlt')),
  MetaRight: () => (MAC ? tr('shortcuts.theRightCommand') : tr('shortcuts.theRightWin')),
  ControlRight: () => tr('shortcuts.theRightControl'),
  ShiftRight: () => tr('shortcuts.theRightShift'),
};
const SIDE: Record<string, () => string> = {
  AltRight: () => (MAC ? tr('shortcuts.rightOption') : tr('shortcuts.rightAlt')),
  MetaRight: () => (MAC ? tr('shortcuts.rightCommand') : tr('shortcuts.rightWin')),
  ControlRight: () => tr('shortcuts.rightControl'),
};
const MODS = MAC ? { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' } : { Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Win' };
/** One sign per key, in the order a Mac writes them: ⌃ ⌥ ⇧ ⌘ K. Empty: off. */
export function signs(keys: string): string[] {
  const p = plain(keys, MAC);
  return !p ? [] : SIDE[p] ? [SIDE[p]!()] : p.split('+').map((k) => (MODS as Record<string, string>)[k] ?? SIGN[k] ?? k);
}
/** In a sentence or a tooltip: ⌘K, or the right ⌥ Option. '' when it is off. */
export function keyWords(id: ShortcutId): string {
  const s = signs(now[id]);
  if (HELD.includes(id) && SIDE[now[id]]) return IN_WORDS[now[id]]!();
  return s.join(s.some((x) => x.length > 1) ? ' ' : '');
}
