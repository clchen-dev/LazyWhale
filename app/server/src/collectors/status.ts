import { pageStamp } from '../core/pageStamp.ts';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { L } from '../i18n.ts';
import si from 'systeminformation';
import { cpus, loadavg } from 'node:os';
import { getUpdate } from '../update.ts';
import type { Health, Status } from '@ws/shared';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { changed } from '../bus.ts';
import { run } from '../sh.ts';
import { watchHealth } from '../core/contracts.ts';
import { pluginList } from '../core/plugins.ts';
import { rememberAccount } from '../signals/accounts.ts';
import { checkWorkspace } from '../workspace.ts';
import { newlyBroken, readBudget } from '../core/budget.ts';
import { looking } from '../core/viewers.ts';
import { MAC, primaryId, profileDir } from '../core/accountUsage.ts';
import { desktopNotify } from '../notify.ts';
import { autoCount } from '../autoRules.ts';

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

/** Whether this Mac reaches the network and Claude's service. Any HTTP answer counts; nothing about you is sent. */
async function network(): Promise<Health> {
  const started = Date.now();
  try {
    await fetch('https://api.anthropic.com/', { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) });
    return { state: 'ok', text: L(`可以连接 Claude 服务（${Date.now() - started} ms）`, `Claude's service answers (${Date.now() - started} ms)`) };
  } catch { return { state: 'bad', text: L('无法连接 Claude 服务：请检查网络或代理', "Cannot reach Claude's service: check the network or proxy") }; }
}

/** What task sessions need to reach: the network, the workspace repo, and GitHub through gh. */
async function access(): Promise<Status['access']> {
  const [net, gh] = await Promise.all([network(), run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 10_000 })]);
  const out: Status['access'] = [{ name: L('网络', 'Network'), of: 'network', own: true, health: net }];
  // The workspace repo: without it no task can start (workspace.ts).
  const ws = await checkWorkspace();
  out.push({ name: L('工作区仓库', 'Workspace repo'), of: 'github', health: ws.problem ? { state: 'bad', text: ws.problem } : { state: 'ok', text: [`${ws.repo.replace(config.home, '~')} @ ${ws.base}`, ...ws.warnings].join('\n') } });
  if (gh.code === 0) rememberAccount('github', 'gh', gh.stdout.trim());
  out.push({ name: 'GitHub', of: 'github', own: true, health: gh.code === 0 ? { state: 'ok', text: gh.stdout.trim() } : { state: watchHealth().some((h) => h.source === 'github' && h.state !== 'off') ? 'bad' : 'unknown', text: L('未登录。需要用到 GitHub 时，请在终端运行 gh auth login', 'Not signed in. To work with GitHub, run gh auth login in a terminal') } });
  return out;
}

/** The message watchers (plugins/watchers/hub.ts): when each last looked, and whether it works. */
export function watcherRows(): Status['access'] {
  const out: Status['access'] = [];
  // The watchers plugin failed to start: no source reports, so say so here (bad), not "nothing to show".
  const plugin = pluginList().find((p) => p.id === 'watchers');
  if (plugin?.state === 'failed') {
    out.push({ name: L('消息监听', 'Message watchers'), health: { state: 'bad', text: L(`启动失败：${plugin.error ?? '未说明原因'}。目前没有监听 Slack、邮件、Jira、GitHub 和 Confluence。`, `Failed to start: ${plugin.error ?? 'no reason given'}. Nothing watches Slack, Gmail, Jira, GitHub or Confluence.`) } });
    return out;
  }
  // The claude.ai connectors the watchers read through (signals/connectors.ts), once each: one missing or signed out is
  // bad, with where to fix it.
  const conns = new Map(watchHealth().filter((h) => h.state !== 'off' && h.connector).map((h) => [h.connector!.id, h.connector!]));
  for (const c of conns.values()) {
    const fix = [c.fixUrl, c.fixCommand].filter(Boolean).join('\n');
    out.push({ name: `${c.label} connector`, of: c.id, own: true, health: { state: c.state === 'ok' ? 'ok' : c.state === 'unknown' || c.state === 'failed' ? 'unknown' : 'bad', text: c.state === 'ok' ? L(`已连接${c.server ? `（${c.server}）` : ''}`, `Connected${c.server ? ` (${c.server})` : ''}`) : fix ? `${c.text}\n${fix}` : c.text, link: c.fixUrl } });
  }
  for (const h of watchHealth()) {
    // A source whose connector is missing already shows as that connector, above.
    if (h.state === 'off' || h.connector?.state === 'missing' || h.connector?.state === 'auth') continue;
    // Slack has two looks: what is sent to you, and the channels read in full.
    const short = h.source === 'slack' ? L('消息（私信、@你）', 'Messages (DM, @you)') : h.source === 'channels' ? L('频道消息', 'Channel messages') : undefined;
    const label = short ? `Slack · ${short}` : L(`${h.label} 消息`, `${h.label} messages`);
    const of = h.source === 'channels' ? 'slack' : h.source === 'jira' || h.source === 'confluence' ? 'atlassian' : h.source;
    const at = h.lastOkAt ? h.lastOkAt.slice(11, 16) : null;
    out.push({ name: label, of, ...(short ? { short } : {}), health: h.state === 'starting' ? { state: 'unknown', text: L('尚未检查', 'Not checked yet') }
      : h.state === 'ok' ? { state: 'ok', text: L(`${at} UTC 检查过`, `Checked at ${at} UTC`) }
        : { state: h.state === 'down' ? 'bad' : 'unknown', text: `${h.error ?? L('出错', 'Error')}${h.state === 'retrying' ? L('（重试中）', ' (retrying)') : ''}` } });
  }
  return out;
}

