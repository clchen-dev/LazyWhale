import { NEVER_RUN_MAX, OWN_RULES_MAX, refusal, SHORTCUTS, type ShortcutId, TERM_THEMES, type PermissionLevel, type Settings, type TermTheme, WATCH_EVERY } from '@ws/shared';
import { db, kv } from './db.ts';
import { changed } from './bus.ts';
import { config } from './config.ts';
import { isLanguage } from './languages.ts';
import { systemLanguage } from './core/systemLanguage.ts';
import { isLent, watchable, watchIds } from './core/connectorList.ts';

/*
 * Switches the user flips on the page (kept in the database, so they survive restarts). A switch that changes what
 * LazyWhale does by itself defaults to off; one that only turns a part of LazyWhale off (the daily status) defaults to on.
 * Automatic memory is on too: it writes only the notes, and every change has an Undo.
 */

const KEY = 'settings';
/** Which are looked at before anyone touched their switch: what the config file says (one shown as another, like Slack's watched channels, goes with that one), and on for an app the config file does not know. The switch on the page wins over it. A config file that turned the whole watchers plugin off meant: none of them. An app of an agent's account is looked at only once the user turned it on: each look runs the model. */
const fromConfig = (): Settings['channels'] => Object.fromEntries(watchable().map((p) => [p.id, !isLent(p.id) && config.plugins.watchers !== false && (config.signals as Record<string, unknown>)[p.source] !== false]));
const DEFAULTS: Settings = { lang: config.ui.lang, langChoice: config.ui.lang, projects: '', /* The config file's word, until the switch is used. */ get notify() { return config.signals.notify; }, keepUnfinished: true, autoReply: false, sessionMessages: true, ownRules: '', neverRun: [], permission: null, askFirst: true, memoryAuto: true, watching: true, get channels() { return fromConfig(); }, watchEvery: {}, reviewLimit: config.limits.tags.review ?? 4, heavyLimit: 1, termTheme: 'ui', dailyStatus: true, dailyStatusAt: 8, uiTheme: 'lazywhale', plugins: {}, pluginSettings: {}, filled: {}, pet: 'lazywhale', petWhere: 'page', petScale: 100, petSpeech: 'normal', petMotion: true, petHiddenUntil: null, voiceEngine: 'auto', shortcuts: { ...SHORTCUTS }, accounts: { mode: 'auto', manual: '', strategy: 'save-primary', off: [], switchAt: 80, pauseAt: 95 } };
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
  // Before "System" there was only the language itself: it stays as it was.
  if (s.lang && !s.langChoice) s = { ...s, langChoice: s.lang };
  if (!('uiTheme' in s) && (s.termTheme as string) === 'moss') s = { ...s, termTheme: 'ui' };
  if ((s.termTheme as string) === 'moss') s = { ...s, termTheme: 'lazywhale' };
  // Reviews were kept to one at a time because each one builds and runs tests. Builds and test runs now take turns by
  // themselves (heavyLimit), so a stored 1 from before that (no heavyLimit key yet) is the old default and moves up.
  if (!('heavyLimit' in s) && s.reviewLimit === 1) s = { ...s, reviewLimit: DEFAULTS.reviewLimit };
  // Cleanup of what was heard is a setting of the voice plugin now.
  const polish = (s as { voicePolish?: unknown }).voicePolish;
  if (typeof polish === 'boolean' && s.pluginSettings?.['lazywhale.voice']?.polish === undefined) s = { ...s, pluginSettings: { ...s.pluginSettings, 'lazywhale.voice': { ...s.pluginSettings?.['lazywhale.voice'], polish } } };
  // Its switch left the page (the user, 2027-01-01), so it cannot be stuck the other way.
  s = { ...s, keepUnfinished: true };
  // A shortcut added later gets its default keys.
  if (s.shortcuts) s = { ...s, shortcuts: { ...DEFAULTS.shortcuts, ...s.shortcuts } };
  // The watched Slack channels went with Slack's switch until they got their own.
  if (s.channels) s = { ...s, channels: { ...DEFAULTS.channels, ...(s.channels.slack === undefined ? {} : { channels: s.channels.slack }), ...s.channels } };
  // A part of it added later (the strategy) gets its default.
  if (s.accounts) s = { ...s, accounts: { ...DEFAULTS.accounts, ...s.accounts } };
  return s;
}
/** Whether one thing is looked at. An agent's account may have got an app after the settings were read, so nothing stored means off for those. */
export const watchOn = (s: Pick<Settings, 'channels'>, id: string) => (isLent(id) ? s.channels?.[id] === true : s.channels?.[id] !== false);
/**
 * LazyWhale comes with one look ('lazywhale', which was 'mac'); the ones before it are gone. Settings are stored whole, so
 * an old id moves to it, once: a style of your own may use one of those names after that.
 */
