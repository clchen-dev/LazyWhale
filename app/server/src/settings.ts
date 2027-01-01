import { refusal, SHORTCUTS, type ShortcutId, type SignalSource, TERM_THEMES, type Settings, type TermTheme } from '@ws/shared';
import { kv } from './db.ts';
import { changed } from './bus.ts';
import { config } from './config.ts';

/*
 * Switches the user flips on the page (kept in the database, so they survive restarts). A switch that changes what
 * LazyWhale does by itself defaults to off; one that only turns a part of LazyWhale off (the daily status) defaults to on.
 * Automatic memory is on too: it writes only the notes, and every change has an Undo.
 */

const KEY = 'settings';
/** The message channels a switch in Settings turns on and off. */
export const CHANNELS = ['slack', 'gmail', 'mygmail', 'qqmail', 'github', 'jira', 'confluence'];
/** Which apps are read before anyone touched their switch: what the config file says. The switch on the Connections page wins over it. A config file that turned the whole watchers plugin off meant: none of them. */
const FROM_CONFIG: Settings['channels'] = Object.fromEntries(CHANNELS.map((c) => [c, config.plugins.watchers !== false && config.signals[c as SignalSource]]));
const DEFAULTS: Settings = { lang: config.ui.lang, projects: '', autoReview: false, autoPermit: false, keepUnfinished: true, autoReply: true, memoryAuto: true, channels: FROM_CONFIG, reviewLimit: config.limits.tags.review ?? 4, heavyLimit: 1, termTheme: 'ui', dailyStatus: true, dailyStatusAt: 8, uiTheme: 'lazywhale', plugins: {}, pluginSettings: {}, pet: 'lazywhale', petWhere: 'page', petScale: 100, petSpeech: 'normal', petMotion: true, petHiddenUntil: null, voiceEngine: 'qwen', shortcuts: { ...SHORTCUTS }, accounts: { mode: 'auto', manual: '', strategy: 'save-primary', off: [], switchAt: 80, pauseAt: 95 } };
export const REVIEW_LIMIT_MAX = 6;
export const HEAVY_LIMIT_MAX = 4;

// Read on every L() call, so kept in memory; setSettings is the only writer.
let cache: Settings | null = null;
// Only the keys LazyWhale knows: a key an older LazyWhale stored (e.g. dailyStatusHour, the evening hour) is dropped, not served.
const known = (stored: Partial<Settings>): Partial<Settings> => Object.fromEntries(Object.entries(stored).filter(([k]) => k in DEFAULTS));
/**
 * The terminal used to default to LazyWhale's dark palette ('moss', now 'lazywhale'), stored with the rest once any switch was flipped. With
 * UI styles it defaults to the style's own colors ('ui'): a stored 'moss' from before UI styles existed (no uiTheme key
 * yet) is that old default, so it moves to 'ui'. Chosen after that, 'lazywhale' stays.
 */
function migrate(stored: Partial<Settings>): Partial<Settings> {
  let s = stored;
  if (!('uiTheme' in s) && (s.termTheme as string) === 'moss') s = { ...s, termTheme: 'ui' };
  if ((s.termTheme as string) === 'moss') s = { ...s, termTheme: 'lazywhale' };
  // Reviews were kept to one at a time because each one builds and runs tests. Builds and test runs now take turns by
  // themselves (heavyLimit), so a stored 1 from before that (no heavyLimit key yet) is the old default and moves up.
  if (!('heavyLimit' in s) && s.reviewLimit === 1) s = { ...s, reviewLimit: DEFAULTS.reviewLimit };
  // Cleanup of what was heard is a setting of the voice plugin now.
  const polish = (s as { voicePolish?: unknown }).voicePolish;
  if (typeof polish === 'boolean' && s.pluginSettings?.['lazywhale.voice']?.polish === undefined) s = { ...s, pluginSettings: { ...s.pluginSettings, 'lazywhale.voice': { ...s.pluginSettings?.['lazywhale.voice'], polish } } };
  // A shortcut added later gets its default keys.
  if (s.shortcuts) s = { ...s, shortcuts: { ...DEFAULTS.shortcuts, ...s.shortcuts } };
  if (s.channels) s = { ...s, channels: { ...DEFAULTS.channels, ...s.channels } };
  // A part of it added later (the strategy) gets its default.
  if (s.accounts) s = { ...s, accounts: { ...DEFAULTS.accounts, ...s.accounts } };
  return s;
}
/**
 * LazyWhale comes with one look ('lazywhale', which was 'mac'); the ones before it are gone. Settings are stored whole, so
 * an old id moves to it, once: a style of your own may use one of those names after that.
 */
const LOOK_MOVED = 'settings:one-look';
const OLD_LOOKS = ['linear', 'classic', 'moss', 'whale', 'mac'];
function stored(): Partial<Settings> {
  let s = kv.get<Partial<Settings>>(KEY) ?? {};
  if (!kv.get(LOOK_MOVED)) {
    kv.set(LOOK_MOVED, true);
    if (OLD_LOOKS.includes(s.uiTheme ?? '')) kv.set(KEY, s = { ...s, uiTheme: 'lazywhale' });
  }
  return s;
}
export const getSettings = (): Settings => (cache ??= { ...DEFAULTS, ...known(migrate(stored())) });

