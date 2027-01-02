# 懒鲸插件规范（v1）

宿主、SDK 和第一个插件 `cron` 已按本文实现。标「未实现」的是已定方向、还没写的部分。各项取舍的来源见 [PLUGIN-LANDSCAPE.md](PLUGIN-LANDSCAPE.md)。

## 1. 目标

1. 插件崩溃、卡死、内存爆掉，核心和其他插件照常工作。
2. 核心只依赖规范，不认识任何具体插件。
3. 插件只依赖公开 SDK。内置插件和第三方插件走同一套接口，没有后门。
4. 插件目录随时可以整个搬到独立仓库，不改代码。
5. 模型、连接器、界面都能由插件替换；一个插件都没有时，核心仍能启动。

## 2. 现状的差距

| 现状 | 问题 |
|---|---|
| 插件跑在主进程里 | 启动报错能接住，但死循环、内存爆掉、未捕获的异步异常会带垮整个服务 |
| 插件直接 import `db`、`tasks`、`gate`、`config` 等核心模块 | 无法拆仓库；核心一改，插件就可能坏 |
| 9 个插件里 6 个直接读写核心数据库 | 没有数据边界 |
| 页面写死在 `web/`，MCP 工具写死在 `mcp-stdio.ts` | 加一个插件要改三处核心代码 |
| `ask()` 是同步调用 | 跨进程后不成立 |
| 名单写死在 `plugins/index.ts`，改开关要重启 | 不能安装、热启停（热启停已在插件进程里解决） |

## 3. 目录

```
LazyWhale/
  packages/
    plugin-sdk/      公开接口：类型、运行时、测试工具。插件唯一允许依赖的懒鲸包
    plugin-host/     发现、校验、启停、通信、权限、崩溃恢复
    <名字>-contract/  插件和它的页面共用的类型与纯函数（如 cron 表达式）
  plugins/           内置插件，每个文件夹都是一个独立的包
    cron/            已迁移；voice、pets、github、gmail 等陆续迁入
  server/  web/  shared/      核心，不得 import plugins/
```

- `plugins/*` 不得 import `server`、`web`、`shared` 或其他插件，由测试强制检查。
- 用户安装的插件放在 `~/.local/share/lazywhale/plugins/<id>/<version>/`（未实现）。开发中的插件用环境变量 `LAZYWHALE_PLUGIN_DIRS` 指定所在目录。
- 以后拆分：把 `plugins/` 移到 `lazywhale-plugins` 仓库，把 `plugin-sdk` 发布成包。

## 4. 清单

用 `package.json`，与 VS Code 一致。核心**不运行插件代码**就能从清单得知它提供什么。

```json
{
  "name": "@lazywhale/cron",
  "version": "1.0.0",
  "type": "module",
  "main": "src/index.ts",
  "keywords": ["automation", "schedule"],
  "engines": { "lazywhale": "^0.1.0" },
  "lazywhale": {
    "id": "lazywhale.cron",
    "displayName": "%manifest.displayName%",
    "description": "%manifest.description%",
    "activationEvents": ["onStartup"],
    "permissions": ["tasks.read", "tasks.create", "tasks.note"],
    "contributes": {
      "commands": ["view", "create"],
      "tools": [{ "name": "cron_list", "title": "…", "description": "…", "inputSchema": { "type": "object", "properties": {} } }],
      "schedules": [{ "id": "tick", "everyMs": 15000 }],
      "cards": ["cron"]
    }
  }
}
```

id 形如 `<发布者>.<名字>`。工具名、卡片类型重复时，后加载的插件报错停用，不会静默覆盖。没写 `onStartup` 的插件在第一次被调用时才启动。

`keywords` 是插件的标签（最多 12 个，每个不超过 30 个字符），设置 → 全部插件里的 GitHub 搜索按它、名称、描述和类型查找。

插件自己的设置写在 `contributes.settings`（SDK 0.1.2 起），每项有 `key`、`type`（`boolean`、`number`、`text`、`choice`）、`default`、`title`，可加 `description`。设置页按它画出控件，插件不用写页面代码；插件里用 `ctx.settings` 读，改动立即生效。

## 5. 扩展点

已实现：`commands`、`tools`、`schedules`、`cards`、`executors`、`connectors`（读消息，见 `CONNECTORS.md`）。其余未实现，随对应插件迁移时加入。

