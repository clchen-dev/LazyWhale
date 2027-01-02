import type { AccountSettings, AccountStrategy, ClaudeAccount } from '@ws/shared';
import { tr, pick } from '../i18n.ts';

/*
 * The strategies: in which order task sessions use the Claude accounts.
 *
 * To add one, add an entry to STRATEGIES; Settings lists it and shows its steps without a change to the page.
 * A strategy only ranks the accounts that have room. What holds for every strategy is in accounts.ts `choose`: an
 * account that is off, signed out or used up is never offered, nor is the primary at `pauseAt`, and with nobody left
 * tasks pause. So no strategy can use up what is kept for messages and reports.
 * LazyWhale asks again every 30 s and moves sessions to the answer, so a strategy must not change its mind on a small
 * difference in use: each move ends a session and wakes it on the other account.
 */

export type Limits = Pick<AccountSettings, 'switchAt' | 'pauseAt'>;
/** The accounts a task may use now, with the percent used of each (the higher of the 5-hour window and the week). */
export interface Room { primary: Used | null; /** The least used first. */ added: Used[] }
export interface Used { a: ClaudeAccount; used: number }
/** The account and the step that chose it; `step` is one of the strategy's own. */
export interface Picked { a: ClaudeAccount; step: string }

interface Strategy {
  id: string;
  name(): string;
  about(): string;
  /** The rules in order, in words, for the page. */
  steps(s: Limits): { id: string; text: string }[];
  /** Called with at least one account in `room`. `on`: the account the session is on already; null for a new one. */
  pick(room: Room, s: Limits, on: string | null): Picked;
}

/** Saves the primary: the others first, then the primary, then the others to the end, then the rest of the primary. */
const savePrimary: Strategy = {
  id: 'save-primary',
  name: () => tr('accountStrategy.saveThePrimary'),
  about: () => tr('accountStrategy.messagesConnectorsAndReports'),
  steps: (s) => [
    { id: 'secondary', text: tr('accountStrategy.useTheOtherAccounts', { switchAt: s.switchAt }) },
    { id: 'primary', text: tr('accountStrategy.thenThePrimaryUp', { switchAt: s.switchAt }) },
    { id: 'secondary-rest', text: tr('accountStrategy.thenTheOtherAccounts') },
    { id: 'primary-rest', text: tr('accountStrategy.lastThePrimaryUp', { pauseAt: s.pauseAt }) },
  ],
  pick({ primary, added }, s, on) {
    // A session stays on its account as long as that one fits the step: the least used changes from minute to minute.
    const best = added[0], mine = added.find((x) => x.a.id === on);
    if (best && best.used < s.switchAt) return { a: (mine && mine.used < s.switchAt ? mine : best).a, step: 'secondary' };
    if (primary && primary.used < s.switchAt) return { a: primary.a, step: 'primary' };
    if (best) return { a: (mine ?? best).a, step: 'secondary-rest' };
    return { a: primary!.a, step: 'primary-rest' };
  },
};

/** The first one is the default. */
export const STRATEGIES: Strategy[] = [savePrimary];
/** The strategy with this id; the default for an id that is not there (any more). */
export const strategyOf = (id: string | undefined): Strategy => STRATEGIES.find((x) => x.id === id) ?? STRATEGIES[0]!;
/** Every strategy in words, for Settings. */
export const strategies = (s: Limits): AccountStrategy[] => STRATEGIES.map((x, i) => ({ id: x.id, name: x.name(), about: x.about(), isDefault: i === 0, steps: x.steps(s) }));
