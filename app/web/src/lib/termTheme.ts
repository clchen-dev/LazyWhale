// The terminal's color schemes (settings.termTheme). 'ui' (the default) takes the UI style's own colors, light or dark
// with the page (app/themes/<id>/theme.json "terminal"). 'lazywhale' is the original dark palette. Solarized is the iTerm2
// profile the team uses, copied color for color from iTerm's default profile: Solarized Light in light mode, Solarized
// Dark in dark mode; 'solarized' switches between them with the system, as iTerm does. Claude Code's *-ansi themes
// take their colors from this palette, so a session looks the same here as in iTerm. One change from iTerm: Solarized's
// bright black is the dark background itself, so Claude Code's dim text vanished on Solarized Dark; text too close to
// the background is lifted to a 3:1 contrast (xterm's minimumContrastRatio), every other color is left as it is.
import { useMemo } from 'react';
import type { ITheme } from '@xterm/xterm';
import type { TermTheme } from '@ws/shared';
import { useSnapshot } from '../queries';
import { tr } from './i18n';
import { useDark } from './theme';
import { useCurrentUiTheme } from './uiTheme';

const LazyWhale: ITheme = {
  background: '#08090b',
  foreground: '#c5c1b8',
  cursor: '#f0b54a',
  cursorAccent: '#08090b',
  selectionBackground: '#2f343c',
  black: '#15181d',
  red: '#f08a7e',
  green: '#5fcf98',
  yellow: '#f0b54a',
  blue: '#8fb4e8',
  magenta: '#d3a6e8',
  cyan: '#7fd4d9',
  white: '#e7e3da',
  brightBlack: '#5b616b',
  brightRed: '#f3a79d',
  brightGreen: '#7fe0ad',
  brightYellow: '#f1dfb8',
  brightBlue: '#b0cbf0',
  brightMagenta: '#e3c3f0',
  brightCyan: '#a4e3e6',
  brightWhite: '#ffffff',
};

// The 16 ANSI colors are the same in both Solarized variants; background, text, cursor and selection differ.
const SOLARIZED_ANSI: ITheme = {
  black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
  brightBlack: '#002b36', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83', brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
};
const SOLARIZED_LIGHT: ITheme = { ...SOLARIZED_ANSI, background: '#fdf6e3', foreground: '#657b83', cursor: '#657b83', cursorAccent: '#eee8d5', selectionBackground: '#eee8d5', selectionForeground: '#586e75' };
const SOLARIZED_DARK: ITheme = { ...SOLARIZED_ANSI, background: '#002b36', foreground: '#839496', cursor: '#839496', cursorAccent: '#073642', selectionBackground: '#073642', selectionForeground: '#93a1a1' };

export const TERM_THEME_LABEL: Record<TermTheme, () => string> = {
  ui: () => tr('跟随界面风格', 'Follow the UI style'),
  lazywhale: () => tr('LazyWhale 深色', 'LazyWhale dark'),
  solarized: () => tr('Solarized 自动', 'Solarized auto'),
  'solarized-light': () => 'Solarized Light',
  'solarized-dark': () => 'Solarized Dark',
};


/** How to draw the terminal: its palette, and the lowest contrast text may have against the background (1 = as is). */
export interface TermLook { theme: ITheme; minimumContrastRatio: number }

/** The UI style's own terminal colors (theme.json "terminal"), for 'ui'. */
export interface UiTerm { light: ITheme; dark: ITheme; minimumContrastRatio: number }

/**
 * The block your own words stand in and the tables of an answer (app/looks/terminal/hooks/register.tsx draws them with
 * these places of the 256-color palette): the block's ground, the bar at its left, its words, the grid, the header. Every other place keeps its usual color.
 */
const block = (ground: string, bar: string, words: string, grid: string, head: string): string[] => { const c: string[] = []; c[189 - 16] = ground; c[62 - 16] = bar; c[17 - 16] = words; c[188 - 16] = grid; c[172 - 16] = head; return c; };
const BLOCK = {
  light: block('#f1f1f3', '#5b8def', '#1d1d1f', '#d6d6da', '#c2700f'), dark: block('#2b2b2e', '#5b8def', '#e8e8ec', '#48484c', '#f5a742'),
  solarizedLight: block('#eee8d5', '#268bd2', '#586e75', '#d9d2c0', '#cb4b16'), solarizedDark: block('#073642', '#268bd2', '#93a1a1', '#1f4a55', '#cb4b16'),
};

export function resolveTermTheme(name: TermTheme, systemDark: boolean, ui?: UiTerm | null): TermLook {
  const look = palette(name, systemDark, ui);
  const dark = name === 'lazywhale' || name === 'solarized-dark' || (name !== 'solarized-light' && systemDark);
  return { ...look, theme: { ...look.theme, extendedAnsi: name.startsWith('solarized') ? (dark ? BLOCK.solarizedDark : BLOCK.solarizedLight) : (dark ? BLOCK.dark : BLOCK.light) } };
}
function palette(name: TermTheme, systemDark: boolean, ui?: UiTerm | null): TermLook {
  if (name === 'ui') return ui && Object.keys(systemDark ? ui.dark : ui.light).length ? { theme: systemDark ? ui.dark : ui.light, minimumContrastRatio: ui.minimumContrastRatio } : { theme: LazyWhale, minimumContrastRatio: 1 };
  const solarized = (dark: boolean): TermLook => ({ theme: dark ? SOLARIZED_DARK : SOLARIZED_LIGHT, minimumContrastRatio: 3 });
  if (name === 'solarized-light') return solarized(false);
  if (name === 'solarized-dark') return solarized(true);
  if (name === 'solarized') return solarized(systemDark);
  return { theme: LazyWhale, minimumContrastRatio: 1 };
}

/** How to draw the terminal now: the chosen scheme, and for 'solarized' the system's light or dark mode. */
export function useTermTheme(): TermLook {
  const { data } = useSnapshot();
  // 'solarized' follows the page's look: the system's, or the one fixed in Settings.
  const systemDark = useDark();
  const ui = useCurrentUiTheme();
  const name = data?.settings?.termTheme ?? 'ui', own = ui?.terminal;
  // The same object while nothing changed: a new one would repaint the terminal on every render.
  return useMemo(() => resolveTermTheme(name, systemDark, own), [name, systemDark, own]);
}
