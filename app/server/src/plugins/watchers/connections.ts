import type { AppConnect, AppConnection, ConnectionTest, ConnectorHealth, SignalSource, WatchHealth } from '@ws/shared';
import { connectorOn, whoAt } from '../../core/appConnectors.ts';
import { boxAddress, isBox } from '../../core/mailbox.ts';
import { config } from '../../config.ts';
import { L } from '../../i18n.ts';
import { getSettings } from '../../settings.ts';
import { accountOf, rememberAccount } from '../../signals/accounts.ts';
import { checkConnectors, type ConnectorId } from '../../signals/connectors.ts';
import { via as jiraVia } from '../../signals/jira.ts';
import { slackViaApi } from '../../signals/slackApi.ts';

/*
 * The Connections page: one row per app, made from the watchers' health and the connector checks,
 * and a test that asks the app itself. It only reads; the ways to connect are the ones the readers use (app/server/src/signals).
 */

type Via = AppConnection['via']['kind'];
interface App {
  id: SignalSource;
  name: string;
  via(): Promise<Via>;
  /** The claude.ai connector it is read through when `via` says claude. */
  connector?: ConnectorId;
  /** A plugin reads it (plugins/<id>). */
  plugin?: true;
  reads(): string[];
  /** The user connects it on the page, with an address and a code. */
  connect?(): AppConnect;
  /** Asks the app who we are there, without Claude. Throws with the reason. */
  whoami?(signal: AbortSignal): Promise<string>;
}

const atlassianVia = async (): Promise<Via> => ((await jiraVia()) === 'api' ? 'token' : 'claude');
const APPS: App[] = [
  {
    id: 'github', name: 'GitHub', plugin: true, via: async () => 'gh',
    reads: () => [L('请你评审的 PR', 'Pull requests that ask for your review'), L('提到你、指派给你的内容，以及你自己 PR 上的动态', 'Mentions, assignments and activity on your own pull requests')],
    whoami: (signal) => whoAt('github', signal),
  },
  {
    id: 'slack', name: 'Slack', plugin: true, connector: 'slack', via: async () => ((await slackViaApi()) ? 'token' : 'claude'),
    reads: () => [L('发给你的私信和 @你的消息', 'Direct messages and mentions of you'),
      ...(config.signals.slackChannels.length ? [L(`${config.signals.slackChannels.length} 个关注的频道`, `${config.signals.slackChannels.length} watched ${config.signals.slackChannels.length === 1 ? 'channel' : 'channels'}`)] : [])],
    whoami: (signal) => whoAt('slack', signal),
  },
  { id: 'gmail', name: 'Gmail', plugin: true, connector: 'gmail', via: async () => 'claude', reads: () => [L('需要你查看或回复的邮件', 'Mail that needs you to read or answer it')] },
  {
    id: 'mygmail', get name() { return L('个人 Gmail', 'Personal Gmail'); }, plugin: true, via: async () => 'code',
    reads: () => [L('收件箱中需要你查看或回复的邮件，不含推广、社交和自动发送的邮件', 'Mail in the inbox that needs you to read or answer it; not promotions, social or automatic mail')],
    connect: () => ({
      example: 'name@gmail.com', code: L('应用专用密码', 'App password'), url: 'https://myaccount.google.com/apppasswords',
      steps: [L('Google 账号需要先开启两步验证。', 'Your Google account needs 2-Step Verification on.'), L('打开应用专用密码页面，新建一个，名称任意。', 'Open the app passwords page and make a new one, with any name.'), L('将得到的 16 位密码填在下方。它不是你的 Google 密码，随时可以在同一页面删除。', 'Put the 16 letters it shows in below. It is not your Google password, and you can delete it on the same page at any time.')],
    }),
    whoami: (signal) => whoAt('mygmail', signal),
  },
  {
    id: 'qqmail', get name() { return L('QQ 邮箱', 'QQ Mail'); }, plugin: true, via: async () => 'code',
    reads: () => [L('收件箱中需要你查看或回复的邮件，不含自动发送的邮件', 'Mail in the inbox that needs you to read or answer it; not automatic mail')],
    connect: () => ({
      example: 'name@qq.com', code: L('授权码', 'Authorization code'), url: 'https://mail.qq.com/',
      steps: [L('登录网页版 QQ 邮箱，进入 设置 → 账号与安全 → 安全设置。', 'Sign in to QQ Mail on the web and go to 设置 → 账号与安全 → 安全设置 (Settings, Account and security).'), L('开启 POP3/IMAP/SMTP 服务，生成授权码。', 'Turn on the POP3/IMAP/SMTP service (开启) and make an authorization code (生成授权码).'), L('将授权码填在下方。它不是你的 QQ 密码；修改 QQ 密码后需要重新生成。', 'Put the code in below. It is not your QQ password; after a change of the QQ password you need a new one.')],
    }),
    whoami: (signal) => whoAt('qqmail', signal),
  },
  {
    id: 'jira', name: 'Jira', plugin: true, connector: 'atlassian', via: atlassianVia,
    reads: () => [L('指派给你的工单及其变化', 'Tickets assigned to you and what changes on them'), L('提到你的评论', 'Comments that mention you')],
    whoami: (signal) => whoAt('jira', signal),
  },
  {
    id: 'confluence', name: 'Confluence', plugin: true, connector: 'atlassian', via: atlassianVia,
    reads: () => [L('提到你的页面和评论', 'Pages and comments that mention you')],
    whoami: (signal) => whoAt('confluence', signal),
  },
];
export const isApp = (id: string): id is SignalSource => APPS.some((a) => a.id === id);

