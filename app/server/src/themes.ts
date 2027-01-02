import { schemaNow } from './core/oldNames.ts';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { UI_THEME_SCHEMA, type TermPalette, type UiThemeInfo, type UiThemesView } from '@ws/shared';
import { toRem } from '../../shared/src/size.ts';
import { config } from './config.ts';
import { getSettings } from './settings.ts';

/*
 * UI styles (Settings → General → UI style; docs/THEMES.md). A style is a folder: theme.json, and optionally a
 * theme.css. Nothing in the code names a style, so adding one is adding a folder:
 * - LazyWhale's own in the repo's themes/ (config.ui.builtinDir), yours in config.ui.themesDir (dataDir/themes); one
 *   of yours with the same id replaces the built-in one.
 * - theme.json: { schema: "lazywhale.ui-theme", version: 1, id, name, description, extends?, tokens: { all, light, dark },
 *   terminal: { light, dark, minimumContrastRatio }, css? }. `extends` takes another style's tokens, terminal and css
 *   first, so a style can change only what differs. Tokens are the CSS custom properties of app/web/src/styles.css
 *   (--bg, --panel, --r-card, --head-case …).
 * - The server turns them into one stylesheet (`css()`): `all` and `light` on :root[data-mode="light"], `all` and
 *   `dark` on :root[data-mode="dark"] (the page sets data-mode from its light / dark choice before it paints), then
 *   each theme.css in extends order. It is served at /api/ui/theme.css, after the page's own CSS, so it wins.
 * - A style that cannot be read (bad JSON, a token or color that is not one, an extends loop) is not offered; its
 *   problem shows in Settings. A missing chosen style falls back to LazyWhale's, then to the page's own CSS.
 */

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const TOKEN = /^--[a-zA-Z0-9-]{1,60}$/;
/** A token value: plain CSS values only (no blocks, no comments, no markup). */
const VALUE = /^[^;{}<>\\]{1,300}$/;
const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9.,\s%]+\)|transparent)$/;
const TERM_KEYS = new Set(['background', 'foreground', 'cursor', 'cursorAccent', 'selectionBackground', 'selectionForeground', 'selectionInactiveBackground',
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite']);
const MAX_CSS = 200_000;
export const FALLBACK = 'lazywhale';

type Tokens = Record<string, string>;
interface Raw {
  id: string; name: string; description: string; source: 'built-in' | 'yours'; dir: string; extends: string | null;
  tokens: { all: Tokens; light: Tokens; dark: Tokens };
  terminal: { light: TermPalette; dark: TermPalette; minimumContrastRatio: number | null };
  css: string | null;
  problem: string | null;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

function tokensOf(v: unknown, where: string): Tokens {
  const out: Tokens = {};
  for (const [k, val] of Object.entries(obj(v))) {
    if (!TOKEN.test(k)) throw new Error(`${where}: "${k}" is not a CSS custom property (--name)`);
    if (typeof val !== 'string' || !VALUE.test(val) || val.includes('/*')) throw new Error(`${where}: the value of ${k} is not a plain CSS value`);
    out[k] = val.trim();
  }
  return out;
}

function paletteOf(v: unknown, where: string): TermPalette {
  const out: TermPalette = {};
  for (const [k, val] of Object.entries(obj(v))) {
    if (!TERM_KEYS.has(k)) throw new Error(`${where}: "${k}" is not a terminal color (background, foreground, black … brightWhite)`);
    if (typeof val !== 'string' || !COLOR.test(val.trim())) throw new Error(`${where}: ${k} is not a color (#rrggbb or rgb())`);
    out[k] = val.trim();
  }
  return out;
}

/** One folder as a style; a problem instead of throwing, so one bad folder does not hide the others. */
function readOne(dir: string, folder: string, source: Raw['source']): Raw {
  const base: Raw = { id: folder, name: folder, description: '', source, dir, extends: null, tokens: { all: {}, light: {}, dark: {} }, terminal: { light: {}, dark: {}, minimumContrastRatio: null }, css: null, problem: null };
  try {
    const j = obj(JSON.parse(readFileSync(join(dir, 'theme.json'), 'utf8')));
    if (schemaNow(j.schema) !== UI_THEME_SCHEMA) throw new Error(`theme.json: schema must be "${UI_THEME_SCHEMA}"`);
    if (j.version !== 1) throw new Error('theme.json: this LazyWhale reads version 1');
    const id = typeof j.id === 'string' ? j.id : folder;
    if (!ID.test(id)) throw new Error(`theme.json: id "${id}" must be lowercase letters, digits and dashes`);
    const ext = j.extends == null ? null : String(j.extends);
    if (ext !== null && !ID.test(ext)) throw new Error(`theme.json: extends "${ext}" is not a style id`);
    const t = obj(j.tokens);
    const term = obj(j.terminal);
    const mcr = term.minimumContrastRatio;
    if (mcr !== undefined && (typeof mcr !== 'number' || mcr < 1 || mcr > 21)) throw new Error('theme.json: terminal.minimumContrastRatio must be 1 to 21');
    const cssName = j.css === undefined ? (existsSync(join(dir, 'theme.css')) ? 'theme.css' : null) : j.css === null ? null : String(j.css);
    if (cssName !== null && !/^[\w.-]+\.css$/.test(cssName)) throw new Error('theme.json: css must be a file name in the same folder');
    let css: string | null = null;
    if (cssName) {
      const f = join(dir, cssName);
      if (statSync(f).size > MAX_CSS) throw new Error(`${cssName} is larger than ${MAX_CSS / 1000} kB`);
      css = readFileSync(f, 'utf8');
    }
    return {
      ...base, id, extends: ext,
      name: typeof j.name === 'string' && j.name.trim() ? j.name.trim().slice(0, 60) : id,
      description: typeof j.description === 'string' ? j.description.trim().slice(0, 300) : '',
      tokens: { all: tokensOf(t.all, 'tokens.all'), light: tokensOf(t.light, 'tokens.light'), dark: tokensOf(t.dark, 'tokens.dark') },
      terminal: { light: paletteOf(term.light, 'terminal.light'), dark: paletteOf(term.dark, 'terminal.dark'), minimumContrastRatio: typeof mcr === 'number' ? mcr : null },
      css,
    };
  } catch (e) {
    return { ...base, problem: (e as Error).message.replace(/^ENOENT.*/, 'no theme.json').slice(0, 300) };
  }
}

function readDir(dir: string, source: Raw['source']): Raw[] {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((n) => ID.test(n) && existsSync(join(dir, n, 'theme.json'))).map((n) => readOne(join(dir, n), n, source));
}

/** Every style, by id: built-in first, yours replacing a built-in one with the same id. */
export function load(): Map<string, Raw> {
  const all = new Map<string, Raw>();
  for (const r of readDir(config.ui.builtinDir, 'built-in')) all.set(r.id, r);
  for (const r of readDir(config.ui.themesDir, 'yours')) all.set(r.id, r);
  return all;
}

/** A style with what it extends folded in: the chain from the base to it, or a problem (unknown base, a loop). */
function chain(all: Map<string, Raw>, id: string): { list: Raw[]; problem: string | null } {
  const list: Raw[] = [];
  const seen = new Set<string>();
  for (let cur: string | null = id; cur; ) {
    if (seen.has(cur)) return { list, problem: `extends loops back to "${cur}"` };
    seen.add(cur);
    const r = all.get(cur);
    if (!r) return { list, problem: `extends "${cur}", which is not a style here` };
    if (r.problem) return { list, problem: r.id === id ? r.problem : `extends "${r.id}", which cannot be read: ${r.problem}` };
    list.unshift(r);
    cur = r.extends;
  }
  return { list, problem: null };
}

interface Resolved { tokens: { light: Tokens; dark: Tokens }; terminal: { light: TermPalette; dark: TermPalette; minimumContrastRatio: number }; css: { id: string; text: string }[] }
function resolve(list: Raw[]): Resolved {
  const out: Resolved = { tokens: { light: {}, dark: {} }, terminal: { light: {}, dark: {}, minimumContrastRatio: 1 }, css: [] };
  for (const r of list) {
    Object.assign(out.tokens.light, r.tokens.all, r.tokens.light);
    Object.assign(out.tokens.dark, r.tokens.all, r.tokens.dark);
    Object.assign(out.terminal.light, r.terminal.light);
    Object.assign(out.terminal.dark, r.terminal.dark);
    if (r.terminal.minimumContrastRatio !== null) out.terminal.minimumContrastRatio = r.terminal.minimumContrastRatio;
    if (r.css) out.css.push({ id: r.id, text: r.css });
  }
  return out;
}

const PREVIEW = ['--bg', '--panel', '--panel2', '--line', '--fg', '--dim', '--work', '--work-bg', '--you', '--you-bg', '--ok', '--bad', '--r-card', '--r-box', '--r-chip', '--board-bg', '--row-bg', '--row-line', '--row-accent-w'];
/** Follows var(--x) one level, for the preview card. */
const deref = (t: Tokens, v: string | undefined) => (v && /^var\((--[\w-]+)\)$/.test(v) ? t[/^var\((--[\w-]+)\)$/.exec(v)![1]!] ?? v : v);

/** The styles for Settings, with the one in use. Unusable ones are listed with their problem. */
export function list(): UiThemesView {
  const all = load();
  const themes: UiThemeInfo[] = [];
  for (const r of all.values()) {
    const c = chain(all, r.id);
    const res = resolve(c.list);
    const pick = (t: Tokens) => Object.fromEntries(PREVIEW.map((k) => [k, deref(t, t[k]) ?? '']).filter(([, v]) => v));
    themes.push({
      id: r.id, name: r.name, description: r.description, source: r.source, extends: r.extends,
      preview: { light: pick(res.tokens.light), dark: pick(res.tokens.dark) },
      terminal: res.terminal, problem: c.problem,
    });
  }
  // LazyWhale's first, then built-in, then yours, by name.
  themes.sort((a, b) => Number(b.id === FALLBACK) - Number(a.id === FALLBACK) || (a.source === b.source ? 0 : a.source === 'built-in' ? -1 : 1) || a.name.localeCompare(b.name));
  return { current: current(all), dir: config.ui.themesDir, themes };
}

/** The style in use: the chosen one when it can be used, else LazyWhale's, else none (the page's own CSS). */
export function current(all = load()): string {
  const want = getSettings().uiTheme;
  if (all.has(want) && !chain(all, want).problem) return want;
  return all.has(FALLBACK) && !chain(all, FALLBACK).problem ? FALLBACK : '';
}

const block = (sel: string, t: Tokens) => (Object.keys(t).length ? `${sel} {\n${Object.entries(t).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}\n` : '');

/** The stylesheet of a style: its tokens for light and dark, then its theme.css (and those of what it extends). */
export function css(id = current()): string {
  if (!id) return '/* No UI style: the page uses its own CSS. */\n';
  const all = load();
  const c = chain(all, id);
  if (c.problem) return `/* UI style "${id}" cannot be used: ${c.problem.replace(/\*\//g, '* /')} */\n`;
  const r = resolve(c.list);
  return toRem([
    `/* LazyWhale UI style: ${id} (${c.list.map((x) => x.id).join(' → ')}). Generated by app/server/src/themes.ts from theme.json; edit that, not this. */\n`,
    block(':root[data-mode="light"]', r.tokens.light),
    block(':root[data-mode="dark"]', r.tokens.dark),
    ...r.css.map((x) => `\n/* ---------- ${x.id}/theme.css ---------- */\n${x.text}\n`),
  ].join('\n'));
}

/** Changes when any style file changes, so the page's link to the stylesheet is not served from cache after an edit. */
export function stamp(): string {
  let latest = 0;
  for (const dir of [config.ui.builtinDir, config.ui.themesDir]) {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) for (const f of ['theme.json', 'theme.css']) { try { latest = Math.max(latest, statSync(join(dir, n, f)).mtimeMs); } catch { /* none */ } }
  }
  return Math.round(latest).toString(36);
}
