import { LOGIN_ENDED, type AccountChoice, type AccountLimit, type AccountSettings, type AccountSignIn, type AccountsState, type ClaudeAccount } from '@ws/shared';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { tr } from '../i18n.ts';
import { getSettings, setSettings } from '../settings.ts';
import { strategies, strategyOf } from './accountStrategy.ts';
import { childEnv } from '../sh.ts';
import { ACCOUNTS, LOGIN_VARS, MAC, accountsChanged, accountsDir, claudeHome, claudeJson, forgetUsage, fromStream, noteUsage, primaryId, profileDir, profileVars, readings, setPrimaryId, showUsage } from './accountUsage.ts';
import { clearLlmHold } from './llmLog.ts';
import { listTools, type ServerTool } from './claudeTools.ts';
import { logger } from './log.ts';

const log = logger('accounts');

export { LOGIN_VARS, MAC, fromStatusLine, idOfDir, noteUsage, primaryId, profileDir, readings, showUsage } from './accountUsage.ts';

/*
 * Several Claude accounts. The primary is the one the message
 * watchers, the connectors and the claude.ai reports use: this Mac's own login, unless the user made another one the
 * primary (makePrimary). The rest only run task sessions. Your terminal uses this Mac's login whichever is the primary;
 * LazyWhale changes that one only when you sign it in again in Settings. Accounts are added in Settings → Claude accounts.
 *
 * Each added account has its own Claude Code profile folder, <data>/accounts/<id>, given to a session as
 * CLAUDE_CONFIG_DIR. Claude Code signs in there itself (`claude auth login`) and keeps that login apart from this
 * Mac's (on macOS in the Keychain, under a name made from the folder). LazyWhale never sees a token: it shows the sign-in
 * link and hands the code you paste to Claude Code. Settings, skills, plugins and conversations are links to ~/.claude,
 * so a conversation can go on under either account.
 */

interface Added { id: string; email: string; org: string | null; plan: string | null; signedIn: boolean; expiresAt: string | null }
interface Stored { mac: Omit<Added, 'id'> | null; added: Added[] }
const stored = (): Stored => kv.get<Stored>(ACCOUNTS) ?? { mac: null, added: [] };
const save = (s: Stored) => { const was = JSON.stringify(stored()); kv.set(ACCOUNTS, s); if (JSON.stringify(s) !== was) accountsChanged(); };

function profileEnv(id: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = childEnv();
  if (id === MAC) return env;
  for (const k of LOGIN_VARS) delete env[k];
  // BROWSER=true: the browser is not opened, since one already signed in to claude.ai would answer as that account.
  return { ...env, ...profileVars(id), BROWSER: 'true' };
}

// ---------- the profile folder ----------

const SHARED_DIRS = ['skills', 'commands', 'agents', 'rules', 'plugins', 'projects', 'file-history', 'plans', 'tasks'];
const SHARED_FILES = ['settings.json', 'keybindings.json', 'CLAUDE.md', 'history.jsonl'];
/** What a new profile would ask or lack: copied from this Mac's file. Never the account's own fields. */
const COPIED = ['theme', 'hasCompletedOnboarding', 'lastOnboardingVersion', 'mcpServers', 'claudeInChromeDefaultEnabled', 'hasCompletedClaudeInChromeOnboarding'];

const PER_FOLDER = ['hasTrustDialogAccepted', 'allowedTools', 'mcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'disabledMcpServers', 'hasClaudeMdExternalIncludesApproved', 'hasClaudeMdExternalIncludesWarningShown'];

/** null: there is no such file, or it cannot be read now (Claude Code may be writing it). */
const readJson = (file: string): Record<string, unknown> | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { return null; } };
const there = (p: string) => { try { return lstatSync(p); } catch { return null; } };

