import type { AccountChoice } from '@ws/shared';
import { db, kv } from '../db.ts';
import { tr } from '../i18n.ts';
import { ME } from '../config.ts';
import { MAC, FULL, accountsState, load, primaryId } from './accounts.ts';
import { accountsChanged } from './accountUsage.ts';
import { getSettings } from '../settings.ts';

/*
 * Which Claude account a session runs on. accounts.ts knows the accounts and picks
 * one; this file applies it to a session. sessions.ts asks at every start and wake (routeFor), moves the ones that are
 * on another account (balanceAccounts) and holds messages while tasks are paused.
 */

const OF = 'accounts.sessions', GO = 'accounts.goOn';
const map = <T>(k: string) => kv.get<Record<string, T>>(k) ?? {};
const put = <T>(k: string, id: string, v: T | null) => { const m = map<T>(k); if (v === null) delete m[id]; else m[id] = v; kv.set(k, m); };

/** The account a session last started on. */
export const accountOf = (session: string): string => map<string>(OF)[session] ?? MAC;
/** This Mac's login is written down only while it is one of several (not the primary), so with one account nothing is. */
export const setAccountOf = (session: string, id: string) => {
  const was = accountOf(session);
  put(OF, session, id === MAC && primaryId() === MAC ? null : id);
  if (was !== id) accountsChanged();
};

/** Tasks the user told to go on past the pause. Forgotten once there is quota again. */
export const goesOn = (task: string | null) => !!task && !!map<boolean>(GO)[task];
export const goOn = (task: string) => { put(GO, task, true); accountsChanged(); };

export type Route = { kind: 'use'; id: string } | Extract<AccountChoice, { kind: 'pause' }>;
export const isResident = (task: string) => !!(db.prepare('SELECT resident FROM tasks WHERE id = ?').get(task) as { resident: number } | undefined)?.resident;

/** A task on another executor spends none of Claude's quota, so none of this is about it. */
const onClaude = (task: string) => ((db.prepare('SELECT executor FROM tasks WHERE id = ?').get(task) as { executor: string } | undefined)?.executor ?? 'claude') === 'claude';

/**
 * Where a session runs now. The LazyWhale chat (no task) and resident tasks are the ones that watch your messages: always
 * the primary, never paused. With one account it is always that one.
 */
export function routeFor(session: string | null, task: string | null): Route {
  const primary: Route = { kind: 'use', id: primaryId() };
  if (!task || isResident(task) || !onClaude(task)) return primary;
  const { choice } = accountsState(Date.now(), session ? map<string>(OF)[session] ?? null : null);
  if (!choice) return primary;
  // "Continue anyway" spends the rest of the primary; it does not switch away from another account you picked.
  if (choice.kind === 'pause') return goesOn(task) && (choice.picked?.primary ?? true) ? primary : choice;
  return { kind: 'use', id: choice.id };
}

/** Why a task may not spend quota now, in words for the user; null when it may. */
export function pausedWhy(session: string | null, task: string | null): string | null {
  const r = routeFor(session, task);
  if (r.kind !== 'pause') return null;
  const at = r.until ? new Date(r.until).toLocaleString('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  if (r.picked && !r.picked.primary) {
    const who = r.picked.email, set = tr('accountRoute.settingsClaudeAccounts');
    return r.picked.signedIn
      ? tr('accountRoute.theClaudeAccountYou', { who, at, hasAt: !!at, set })
      : tr('accountRoute.theClaudeAccountYouPicked', { who, set });
  }
  return tr('accountRoute.yesOtherNearlyUsed', { hasPicked: !!r.picked, at, hasAt: !!at });
}

/** Whether a session must leave its account even in the middle of a turn: nothing left there that a task may use. */
export function mustLeave(session: string): boolean {
  const id = accountOf(session), a = accountsState().list.find((x) => x.id === id);
  if (!a) return id !== primaryId();
  if (a.primary) return load(a) >= getSettings().accounts.pauseAt;
  return !a.on || !a.signedIn || load(a) >= FULL;
}

/** Once a task may run again without it, "Continue anyway" is over. */
export function endGoOn() { if (accountsState().choice?.kind !== 'pause' && Object.keys(map(GO)).length) { kv.set(GO, {}); accountsChanged(); } }

/** Typed into a kept-awake task that was started again because another account became the primary. */
export const NEW_PRIMARY = `LazyWhale: ${ME} made another Claude account the primary, so LazyWhale started this session again on it. A schedule you had set in this session (CronCreate) may have ended with the old process: check it and set it again if it is gone. Then carry on; ${ME} asked for nothing new.`;
/** Typed into a task whose work ended with LazyWhale (the app was quit) or with the Mac, once it runs again. */
export const CUT_OFF = (why: 'quit' | 'gone', midTurn: boolean) => `LazyWhale: ${why === 'quit' ? `${ME} quit LazyWhale, which stopped this session and everything it had started` : 'this session ended without a goodbye (the Mac restarted, or its process was ended)'}${midTurn ? ', in the middle of your work' : ''}. LazyWhale runs again. Look first at what is already done: files, commits, messages that went out, jobs you started elsewhere. Do nothing twice. ${midTurn ? 'Then carry on from there.' : 'A schedule you had set in this session (CronCreate) ended with it: set it again.'} ${ME} asked for nothing new.`;
/** Typed into a session that was stopped in the middle of its work, once it runs again. */
export const MOVED = (paused: boolean, waiting = false) => `LazyWhale: ${paused ? `there was no Claude quota left for tasks, so LazyWhale paused this one in the middle of a turn; there is quota again` : `the Claude account this session ran on had nothing left for tasks, so LazyWhale moved it to another one in the middle of a turn`}. Nothing is wrong${waiting ? '. What was sent to you while you worked and you had not read yet is above' : ` and ${ME} asked for nothing new`}. Carry on from where you were; first check whether the last command or call you made took effect.`;