const LOOK_MOVED = 'settings:one-look';
/** Replies started by themselves for everyone until the switch came back, off: who used LazyWhale before keeps what they had. */
const REPLY_MOVED = 'settings:auto-reply';
/** Claude Code worked without asking for everyone until this was a choice: who used LazyWhale before keeps it until they choose. */
const ASK_MOVED = 'settings:ask-first';
const usedBefore = () => !!kv.get(KEY) || !!(db.prepare('SELECT EXISTS (SELECT 1 FROM tasks) AS used').get() as { used: number }).used;
const OLD_LOOKS = ['linear', 'classic', 'moss', 'whale', 'mac'];
function stored(): Partial<Settings> {
  let s = kv.get<Partial<Settings>>(KEY) ?? {};
  if (!kv.get(LOOK_MOVED)) {
    kv.set(LOOK_MOVED, true);
    if (OLD_LOOKS.includes(s.uiTheme ?? '')) kv.set(KEY, s = { ...s, uiTheme: 'lazywhale' });
  }
  if (!kv.get(REPLY_MOVED)) {
    kv.set(REPLY_MOVED, true);
    if (kv.get(KEY)) kv.set(KEY, s = { ...s, autoReply: true });
  }
  if (!kv.get(ASK_MOVED)) {
    kv.set(ASK_MOVED, true);
    if (usedBefore()) kv.set(KEY, s = { ...s, askFirst: false });
  }
  return s;
}
const LEVELS: readonly PermissionLevel[] = ['ask', 'risky', 'all'];
/** How much Claude Code asks: what you chose on the page; before that what the config file says, else what an older install had. */
export function permissionLevel(): PermissionLevel {
  const s = getSettings();
  if (LEVELS.includes(s.permission!)) return s.permission!;
  return (config.skipPermissions ?? !s.askFirst) ? 'all' : 'ask';
}
export const getSettings = (): Settings => (cache ??= inALanguage({ ...DEFAULTS, ...known(migrate(stored())) }));
/** What was chosen, as a language there is: this computer's for 'system', English when the file of the one once picked is gone. */
const inALanguage = (s: Settings): Settings => ({ ...s, lang: s.langChoice === 'system' ? systemLanguage(isLanguage) : isLanguage(s.langChoice) ? s.langChoice : 'en' });
/** Straight from what is stored: the hook files are written while LazyWhale loads, before the settings can be read and kept. */
export const sessionMessages = (): boolean => kv.get<Partial<Settings>>(KEY)?.sessionMessages ?? DEFAULTS.sessionMessages;
/** Read again at the next use: the plugins are known now, and with them the apps that have a switch. */
export const rereadSettings = () => { cache = null; };

export function setSettings(patch: Partial<Settings>): Settings {
  let next = { ...getSettings() };
  if (patch.langChoice === 'system' || isLanguage(patch.langChoice)) next = inALanguage({ ...next, langChoice: patch.langChoice });
  else if (isLanguage(patch.lang)) next = inALanguage({ ...next, langChoice: patch.lang });
  if (typeof patch.keepUnfinished === 'boolean') next.keepUnfinished = patch.keepUnfinished;
  if (typeof patch.autoReply === 'boolean') next.autoReply = patch.autoReply;
  if (typeof patch.sessionMessages === 'boolean') next.sessionMessages = patch.sessionMessages;
  if (typeof patch.ownRules === 'string') next.ownRules = patch.ownRules.trim().slice(0, OWN_RULES_MAX);
  if (Array.isArray(patch.neverRun)) next.neverRun = [...new Set(patch.neverRun.filter((c): c is string => typeof c === 'string').map((c) => c.trim().replace(/\s+/g, ' ').slice(0, 100)).filter(Boolean))].slice(0, NEVER_RUN_MAX);
  if (LEVELS.includes(patch.permission!)) next.permission = patch.permission!;
  if (typeof patch.notify === 'boolean') next.notify = patch.notify;
  if (typeof patch.memoryAuto === 'boolean') next.memoryAuto = patch.memoryAuto;
  if (patch.channels && typeof patch.channels === 'object') next.channels = { ...next.channels, ...Object.fromEntries(Object.entries(patch.channels).filter(([k, v]) => watchIds().includes(k) && typeof v === 'boolean')) };
  if (typeof patch.watching === 'boolean') next.watching = patch.watching;
  if (patch.watchEvery && typeof patch.watchEvery === 'object') {
    const every = { ...next.watchEvery };
    for (const id of watchIds()) {
      const v: unknown = patch.watchEvery[id];
      if (v === 0) delete every[id]; else if (WATCH_EVERY.includes(v as number)) every[id] = v as number;
    }
    next.watchEvery = every;
  }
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
  if (['auto', 'tiny', 'xasr', 'qwen', 'whisper'].includes(patch.voiceEngine as string)) next.voiceEngine = patch.voiceEngine!;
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
/** Only core/filledIn.ts calls it, with values it checked. */
export const keepFilled = (values: Settings['filled']) => { save({ ...getSettings(), filled: { ...getSettings().filled, ...values } }); };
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