/** Makes the folder ready for a session: links what is shared, and copies what Claude Code would ask about again. */
export function prepareProfile(id: string): string {
  const dir = profileDir(id), home = claudeHome();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The conversations are always shared, so they need their folder before the first one.
  mkdirSync(join(home, 'projects'), { recursive: true });
  for (const name of [...SHARED_DIRS, ...SHARED_FILES]) {
    const from = join(home, name), to = join(dir, name), at = there(to);
    if (!existsSync(from) || at?.isSymbolicLink()) continue;
    // An empty folder Claude Code made there gives way; anything with content is left as it is.
    if (at?.isDirectory() && !readdirSync(to).length) rmdirSync(to);
    else if (at) { if (name === 'projects') throw new Error(`${to} holds conversations of its own; move them to ${from} first`); continue; }
    symlinkSync(from, to);
  }
  const file = join(dir, '.claude.json'), mac = readJson(claudeJson()) ?? {}, had = readJson(file), own = had ?? {};
  // It holds who the profile is signed in as, so one that cannot be read is left alone, never written over.
  if (!had && there(file)) return dir;
  const next = { ...own };
  for (const k of COPIED) if (mac[k] !== undefined) next[k] = mac[k];
  // The folders you trust on this Mac, with what you allowed there: without them the first session in each asks again.
  const from = (mac.projects ?? {}) as Record<string, Record<string, unknown>>, to = { ...(own.projects as typeof from | undefined) };
  for (const [path, p] of Object.entries(from)) {
    if (p?.hasTrustDialogAccepted !== true) continue;
    // The MCP servers you add for a folder are taken over each time; the rest once.
    if (to[path]?.hasTrustDialogAccepted === true) { if (p.mcpServers !== undefined) to[path] = { ...to[path], mcpServers: p.mcpServers }; continue; }
    to[path] = { ...to[path], ...Object.fromEntries(PER_FOLDER.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) };
  }
  if (Object.keys(to).length) next.projects = to;
  if (JSON.stringify(next) !== JSON.stringify(own)) { writeFileSync(`${file}.lazywhale`, JSON.stringify(next, null, 2), { mode: 0o600 }); renameSync(`${file}.lazywhale`, file); }
  return dir;
}

// ---------- signing in ----------

/** Where Claude Code keeps the login of a profile folder on macOS. The Mac's own item has no such ending. */
export const keychainItem = (dir: string) => `Claude Code-credentials-${createHash('sha256').update(dir.normalize('NFC')).digest('hex').slice(0, 8)}`;

/**
 * Deletes a profile's login and folder. Never `claude auth logout`: that revokes the login at Anthropic, and after a
 * sign-in as the primary by mistake it could reach this Mac's own. Links are removed as links, so ~/.claude stays.
 */
