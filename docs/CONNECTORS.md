# 连接器和消息监听

状态：已同意（2027-01-01），第 1–3 步已更新到正式版（2026-12-31）。第 4 步先加哪家。取代 [CONNECTIONS.md](CONNECTIONS.md) 里的页面部分；登录、密钥和审批的规则不变。

## 结论

- 拆成两块：**连接器**只管「有没有连上」，**消息监听**只管「多久看一次、看到了交给谁」。
- 连接器都在 设置 → 连接器 一页里，按类目分组。一次登录可以带来几样东西：Atlassian 有 Jira 和 Confluence。
- 页面顺序：最上面是「网络与工作区」，然后是代码、即时通讯、工作套件、邮箱、设计、其他（`CONNECTOR_CATEGORIES`）。只是没登录的应用用灰色写「未登录」，不标红。消息监听页用同样的顺序，一个连接器一组。
- 每样东西自己声明有没有消息可看。没声明的（如 Figma）就不看。
- 以后每接一家，只加一个插件，不改主程序。

## 现在差在哪

- 读消息的代码已经一家一个插件，这部分留着。
- 名字、连接方式、读什么，还写死在主程序里（`watchers/connections.ts` 的 `APPS`，`shared` 的 `SignalSource`）。加一家要改这些地方。
- 多久看一次由主程序的配置决定，连接器自己不能说。
- Jira 和 Confluence 是两行，其实是同一个登录。
- 「暂停」同时指连接和监听，分不清。

## 页面一：设置 → 连接器

```
连接器                                            [＋ 添加]

即时通讯
  ● Slack        通过 Claude 连接
邮箱
  ● Gmail        通过 Claude 连接
  ○ 个人 Gmail   未连接                              [连接]
  ○ QQ 邮箱      未连接                              [连接]
工作套件
  ● Atlassian    Jira · Confluence
代码
  ● GitHub       your-name
自己添加的
  ● Figma        12 个工具，4 个已放行

还不支持：飞书、钉钉、Outlook、Google 日历
```

- 每行：状态、名字、账号、带来哪几样。点开：连接方式、测试、重新连接、断开。
- 还没做的只在最下面列一行名字，不放按钮。
- 「自己添加的」就是现在粘贴 MCP 链接加的工具，审批规则不变。
- 左栏「更多」里的「连接」去掉；左下角状态里的「去修复」改到这一页。

## 页面二：设置 → 插件 → 消息监听

现在的「消息」插件改成它，可以整个关掉。

```
消息监听                                             [开]
  Slack 私信和 @你       自动（2–10 分钟）            [开]
  Slack 关注的频道       自动（10–30 分钟）           [开]
  Gmail                  15 分钟                      [开]
  Jira                   自动                         [开]
  GitHub                 自动                         [关]
```

（时间是举例。）

- 每行可选：自动、5、15、30、60 分钟。默认自动：连接器有建议就按建议，没有就用懒鲸的默认值。
- 不能比连接器规定的最短间隔更快。
- 关掉一行只是不看新消息，连接还在，任务照样能用。
- 收到之后和现在一样：进收件箱，判断要不要告诉你，再交给主会话。

## 接口

插件在清单里声明，页面照着画：

```ts
connectors: [{
  id: 'atlassian', title: 'Atlassian', category: 'work',   // chat | mail | work | code | design | other
  signIn: ['claude', 'token'],                             // 也可以是 oauth | code | cli
  parts: [
    { id: 'jira', title: 'Jira', reads: [...], watch: { every: [5, 30], atLeast: 2 } },   // 分钟
    { id: 'confluence', title: 'Confluence', reads: [...], watch: {} },                   // 用懒鲸的默认值
  ],
}]
```

没有 `watch` 的部分就是没有消息可看。插件的代码只实现两个函数：

| 函数 | 做什么 |
|---|---|
| `test()` | 返回账号名，或连不上的原因 |
| `look(state, signal)` | 从上次的位置往后读，返回新消息和新位置。只读。每个部分各提供一个 |