| 扩展点 | 用途 | 例子 |
|---|---|---|
| `executors` | 执行任务的 agent | Claude Code、Codex |
| `models` | 对话、分类等用的模型 | Claude、OpenAI、本地模型 |
| `connectors` | 消息进出 | Gmail、Outlook、QQ 邮箱、GitHub |
| `tools` | 给任务会话用的 MCP 工具 | `cron_create` |
| `taskTypes` | 任务模板 | 写报告、改代码 |
| `memory` | 记忆存储与检索 | 本地 Markdown |
| `views` | 页面、侧栏、任务页 tab | 定时任务页 |
| `cards` | 「待处理」里的卡片 | 草稿待开启 |
| `commands` / `settings` / `schedules` / `themes` / `notifications` | 命令、设置表单、定时、主题、通知渠道 | |
| `guards` | 对外动作的额外检查 | **只能拦，不能放行** |

**读保存的对话**（`ctx.conversations`，SDK 0.1.5，权限 `conversations.read`）：只读，例子是 `plugins/history`。
- `list()`：每个任务一条、主会话每天一条，最新的在前。
- `read(id, { mask, signal })`：按时间顺序一段一段给（`for await`），每段有 `messages` 和这一段遮住了几处（`hidden`）。`mask` 默认打开：像密码和 token 的内容先在 LazyWhale 里遮住，插件拿不到。
- `save(ref, to)`：把消息里的一张图片或一个文件存到 `to`。`original(id, to, { mask, signal })`：存 AI 自己的原始记录。`to` 必须在插件自己的数据目录里。

**干活的 agent 怎么装、怎么登录**（SDK 0.1.11，设置向导用）：
- 清单 `contributes.executors[].install`：`{ version, command, arm64, x64 }`，后两个各是 `{ url, bytes, integrity, file }`。网址必须是 https 的 `.tgz` 或 `.zip`；`integrity` 是 `sha512-…` 或 `sha256-…`；`file` 是包里的程序（`.br` 结尾会解压）。少一项，插件就不加载。懒鲸下载、核对、解包，放到 `ctx.dataDir/bin/<id>`，插件优先用它。只写测过的版本。
- `check()` 没通过时用 `need` 说明差什么：`install`、`version`、`signIn`；不写就当作别的问题，显示 `problem`。
- 可选 `signIn(home, 'start' | 'state' | 'cancel')`：返回 `{ state, url, error }`。浏览器由懒鲸打开，插件不要自己打开。
- 清单 `contributes.executors[].service`（SDK 0.1.12）：厂商服务的网址，只写 `https://` 加域名。插件打开时，「设置 → 连接器」会检查它能不能连上。只用用户自己的模型 API 的 agent 不写。
- `check()` 可以带 `who`（SDK 0.1.13）：登录的是谁，例如邮箱，显示在「设置 → 模型」。
- 可选 `signOut(home)`（SDK 0.1.13）：只退出懒鲸自己的登录，不动用户在终端里的登录。有它，「设置 → 模型」才有「退出登录」。
- 可选 `ask(home, question, signal)`（SDK 0.1.14）：回答一个问题，不给模型任何工具。有它，主会话和懒鲸的后台工作才能用这个 agent；没有时，这些问题交给另一个已连接的。返回 `{ ok: true, text, model, tokens }`，或 `{ ok: false, why, problem }`，`why` 是 `setup`（要用户先设置）、`limit`（额度用完）、`other`。问题里可能有陌生人写的文字，所以必须关掉所有工具，模型想执行步骤就立即结束。
- 可选 `apps(home)`（SDK 0.1.15）：登录的账号连了哪些应用，返回 `[{ id, name, state }]`，`state` 是 `ok` 或 `off`（连了但关着）。只查名单，不用模型，不返回地址或密钥。有它，「设置 → 连接器」才列出这个 agent 的应用。
- 可选 `terminal(s)`（SDK 0.1.16，清单里要写 `contributes.executors[].terminal: true`）：任务页的「终端」要运行的程序，返回 `{ command, args, env, cwd }`，连到正在跑的这个会话；现在连不上就返回 `null`。`command` 和 `cwd` 必须是绝对路径。懒鲸只给它 `env` 里写的变量和最基本的几个，不给用户的其他环境变量。这个程序不能绕过审批：它不能回答权限问题、改权限设置，也不能自己执行命令。用户在里面输入的话，用 `message` 事件、`role: 'user'` 告诉懒鲸。没有它，「终端」显示懒鲸自己画的对话，一样能输入。
- `pages: ["guide"]`：这个插件打开时，才有设置向导这一页。

