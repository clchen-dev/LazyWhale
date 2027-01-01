# 懒鲸插件规范（v1）

宿主、SDK 和第一个插件 `cron` 已按本文实现。标「未实现」的是已定方向、还没写的部分。

## 1. 目标

1. 插件崩溃、卡死、内存爆掉，核心和其他插件照常工作。
2. 核心只依赖规范，不认识任何具体插件。
3. 插件只依赖公开 SDK。内置插件和第三方插件走同一套接口，没有后门。
4. 插件目录随时可以整个搬到独立仓库，不改代码。
5. 模型、连接器、界面都能由插件替换；一个插件都没有时，核心仍能启动。

## 2. 目录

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

## 3. 清单

用 `package.json`，与 VS Code 一致。核心**不运行插件代码**就能从清单得知它提供什么。

```json
{
  "name": "@lazywhale/cron",
  "version": "1.0.0",
  "type": "module",
  "main": "src/index.ts",
  "engines": { "lazywhale": "^0.1.0" },
  "lazywhale": {
    "id": "lazywhale.cron",
    "displayName": { "zh": "定时任务", "en": "Cron jobs" },
    "description": { "zh": "…", "en": "…" },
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

插件自己的设置写在 `contributes.settings`（SDK 0.1.2 起），每项有 `key`、`type`（`boolean`、`number`、`text`、`choice`）、`default`、`title`，可加 `description`。设置页按它画出控件，插件不用写页面代码；插件里用 `ctx.settings` 读，改动立即生效。

## 4. 扩展点

已实现：`commands`、`tools`、`schedules`、`cards`、`executors`、`connectors`（读消息）。其余未实现，随对应插件迁移时加入。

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

**连接一个应用**（`connectors`，SDK 0.1.4）：插件提供 `look(state, signal)`，返回上次之后的新消息和新的位置；可选 `test()` 返回账号。
- 多久看一次、去重、通知、和任务关联，都由懒鲸做。位置和消息在同一次写入里保存，插件中途停了也不会丢消息或重复。
- 插件拿不到登录信息。需要读应用时用 `ctx.apps`（权限 `apps.read`）：懒鲸代它发请求，只允许名单里的读取，名单在 `app/server/src/core/appReads.ts`。
- 现有的例子：`plugins/github`、`gmail`、`mail`（个人 Gmail 和 QQ 邮箱）、`jira`、`confluence`、`slack`。

命令可以写成名字，也可以写成对象：`{ "name": "transcribe", "file": "in", "timeoutMs": 600000 }`。
- `timeoutMs`：默认 30 秒，最长 10 分钟。页面放弃等待或超时，处理函数的 `signal` 会中止。
- `file: "in"`：页面把文件发到 `POST /api/plugins/<id>/file/<命令>`，插件拿到 `{ file, type, bytes, query }`，回答后文件即删除。
- `file: "out"`：`GET /api/plugins/<id>/file/<命令>?…`，插件返回 `{ file, type, cache? }`，由主程序发送；只限图片、音频、视频，最大 64 MB。

文件内容不经过插件进程的消息通道（单条上限 4 MB）。

插件之间通过 `extensionDependencies` 声明依赖，用 `ctx.services.get('<id>')` 调用对方公开的方法。

## 5. 隔离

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

重启间隔为 0.5 秒、2 秒、10 秒。以上都由 `app/server/test/extensions.mts` 用真实进程验证。

**共用进程的代价**：一个插件死循环或爆内存时，同进程的其他插件会一起中断，随后自动恢复。归责只看当时真正在执行的调用；如果死循环发生在插件自己的定时器或事件回调里，就无法判断是谁。

**插件掉线时**：它已推送的卡片保留；它建的任务照常运行；`noOutward` 限制仍然有效，因为它写在核心的任务记录里，由审批门执行。

**权限边界**：
- 权限在接口层检查：清单没声明的接口调用会被拒绝，请求不会到达核心。
- 这不是安全沙箱。插件是普通 Node 代码，能读写文件、访问网络。同进程的插件之间也没有隔离。所以只运行内置插件和自己信任的本地插件，不做公开市场。
- 扩展进程只拿到 `PATH`、`HOME`、语言、时区等少数环境变量，不继承主程序的密钥。

**安全模式**：`LAZYWHALE_NO_PLUGINS=1` 启动时不加载扩展进程里的任何插件。

## 6. 插件代码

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
- `ctx.models.json({ prompt, schema, … })`：问一次模型，要 `models.use` 权限。登录信息留在主程序。
- `ctx.work.texts(来源)`、`ctx.work.slackTerms()`：用户工作里的文字，供词典用，要 `work.read` 权限。
- `throw new PluginError(文字, 状态码, 数据)`：状态码和数据会原样到页面。
- 插件只能取消、保留或清理自己建的任务。
- 全部异步，参数和返回值必须能转成 JSON。
- 每个插件有自己的数据目录 `ctx.dataDir`，可以自建 SQLite。不提供核心数据库的接口。
- 对外写操作（未实现）只有 `ctx.actions.propose()` 一个正规入口，走现有审批门。插件不能给自己授权；自动规则由用户在设置页打开。
- 页面快照不询问插件：插件主动推送卡片，核心缓存最后一份。
- `guards`（未实现）限时 500 ms；超时或插件掉线时，该动作改为出卡等批准，不会放行。

## 7. 界面

目前内置插件的页面仍写在 `web/`，通过 `POST /api/plugins/<id>/command/<命令>` 调用插件。下面两种方式未实现。

1. **声明式**（优先）：设置表单、卡片、列表、详情由清单和数据描述，核心用自己的组件渲染。自动适配主题、中英文和手机。
2. **自定义页面**：运行在 `sandbox` 的 iframe 里，不带同源权限，只能用 `postMessage` 经 SDK 通信。页面崩溃或样式混乱不影响主界面。主题变量由核心注入。

## 8. 生命周期与版本

`已发现 → 已校验 → 待激活 → 运行中 → 已停止 / 已停用（附原因）`

- 打开、关掉、重启单个插件都立即生效，不需要重启懒鲸。关掉的不加载；最后一个也关掉时，插件进程结束。由 `app/server/test/pluginswitch.mts` 验证。
- 开不开依次看：设置页的开关 → 配置文件的 `plugins` → 清单的 `enabledByDefault`（不写就是开；宠物写了 `false`）。
- 关掉前调用 `deactivate(why)`：`off` 是用户关掉，`restart` 是马上再启动。懒鲸自己退出时不调用。
- 插件提供的执行器还有会话在跑时，不能关，页面会说明原因。
- SDK 用语义化版本；`engines.lazywhale` 不满足时不加载并说明原因。
- （未实现）未稳定的接口放在 `ctx.proposed`，只有内置插件和开发模式能用。
- 开发命令（未实现）：`lazywhale plugin create | dev <目录> | test | pack | install <文件>`；`dev` 保存后自动重载。

## 9. 哪些留在核心

任务、会话、审批门、待处理列表、设置、存储、插件宿主、页面外壳、对话入口。

- 现在的 `dispatcher`（对话）并入核心，它用的模型改由 `models` 插件提供。没有模型时，对话框说明原因，手动建任务仍可用。
- 审批门必须在核心：它是唯一不能被替换的安全边界。