const BUDGET_NAME: Record<string, [string, string]> = {
  cpu: ['CPU', 'CPU'], rss: ['内存', 'memory'], loop: ['事件循环延迟', 'event-loop delay'], snapshot: ['页面快照', 'page snapshot'],
  push: ['实时更新', 'live updates'], llm: ['后台模型调用', 'background model calls'], children: ['子进程', 'child processes'], db: ['数据库', 'database'],
};

// The access checks (GitHub over the network, the workspace repo) every 10 minutes, or every minute while one of
// them is failing, so a fix shows quickly. The watchers' own health comes from memory and is always fresh.
let accessMemo: { at: number; list: Status['access'] } | null = null;
async function accessCached(at = Date.now()): Promise<Status['access']> {
  const bad = accessMemo?.list.some((x) => x.health.state !== 'ok');
  if (!accessMemo || at - accessMemo.at >= (bad ? 60_000 : 10 * 60_000)) accessMemo = { at, list: await access() };
  return withWatchers(accessMemo.list);
}
const withWatchers = (fixed: Status['access']) => [...fixed, ...watcherRows()];

let lastRun = 0;
/** Every minute while a LazyWhale page is visible; every 10 minutes while nobody looks (core/viewers.ts). */
export async function collectStatus(force = false) {
  if (!force && !looking() && Date.now() - lastRun < 10 * 60_000) return;
  lastRun = Date.now();
  const [m, a, budget] = await Promise.all([machine().catch(() => null), accessCached(), readBudget()]);
  // A budget over its limit for 10 minutes: one notification a day for it; /machine shows the readings.
  for (const r of newlyBroken(budget)) {
    const [zh, en] = BUDGET_NAME[r.id] ?? [r.id, r.id];
    void desktopNotify({ title: 'LazyWhale', subtitle: L('超出资源预算', 'Over its budget'), body: L(`${zh}：${r.value}${r.unit}（上限 ${r.limit}${r.unit}），已经超过 10 分钟。`, `${en}: ${r.value}${r.unit} (limit ${r.limit}${r.unit}) for over 10 minutes.`), tag: `lazywhale-budget-${r.id}`, link: { page: 'machine' } });
  }
  const status: Status = {
    access: a, machine: m, budget,
    claudeUsage: ((u) => (u ? { ...u, account: claudeAccount() } : null))(kv.get<Status['claudeUsage']>('claude.usage') ?? null),
    auto: autoCount(),
    ...(config.observe ? { observe: true } : {}),
    updatedAt: new Date().toISOString(),
  };
  kv.set('status', status);
  changed('status');
}

export const getStatus = (): Status => ({ ...(kv.get<Status>('status') ?? { access: [], machine: null, claudeUsage: null, updatedAt: new Date(0).toISOString() }), auto: autoCount(), page: pageStamp, update: getUpdate() });