**插件的文字**（SDK 0.1.7）：放在插件自己的 `languages/<代码>.json` 里，必须有 `en.json`。清单里写 `"%键名%"`，代码里写 `ctx.tr('键名', { 参数 })`。格式见 [LANGUAGES.md](LANGUAGES.md)。

**连接一个应用**（`connectors`，SDK 0.1.4；名字、类目、登录方式、间隔写在清单里，SDK 0.1.6，见 [CONNECTORS.md](CONNECTORS.md)；怎么加一个：[ADD-A-CONNECTOR.md](ADD-A-CONNECTOR.md)；要用户先填的值写在 `setup`，SDK 0.1.10）：插件提供 `look(state, signal)`，返回上次之后的新消息和新的位置；可选 `test()` 返回账号。读不到时抛出 `RateLimited` 或 `SignInNeeded`。
- 多久看一次、去重、通知、和任务关联，都由懒鲸做。位置和消息在同一次写入里保存，插件中途停了也不会丢消息或重复。
- 插件拿不到登录信息。需要读应用时用 `ctx.apps`（权限 `apps.read`）：懒鲸代它发请求，只允许名单里的读取，名单在 `app/server/src/core/appReads.ts`。
- 现有的例子：`plugins/github`、`gmail`、`mail`（个人 Gmail 和 QQ 邮箱）、`jira`、`confluence`、`slack`。

命令可以写成名字，也可以写成对象：`{ "name": "transcribe", "file": "in", "timeoutMs": 600000 }`。
- `timeoutMs`：默认 30 秒，最长 10 分钟。页面放弃等待或超时，处理函数的 `signal` 会中止。
- `file: "in"`：页面把文件发到 `POST /api/plugins/<id>/file/<命令>`，插件拿到 `{ file, type, bytes, query }`，回答后文件即删除。
- `file: "out"`：`GET /api/plugins/<id>/file/<命令>?…`，插件返回 `{ file, type, cache? }`，由主程序发送；只限图片、音频、视频，最大 64 MB。

文件内容不经过插件进程的消息通道（单条上限 4 MB）。

插件之间通过 `extensionDependencies` 声明依赖，用 `ctx.services.get('<id>')` 调用对方公开的方法。

## 6. 隔离

采用 VS Code 的做法：**所有插件共用一个扩展进程，和主程序分开**。需要时可在设置里把某个插件放进单独的进程：

```json
{ "pluginProcesses": { "lazywhale.voice": "voice" } }
```

| 情况 | 处理 |
|---|---|
| 处理函数抛错 | 只有这次调用失败，错误原样返回 |
| 没接住的异常、Promise 拒绝 | 记录并标明是哪个插件，进程继续运行，其他插件不受影响 |
| 调用 `process.exit` | 被拦下，变成普通错误 |
| 死循环 | 15 秒没有心跳就结束进程，再重启 |
| 内存爆掉（默认上限 512 MB） | 进程退出，再重启 |
| 正在进行的调用 | 立即返回 `PluginUnavailable`（503），主程序从不等待 |
| 同一插件 5 分钟内 3 次弄垮进程 | 停用它，其他插件继续；设置页显示原因，可手动重启 |
| 5 分钟内 3 次崩溃且无法判断是谁 | 停用这个进程里的所有插件，等手动重启 |

重启间隔为 0.5 秒、2 秒、10 秒。以上都由 `app/packages/plugin-host/test/extensions.mts` 用真实进程验证。

**共用进程的代价**：一个插件死循环或爆内存时，同进程的其他插件会一起中断，随后自动恢复。归责只看当时真正在执行的调用；如果死循环发生在插件自己的定时器或事件回调里，就无法判断是谁。

**插件掉线时**：它已推送的卡片保留；它建的任务照常运行；`noOutward` 限制仍然有效，因为它写在核心的任务记录里，由审批门执行。

**权限边界**：
- 权限在接口层检查：清单没声明的接口调用会被拒绝，请求不会到达核心。
- 这不是安全沙箱。插件是普通 Node 代码，能读写文件、访问网络。同进程的插件之间也没有隔离。所以只运行内置插件和自己信任的本地插件，不做公开市场。
- 扩展进程只拿到 `PATH`、`HOME`、语言、时区等少数环境变量，不继承主程序的密钥。