分工：

| 连接器 | 消息监听 |
|---|---|
| 怎么登录、是谁 | 什么时候看、同时最多看几个 |
| 怎么读新消息 | 去重、记住看到哪里 |
| 建议间隔、最短间隔 | 用户选的间隔、失败后越等越久 |
| 被限流时说要等多久（新增） | 按它说的时间再来 |
| 登录失效（新增，单独一种错误） | 停下来，请用户重新登录，不反复试 |

写操作不在接口里，仍然走审批门。密钥存放的规则不变。

读不到时，插件用两种错误说明原因（SDK 0.1.6），其他错误都按普通失败处理，越等越久：

| 错误 | 懒鲸怎么做 |
|---|---|
| `new RateLimited(说明, 秒数)` | 到时间再来。不算失败，不提醒；重启、点「立即检查」、改间隔都不会提前 |
| `new SignInNeeded(说明)` | 马上停下，提醒一次（从没连上过的不提醒）。重新登录、点「测试」通过、点「立即检查」、关掉再打开，都会让它继续；重启后也会试一次 |

**还缺设置时**（SDK 0.1.10）：Slack 要成员 ID、Gmail 要邮箱地址才能读。清单里写 `setup: [{ key, title, steps, example, pattern }]`，连接器页就显示「还需设置」，在那一行里直接填：

- 只有「消息监听」要读它时才需要：没开监听的仍显示「已连接」，任务照样能用，点开可以先填。
- 没填之前不去读，不算失败，也不提醒。先要连接或登录的，仍然先说连接或登录。
- 粘贴整个链接也行，`pattern` 会取出其中的 ID；格式不对就不保存，并给出示例。
- 页面上填的优先于配置文件（`settings.filled`）；保存后马上读一次，不用重启。之后点「更换」可以改。
- 只有 `me.email` 和 `me.slackUserId` 可以这样问（`app/server/src/core/filledIn.ts`）。密钥不能放在这里。
- 电脑上没有 `gh` 时，GitHub 那一行也是「还需设置」，带安装页的链接和登录命令。

几条规则：

- 两个插件可以合成一行：第二个插件写同一个 `id`，只加自己的 `parts`，不写 `title`（Jira 和 Confluence 就是这样）。写了 `title` 会被当作重名而拒绝。
- 间隔的顺序是：用户在页面上选的 → 配置文件 `signals.cadence` → 插件写的 → 懒鲸的默认值（工作时间 5–30 分钟，其他时间 15–60 分钟）。都不会比 `atLeast` 更短。
- 清单写错时，插件不会启动，插件页写明哪一项不对。
- 名单由 `app/server/src/core/connectorList.ts` 从清单生成，主程序里没有应用的名字。例外有两处：通过 Claude 读的应用要在 `app/server/src/signals/connectors.ts` 登记；`code` 登录目前只支持懒鲸认识的邮箱（`app/server/src/core/mailbox.ts`）。

## 参考了谁

| 项目 | 怎么做 | 我们取什么 |
|---|---|---|
| Home Assistant [1] | 连接和定时读取分开；登录失效就停止轮询并要求重新登录；被限流可以说等多久 | 后两条照搬 |
| Onyx [2] | 连接器按能力分接口；凭据从外面传入；排期不在接口里 | 能力分开声明，排期归监听 |
| n8n [3] | 触发器声明自己要轮询，状态由平台保存，间隔不归它管 | 位置由懒鲸保存（已经这样） |
| OpenMausBot [4] | 连接全部经过 Composio；Gmail 要等最多 15 分钟，Slack、GitHub 立刻到 | 不用第三方中转；「立刻到」以后再说 |

没有找到可以直接拿来用的：它们不是要自己架服务器，就是账号要经过第三方。

## 步骤

