// needs: {"claude":"fake"}
/*
 * Several Claude accounts (core/accounts.ts, core/accountUsage.ts), with a fake `claude` that signs in as the code says:
 * 1. Which account the next session uses, by the 80% and 95% limits, resets included, and when tasks pause.
 * 2. The usage numbers from a status line and from a background run's stream, each kept for its own account.
 * 3. Adding an account: the link, the code, its own profile folder with links to ~/.claude, nothing of the Mac's login.
 *    The Mac's own account and one already added are refused, and leave no folder behind.
 * 4. Signing in again keeps the account; removing it deletes only links, never what they point at.
 * 5. With one account nothing changes: the choice is this Mac's login. The same with none found (an API key, a cloud
 *    provider), after the second account is removed, and with a Claude Code folder of the user's own.
 * 6. A strategy is one entry in a list; the pause and the primary's reserve hold for each, and the default steps in.
 * 11. Manual: the account you picked, whatever the others have; tasks pause when it has nothing left for them.
 * 7. An open page is told of every step of a sign-in, so it never waits for a refresh.
 * 8. Another account made the primary: background runs use its login, the Mac's becomes an account like the others.
 * 10. A login that runs out within 5 days is said once a day until it is renewed; before that nothing is. Acknowledge
 *    puts the card away until the next day. The Mac's own login can be renewed too, and a failed try changes nothing.
 *
 *   npm test -- accounts
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ClaudeAccount } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_CLAUDE?.endsWith('/fake-claude')) throw new Error('run with LAZYWHALE_CLAUDE set to a fake-claude path');
const D = process.env.LAZYWHALE_DATA!;
const home = join(D, 'home', '.claude');
process.env.LAZYWHALE_CLAUDE_HOME = home; process.env.LAZYWHALE_CLAUDE_JSON = join(D, 'home', '.claude.json');
mkdirSync(join(home, 'skills'), { recursive: true }); mkdirSync(join(home, 'projects', 'p'), { recursive: true });
writeFileSync(join(home, 'projects', 'p', 'c.jsonl'), 'a conversation'); writeFileSync(join(home, 'settings.json'), '{}');
writeFileSync(process.env.LAZYWHALE_CLAUDE_JSON, JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, projects: { '/a/repo': { hasTrustDialogAccepted: true, allowedTools: ['x'], lastCost: 3 }, '/b/other': { hasTrustDialogAccepted: false } }, oauthAccount: { emailAddress: 'main@x.com' } }));
// The pasted code is the email it signs in as.
writeFileSync(process.env.LAZYWHALE_CLAUDE!, `#!/bin/bash
who="\${CLAUDE_CONFIG_DIR:-${D}/home}/who"
case "$2" in
  login) u='https://claude.ai/oauth/authorize?z-abc_1'; printf "visit:\\\\n\\\\033]8;;%s\\\\007%s\\\\033]8;;\\\\007\\\\nPaste code here > " "\$u" "\$u"; read -r code; echo "$*" >> "${D}/logins"; [ "$code" = wrong-code ] && exit 1; echo "$code" > "$who";;
  status) if [ -f "$who" ]; then echo "{\\"loggedIn\\":true,\\"email\\":\\"$(cat "$who")\\",\\"orgName\\":\\"X\\",\\"subscriptionType\\":\\"team\\",\\"loginExpiresAt\\":$(cat "$who.until" 2>/dev/null || echo null)}"; else echo '{"loggedIn":false}'; exit 1; fi;;
  *) echo "\${CLAUDE_CONFIG_DIR:-none} \${ANTHROPIC_CONFIG_DIR:-none} \${ANTHROPIC_API_KEY:-nokey}" >> "${D}/runs"; echo "$*" >> "${D}/unexpected"; echo '{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.44}}}}';;
esac
`);
chmodSync(process.env.LAZYWHALE_CLAUDE!, 0o755);
writeFileSync(join(D, 'home', 'who'), 'main@x.com');

const a = await import('../../src/core/accounts.ts');
const u = await import('../../src/core/accountUsage.ts');
const { setSettings, getSettings } = await import('../../src/settings.ts');
// What an open page would show: it reads the accounts again only when it is told to (app/web/src/api.ts, applyEvent).
const { subscribe } = await import('../../src/bus.ts');
let page: ReturnType<typeof a.accountsState> | null = null;
subscribe((e) => { if (e.type === 'accounts') page = a.accountsState(); });
// The real Keychain is not touched.
const forgot: string[] = [];
a.outsideAccounts.forgetLogin = async (id) => { forgot.push(id); };
// The tiny run that reads a new account's usage: silent here, step 9 uses the real one.
const probe = a.outsideAccounts.probe;
const asked: string[] = [];
a.outsideAccounts.probe = async (id) => { asked.push(id); return ''; };
assert.match(a.keychainItem('/x'), /^Claude Code-credentials-[0-9a-f]{8}$/);
const step = (s: string) => console.log(`ok  ${s}`);
const until = async (f: () => boolean, what: string) => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`waited for ${what}: ${JSON.stringify(a.accountsState())}`); };

// 1. The choice.
const at = Date.parse('2026-12-21T12:00:00Z');
const acc = (id: string, five: number | null, week: number | null, more: Partial<ClaudeAccount> = {}): ClaudeAccount => ({
  id, email: `${id}@x.com`, org: null, plan: null, primary: id === 'mac', mac: id === 'mac', on: true, signedIn: true, expiresAt: null, usageAt: null,
  five: five === null ? null : { usedPct: five, resetsAt: '2026-12-21T15:00:00Z' }, week: week === null ? null : { usedPct: week, resetsAt: '2026-12-25T00:00:00Z' }, ...more });
const lim = { switchAt: 80, pauseAt: 95 };
const pick = (...l: ClaudeAccount[]) => { const c = a.choose(l, lim, at)!; return c.kind === 'use' ? `${c.id}:${c.step ?? 'only'}` : `pause:${c.until}`; };
assert.equal(pick(acc('mac', 99, 99)), 'mac:only');
assert.equal(pick(acc('mac', 0, 0), acc('two', 79, 10)), 'two:secondary');
assert.equal(pick(acc('mac', 79, 0), acc('two', 80, 10)), 'mac:primary');
assert.equal(pick(acc('mac', 79, 0), acc('two', 10, 80)), 'mac:primary');
assert.equal(pick(acc('mac', 80, 0), acc('two', 97, 10)), 'two:secondary-rest');
assert.equal(pick(acc('mac', 80, 0), acc('two', 98, 10)), 'mac:primary-rest');
assert.equal(pick(acc('mac', 96, 0), acc('two', 90, 10)), 'two:secondary-rest');
assert.equal(pick(acc('mac', 94, 0), acc('two', 100, 10)), 'mac:primary-rest');
assert.equal(pick(acc('mac', 95, 0), acc('two', 100, 10)), 'pause:2026-12-21T15:00:00.000Z');
assert.equal(pick(acc('mac', 10, 95), acc('two', 10, 100)), 'pause:2026-12-25T00:00:00.000Z');
assert.equal(pick(acc('mac', 0, 0), acc('two', 50, 0), acc('three', 20, 0)), 'three:secondary');
assert.equal(pick(acc('mac', 0, 0), acc('two', 5, 0, { on: false })), 'mac:primary');
assert.equal(pick(acc('mac', 0, 0), acc('two', 5, 0, { signedIn: false })), 'mac:primary');
assert.equal(pick(acc('mac', 0, 0), acc('two', null, null)), 'two:secondary');
assert.equal(pick(acc('mac', 0, 0), acc('two', 100, 5, { five: { usedPct: 100, resetsAt: '2026-12-21T11:59:00Z' } })), 'two:secondary');
// A session stays where it is as long as that fits: the least used changes all the time.
const stay = (on: string, two: number, three: number) => { const c = a.choose([acc('mac', 10, 10), acc('two', two, 1), acc('three', three, 1)], lim, at, on)!; return c.kind === 'use' ? c.id : 'pause'; };
assert.deepEqual([stay('two', 30, 20), stay('two', 81, 20), stay('two', 85, 82), stay('gone', 30, 20)], ['two', 'three', 'mac', 'three']);
step('1. the choice of account, and the pause');

// 6. Another strategy is one entry in the list. It only sees accounts with room, so it cannot use up the primary.
const { STRATEGIES } = await import('../../src/core/accountStrategy.ts');
const seen: string[] = [];
STRATEGIES.push({ id: 'test-primary-first', name: () => 'Primary first', about: () => '', steps: () => [{ id: 'first', text: 'the primary' }, { id: 'then', text: 'the others' }],
  pick: ({ primary, added }) => { seen.push([...(primary ? ['mac'] : []), ...added.map((x) => x.a.id)].join()); return primary ? { a: primary.a, step: 'first' } : { a: added[0]!.a, step: 'then' }; } });
const other = (...l: ClaudeAccount[]) => { const c = a.choose(l, { ...lim, strategy: 'test-primary-first' }, at)!; return c.kind === 'use' ? `${c.id}:${c.step}` : 'pause'; };
assert.equal(other(acc('mac', 94, 0), acc('two', 0, 0)), 'mac:first');
assert.equal(other(acc('mac', 95, 0), acc('two', 60, 0), acc('three', 98, 0), acc('four', 0, 0, { on: false })), 'two:then');
assert.equal(other(acc('mac', 95, 0), acc('two', 98, 0)), 'pause');
assert.deepEqual(seen, ['mac,two', 'two'], 'an account without room is not offered, and nobody is asked when none has');
setSettings({ accounts: { strategy: 'test-primary-first' } as never });
assert.deepEqual([a.accountsState().strategy, a.accountsState().strategies.map((x) => [x.id, x.isDefault])], ['test-primary-first', [['save-primary', true], ['test-primary-first', false]]]);
STRATEGIES.pop();
assert.equal(a.accountsState().strategy, 'save-primary', 'a strategy that is gone falls back to the default');
setSettings({ accounts: { strategy: 'save-primary' } as never });
// Every step the default can answer with is one the page lists.
assert.deepEqual(a.accountsState().strategies[0]!.steps.map((x) => x.id), ['secondary', 'primary', 'secondary-rest', 'primary-rest']);
step('6. strategies: a new one, its limits, and the default');

// 11. Manual: the account you picked and no other.
const hand = (id: string, ...l: ClaudeAccount[]) => { const c = a.choose(l, { ...lim, mode: 'manual', manual: id }, at)!; return c.kind === 'use' ? `${c.id}:${c.step}` : `pause:${c.picked?.email}:${c.picked?.signedIn}:${c.until}`; };
assert.equal(hand('mac', acc('mac', 94, 0), acc('two', 0, 0)), 'mac:null', 'past the switching limit it stays');
assert.equal(hand('two', acc('mac', 0, 0), acc('two', 97, 0), acc('three', 0, 0)), 'two:null');
assert.equal(hand('two', acc('mac', 0, 0), acc('two', 98, 0), acc('three', 0, 0)), 'pause:two@x.com:true:2026-12-21T15:00:00.000Z', 'used up: it pauses, though others have room');
assert.equal(hand('mac', acc('mac', 95, 0), acc('two', 0, 0)), 'pause:mac@x.com:true:2026-12-21T15:00:00.000Z', 'the rest of the primary is kept in Manual too');
assert.equal(hand('two', acc('mac', 0, 0), acc('two', 0, 0, { signedIn: false })), 'pause:two@x.com:false:null');
for (const gone of ['', 'nope', 'off']) assert.equal(hand(gone, acc('mac', 0, 0), acc('off', 0, 0, { on: false }), acc('two', 0, 0)), 'mac:null', 'gone or turned off: the primary');
assert.equal(a.choose([acc('mac', 99, 99)], { ...lim, mode: 'manual', manual: 'two' }, at)!.kind, 'use', 'one account: nothing changes');
assert.equal((a.choose([acc('mac', 95, 0), acc('two', 100, 0)], lim, at) as { picked: unknown }).picked, null);
setSettings({ accounts: { mode: 'sometimes', manual: '../x' } as never });
assert.deepEqual([getSettings().accounts.mode, getSettings().accounts.manual], ['auto', ''], 'nonsense is not saved');
step('11. manual: the account you picked');

// 2. Usage.
assert.deepEqual(u.fromStatusLine({ rate_limits: { five_hour: { used_percentage: 41.5, resets_at: 1_798_000_000 } } }), { five: { usedPct: 41.5, resetsAt: new Date(1_798_000_000_000).toISOString() }, week: null });
const line = (info: object) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info });
assert.deepEqual(u.fromStream([line({ unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: 1_798_000_000 } } }), '{"type":"result"}', line({ unifiedWindows: { five_hour: { utilization: 0.213, resetsAt: 1_798_000_000 }, seven_day: { utilization: 1.02, resetsAt: 1_798_000_000 } } })].join('\n')),
  { five: { usedPct: 21.3, resetsAt: new Date(1_798_000_000_000).toISOString() }, week: { usedPct: 102, resetsAt: new Date(1_798_000_000_000).toISOString() } });
assert.deepEqual(u.fromStream(line({ rateLimitType: 'seven_day', utilization: 0.9, resetsAt: 1_798_000_000 })).week?.usedPct, 90);
u.noteRunUsage(line({ unifiedWindows: { five_hour: { utilization: 0.5 } } }), undefined);
u.noteRunUsage(line({ unifiedWindows: { seven_day: { utilization: 0.6 } } }), undefined);
assert.equal(u.readings().mac?.five?.usedPct, 50);
assert.equal(u.readings().mac?.week?.usedPct, 60);
// A session that sat idle reports a window that has long been replaced.
const five = (usedPct: number, resetsAt: number) => ({ usedPct, resetsAt: new Date(resetsAt).toISOString() }), T = Date.now();
u.noteUsage('0a1b2c3d', { five: five(12, T + 5 * 36e5), week: five(40, T + 9e7) });
u.noteUsage('0a1b2c3d', { five: five(97, T + 36e5), week: five(41, T + 9e7 - 1000) });
assert.deepEqual([u.readings()['0a1b2c3d']!.five!.usedPct, u.readings()['0a1b2c3d']!.week!.usedPct], [12, 41], 'old news changes nothing');
u.forgetUsage('0a1b2c3d');
step('2. usage is read from both reports and kept per account');

// 5. Nothing found yet, or Claude Code runs without an account (an API key, a cloud provider, a version without this answer).
const { kv } = await import('../../src/db.ts');
const route = await import('../../src/core/accountRoute.ts');
const plain = (what: string) => {
  const got = a.accountsState();
  assert.ok(got.choice === null || (got.choice.kind === 'use' && got.choice.id === 'mac'), what);
  assert.deepEqual([route.routeFor(null, 'M-1'), route.pausedWhy(null, 'M-1'), a.primaryId()], [{ kind: 'use', id: 'mac' }, null, 'mac'], what);
  return got.list.length;
};
const status = a.outsideAccounts.status;
assert.equal(plain('before the first look'), 0);
for (const say of [null, { signedIn: true, email: null, org: null, plan: null, expiresAt: null }]) {
  a.outsideAccounts.status = async () => say;
  await a.checkAccounts();
  assert.equal(plain(`Claude Code says ${JSON.stringify(say)}`), 0);
}
a.outsideAccounts.status = status;
kv.set(u.ACCOUNTS, { mac: null, added: [{ id: '0a1b2c3d', email: 'two@x.com', org: null, plan: null, signedIn: true, expiresAt: null }] });
plain('an added account does not take over from a Mac without one');
// Made the primary there, it can be removed again: LazyWhale goes back to the API key.
mkdirSync(a.profileDir('0a1b2c3d'), { recursive: true });
u.setPrimaryId('0a1b2c3d');
assert.deepEqual([(await a.removeAccount('0a1b2c3d')).list, a.primaryId(), existsSync(a.profileDir('0a1b2c3d'))], [[], 'mac', false]);
forgot.length = 0;
kv.set(u.ACCOUNTS, { mac: null, added: [{ id: '0a1b2c3d', email: 'two@x.com', org: null, plan: null, signedIn: true, expiresAt: null }] });
// A folder of the user's own or of another tool: the one account's, but nobody's once there are two.
const dirs = () => ['', `${homedir()}/.claude/`, '/other/tool/profile', a.profileDir('0a1b2c3d')].map((d) => a.idOfDir(d));
assert.deepEqual(dirs(), ['mac', 'mac', null, '0a1b2c3d']);
kv.set(u.ACCOUNTS, { mac: null, added: [] });
assert.deepEqual(dirs(), ['mac', 'mac', 'mac', '0a1b2c3d'], 'one account: its usage shows whatever folder it is in');
{
  const { LAZYWHALE_CLAUDE_HOME: h, LAZYWHALE_CLAUDE_JSON: j } = process.env;
  delete process.env.LAZYWHALE_CLAUDE_HOME; delete process.env.LAZYWHALE_CLAUDE_JSON;
  assert.deepEqual([u.claudeHome(), u.claudeJson()], [join(homedir(), '.claude'), join(homedir(), '.claude.json')]);
  process.env.CLAUDE_CONFIG_DIR = '/Users/x/.claude-work/';
  assert.deepEqual([u.claudeHome(), u.claudeJson(), a.idOfDir('/Users/x/.claude-work')], ['/Users/x/.claude-work', '/Users/x/.claude-work/.claude.json', 'mac'], 'a CLAUDE_CONFIG_DIR of the user\'s own');
  delete process.env.CLAUDE_CONFIG_DIR;
  Object.assign(process.env, { LAZYWHALE_CLAUDE_HOME: h, LAZYWHALE_CLAUDE_JSON: j });
}

// 5 and 3.
await a.checkAccounts();
assert.equal(plain('one account'), 1);
assert.deepEqual(a.accountsState().choice, { kind: 'use', id: 'mac', email: 'main@x.com', step: null });
step('5. one account: this Mac\'s login');
// The address as a plain line, as a terminal link, and cut off in the middle.
const LINK = 'https://claude.ai/oauth/authorize?z-abc_1';
assert.equal(a.signInUrl(`visit: ${LINK}\n`), LINK);
assert.equal(a.signInUrl(`visit:\n\x1b]8;;${LINK}\x07${LINK}\x1b]8;;\x07\n`), LINK);
assert.equal(a.signInUrl(`visit:\n\x1b]8;;${LINK}\x1b\\${LINK}\x1b]8;;\x1b\\\n`), LINK);
assert.equal(a.signInUrl(`visit:\n\x1b]8;;${LINK.slice(0, -4)}`), null, 'half read: wait for the rest');
const signIn = async (code: string, again: string | null = null) => {
  a.startSignIn(again);
  await until(() => a.accountsState().signIn?.state === 'code', 'the link');
  assert.equal(page?.signIn?.state, 'code', 'the page is told the link is there');
  assert.equal(a.accountsState().signIn!.url, LINK, 'the link alone, once');
  a.enterCode(code);
  await until(() => !a.accountsState().signIn || a.accountsState().signIn!.state === 'failed', 'the end');
  assert.deepEqual(page, a.accountsState(), 'the page is told how it ended');
  return a.accountsState();
};
let s = await signIn('second@x.com');
assert.equal(s.signIn, null);
assert.deepEqual(s.list.map((x) => [x.email, x.primary, x.on, x.signedIn]), [['main@x.com', true, true, true], ['second@x.com', false, true, true]]);
const two = s.list[1]!, dir = a.profileDir(two.id);
assert.ok(lstatSync(join(dir, 'projects')).isSymbolicLink() && lstatSync(join(dir, 'settings.json')).isSymbolicLink());
const own = JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')) as Record<string, unknown>;
assert.equal(own.theme, 'dark'); assert.deepEqual(own.projects, { '/a/repo': { hasTrustDialogAccepted: true, allowedTools: ['x'] } }, 'trusted folders stay trusted'); assert.equal(own.oauthAccount, undefined);
assert.equal(readFileSync(join(D, 'home', 'who'), 'utf8').trim(), 'main@x.com');
u.noteRunUsage(line({ unifiedWindows: { five_hour: { utilization: 0.33 } } }), dir);
assert.equal(a.accountsState().list[1]!.five?.usedPct, 33); assert.equal(a.accountsState().list[0]!.five?.usedPct, 50);
assert.deepEqual(a.accountsState().choice, { kind: 'use', id: two.id, email: 'second@x.com', step: 'secondary' });
for (const [code, say] of [['main@x.com', /primary/], ['Main@X.com', /primary/], ['second@x.com', /already added/], ['Second@X.com', /already added/], ['wrong-code', /did not complete/]] as const) {
  s = await signIn(code);
  assert.match(s.signIn!.error!, say); assert.equal(s.list.length, 2);
  await until(() => readdirSync(u.accountsDir).length === 1, 'the refused profile deleted');
  assert.deepEqual(readdirSync(u.accountsDir), [two.id]);
}
assert.equal(readFileSync(join(D, 'home', 'who'), 'utf8').trim(), 'main@x.com');
// This Mac signed in as someone else since the last look: that account is the primary now, so it is not added again.
writeFileSync(join(D, 'home', 'who'), 'third@x.com');
s = await signIn('third@x.com');
assert.match(s.signIn!.error!, /primary/); assert.equal(s.list.length, 2);
writeFileSync(join(D, 'home', 'who'), 'main@x.com');
a.startSignIn(null); a.cancelSignIn();
assert.equal(a.accountsState().signIn, null);
await until(() => readdirSync(u.accountsDir).length === 1, 'the cancelled profile deleted'); assert.deepEqual(readdirSync(u.accountsDir), [two.id]);
// The MCP servers added for a folder later come along; a file Claude Code is just writing is left alone.
const macJson = JSON.parse(readFileSync(process.env.LAZYWHALE_CLAUDE_JSON!, 'utf8')) as { projects: Record<string, object> };
macJson.projects['/a/repo'] = { ...macJson.projects['/a/repo'], mcpServers: { db: { command: 'x' } } };
writeFileSync(process.env.LAZYWHALE_CLAUDE_JSON!, JSON.stringify(macJson));
a.prepareProfile(two.id);
assert.deepEqual((JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')) as { projects: unknown }).projects, { '/a/repo': { hasTrustDialogAccepted: true, allowedTools: ['x'], mcpServers: { db: { command: 'x' } } } });
const whole = readFileSync(join(dir, '.claude.json'), 'utf8');
writeFileSync(join(dir, '.claude.json'), whole.slice(0, 20)); a.prepareProfile(two.id);
assert.equal(readFileSync(join(dir, '.claude.json'), 'utf8'), whole.slice(0, 20)); writeFileSync(join(dir, '.claude.json'), whole);
step('7. an open page follows the sign-in without a refresh');
step('3. an account is added with its own login; the wrong one is refused');

setSettings({ accounts: { off: ['second@x.com'] } as never });
assert.equal(a.accountsState().choice?.kind === 'use' && a.accountsState().choice!.kind === 'use' && (a.accountsState().choice as { id: string }).id, 'mac');
setSettings({ accounts: { off: [], switchAt: 90, pauseAt: 85 } as never });
assert.deepEqual(getSettings().accounts, { mode: 'auto', manual: '', strategy: 'save-primary', off: [], switchAt: 90, pauseAt: 90 });
// This Mac signs in as the added account: one quota, so only the primary is used, and the old readings are dropped.
writeFileSync(join(D, 'home', 'who'), 'second@x.com');
s = await a.checkAccounts();
assert.deepEqual([s.list[0]!.email, s.list[0]!.five, s.list[1]!.on, (s.choice as { id: string }).id], ['second@x.com', null, false, 'mac']);
writeFileSync(join(D, 'home', 'who'), 'main@x.com');
s = await a.checkAccounts();
assert.deepEqual([s.list[0]!.email, s.list[1]!.on], ['main@x.com', true]);
s = await signIn('second@x.com', two.id);
assert.equal(s.signIn, null); assert.equal(s.list[1]!.id, two.id); assert.equal(s.list[1]!.signedIn, true);
s = await signIn('other@x.com', two.id);
assert.match(s.signIn!.error!, /is not second@x\.com/); assert.equal(s.list[1]!.signedIn, false); assert.ok(existsSync(dir));
s = await signIn('second@x.com');
assert.match(s.signIn!.error!, /already added.*Sign in again/); assert.equal(s.list.length, 2, 'signed out, it is still the same account');
setSettings({ accounts: { mode: 'manual', manual: two.id } as never });
a.useForTasks('mac', false); a.useForTasks(two.id, false);
assert.deepEqual(getSettings().accounts.off, ['main@x.com', 'second@x.com']);
a.useForTasks('mac', true);
let there = false;
s = await a.removeAccount(two.id, async (id) => { there = id === two.id && existsSync(dir) && a.accountsState().list.length === 1; });
assert.ok(there, 'its sessions move while its login is still there, and none starts on it any more');
assert.deepEqual(getSettings().accounts.off, [], 'added again, it starts enabled');
assert.equal(s.list.length, 1); assert.ok(!existsSync(dir));
assert.equal(plain('back to one account, picked by hand before'), 1);
setSettings({ accounts: { mode: 'auto', manual: '' } as never });
assert.equal(readFileSync(join(home, 'projects', 'p', 'c.jsonl'), 'utf8'), 'a conversation');
assert.equal(readFileSync(join(D, 'home', 'who'), 'utf8').trim(), 'main@x.com');
assert.ok(!existsSync(join(D, 'unexpected')), 'claude was only asked to sign in and for its status');
assert.ok(forgot.length >= 2 && !forgot.includes('mac'), 'only added profiles lost their login');
step('4. sign in again, turn off, remove');

// 8. Another account as the primary.
const { run } = await import('../../src/sh.ts');
const ran = async () => { await run(process.env.LAZYWHALE_CLAUDE!, ['-p', 'x']); return readFileSync(join(D, 'runs'), 'utf8').trim().split('\n').at(-1)!; };
process.env.ANTHROPIC_API_KEY = 'not-a-key';
assert.match(await ran(), /^none none /, 'the Mac login: the environment as before');
s = await signIn('second@x.com');
const b = s.list[1]!, bDir = a.profileDir(b.id);
assert.deepEqual([b.primary, b.mac, s.list[0]!.mac], [false, false, true]);
writeFileSync(join(bDir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'second@x.com' } }));
await assert.rejects(a.makePrimary('nope0000'), /Unknown/);
rmSync(join(bDir, 'who'));
await assert.rejects(a.makePrimary(b.id), /not signed in/);
assert.equal(a.primaryId(), 'mac', 'a signed-out account does not become the primary');
writeFileSync(join(bDir, 'who'), 'second@x.com');
await a.checkAccounts();
kv.set('claude.usage', { usedPct: 91 });
s = await a.makePrimary(b.id);
assert.deepEqual(s.list.map((x) => [x.email, x.primary, x.mac, x.on]), [['second@x.com', true, false, true], ['main@x.com', false, true, true]]);
assert.deepEqual(page!.list.map((x) => x.primary), [true, false], 'an open page is told');
assert.equal(kv.get('claude.usage'), null, 'the top bar does not show the last primary\'s use');
assert.equal((s.choice as { id: string }).id, 'mac', 'the Mac login is used first now, the new primary is spared');
assert.equal(await ran(), `${bDir} ${join(bDir, 'anthropic')} nokey`, 'background runs use its login and no other');
assert.equal(a.accountsState().list[0]!.five?.usedPct, 44, 'and their use counts for it');
await assert.rejects(a.removeAccount(b.id), /primary/);
assert.ok(existsSync(bDir));
assert.equal((await a.removeAccount('mac')).list.length, 2, 'the Mac login is not LazyWhale\'s to remove');
setSettings({ accounts: { off: ['main@x.com'] } as never });
assert.equal((a.accountsState().choice as { id: string }).id, b.id, 'the Mac login can be turned off for tasks');
setSettings({ accounts: { off: [] } as never });
// Signed out later: it stays the primary, says so, and can be signed in again; nothing falls back to the Mac's login unseen.
rmSync(join(bDir, 'who'));
s = await a.checkAccounts();
assert.deepEqual([s.list[0]!.id, s.list[0]!.signedIn], [b.id, false]);
assert.match(await ran(), new RegExp(`^${bDir} `));
s = await signIn('second@x.com', b.id);
assert.deepEqual([s.signIn, s.list[0]!.primary, s.list[0]!.signedIn], [null, true, true]);
// This Mac signs in as the primary too: one quota, counted once.
writeFileSync(join(D, 'home', 'who'), 'second@x.com');
s = await a.checkAccounts();
assert.deepEqual([s.list[0]!.id, s.list[1]!.on, (s.choice as { id: string }).id], [b.id, false, b.id]);
writeFileSync(join(D, 'home', 'who'), 'main@x.com');
await a.checkAccounts();
s = await a.makePrimary('mac');
assert.deepEqual(s.list.map((x) => [x.id, x.primary]), [['mac', true], [b.id, false]]);
assert.match(await ran(), /^none none /);
s = await a.removeAccount(b.id);
assert.equal(s.list.length, 1);
step('8. another account as the primary, and back');

// 9. A new account shows its usage before a task runs on it; what a cut-off sign-in left behind goes.
a.outsideAccounts.probe = async (id) => { asked.push(id); return probe(id); };
asked.length = 0;
s = await signIn('second@x.com');
const n = s.list[1]!;
await until(() => a.accountsState().list[1]!.five?.usedPct === 44, 'the first reading');
assert.deepEqual(page!.list[1]!.five, a.accountsState().list[1]!.five, 'an open page is told');
assert.equal(readFileSync(join(D, 'runs'), 'utf8').trim().split('\n').at(-1), `${a.profileDir(n.id)} ${join(a.profileDir(n.id), 'anthropic')} nokey`, 'on its own login');
await a.readMissingUsage(Date.now() + 2 * 3_600_000);
assert.deepEqual(asked, [n.id], 'one with a reading is not asked again');
u.forgetUsage(n.id); a.outsideAccounts.probe = async (id) => { asked.push(id); return ''; };
await a.readMissingUsage();
assert.equal(asked.length, 1, 'at most once an hour');
setSettings({ accounts: { off: ['second@x.com'] } as never });
await a.readMissingUsage(Date.now() + 2 * 3_600_000);
assert.equal(asked.length, 1, 'one that is off is left alone');
setSettings({ accounts: { off: [] } as never });
await a.readMissingUsage(Date.now() + 2 * 3_600_000);
assert.equal(asked.length, 2);
u.noteUsage(n.id, { five: { usedPct: 100, resetsAt: null }, week: null });
await a.readMissingUsage(Date.now() + 4 * 3_600_000);
assert.equal(asked.length, 3, 'used up with no word on when that ends: asked again, or it would never be used');
u.forgetUsage(n.id);
mkdirSync(join(u.accountsDir, '0badc0de')); mkdirSync(join(u.accountsDir, 'not-a-profile'));
await a.dropLeftovers();
assert.deepEqual(readdirSync(u.accountsDir).sort(), [n.id, 'not-a-profile'].sort());
const env = { CLAUDE_CONFIG_DIR: a.profileDir(n.id), ANTHROPIC_CONFIG_DIR: 'x', HOME: 'h' }, his = { CLAUDE_CONFIG_DIR: '/Users/x/.claude-work' };
const { dropInheritedProfile } = await import('../../src/config.ts');
dropInheritedProfile(env); dropInheritedProfile(his);
assert.deepEqual([env, his], [{ HOME: 'h' }, { CLAUDE_CONFIG_DIR: '/Users/x/.claude-work' }], 'LazyWhale restarted from a task on an added account');
step('9. a new account shows its usage at once; leftovers are dropped');

// 10. A login that runs out.
const x = await import('../../src/core/loginExpiry.ts');
const { loginLeft, loginSpan, LOGIN_SOON } = await import('@ws/shared');
const H = 36e5, DAY = 24 * H, noon = new Date(2027, 0, 4, 12).getTime(), iso = (t: number) => new Date(t).toISOString();
const left = (ms: number | null, signedIn = true) => loginLeft({ signedIn, expiresAt: ms === null ? null : iso(noon + ms) }, noon);
assert.deepEqual([left(null), left(LOGIN_SOON + 1), left(LOGIN_SOON), left(-1), left(-1, false), left(DAY, false), left(4 * DAY, false), left(null, false)], [null, null, LOGIN_SOON, -1, -1, 0, null, null], 'signed out by hand before its date is not "run out"');
assert.deepEqual([loginSpan(4.6 * DAY), loginSpan(DAY), loginSpan(DAY - 1), loginSpan(10 * 60e3)], [{ n: 5, unit: 'day' }, { n: 1, unit: 'day' }, { n: 24, unit: 'hour' }, { n: 1, unit: 'hour' }]);
const until$ = (dir: string, t: number | null) => writeFileSync(join(dir, 'who.until'), t === null ? 'null' : JSON.stringify(iso(t)));
const macDir = join(D, 'home'), nDir = a.profileDir(n.id);
const told: string[] = [];
const remind = async (t: number) => { told.length = 0; await x.remindLogins(t, async (note) => { assert.deepEqual(note.link, { page: 'settings', section: 'accounts' }); told.push(note.body); }); return told.length; };
const cards = (t: number) => x.loginCards(t).map((c) => [c.meta!.account, c.meta!.urgent]);
until$(macDir, noon + 20 * DAY); until$(nDir, noon + 5 * DAY + H);
await a.checkAccounts();
assert.deepEqual([await remind(noon), cards(noon)], [0, []], 'nothing is said while there is time');
assert.deepEqual(a.accountsState().list.map((l) => l.expiresAt), [iso(noon + 20 * DAY), iso(noon + 5 * DAY + H)]);
assert.equal(await remind(noon + 14 * H), 0, 'at 2 in the night it waits for the morning');
assert.deepEqual(cards(noon + 14 * H), [[n.id, false]], 'the page has it already');
const day1 = noon + DAY;
assert.equal(await remind(day1), 1); assert.match(told[0]!, /second@x\.com expires within 4 days/);
assert.equal(await remind(day1 + H), 0, 'once a day'); assert.equal(cards(day1).length, 1, 'the card stays until you acknowledge it');
assert.equal(x.loginCards(day1)[0]!.createdAt, x.loginCards(day1 + H)[0]!.createdAt, 'the same card, so an open page is not sent it again');
page = null; x.ackLogin(n.id, day1);
assert.ok(page, 'an open page is told'); assert.deepEqual([cards(day1), cards(day1 + 15 * H)], [[], []], 'not again before the next morning');
assert.equal(await remind(day1 + DAY), 1, 'the next day it is said again'); assert.equal(cards(day1 + DAY).length, 1);
x.ackLogin(n.id, day1 + DAY); assert.equal(await remind(day1 + DAY + H), 0);
// Both at once; the primary's own words; off for tasks = left alone, but not the login your terminal uses.
until$(macDir, day1 + 2 * DAY); await a.checkAccounts();
assert.equal(await remind(day1 + 2 * DAY - 3 * H), 2);
assert.match(told[0]!, /main@x\.com expires within 3 hours/); assert.deepEqual(cards(day1 + 2 * DAY - 3 * H), [['mac', true], [n.id, false]]);
assert.match(x.loginCards(day1 + 2 * DAY - 3 * H)[0]!.body!, /reports.*terminal/);
setSettings({ accounts: { off: ['second@x.com'] } as never });
assert.deepEqual(cards(day1 + 2 * DAY - 3 * H), [['mac', true]]);
setSettings({ accounts: { off: [] } as never });
// Run out: Claude Code says signed out, and the date it had is kept to say why.
rmSync(join(nDir, 'who')); await a.checkAccounts(noon + 5 * DAY);
assert.deepEqual([a.accountsState().list[1]!.signedIn, a.accountsState().list[1]!.expiresAt], [false, iso(noon + 5 * DAY + H)]);
assert.match(x.loginCards(noon + 6 * DAY)[1]!.title, /second@x\.com has run out/);
// Renewed in Settings: gone, and its next time starts afresh.
until$(nDir, noon + 30 * DAY);
assert.equal((await signIn('second@x.com', n.id)).signIn, null);
assert.deepEqual(cards(noon + 6 * DAY), [['mac', true]]);
// This Mac's own login: a failed try does not pass for a renewal, another account is said, the right one ends it.
const logins = () => readFileSync(join(D, 'logins'), 'utf8').trim().split('\n').at(-1);
const folders = readdirSync(u.accountsDir).sort();
s = await signIn('wrong-code', 'mac');
assert.match(s.signIn!.error!, /did not complete/); assert.equal(logins(), 'auth login --email main@x.com');
// Signed out long before the date: ended by hand, so the date says nothing any more.
rmSync(join(macDir, 'who')); until$(macDir, noon + 30 * DAY); writeFileSync(join(macDir, 'who'), 'main@x.com'); await a.checkAccounts(noon);
rmSync(join(macDir, 'who')); assert.deepEqual([(await a.checkAccounts(noon)).list[0]!.expiresAt, a.accountsState().list[0]!.signedIn], [null, false]);
s = await signIn('fourth@x.com', 'mac');
assert.match(s.signIn!.error!, /now signed in as fourth@x\.com, not main@x\.com/); assert.equal(s.list[0]!.email, 'fourth@x.com');
until$(macDir, noon + 30 * DAY);
s = await signIn('main@x.com', 'mac');
assert.deepEqual([s.signIn, s.list[0]!.email, s.list[0]!.expiresAt], [null, 'main@x.com', iso(noon + 30 * DAY)]);
assert.equal(logins(), 'auth login --email main@x.com', 'tried again, it still asks for the first one');
assert.deepEqual([readdirSync(u.accountsDir).sort(), cards(noon + 6 * DAY), await remind(noon + 6 * DAY)], [folders, [], 0]);
assert.throws(() => a.startSignIn('nope0000'), /Unknown/);
step('10. a login that runs out: a reminder a day, Acknowledge, and signing in again');
process.exit(0);