**日志**：插件用 `ctx.log.info / warn / error(文字, 数据)`。插件名、所在的调用和任务由懒鲸加上，密钥会先遮住，每个插件每分钟最多 120 行，保留 7 天。用 `console` 写的内容也会收进来。用户在设置里该插件的页面查看。

**子程序**：和插件一起长期运行的程序用 `ctx.programs.start(名字, 命令, 参数, 选项)` 启动，由懒鲸负责收尾：

| 情况 | 处理 |
|---|---|
| 插件关掉或重启、懒鲸停止 | 程序连同它启动的子进程一起结束；默认 3 秒内不理会就强制结束 |
| 插件进程崩溃，或懒鲸上次没有正常退出 | 由主程序结束。进程号和启动时间都对得上才动手，不会误伤别的进程 |
| 标了 `keep` | 重启后继续运行，用 `ctx.programs.running(名字)` 找回；关掉插件时照样结束 |
| 程序输出的内容 | 记进插件的日志；要自己读取时用 `stdout: 'read'`，错误输出仍然进日志 |

只跑一下就结束的短命令，用 Node 的 `execFile` 加超时即可。代码在 `app/packages/plugin-host/src/programs.ts`，记录在插件数据目录的 `programs/` 里。

**存储**：小的数据用 `ctx.storage.get/set/delete(名字)`，每个值是插件目录里的一个 `名字.json`（名字可以分层，如 `sessions/M-7`）。整体替换，写到一半断电也只会留下旧值或新值；读不出来的文件改名为 `.json.broken` 保留，并写日志。数据多或需要查询时，用自己的数据库。

**定时器**：固定间隔的工作写在清单的 `schedules` 里；临时的用 `ctx.timers.after/every(毫秒, 函数)`。插件停止时自动结束，同一个定时器不会同时跑两次，出错只写进该插件的日志。

**用量**：每次调用插件都由主程序计数（次数、失败、用时），插件不用写代码；插件自己拒绝的请求（4xx）和被取消的调用不算失败。模型用量取自模型调用记录，子程序占用的 CPU 和内存在打开页面时现查。插件共用一个进程，那个进程的占用只有总数。页面在「设置 → 插件 → 某个插件 → 用量」，显示最近 7 天，保留 14 天。代码在 `app/server/src/core/pluginUsage.ts`。

**还需要用户做的事**：插件在运行，但缺了只有用户能补的东西（登录、安装某个程序），用 `ctx.health.set('一句话')` 说明，页面会显示「还需要设置」和这句话；补齐后 `ctx.health.set(null)`。插件停止时自动清除。

**安全模式**：`LAZYWHALE_NO_PLUGINS=1` 启动时不加载扩展进程里的任何插件。

## 7. 插件代码

```ts
import { definePlugin } from '@lazywhale/plugin-sdk';

export default definePlugin({
  async activate(ctx) {
    ctx.commands.handle('view', () => ({ jobs: [] }));
    ctx.tools.handle('cron_list', async (args, caller) => 'No cron jobs yet.');
    ctx.schedules.handle('tick', async () => { /* … */ });
    ctx.on('tasks', () => ctx.cards.set([/* 当前全部卡片 */]));
  },
  async deactivate() {},
});
```