export function setSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings() };
  if (patch.lang === 'en' || patch.lang === 'zh') next.lang = patch.lang;
  if (typeof patch.autoReview === 'boolean') next.autoReview = patch.autoReview;
  if (typeof patch.autoPermit === 'boolean') next.autoPermit = patch.autoPermit;
  if (typeof patch.keepUnfinished === 'boolean') next.keepUnfinished = patch.keepUnfinished;
  if (typeof patch.autoReply === 'boolean') next.autoReply = patch.autoReply;
  if (typeof patch.memoryAuto === 'boolean') next.memoryAuto = patch.memoryAuto;
  if (patch.channels && typeof patch.channels === 'object') next.channels = { ...next.channels, ...Object.fromEntries(Object.entries(patch.channels).filter(([k, v]) => CHANNELS.includes(k) && typeof v === 'boolean')) };
  if (typeof patch.reviewLimit === 'number' && Number.isInteger(patch.reviewLimit)) next.reviewLimit = Math.min(REVIEW_LIMIT_MAX, Math.max(1, patch.reviewLimit));
  if (typeof patch.heavyLimit === 'number' && Number.isInteger(patch.heavyLimit)) next.heavyLimit = Math.min(HEAVY_LIMIT_MAX, Math.max(1, patch.heavyLimit));
  if (TERM_THEMES.includes(patch.termTheme as TermTheme)) next.termTheme = patch.termTheme as TermTheme;
  if (typeof patch.uiTheme === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(patch.uiTheme)) next.uiTheme = patch.uiTheme;
  if (typeof patch.dailyStatus === 'boolean') next.dailyStatus = patch.dailyStatus;
  if (typeof patch.pet === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(patch.pet)) next.pet = patch.pet;
  if (patch.petWhere === 'desktop' || patch.petWhere === 'page') next.petWhere = patch.petWhere;
  if (typeof patch.petScale === 'number' && Number.isFinite(patch.petScale)) next.petScale = Math.round(Math.min(160, Math.max(60, patch.petScale)));
  if (patch.petSpeech === 'chatty' || patch.petSpeech === 'normal' || patch.petSpeech === 'quiet' || patch.petSpeech === 'off') next.petSpeech = patch.petSpeech;
  if (typeof patch.petMotion === 'boolean') next.petMotion = patch.petMotion;
  if (patch.petHiddenUntil === null || (typeof patch.petHiddenUntil === 'string' && !Number.isNaN(Date.parse(patch.petHiddenUntil)))) next.petHiddenUntil = patch.petHiddenUntil ? new Date(patch.petHiddenUntil).toISOString() : null;
  if (patch.voiceEngine === 'whisper' || patch.voiceEngine === 'qwen') next.voiceEngine = patch.voiceEngine;
  if (typeof patch.dailyStatusAt === 'number' && Number.isInteger(patch.dailyStatusAt) && patch.dailyStatusAt >= 0 && patch.dailyStatusAt <= 23) next.dailyStatusAt = patch.dailyStatusAt;
  // The page says why keys are refused (the same rule); here they are only left out.
  if (patch.shortcuts && typeof patch.shortcuts === 'object') for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
    const keys: unknown = patch.shortcuts[id];
    if (typeof keys === 'string' && refusal(id, keys, next.shortcuts, true) === null) next.shortcuts = { ...next.shortcuts, [id]: keys };
  }
  if (patch.accounts && typeof patch.accounts === 'object') next.accounts = accountSettings(next.accounts, patch.accounts);
  return save(next);
}
/** Only projects.ts calls it, after looking at the folder. */
export const keepProjects = (projects: string) => { save({ ...getSettings(), projects }); };
function save(next: Settings): Settings {
  kv.set(KEY, next);
  cache = next;
  changed('settings');
  return next;
}
/** A plugin turned on or off, or a setting of its own (core/extensions.ts, which knows the plugins, checks both). */
export const savePluginOn = (id: string, on: boolean) => save({ ...getSettings(), plugins: { ...getSettings().plugins, [id]: on } });
export const savePluginSettings = (id: string, values: Settings['pluginSettings'][string]) => save({ ...getSettings(), pluginSettings: { ...getSettings().pluginSettings, [id]: { ...getSettings().pluginSettings[id], ...values } } });

const EMAIL = /^[^\s@]+@[^\s@]+$/;
const pct = (v: unknown, or: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 50 && v <= 99 ? v : or);
/** The accounts part of a patch, checked. The pause never comes before the switch. */
function accountSettings(now: Settings['accounts'], patch: Partial<Settings['accounts']>): Settings['accounts'] {
  const off = Array.isArray(patch.off) ? [...new Set(patch.off.filter((e): e is string => typeof e === 'string' && EMAIL.test(e)))] : now.off;
  const switchAt = pct(patch.switchAt, now.switchAt);
  // An id no strategy has falls back to the default where it is read (core/accountStrategy.ts).
  const strategy = typeof patch.strategy === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(patch.strategy) ? patch.strategy : now.strategy;
  const mode = patch.mode === 'auto' || patch.mode === 'manual' ? patch.mode : now.mode;
  const manual = typeof patch.manual === 'string' && /^[a-z0-9]{0,20}$/.test(patch.manual) ? patch.manual : now.manual;
  return { mode, manual, strategy, off, switchAt, pauseAt: Math.max(switchAt, pct(patch.pauseAt, now.pauseAt)) };
}
