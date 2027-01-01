import type { AccountLimit } from '@ws/shared';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { broadcast, changed } from '../bus.ts';

/*
 * How much of each Claude account is used, from what Claude Code itself reports: the status line of an open session
 * (POST /api/usage) and the rate_limit_event lines of a background run's stream-json output. LazyWhale asks no usage API
 * and reads no token for it. Apart from accounts.ts so sh.ts can use it without a circle of imports.
 */

/** The id of this Mac's own login, the primary account unless the user chose an added one. */
export const MAC = 'mac';
export const accountsDir = join(config.dataDir, 'accounts');
export const profileDir = (id: string) => join(accountsDir, id);

/** Variables that would make Claude Code use another login than the profile's. */
export const LOGIN_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR', 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'CLAUDE_CODE_OAUTH_SCOPES', 'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  // A cloud provider set in the shell: Claude Code would ask that one instead of claude.ai.
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_GATEWAY'];
/** What makes Claude Code run as an added account; null for this Mac's login, which needs nothing. */
export const profileVars = (id: string): Record<string, string> | null => (id === MAC ? null : { CLAUDE_CONFIG_DIR: profileDir(id), ANTHROPIC_CONFIG_DIR: join(profileDir(id), 'anthropic') });

const PRIMARY = 'claude.primary';
/** The primary account: every background call, the LazyWhale chat, the connectors and the reports run on it. */
export const primaryId = (): string => kv.get<string>(PRIMARY) ?? MAC;
export const setPrimaryId = (id: string) => kv.set(PRIMARY, id);

/** Something about the accounts changed: tasks and sessions are looked at again, and open pages read the accounts again. */
export const accountsChanged = () => { changed('accounts'); broadcast({ type: 'accounts' }); };
/** The user's own Claude Code folder: ~/.claude, or the CLAUDE_CONFIG_DIR LazyWhale was started with (never an added account's: config.ts dropInheritedProfile). */
const ownDir = () => process.env.CLAUDE_CONFIG_DIR?.replace(/\/+$/, '') || null;
export const claudeHome = () => process.env.LAZYWHALE_CLAUDE_HOME ?? ownDir() ?? join(homedir(), '.claude');
/** Claude Code keeps this file in the home folder, but inside a CLAUDE_CONFIG_DIR when one is set. */
export const claudeJson = () => process.env.LAZYWHALE_CLAUDE_JSON ?? join(ownDir() ?? homedir(), '.claude.json');

/** Where accounts.ts keeps who is signed in. */
export const ACCOUNTS = 'claude.accounts';
const several = () => !!kv.get<{ added: unknown[] }>(ACCOUNTS)?.added.length;
/**
 * The account a profile folder belongs to: none or the user's own = this Mac's login, null = a folder LazyWhale does not
 * know. Without an added account there is nothing to tell apart, so any folder counts as this Mac's login.
 */
export function idOfDir(dir: string | undefined): string | null {
  const d = (dir ?? '').replace(/\/+$/, '');
  if (!d || d === join(homedir(), '.claude') || d === ownDir()) return MAC;
  return dirname(d) === accountsDir ? basename(d) : several() ? null : MAC;
}

export interface Reading { five: AccountLimit | null; week: AccountLimit | null; at: string }
const KEY = 'claude.accountUsage';
export const readings = (): Record<string, Reading> => kv.get<Record<string, Reading>>(KEY) ?? {};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const iso = (sec: number | null) => (sec ? new Date(sec * 1000).toISOString() : null);

/** A status line's numbers: percent (0-100) and the reset in unix seconds. */
export function fromStatusLine(body: unknown): Omit<Reading, 'at'> {
  const r = obj(obj(body).rate_limits);
  const one = (v: unknown): AccountLimit | null => { const p = num(obj(v).used_percentage); return p === null ? null : { usedPct: p, resetsAt: iso(num(obj(v).resets_at)) }; };
  return { five: one(r.five_hour), week: one(r.seven_day) };
}

/** The last numbers in a run's stream-json output: a fraction (0-1) of each window, or only of the one that is named. */
export function fromStream(stdout: string): Omit<Reading, 'at'> {
  let five: AccountLimit | null = null, week: AccountLimit | null = null;
  for (const line of stdout.split('\n')) {
    if (!line.includes('"rate_limit_event"')) continue;
    let info: Record<string, unknown>;
    try { info = obj(obj(JSON.parse(line)).rate_limit_info); } catch { continue; }
    const one = (v: unknown): AccountLimit | null => {
      const o = obj(v), u = num(o.utilization);
      return u === null ? null : { usedPct: Math.round(u * 1000) / 10, resetsAt: iso(num(o.resetsAt) ?? num(o.resets_at)) };
    };
    const w = obj(info.unifiedWindows);
    five = one(w.five_hour ?? w.fiveHour ?? w['5h']) ?? (info.rateLimitType === 'five_hour' ? one(info) : null) ?? five;
    week = one(w.seven_day ?? w.sevenDay ?? w['7d']) ?? (info.rateLimitType === 'seven_day' ? one(info) : null) ?? week;
  }
  return { five, week };
}

/**
 * The newer of two readings of one window. A session that has been idle still shows the window it last heard of, so a
 * report whose window ends before the one LazyWhale knows is old news. The minute is for resets that are not quite equal.
 */
const newer = (now: AccountLimit | null, was: AccountLimit | null | undefined): AccountLimit | null =>
  (!now || (was?.resetsAt && now.resetsAt && Date.parse(now.resetsAt) < Date.parse(was.resetsAt) - 60_000) ? was ?? null : now);
/** Keeps an account's newest numbers; a window the report does not name keeps its last one. */
export function noteUsage(id: string, r: Omit<Reading, 'at'>) {
  if (!r.five && !r.week) return;
  const all = readings(), was = all[id];
  const next: Reading = { five: newer(r.five, was?.five), week: newer(r.week, was?.week), at: new Date().toISOString() };
  kv.set(KEY, { ...all, [id]: next });
  if (JSON.stringify([was?.five, was?.week]) !== JSON.stringify([next.five, next.week])) accountsChanged();
}
/** The numbers at the foot of the left column are the primary's. */
export function showUsage(u: Omit<Reading, 'at'> & { at?: string } | undefined) {
  kv.set('claude.usage', u && (u.five || u.week) ? { usedPct: u.five?.usedPct ?? null, resetsAt: u.five?.resetsAt ?? null, week: u.week, at: u.at ?? new Date().toISOString() } : null);
}
export function forgetUsage(id: string) { const all = readings(); delete all[id]; kv.set(KEY, all); }

/** Called by sh.ts after every `claude -p` run. */
export function noteRunUsage(stdout: string, dir: string | undefined) {
  const id = idOfDir(dir);
  if (id && stdout.includes('"rate_limit_event"')) noteUsage(id, fromStream(stdout));
}
