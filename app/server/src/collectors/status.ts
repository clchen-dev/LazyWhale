import type { Text } from '@lazywhale/language';
import { appOf, partOf } from '../core/connectorList.ts';
import { pageStamp } from '../core/pageStamp.ts';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tr, pick } from '../i18n.ts';
import { every } from '../languages.ts';
import si from 'systeminformation';
import { cpus, loadavg } from 'node:os';
import { getUpdate } from '../update.ts';
import type { Health, Status, WatchHealth } from '@ws/shared';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { changed } from '../bus.ts';
import { run } from '../sh.ts';
import { checkNow, watchHealth } from '../core/contracts.ts';
import { pluginList } from '../core/plugins.ts';
import { accountOf, rememberAccount } from '../signals/accounts.ts';
import { checkWorkspace } from '../workspace.ts';
import { newlyBroken, readBudget } from '../core/budget.ts';
import { looking } from '../core/viewers.ts';
import { reach, reachKey } from '../core/reach.ts';
import { MAC, primaryId, profileDir } from '../core/accountUsage.ts';
import { desktopNotify } from '../notify.ts';
import { autoCount } from '../autoRules.ts';
import { permissionLevel } from '../settings.ts';

async function machine(): Promise<Status['machine']> {
  const [mem, fs, load, ps] = await Promise.all([si.mem(), si.fsSize(), si.currentLoad(), run('pgrep', ['-x', 'claude'])]);
  const data = fs.find((f) => f.mount === '/System/Volumes/Data') ?? fs.find((f) => f.mount === '/');
  return {
    cpuPct: Math.round(load.currentLoad),
    memUsedPct: Math.round(((mem.total - mem.available) / mem.total) * 100),
    memTotalGb: Math.round(mem.total / 2 ** 30),
    // The data volume. On APFS its size is the whole container's, so free and total match what df shows for it.
    diskFreeGb: data ? Math.round(data.available / 2 ** 30) : 0,
    diskTotalGb: data ? Math.round(data.size / 2 ** 30) : 0,
    claudeProcs: ps.stdout.split('\n').filter(Boolean).length,
    load: Math.round(loadavg()[0]! * 10) / 10, cores: cpus().length, swapGb: Math.round((mem.swapused / 2 ** 30) * 10) / 10,
  };
}

/**
 * Which Claude account the sessions here use: the name fields Claude Code keeps in its own config file (.claude.json in
 * CLAUDE_CONFIG_DIR, or in the home folder). Only those three fields are read; the sign-in itself is not in that file.
 * Read again at most once a minute.
 */
let accountMemo: { at: number; of: string; value: NonNullable<Status['claudeUsage']>['account'] } | null = null;
function claudeAccount(): NonNullable<Status['claudeUsage']>['account'] {
  const of = primaryId();
  if (accountMemo && accountMemo.of === of && Date.now() - accountMemo.at < 60_000) return accountMemo.value;
  let value: NonNullable<Status['claudeUsage']>['account'] = null;
  try {
    const file = of !== MAC ? join(profileDir(of), '.claude.json') : process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : join(homedir(), '.claude.json');
    const a = (JSON.parse(readFileSync(file, 'utf8')) as { oauthAccount?: { displayName?: string; emailAddress?: string; organizationName?: string } }).oauthAccount;
    if (a) value = { name: a.displayName ?? null, email: a.emailAddress ?? null, org: a.organizationName ?? null };
  } catch { /* no file, or not signed in: no account line */ }
  accountMemo = { at: Date.now(), of, value };
  return value;
}

/**
 * An app that never worked here is not set up yet, which is no trouble: someone new would start with red lines about GitHub
 * and Slack. The Connectors page says what each still needs. One that worked before and stopped is trouble.
 */
export const neverSetUp = (h: WatchHealth): boolean => !h.lastOkAt;

/** What task sessions need to reach: the internet and the AI services (core/reach.ts), the workspace repo, and GitHub through gh. */
async function access(): Promise<Status['access']> {
  const [net, gh] = await Promise.all([reach(), run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 10_000 })]);
  const out: Status['access'] = [...net];
  // The repo tasks are cut from is named only when no task can start because of it (workspace.ts).
  const ws = await checkWorkspace();
  if (ws.problem) out.push({ name: tr('status.workspaceRepo'), of: 'github', base: true, health: { state: 'bad', text: ws.problem } });
  if (gh.code === 0) {
    rememberAccount('github', 'cli', gh.stdout.trim());
    // Its looks stop when gh is signed out; this is where signing in again shows.
    if (watchHealth().some((h) => h.source === 'github' && h.problem === 'sign-in')) void checkNow('github').catch(() => undefined);
  }
  const used = !!accountOf('github', 'cli') || watchHealth().some((h) => h.source === 'github' && h.lastOkAt);
  if (gh.code === 0 || used) out.push({ name: 'GitHub', of: 'github', own: true, health: gh.code === 0 ? { state: 'ok', text: gh.stdout.trim() } : { state: 'bad', text: tr('status.notLoggedIn') } });
  return out;
}