const VIA: Record<Via, () => string> = {
  gh: () => L('使用这台 Mac 上已登录的 gh', "This Mac's own gh login"),
  token: () => L('使用 API token 直接连接', 'An API token, directly'),
  claude: () => L('通过 Claude 连接', 'Through Claude'),
  code: () => L('直接连接邮箱，只读', 'The mailbox itself, read only'),
};
/** What gh says when nobody is signed in. */
const NO_GH = /gh auth login|not logged in/i;
const sourcesOf = (id: SignalSource) => (id === 'slack' ? ['slack', 'channels'] : [id]);

/** One app's row from what is known about it. `health`: every watcher's. */
export function rowOf(app: Pick<App, 'id' | 'name' | 'reads'>, via: Via, health: WatchHealth[], o: { pluginOff?: boolean; on: boolean; account: string | null; connect?: AppConnect | null; connected?: boolean }): AppConnection {
  const mine = health.filter((h) => sourcesOf(app.id).includes(h.source) && h.state !== 'off');
  const conn: ConnectorHealth | null = via === 'claude' ? mine.find((h) => h.connector)?.connector ?? null : null;
  const down = mine.find((h) => h.state === 'down'), retrying = mine.find((h) => h.state === 'retrying'), note = mine.find((h) => h.error);
  const signedOut = conn?.state === 'auth' || (via === 'gh' && NO_GH.test((down ?? retrying)?.error ?? ''));
  const state: AppConnection['state'] = o.pluginOff ? 'off' : o.connected === false ? 'none' : !o.on ? 'paused' : signedOut || conn?.state === 'missing' || down ? 'bad' : retrying ? 'retrying' : mine.some((h) => h.lastOkAt) ? 'ok' : 'starting';
  const live = state !== 'off' && state !== 'paused' && state !== 'none';
  const raw = !live ? null : conn && (conn.state === 'missing' || conn.state === 'auth') ? conn.text : (down ?? retrying ?? note)?.error ?? null;
  const plain = state === 'off' ? L('它的插件已关闭，请在 设置 → 插件 中开启', 'Its plugin is off; turn it on in Settings → Plugins') : !live ? null
    : signedOut ? L('未登录，或登录已过期', 'Not signed in, or the login ran out')
      : conn?.state === 'missing' ? L('尚未在 Claude 中添加这个应用', 'This app is not added in Claude yet')
        : state === 'bad' ? L('无法连接，正在持续重试', 'Cannot reach it; still trying')
          : state === 'retrying' ? L('上次读取失败，稍后重试', 'The last look failed; it tries again soon') : raw;
  const broken = state === 'bad' || state === 'retrying';
  const ok = (live ? mine : health.filter((h) => sourcesOf(app.id).includes(h.source))).map((h) => h.lastOkAt).filter((x): x is string => !!x).sort();
  return {
    id: app.id, name: app.name, state, account: o.account, via: { kind: via, text: VIA[via]() }, text: plain, detail: raw === plain ? null : raw,
    fixUrl: broken ? conn?.fixUrl ?? null : null,
    fixCommand: broken ? conn?.fixCommand ?? (via === 'gh' && signedOut ? 'gh auth login' : null) : null,
    // Slack is as fresh as its older look.
    lastOkAt: state === 'none' ? null : ok[0] ?? null, connect: o.connect ?? null, reads: app.reads(),
    looks: mine.map((h) => ({ source: h.source, label: h.label, running: h.running, lastOkAt: h.lastOkAt, nextAt: h.nextAt, everyMs: h.everyMs, minMs: h.minMs ?? null, maxMs: h.maxMs ?? null })),
  };
}

export async function listConnections(health: WatchHealth[]): Promise<AppConnection[]> {
  const channels = getSettings().channels ?? {};
  return Promise.all(APPS.map(async (a) => {
    const via = await a.via(), box = isBox(a.id) ? { account: boxAddress(a.id), connected: !!boxAddress(a.id), connect: a.connect!() } : null;
    return rowOf(a, via, health, { pluginOff: !!a.plugin && !connectorOn(a.id), on: channels[a.id] !== false, account: accountOf(a.id, via), ...box });
  }));
}

/** Asks the app itself whether we are signed in, and as whom. Never throws: a reason is an answer. */
export async function testConnection(id: SignalSource, by: { check: typeof checkConnectors; whoami?: App['whoami'] } = { check: checkConnectors }): Promise<ConnectionTest> {
  const app = APPS.find((a) => a.id === id)!;
  try {
    const via = await app.via();
    if (via === 'claude') {
      const c = (await by.check([app.connector!]))[app.connector!]!;
      return { ok: c.state === 'ok', text: c.text, account: null };
    }
    const account = await (by.whoami ?? app.whoami!)(AbortSignal.timeout(20_000));
    rememberAccount(id, via, account);
    return { ok: true, text: L(`连接正常，账号是 ${account}`, `Connected as ${account}`), account };
  } catch (e) {
    const why = (e as Error).message;
    return { ok: false, text: NO_GH.test(why) ? L('未登录：请在终端运行 gh auth login', 'Not signed in: run gh auth login in a terminal') : why, account: null };
  }
}
