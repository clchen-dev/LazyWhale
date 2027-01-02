import type { BorrowedAccount, BorrowedApp, BorrowedState } from '@ws/shared';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { tr } from '../i18n.ts';
import { accountsState, outsideAccounts } from './accounts.ts';
import { agentApps, agentCheck, CLAUDE, otherAgents } from './executors.ts';
import { logger } from './log.ts';

const log = logger('borrowed');

/*
 * The apps the coding agents' accounts are connected to (Gmail, Slack, Google Drive…), by agent and by account: the
 * user signed in to them at the agent's maker, so LazyWhale needs no sign-in of its own. Two accounts may have connected
 * different apps, or the same one. Only the names and states are kept, never an address or a command line: those of a
 * server the user set up can hold a key.
 *
 * Claude Code: `claude mcp list`, once per account with that account's profile. The list its stream-json protocol gives
 * (mcp_status) is quicker, but for a while it repeats an old "needs sign-in" for an app that works (seen with 2.1.358).
 * The other agents: the plugin's `apps` (Codex: its app list). One without it has no such list.
 *
 * Read when the page asks and the last look is old, an account is new, or it signed in since.
 */

const KEY = 'borrowed.apps';
const OLD_MS = 10 * 60_000;
interface Kept { who: string | null; apps: BorrowedApp[]; problem: string | null; at: string; /** Read to the end at least once. */ read: boolean; /** Not signed in: it has no list. */ out?: boolean }
type Store = Record<string, Kept>;
const keyOf = (agent: string, account: string) => `${agent}/${account}`;
const kept = (): Store => kv.get<Store>(KEY) ?? {};

const MARKS: [RegExp, BorrowedApp['state']][] = [[/^[✔✓]/, 'ok'], [/^⊘/, 'off'], [/^⏸|^!|auth/i, 'signIn'], [/^[✘✗]/, 'failed']];
/** `claude mcp list`: one line each, "<name>: <address or command> - <mark> <state>". */
export function parseList(out: string): BorrowedApp[] {
  const apps = new Map<string, BorrowedApp>();
  for (const line of out.split('\n')) {
    const m = /^(\S.*?): .* - ([✔✓✘✗!⏸⊘].*)$/u.exec(line.trim());
    if (!m || m[1] === 'lazywhale') continue;
    const state = MARKS.find(([re]) => re.test(m[2]!))?.[1] ?? 'failed', hosted = m[1]!.startsWith('claude.ai ');
    apps.set(m[1]!, { id: m[1]!, name: hosted ? m[1]!.slice('claude.ai '.length) : m[1]!, state, ...(hosted ? {} : { own: true }) });
  }
  return [...apps.values()];
}

interface Who { agent: string; id: string; who: string | null; signedIn: boolean }
const claudes = (): Who[] => accountsState().list.map((a) => ({ agent: CLAUDE, id: a.id, who: a.email, signedIn: a.signedIn }));

async function lookClaude(a: Who): Promise<Omit<Kept, 'at' | 'read'>> {
  if (!a.signedIn) return { who: a.who, apps: [], problem: tr('borrowed.signInFirst'), out: true };
  const out = await outsideAccounts.apps(a.id);
  return out === null ? { who: a.who, apps: [], problem: tr('borrowed.couldNotRead') } : { who: a.who, apps: parseList(out), problem: null };
}
/** Null: an agent without such a list. */
async function lookOther(agent: string): Promise<Omit<Kept, 'at' | 'read'> | null> {
  const c = await agentCheck(agent);
  if (!c.ok) return { who: null, apps: [], problem: c.problem ?? tr('borrowed.signInFirst'), out: c.need === 'signIn' };
  const apps = await agentApps(agent);
  return apps && { who: c.who ?? null, apps, problem: null };
}

const running = new Map<string, Promise<void>>();
/** Agents that answered they have no list, until LazyWhale starts again. */
const without = new Set<string>();
function look(agent: string, account: string, f: () => Promise<Omit<Kept, 'at' | 'read'> | null>): Promise<void> {
  const key = keyOf(agent, account), was = running.get(key);
  if (was) return was;
  const p = (async () => {
    const before = kept()[key];
    const got = await f().catch((e: Error): Omit<Kept, 'at' | 'read'> => { log.warn(`${key}:`, e); return { who: before?.who ?? null, apps: [], problem: e.message }; });
    const all = kept();
    if (!got) { without.add(agent); delete all[key]; } else {
      without.delete(agent);
      // A look that failed leaves what was known of the same account; another account's list is never shown as this one's.
      const same = before && (got.who === null || before.who === got.who);
      all[key] = { ...got, apps: got.problem && same && !got.out ? before.apps : got.apps, read: !got.problem || !!(same && !got.out && before.read), at: new Date().toISOString() };
    }
    kv.set(KEY, all);
  })().finally(() => { running.delete(key); });
  running.set(key, p);
  return p;
}

/** Looks at every account that was not looked at lately; `now`: at all of them. */
export async function readBorrowed(now = false): Promise<void> {
  if (config.observe) return;
  const all = kept(), list = claudes(), others = otherAgents();
  const old = (k: Kept | undefined) => now || !k || Date.now() - Date.parse(k.at) > OLD_MS;
  // Accounts that were removed, and agents that are off, are forgotten.
  const live = new Set([...list.map((a) => keyOf(a.agent, a.id)), ...others.map((e) => keyOf(e.id, 'own'))]);
  const gone = Object.keys(all).filter((k) => !live.has(k));
  if (gone.length) { for (const k of gone) delete all[k]; kv.set(KEY, all); }
  await Promise.all([
    ...list.map((a) => { const k = all[keyOf(a.agent, a.id)]; return old(k) || k!.who !== a.who || a.signedIn === !!k!.out ? look(a.agent, a.id, () => lookClaude(a)) : null; }),
    ...others.filter((e) => now || !without.has(e.id)).map((e) => (old(all[keyOf(e.id, 'own')]) ? look(e.id, 'own', () => lookOther(e.id)) : null)),
  ]);
}

/** What is known now. Connected ones first. */
export function borrowed(): BorrowedState {
  const all = kept(), rank = ['ok', 'failed', 'off', 'signIn'];
  const one = (agent: string, id: string, who: string | null): BorrowedAccount => {
    const k = all[keyOf(agent, id)];
    return { id, who: k?.who ?? who, problem: k?.problem ?? null, at: k?.read ? k.at : null,
      apps: [...(k?.apps ?? [])].sort((a, b) => rank.indexOf(a.state) - rank.indexOf(b.state) || a.name.localeCompare(b.name)) };
  };
  return {
    looking: running.size > 0,
    agents: [
      { id: CLAUDE, title: 'Claude Code', lists: true, manageUrl: 'https://claude.ai/settings/connectors', accounts: claudes().map((a) => one(a.agent, a.id, a.who)) },
      ...otherAgents().map((e) => ({ id: e.id, title: e.title, lists: !without.has(e.id), manageUrl: null, accounts: without.has(e.id) ? [] : [one(e.id, 'own', null)] })),
    ],
  };
}