/** The message watchers (plugins/watchers/hub.ts): when each last looked, and whether it works. */
export function watcherRows(all = watchHealth()): Status['access'] {
  const out: Status['access'] = [];
  // The watchers plugin failed to start: no source reports, so say so here (bad), not "nothing to show".
  const plugin = pluginList().find((p) => p.id === 'watchers');
  if (plugin?.state === 'failed') {
    out.push({ name: tr('status.messageWatchers'), base: true, health: { state: 'bad', text: tr('status.failedToStartOther', { error: plugin.error, hasError: plugin.error != null }) } });
    return out;
  }
  // The claude.ai connectors the watchers read through (signals/connectors.ts), once each: one missing or signed out is
  // bad, with where to fix it.
  const looks = all.filter((h) => h.state !== 'off' && (h.state === 'starting' || !neverSetUp(h)));
  const conns = new Map(looks.filter((h) => h.connector).map((h) => [h.connector!.id, h.connector!]));
  for (const c of conns.values()) {
    const fix = [c.fixUrl, c.fixCommand].filter(Boolean).join('\n');
    out.push({ name: `${c.label} connector`, of: c.id, own: true, health: { state: c.state === 'ok' ? 'ok' : c.state === 'unknown' || c.state === 'failed' ? 'unknown' : 'bad', text: c.state === 'ok' ? tr('status.connectedOther', { server: c.server ? c.server : '', hasServer: !!c.server }) : fix ? `${c.text}\n${fix}` : c.text, link: c.fixUrl } });
  }
  for (const h of looks) {
    // A source whose connector is missing already shows as that connector, above.
    if (h.connector?.state === 'missing' || h.connector?.state === 'auth') continue;
    const part = partOf(h.source), app = part && appOf(part.app);
    // An app with two looks at the same thing (Slack: what is sent to you, and the channels read in full).
    const short = part && app?.parts.some((x) => x.source !== x.id) ? pick(part.title) : undefined;
    const label = short ? `${pick(app!.title)} · ${short}` : tr('status.messages', { label: h.label });
    const of = part?.app ?? h.source;
    const at = h.lastOkAt ? h.lastOkAt.slice(11, 16) : null;
    out.push({ name: label, of, ...(short ? { short } : {}), health: h.state === 'starting' ? { state: 'unknown', text: tr('common.notCheckedYet') }
      : h.state === 'ok' ? { state: 'ok', text: tr('status.checkedAtUtc', { at }) }
        : { state: h.state === 'down' ? 'bad' : 'unknown', text: `${h.error ?? tr('status.error')}${h.state === 'retrying' ? tr('status.retrying') : ''}` } });
  }
  return out;
}

const BUDGET_NAME: Record<string, Text> = {
  cpu: { en: 'CPU' }, rss: every('status.memory'), loop: every('status.eventLoopDelay'), snapshot: every('status.pageSnapshot'),
  push: every('status.liveUpdates'), llm: every('status.backgroundModelCalls'), children: every('status.childProcesses'), db: every('status.database'),
};

// The access checks (GitHub over the network, the workspace repo) every 10 minutes, or every minute while one of
// them is failing, so a fix shows quickly, and at once when the Mac is on another network. The watchers' own health comes from memory and is always fresh.
let accessMemo: { at: number; key: string; list: Status['access'] } | null = null;
async function accessCached(again = false, at = Date.now()): Promise<Status['access']> {
  const key = reachKey();
  const bad = accessMemo?.list.some((x) => x.health.state !== 'ok');
  if (again || !accessMemo || accessMemo.key !== key || at - accessMemo.at >= (bad ? 60_000 : 10 * 60_000)) accessMemo = { at, key, list: await access() };
  return withWatchers(accessMemo.list);
}
const withWatchers = (fixed: Status['access']) => [...fixed, ...watcherRows()];

let lastRun = 0;
/** Every minute while a LazyWhale page is visible; every 10 minutes while nobody looks (core/viewers.ts). */
/** `again`: the user asks to look at the connections now. */
export async function collectStatus(force = false, again = false) {
  if (!force && !looking() && Date.now() - lastRun < 10 * 60_000) return;
  lastRun = Date.now();
  const [m, a, budget] = await Promise.all([machine().catch(() => null), accessCached(again), readBudget()]);
  // A budget over its limit for 10 minutes: one notification a day for it; /machine shows the readings.
  for (const r of newlyBroken(budget)) {
    const name = BUDGET_NAME[r.id] ? pick(BUDGET_NAME[r.id]!) : r.id;
    void desktopNotify({ title: 'LazyWhale', subtitle: tr('status.overItsBudget'), body: tr('status.limitForOver10', { name, value: r.value, unit: r.unit, limit: r.limit }), tag: `lazywhale-budget-${r.id}`, link: { page: 'machine' } });
  }
  const status: Status = {
    access: a, machine: m, budget,
    claudeUsage: ((u) => (u ? { ...u, account: claudeAccount() } : null))(kv.get<Status['claudeUsage']>('claude.usage') ?? null),
    auto: autoCount(), permission: permissionLevel(),
    ...(config.observe ? { observe: true } : {}),
    updatedAt: new Date().toISOString(),
  };
  kv.set('status', status);
  changed('status');
}

export const getStatus = (): Status => ({ ...(kv.get<Status>('status') ?? { access: [], machine: null, claudeUsage: null, updatedAt: new Date(0).toISOString() }), auto: autoCount(), permission: permissionLevel(), page: pageStamp, update: getUpdate() });