- `ctx` 现有：`commands`、`tools`、`schedules`、`cards`、`tasks`、`executors`、`settings`、`config`、`models`、`work`、`on`、`changed`、`env`、`dataDir`、`log`、`subscriptions`。`secrets`、`inbox`、`actions`、`services` 未实现。
- `ctx.settings.get(键)`、`ctx.config.get(键)`：只能读清单里 `settings`、`config` 列出的键，只读；设置变了会触发 `ctx.on('settings', …)`。
- `ctx.page.key()`：给桌宠窗口的页面凭证（`app/server/src/core/browsers.ts`），只有 `lazywhale.pets` 能用；其他插件调用会报错。
- `ctx.remote.set({ names, login, secure? })`（SDK 0.1.8，要 `remote.open` 权限）：让用户自己的其他设备从这些名字进来，而且只放行这一个账号；`null` 是关上；`secure` 表示另有 https 地址，有它懒鲸才给手机发通知。由本机的代理（如 `tailscale serve`）把请求转进来，懒鲸不对外开端口。`ctx.remote.seen()`：每个设备（按内网地址）最近一次打开的时间。插件关掉时自动关上。
- `contributes.pages: ["phone"]`（SDK 0.1.9）：插件打开时，手机在同一个地址得到手机专用的页面。页面是懒鲸自己的（`app/web/src/phone`），插件不带页面代码。`"feedback"`：打开时每页右上角有「反馈」按钮，点开是「请求与反馈」页（`app/web/src/routes/Feedback.tsx`）。目前只有这两种。
- `ctx.models.json({ prompt, schema, … })`：问一次模型，要 `models.use` 权限。登录信息留在主程序。
- `ctx.work.texts(来源)`、`ctx.work.slackTerms()`：用户工作里的文字，供词典用，要 `work.read` 权限。
- `throw new PluginError(文字, 状态码, 数据)`：状态码和数据会原样到页面。
- 插件只能取消、保留或清理自己建的任务。
- 全部异步，参数和返回值必须能转成 JSON。
- 每个插件有自己的数据目录 `ctx.dataDir`，可以自建 SQLite。不提供核心数据库的接口。
- 对外写操作（未实现）只有 `ctx.actions.propose()` 一个正规入口，走现有审批门。插件不能给自己授权；自动规则由用户在设置页打开。
- 页面快照不询问插件：插件主动推送卡片，核心缓存最后一份。
- `guards`（未实现）限时 500 ms；超时或插件掉线时，该动作改为出卡等批准，不会放行。

## 8. 界面

目前内置插件的页面仍写在 `web/`，通过 `POST /api/plugins/<id>/command/<命令>` 调用插件。下面两种方式未实现。

1. **声明式**（优先）：设置表单、卡片、列表、详情由清单和数据描述，核心用自己的组件渲染。自动适配主题、中英文和手机。
2. **自定义页面**：运行在 `sandbox` 的 iframe 里，不带同源权限，只能用 `postMessage` 经 SDK 通信。页面崩溃或样式混乱不影响主界面。主题变量由核心注入。

## 9. 生命周期与版本

`已发现 → 已校验 → 待激活 → 运行中 → 已停止 / 已停用（附原因）`

- 打开、关掉、重启单个插件都立即生效，不需要重启懒鲸。关掉的不加载；最后一个也关掉时，插件进程结束。由 `app/packages/plugin-host/test/pluginswitch.mts` 验证。
- 开不开依次看：设置页的开关 → 配置文件的 `plugins` → 清单的 `enabledByDefault`（不写就是开；宠物写了 `false`）。
- 关掉前调用 `deactivate(why)`：`off` 是用户关掉，`restart` 是马上再启动。懒鲸自己退出时不调用。
- 插件提供的执行器还有会话在跑时，不能关，页面会说明原因。
- SDK 用语义化版本；`engines.lazywhale` 不满足时不加载并说明原因。
- （未实现）未稳定的接口放在 `ctx.proposed`，只有内置插件和开发模式能用。
- 开发命令（未实现）：`lazywhale plugin create | dev <目录> | test | pack | install <文件>`；`dev` 保存后自动重载。

## 10. 哪些留在核心

任务、会话、审批门、待处理列表、设置、存储、插件宿主、页面外壳、对话入口。

- 现在的 `dispatcher`（对话）并入核心，它用的模型改由 `models` 插件提供。没有模型时，对话框说明原因，手动建任务仍可用。
- 审批门必须在核心：它是唯一不能被替换的安全边界。

## 11. 实施顺序

每一步都能单独运行和回退；迁移期间新旧两套宿主并存。

1. **宿主和 SDK**（已完成）：清单校验、共用扩展进程、通信、权限、崩溃恢复，以及故意崩溃的测试插件。
2. **`cron`**（已完成）：用到工具、卡片、页面、定时和任务。
3. **`codex`**（已完成）：第一个新插件，验证 `executors`；随后把 Claude Code 也改成 `executors`。
4. **`pets`、`voice`**（已完成）：验证桌面窗口、原生程序和大文件；由 `plugins/pets/test/pluginvoicepets.mts` 在真实插件进程里测试。
5. **`watchers`** 拆成 `github`、`gmail` 等连接器，再加 Outlook。QQ 邮箱和个人 Gmail 已在 `plugins/mail`。
6. 删除旧宿主，稳定 SDK 1.0，再拆仓库。

`work`、`daily-status`、`localstack`、`heavy` 偏公司研发流程，不迁移，在第 6 步删除（用户 2026-12-30 确认）。