1. **两个页面**：连接器搬进设置并分组，Jira 和 Confluence 合成一行；消息监听单独一页，能调间隔。
2. **接口**：名字、类目、登录方式、间隔都由插件声明，主程序里的名单删掉；加上限流和登录失效两种回答。用现有六家验证，已有的消息和位置保留，不重复提醒。
3. **写一份「怎么加一个连接器」**，附一个最小的例子和检查用的测试：[ADD-A-CONNECTOR.md](ADD-A-CONNECTOR.md)、`docs/examples/connector`、`npm run connector -- <插件目录>`。
4. 之后再一家一家加，先加哪家还没定。

## 各个 agent 账号里已连接的应用

很多应用已经连在 Claude 或 Codex 的账号里。懒鲸先借用这些连接，不用每家自己再接一遍。连接器页有一块按平台、按账号列出来；两个账号连的可以不一样。

| agent | 怎么拿到名单 | 每个账号分开 |
|---|---|---|
| Claude Code | `claude mcp list`，用那个账号的登录运行。约 10 秒，不用模型 | 是 |
| Codex | `codex app-server` 的 `app/list`（Codex 标为试验功能）。还没用已连接应用的真实账号试过 | 只有一个账号 |
| OpenCode | 没有账号里的应用，页面上写明没有名单 | 不适用 |

- 只保存名字和状态，不保存地址和命令。名单在 `app/server/src/core/borrowed.ts`。
- 打开页面时，超过 10 分钟或换了登录就重新查；也可以点「重新检查」。查失败时保留这个账号上次的名单。
- 「未登录」是厂商提供、但这个账号还没连的，收起来显示。去厂商那边连接，懒鲸不代为登录。

### 监听这些应用的消息

设置 → 消息监听 里，每个 Claude 账号一组，列出它已连接的应用。默认都关着，打开哪个才看哪个。

- 看一次就用那个账号跑一次 Claude，花那个账号的额度。所以最短 15 分钟一次，并标明要用额度。
- 只给这个应用自己标明「只读」、名字也不像写操作的工具。一个都没有就不看，并写明原因。工具名单每天问一次，不用模型。
- 主账号上懒鲸本来就在看的应用（如 Gmail、Slack）不重复列。自己加的 MCP 服务器也不列。
- 第一次看、或账号换了登录，只记下已有的消息，不提醒。之后只提醒新的。
- 读到的内容是别人写的数据，不当成指令。没有编号、没有时间或不在这段时间里的消息不收。
- 登录失效或连不上时，那一行写明原因，不用模型。
- Codex 的应用只列出来，还不能监听：没有用已连接应用的真实账号试过。

代码：`core/borrowed.ts`（哪些能看）、`core/claudeTools.ts`（应用有哪些只读工具）、`core/lentReads.ts`（看一次）。

## 已知限制

- Slack、公司 Gmail 现在仍通过 Claude 读，每看一次要用一点额度，所以它们的最短间隔会长一些。
- 不用登录、或本机程序已登录的应用，只写插件就能加。要 token 或登录页的，还要在 `app/server/src/core/appReads.ts` 加一小段，因为插件拿不到登录信息。以后可以让清单写明地址和允许的读取，由懒鲸保存 token 并代为请求，这样也只写插件就够。
- 同一家的两个账号（公司 Gmail 和个人 Gmail）先分两行。

## 来源

1. [Home Assistant：Fetching data](https://contributors.home-assistant.io/core/integrations/fetching-data/)
2. [Onyx：interfaces.py](https://raw.githubusercontent.com/onyx-dot-app/onyx/main/backend/onyx/connectors/interfaces.py)
3. [n8n：GmailTrigger](https://raw.githubusercontent.com/n8n-io/n8n/master/packages/nodes-base/nodes/Google/Gmail/GmailTrigger.node.ts)
4. [OpenMausBot：README](https://raw.githubusercontent.com/milind-soni/OpenMausBot/main/README.md)
