// The keyboard shortcuts you can change (Settings → Shortcuts): how one is written down, which keys may be one, and
// whether a key press is it. No DOM here: the page, the server (settings.ts) and the test use the same rules.
//
// Written as 'Ctrl+Alt+Shift+Meta+K', in that order. 'Mod' stands for ⌘ on a Mac and Ctrl elsewhere (only the defaults
// use it). A key held to talk may also be one of SOLO alone. '' is off.

export const SHORTCUTS = {
  /** Opens the search, and closes it. */
  search: 'Mod+K',
  /** Held to talk (voice input). */
  talk: 'AltRight',
} as const;
export type ShortcutId = keyof typeof SHORTCUTS;
export type Shortcuts = Record<ShortcutId, string>;
/** These are held, not pressed: one of SOLO alone will do. */
export const HELD: readonly ShortcutId[] = ['talk'];
/** The left ones are in use all the time (⌘Tab, a special character), so they never count alone. */
export const SOLO = ['AltRight', 'MetaRight', 'ControlRight'];

/** What a keyboard event says; the page passes the event itself. */
export interface KeyPress { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }
interface Combo { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean; key: string }

const KEY = /^([A-Z0-9]|F([1-9]|1\d)|Space|Arrow(Up|Down|Left|Right)|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote|Home|End|PageUp|PageDown)$/;

/** The key of a press without its modifiers, or null for one that cannot be in a shortcut (Enter, Esc, a modifier). */
export function keyOf(e: KeyPress): string | null {
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
  // A letter goes by what is printed on the key (another layout moves them); with ⌥ the press says a special character, so by its place.
  const name = letter ? (!e.altKey && /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : letter) : e.code.replace(/^Digit/, '');
  return KEY.test(name) ? name : null;
}

const write = (c: Combo) => [c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', c.meta && 'Meta', c.key].filter(Boolean).join('+');
function read(keys: string, mac: boolean): Combo | null {
  const parts = keys.split('+'), key = parts.pop()!, has = (m: string) => parts.includes(m), mod = has('Mod');
  const c = { ctrl: has('Ctrl') || (mod && !mac), alt: has('Alt'), shift: has('Shift'), meta: has('Meta') || (mod && mac), key };
  return KEY.test(key) && parts.every((p) => ['Ctrl', 'Alt', 'Shift', 'Meta', 'Mod'].includes(p)) ? c : null;
}
/** One spelling for the same keys: what 'Mod' stands for here, the order of the modifiers. null: not a shortcut. */
export function plain(keys: string, mac: boolean): string | null {
  if (keys === '' || SOLO.includes(keys)) return keys;
  const c = read(keys, mac);
  return c && write(c);
}

/** What was pressed, written down; null while only modifiers are down. */
export function written(e: KeyPress): string | null {
  const key = keyOf(e);
  return key && write({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, key });
}

/** The press is this shortcut. */
export function pressed(e: KeyPress, keys: string, mac: boolean): boolean {
  if (keys === '') return false;
  if (SOLO.includes(keys)) return e.code === keys && [e.ctrlKey && keys !== 'ControlRight', e.altKey && keys !== 'AltRight', e.metaKey && keys !== 'MetaRight', e.shiftKey].every((x) => !x);
  return written(e) === plain(keys, mac);
}

/** A key of this shortcut was let go. macOS reports no letter let go while ⌘ is down, so any of its modifiers counts too. */
export function letGo(e: KeyPress, keys: string, mac: boolean): boolean {
  if (SOLO.includes(keys)) return e.code === keys;
  const c = read(keys, mac);
  return !!c && ((c.ctrl && e.key === 'Control') || (c.alt && e.key === 'Alt') || (c.shift && e.key === 'Shift') || (c.meta && e.key === 'Meta') || keyOf(e) === c.key);
}

/** Keys the Mac, the browser or a program in the terminal needs: a shortcut here would take them away, or never arrive. */
const TAKEN = new Set([
  ...[...'ACFHLMNOPQRSTVWXZ0123456789'].map((k) => `Meta+${k}`), 'Meta+Minus', 'Meta+Equal', 'Meta+Comma', 'Meta+Backquote', 'Meta+Space', 'Meta+BracketLeft', 'Meta+BracketRight',
  'Meta+ArrowLeft', 'Meta+ArrowRight', 'Meta+ArrowUp', 'Meta+ArrowDown',
  ...[...'NQRTVWZ3456'].map((k) => `Shift+Meta+${k}`), 'Shift+Meta+Equal', 'Shift+Meta+BracketLeft', 'Shift+Meta+BracketRight',
  ...[...'DHIJMVW'].map((k) => `Alt+Meta+${k}`), 'Alt+Meta+Space', 'Ctrl+Meta+F', 'Ctrl+Meta+Q', 'Ctrl+Meta+Space',
  ...[...'ABCDEHIJLMORTUVWXZ'].map((k) => `Ctrl+${k}`), 'Ctrl+Space', 'Ctrl+ArrowLeft', 'Ctrl+ArrowRight', 'Ctrl+ArrowUp', 'Ctrl+ArrowDown',
  ...['ArrowLeft', 'ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowRight'].map((k) => `Alt+${k}`),
]);

/** Why these keys cannot be this shortcut: not keys at all, no ⌘ / Ctrl / ⌥ in them, needed elsewhere, or another shortcut's. null: they can. */
export function refusal(id: ShortcutId, keys: string, all: Shortcuts, mac: boolean): 'unknown' | 'modifier' | 'taken' | 'used' | null {
  const want = plain(keys, mac);
  if (want === null) return 'unknown';
  if (want === '') return null;
  if (SOLO.includes(want)) { if (!HELD.includes(id)) return 'modifier'; } else {
    if (!/Ctrl|Alt|Meta/.test(want)) return 'modifier';
    if (TAKEN.has(want)) return 'taken';
  }
  return (Object.keys(all) as ShortcutId[]).some((o) => o !== id && plain(all[o], mac) === want) ? 'used' : null;
}