async function dropProfile(id: string) {
  // Again when a Claude Code that is just ending still wrote something there.
  await rm(profileDir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await outsideAccounts.forgetLogin(id);
}
const warn = (what: string) => (e: Error) => log.warn(`claude accounts, ${what}:`, e);

interface Identity { signedIn: boolean; email: string | null; org: string | null; plan: string | null; expiresAt: string | null }
/** What reaches outside, so a test can stand in for it. */
export const outsideAccounts = {
  /** Who Claude Code is signed in as; null when it could not say. */
  status: (id: string) => new Promise<Identity | null>((done) => {
    const p = spawn(config.claude, ['auth', 'status', '--json'], { env: profileEnv(id), stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => done(null));
    p.on('close', () => {
      try {
        const j = JSON.parse(out) as Record<string, unknown>;
        const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
        done(typeof j.loggedIn === 'boolean' ? { signedIn: j.loggedIn, email: s(j.email), org: s(j.orgName), plan: s(j.subscriptionType), expiresAt: s(j.loginExpiresAt) } : null);
      } catch { done(null); }
    });
  }),
  /** One tiny run on an account: Claude Code reports how much of the plan is used only with an answer. */
  probe: (id: string) => new Promise<string>((done) => {
    const p = spawn(config.claude, ['-p', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--no-session-persistence', 'Reply with: ok'],
      { env: profileEnv(id), cwd: accountsDir, stdio: ['ignore', 'pipe', 'ignore'], timeout: 90_000 });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => done('')); p.on('close', () => done(out));
  }),
  /** `email` fills in the address on the sign-in page. `open`: Claude Code opens the page in the browser itself and hears from it, without a code; only for the first login of this Mac. */
  login: (id: string, email: string | null, open = false): ChildProcessWithoutNullStreams => spawn(config.claude, ['auth', 'login', ...(email ? ['--email', email] : [])],
    { env: { ...profileEnv(id), ...(open ? {} : { BROWSER: 'true' }) }, cwd: id === MAC ? homedir() : profileDir(id) }),
  /** What `claude mcp list` says for an account: the apps it has connected at claude.ai. No model call, about 10 s, since Claude Code tries each one. Null when it did not answer. */
  apps: (id: string) => new Promise<string | null>((done) => {
    const cwd = join(config.dataDir, 'sync');
    mkdirSync(cwd, { recursive: true });
    const p = spawn(config.claude, ['mcp', 'list'], { env: profileEnv(id), cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 90_000 });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => done(null)); p.on('close', (code) => done(code === 0 ? out : null));
  }),
  /** The tools one connected app has on an account; null when it did not connect. No model call, some seconds. */
  tools: (id: string, server: string, signal?: AbortSignal): Promise<ServerTool[] | null> => listTools(profileEnv(id), server, signal),
  /** Deletes the profile's own Keychain item (macOS); its value is never read. */
  forgetLogin: (id: string) => new Promise<void>((done) => {
    if (process.platform !== 'darwin' || !/^[0-9a-f]{8}$/.test(id)) return done();
    const p = spawn('security', ['delete-generic-password', '-s', keychainItem(profileDir(id))], { stdio: 'ignore', timeout: 10_000 });
    p.on('error', () => done()); p.on('close', () => done());
  }),
};

/** `want`: the account that has to come out of it, when one is signed in again. */
let flow: (AccountSignIn & { id: string; want: string | null; child: ChildProcessWithoutNullStreams; timer: NodeJS.Timeout }) | null = null;
const show = () => { accountsChanged(); return accountsState(); };
/**
 * The sign-in page's address in what `claude auth login` prints. It comes as a terminal link (ESC ]8;; address BEL
 * address ESC ]8;; BEL), so it ends at any control character; without its end it may still be only half read.
 */
export const signInUrl = (out: string) => /(https:\/\/(?:claude\.ai|claude\.com|platform\.claude\.com|console\.anthropic\.com)\/[^\s\x00-\x1f\x7f"'<>]+)[\s\x00-\x1f\x7f"'<>]/.exec(out)?.[1] ?? null;

/**
 * Starts a sign-in: for a new account, or again for one whose login ran out or soon will. The login there is goes on
 * working until the new one is in. For this Mac's own login (MAC) it is what `claude auth login` in a terminal does;
 * when that one is the first there is (the setup guide), `here` opens the page in this Mac's browser as well.
 */
export function startSignIn(again: string | null, here = false): AccountsState {
  if (config.observe) return accountsState();
  const s = stored(), was = again === MAC ? s.mac : s.added.find((a) => a.id === again);
  if (again && !was && again !== MAC) throw new Error('Unknown account');
  // Tried again after the wrong account was signed in: still the one meant at first.
  const want = again ? (flow?.again === again && flow.want) || (was?.email ?? null) : null;
  if (flow) endFlow();
  const id = again ?? randomBytes(4).toString('hex');
  if (id !== MAC) prepareProfile(id);
  const child = outsideAccounts.login(id, want, here && id === MAC && !want);
  const f = flow = { id, again, want, child, state: 'starting', url: null, error: null, timer: setTimeout(() => { if (flow === f) fail(tr('accounts.notSignedInWithin')); }, 600_000) } as NonNullable<typeof flow>;
  f.timer.unref();
  let out = '';
  const read = (d: Buffer) => {
    out = (out + String(d)).slice(-8000);
    const url = signInUrl(out);
    if (flow === f && f.state === 'starting' && url) { f.url = url; f.state = 'code'; accountsChanged(); }
  };
  child.stdout.on('data', read); child.stderr.on('data', read);
  child.stdin.on('error', () => undefined);
  child.on('error', (e) => { if (flow === f) fail(e.message); });
  child.on('close', (code) => { if (flow === f && f.state !== 'failed') finish(f, code).catch((e: Error) => { warn('sign-in')(e); if (flow === f) fail(e.message); }); });
  return show();
}
/** The code the sign-in page showed: it goes to Claude Code's own prompt and is kept nowhere. */
export function enterCode(code: string): AccountsState {
  if (!flow || flow.state !== 'code' || !/^\S{8,}$/.test(code.trim())) return accountsState();
  flow.state = 'checking';
  flow.child.stdin.write(code.trim() + '\n');
  return show();
}
export function cancelSignIn(): AccountsState { endFlow(); return show(); }

/**
 * Stops Claude Code's sign-in. A profile that never became an account is deleted once it has closed, since it may write
 * there until then; one being signed in again keeps its folder.
 */
function stop(f: NonNullable<typeof flow>) {
  clearTimeout(f.timer);
  const drop = () => { if (!f.again) dropProfile(f.id).catch(warn('deleting a profile')); };
  if (f.child.exitCode !== null || f.child.signalCode !== null) return drop();
  f.child.once('close', drop);
  f.child.kill();
}
function endFlow() {
  const f = flow; flow = null;
  if (f && f.state !== 'failed') stop(f);
}
function fail(error: string) {
  const f = flow; if (!f || f.state === 'failed') return;
  stop(f);
  f.state = 'failed'; f.url = null; f.error = error;
  accountsChanged();
}
/** One Claude account, however its address is written. */
const sameEmail = (a: string | null | undefined, b: string | null | undefined) => !!a && a.toLowerCase() === b?.toLowerCase();
const probed = new Map<string, number>();
/** Used up by its last reading, with no time at which that ends: no session runs on it, so nothing else would ask. */
const stuck = (l: AccountLimit | null) => !!l && l.usedPct >= FULL && !l.resetsAt;
/**
 * Reads the usage of every added account that has none yet, so a new one shows its numbers before a task runs on it,
 * and of one that would otherwise count as used up for good. Asked at most once an hour for each: an account that
 * gives no numbers is not asked again and again.
 */
export async function readMissingUsage(at = Date.now()) {
  if (config.observe) return;
  const use = readings(), off = getSettings().accounts.off;
  await Promise.all(stored().added.filter((a) => a.signedIn && !off.includes(a.email) && (!use[a.id] || stuck(use[a.id]!.five) || stuck(use[a.id]!.week)) && at - (probed.get(a.id) ?? 0) >= 3_600_000).map(async (a) => {
    probed.set(a.id, at);
    const got = fromStream(await outsideAccounts.probe(a.id));
    if (stored().added.some((x) => x.id === a.id)) noteUsage(a.id, got);
  })).catch(warn('reading the usage'));
}
/** Deletes profiles that never became an account: a restart cut their sign-in off. Run once, when LazyWhale starts. */
export async function dropLeftovers() {
  if (config.observe || !existsSync(accountsDir)) return;
  const known = new Set([...stored().added.map((a) => a.id), flow?.id, primaryId()]);
  for (const id of readdirSync(accountsDir)) if (/^[0-9a-f]{8}$/.test(id) && !known.has(id)) await dropProfile(id);
}

/** Claude Code's sign-in ended: ask it who that is, and keep the account when it is a new one. */
async function finish(f: NonNullable<typeof flow>, code: number | null) {
  // This Mac's login is asked again too: it may have changed since the last look, and one account is never held twice.
  const [who, onMac] = await Promise.all([outsideAccounts.status(f.id), outsideAccounts.status(MAC)]);
  if (flow !== f) return;
  const s = stored(), was = s.added.find((a) => a.id === f.again);
  // An account signed in again before its login ran out still has the old one, so its status alone proves nothing.
  const old = code !== 0 && (f.id === MAC ? s.mac : was)?.signedIn;
  // Signed in, but with no account behind it: Claude Code uses something else than the login it was just given.
  if (who?.signedIn && !who.email) return fail(tr('accounts.claudeCodeIsSet'));
  if (!who?.signedIn || !who.email || old) return fail(tr('accounts.theSignInDid'));
  if (f.id === MAC) return finishMac(f, { email: who.email, org: who.org, plan: who.plan, signedIn: true, expiresAt: who.expiresAt });
  const held = s.added.find((a) => a.id !== f.id && sameEmail(a.email, who.email));
  // The primary may be signed in again whatever this Mac is signed in as: LazyWhale cannot do without it.
  const taken = !(was && was.id === primaryId()) && sameEmail(who.email, onMac?.email ?? s.mac?.email)
    ? primaryId() === MAC ? tr('accounts.isThisMacsOwn') : tr('accounts.isThisMacsOwnLogin')
    : held ? tr('accounts.isAlreadyAdded')
      : was && !sameEmail(was.email, who.email) ? tr('accounts.isNot', { email: was.email }) : null;
  if (taken) {
    const next = held && !held.signedIn ? tr('accounts.itsLoginRanOut')
      : tr('accounts.openTheLinkIn');
    // The profile holds the wrong login now: forget it, so no session runs on it.
    await outsideAccounts.forgetLogin(f.id);
    rmSync(join(profileDir(f.id), '.credentials.json'), { force: true });
    const now = stored(); // anew: it may have changed while the login was being deleted
    if (was) save({ ...now, added: now.added.map((a) => (a.id === was.id ? { ...a, signedIn: false } : a)) });
    if (flow === f) fail(tr('accounts.youSignedInAs', { email: who.email, taken, next }));
    return;
  }
  clearTimeout(f.timer); flow = null;
  const a: Added = { id: f.id, email: who.email, org: who.org, plan: who.plan, signedIn: true, expiresAt: who.expiresAt };
  save({ ...s, added: was ? s.added.map((x) => (x.id === a.id ? a : x)) : [...s.added, a] });
  if (a.id === primaryId()) clearLlmHold(); // the background calls held for its login may go on
  accountsChanged();
  probed.delete(a.id);
  void readMissingUsage();
}

/** This Mac's own login was renewed. Claude Code has replaced it already, so another account there is said, not undone. */
function finishMac(f: NonNullable<typeof flow>, mac: NonNullable<Stored['mac']>) {
  const s = stored();
  if (!sameEmail(s.mac?.email, mac.email)) forgetUsage(MAC); // the readings are of the account before
  save({ ...s, mac });
  if (primaryId() === MAC) clearLlmHold();
  if (f.want && !sameEmail(mac.email, f.want)) return fail(tr('accounts.thisMacIsNow', { email: mac.email, want: f.want }));
  clearTimeout(f.timer); flow = null;
  accountsChanged();
}

/**
 * Makes another account the primary: background calls, messages, connectors and new reports run on it from now on, and
 * the one before becomes an account like the others. Task sessions follow by themselves (balanceAccounts); one that
 * runs on hands its connector calls to the new primary. Asked who it is first: a signed-out primary would stop LazyWhale.
 */
export async function makePrimary(id: string): Promise<AccountsState> {
  if (config.observe || id === primaryId()) return accountsState();
  const s = stored(), a = id === MAC ? s.mac : s.added.find((x) => x.id === id);
  if (!a) throw new Error('Unknown account');
  const who = await outsideAccounts.status(id);
  if (!who?.signedIn) {
    if (who) await checkAccounts();
    throw new Error(tr('accounts.isNotSignedIn', { email: a.email }));
  }
  if (id !== MAC) prepareProfile(id);
  switchPrimary(id);
  return accountsState();
}
function switchPrimary(id: string) {
  setPrimaryId(id);
  clearLlmHold(); // a limit or an expired login was the last primary's
  showUsage(readings()[id]);
  accountsChanged();
}

/**
 * Forgets an added account and deletes its login here. Its conversations are in ~/.claude and stay. `leave` moves its
 * sessions to another account: the login goes only after they have ended. The primary can be removed only on a Mac
 * without a claude.ai login of its own (an API key, a cloud provider): LazyWhale then goes back to what that Mac uses.
 */
export async function removeAccount(id: string, leave: (id: string) => Promise<unknown> = async () => undefined): Promise<AccountsState> {
  const gone = stored().added.find((a) => a.id === id);
  if (config.observe || !gone) return accountsState();
  if (id === primaryId() && stored().mac) throw new Error(tr('accounts.thisIsThePrimary'));
  if (flow?.id === id) endFlow();
  if (id === primaryId()) switchPrimary(MAC);
  const s = stored(), set = getSettings().accounts;
  save({ ...s, added: s.added.filter((a) => a.id !== id) });
  // Added again later, it starts enabled like any other.
  if (set.off.includes(gone.email)) setSettings({ accounts: { ...set, off: set.off.filter((e) => e !== gone.email) } });
  await leave(id).catch(warn('moving the sessions of a removed account'));
  forgetUsage(id);
  await dropProfile(id);
  return accountsState();
}

/** Whether tasks may use an account. One at a time, so two quick clicks cannot undo each other. */
export function useForTasks(id: string, on: boolean): AccountsState {
  const s = stored(), a = id === MAC ? s.mac : s.added.find((x) => x.id === id), set = getSettings().accounts;
  if (!a) throw new Error('Unknown account');
  setSettings({ accounts: { ...set, off: [...set.off.filter((e) => e !== a.email), ...(on ? [] : [a.email])] } });
  accountsChanged();
  return accountsState();
}

/** An account that changed while Claude Code was asked (signed in again, removed) keeps what it has now. */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/**
 * An account that is signed out keeps the date its login was to end only when it is about that date: it ran out. Long
 * before it, the login was ended by hand or by Anthropic, and "expires in 20 days" would be wrong.
 */
const signedOut = <T extends Omit<Added, 'id'>>(a: T, at: number): T => ({ ...a, signedIn: false, expiresAt: a.signedIn && a.expiresAt && Date.parse(a.expiresAt) - at > LOGIN_ENDED ? null : a.expiresAt });
/** Who this Mac and each added account are signed in as now. An answer Claude Code could not give changes nothing. */
export async function checkAccounts(at = Date.now()): Promise<AccountsState> {
  const before = stored(), ids = [MAC, ...before.added.map((a) => a.id)];
  const who = new Map(await Promise.all(ids.map(async (id) => [id, await outsideAccounts.status(id)] as const)));
  const s = stored(), mac = same(before.mac, s.mac) ? who.get(MAC) : null;
  if (mac?.email && s.mac && !sameEmail(mac.email, s.mac.email)) forgetUsage(MAC); // the readings are of the account before
  save({
    mac: mac ? (mac.signedIn && mac.email ? { email: mac.email, org: mac.org, plan: mac.plan, signedIn: true, expiresAt: mac.expiresAt } : s.mac && signedOut(s.mac, at)) : s.mac,
    added: s.added.map((a) => {
      const w = who.get(a.id);
      if (!w || !same(before.added.find((x) => x.id === a.id), a)) return a;
      return w.signedIn ? { ...a, signedIn: true, org: w.org ?? a.org, plan: w.plan ?? a.plan, expiresAt: w.expiresAt } : signedOut(a, at);
    }),
  });
  return accountsState();
}

// ---------- which account the next session uses ----------

/** An added account counts as used up here: Claude Code refuses a request a little before the reported number is 100. */
export const FULL = 98;

/** Percent used of a limit now: a window that has started over since the reading counts as empty. */
const usedNow = (l: AccountLimit | null, at: number) => (!l || (l.resetsAt && Date.parse(l.resetsAt) <= at) ? 0 : l.usedPct);
/** The higher of the 5-hour window and the week. An account no session has reported on yet counts as unused. */
export const load = (a: Pick<ClaudeAccount, 'five' | 'week'>, at = Date.now()) => Math.max(usedNow(a.five, at), usedNow(a.week, at));
/** When an account is under `below` percent again: the latest reset among its limits at or over it. */
function freeAt(a: ClaudeAccount, below: number, at: number): number | null {
  const times = [a.five, a.week].filter((l) => usedNow(l, at) >= below).map((l) => Date.parse(l!.resetsAt ?? ''));
  return times.length && times.every(Number.isFinite) ? Math.max(...times) : null;
}

/** The account you picked in Settings → Manual; the primary when that one is gone, off, or the same account as another here. */
const pickedOf = (list: ClaudeAccount[], id: string | undefined) => list.find((a) => a.id === id && a.on) ?? list.find((a) => a.primary);

/**
 * The account the next task session uses. Manual: the one you picked, and tasks pause when it has nothing left for
 * them, whatever the others have. Automatic: the strategy in Settings picks one (accountStrategy.ts) among those a task
 * may use now. That is every other account that is on, signed in and not used up, and the primary under `pauseAt`.
 * With none, tasks pause: what is left of the primary is for messages and reports, whatever the strategy.
 * `on`: the account the session is on already, for one that ran before.
 */
export function choose(list: ClaudeAccount[], s: Pick<AccountSettings, 'switchAt' | 'pauseAt'> & Partial<Pick<AccountSettings, 'mode' | 'manual' | 'strategy'>>, at = Date.now(), on: string | null = null): AccountChoice | null {
  const primary = list.find((a) => a.primary);
  if (!primary) return null;
  const use = (a: ClaudeAccount, step: string | null): AccountChoice => ({ kind: 'use', id: a.id, email: a.email, step });
  if (list.length < 2) return use(primary, null);
  if (s.mode === 'manual') {
    const a = pickedOf(list, s.manual)!, end = a.primary ? s.pauseAt : FULL, signedIn = a.primary || a.signedIn;
    if (signedIn && load(a, at) < end) return use(a, null);
    const free = signedIn ? freeAt(a, end, at) : null;
    return { kind: 'pause', until: free === null ? null : new Date(free).toISOString(), picked: { email: a.email, primary: a.primary, signedIn } };
  }
  const added = list.filter((a) => !a.primary && a.on && a.signedIn).map((a) => ({ a, used: load(a, at) })).sort((x, y) => x.used - y.used);
  const p = load(primary, at), room = { primary: p < s.pauseAt ? { a: primary, used: p } : null, added: added.filter((x) => x.used < FULL) };
  if (room.primary || room.added.length) { const got = strategyOf(s.strategy).pick(room, s, on); return use(got.a, got.step); }
  const times = [freeAt(primary, s.pauseAt, at), ...added.map((x) => freeAt(x.a, FULL, at))].filter((t): t is number => t !== null);
  return { kind: 'pause', until: times.length ? new Date(Math.min(...times)).toISOString() : null, picked: null };
}

/** `on`: the choice is for a session that is on that account already. */
export function accountsState(at = Date.now(), on: string | null = null): AccountsState {
  const s = stored(), set = getSettings().accounts, use = readings();
  const all: Added[] = [...(s.mac ? [{ id: MAC, ...s.mac }] : []), ...s.added];
  // This Mac may have signed in as an added account since: one quota, so it counts once, as the primary if it is that.
  const main = all.find((a) => a.id === primaryId());
  const usable = (a: Added) => !set.off.includes(a.email) && !sameEmail(a.email, main?.email) && (a.id === MAC || !sameEmail(a.email, s.mac?.email));
  const one = (a: Added): ClaudeAccount => ({ ...a, expiresAt: a.expiresAt ?? null, mac: a.id === MAC, primary: a === main, on: a === main || usable(a), five: use[a.id]?.five ?? null, week: use[a.id]?.week ?? null, usageAt: use[a.id]?.at ?? null });
  const list = all.map(one).sort((a, b) => Number(b.primary) - Number(a.primary));
  return { list, choice: choose(list, set, at, on), mode: set.mode, manual: pickedOf(list, set.manual)?.id ?? MAC, strategy: strategyOf(set.strategy).id, strategies: strategies(set), signIn: flow && { state: flow.state, url: flow.url, error: flow.error, again: flow.again }, goOn: Object.keys(kv.get<Record<string, true>>('accounts.goOn') ?? {}) };
}
