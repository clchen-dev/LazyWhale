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
const SIDE: Record<string, () => string> = {
  AltRight: () => (MAC ? tr('右 ⌥ Option', 'Right ⌥ Option') : tr('右 Alt', 'Right Alt')),
  MetaRight: () => (MAC ? tr('右 ⌘ Command', 'Right ⌘ Command') : tr('右 Win', 'Right Win')),
  ControlRight: () => tr('右 ⌃ Control', 'Right ⌃ Control'),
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
  if (HELD.includes(id) && SIDE[now[id]]) return tr(s[0]!.replace('右 ', '右侧的 '), s[0]!.replace('Right', 'the right'));
  return s.join(s.some((x) => x.length > 1) ? ' ' : '');
}
