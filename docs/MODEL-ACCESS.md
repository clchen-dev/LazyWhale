# 通用模型接入

状态：已同意（2026-12-31），补上自动发现本机 AI 和备用模型。第 1 步（API 接入）和第 2 步（OpenCode 干活）已更新到正式版（2026-12-31）；第 2 步只用假模型试过，还没有用真实的 key 跑过。「只在设置里选一次」也做好了（见下）。第 4 步的 Grok 也写好了（2027-01-01，见「Grok 怎么跑」），同样只用假模型试过，还没有真实登录过。Gemini 先不单独做。资料查于 2026-12-30，服务商的地址、格式和条款在实现时逐个再核对。

## 结论

懒鲸不再绑定 Claude Code，分成两层，都可以扩展：

- **谁来干活（agent）**：Claude Code、Codex、OpenCode、Gemini、Grok。
- **用什么模型（模型来源）**：本机 agent 的订阅，或者 API（官方 API 填 key；自定义 API 填地址和 key）。

只填 API key 也能跑任务：由 OpenCode 干活，不自己写 agent。
所有 agent 的对外写操作都走同一个审批门。

## 各个 agent 怎么接

| agent | 接法 | 能用什么 | 现状 |
|---|---|---|---|
| Claude Code | 保持现在的接法 | Claude 订阅；API 用 Anthropic 格式 | 已有 |
| Codex | 保持现在的接法 | ChatGPT 订阅；API 用 OpenAI Responses 格式 | 已有 |
| OpenCode | ACP | 几乎所有 API，也有自己的登录 | 已接好（2.5.1） |
| Gemini | ACP | 见下 | 本机没装 |
| Grok（Grok Build） | ACP（`grok agent stdio`，见 [xAI 文档](https://docs.x.ai/build/overview)） | grok.com 登录或 xAI key | 已装 2.0.31，没登录；条款没查到 |
| DeepSeek | 没查到官方的编程 agent（2026-12-31），只有第三方做的 | API | 走 API，由 OpenCode 干活 |

- **ACP** 是多家 agent 共用的一套接口。做一个 ACP 插件，以后加新 agent 主要是加一份配置，再过一遍安全测试。
- **Gemini 有变化**：2026 年 6 月起，个人订阅改用 Google 的 Antigravity CLI，原来的 Gemini CLI 只留给 API key 和企业用户。Google 写明允许第三方界面通过 ACP 使用它。
- Claude 不走 ACP：现成的转接件基于 Agent SDK，而 Anthropic 不允许第三方产品这样用订阅登录。

## 页面和插件怎么分

状态：2026-12-31 提出（「Codex 单独一个插件有点奇怪」），同一天同意，先做第一小步。

**第一小步（已做）：** 设置里有「模型」页，列出 Claude Code 和 Codex。Claude 的账号和用量、Codex 的开关和状态都从这里进；Codex 不再出现在插件列表里。代码里 Codex 还是原来的插件（开关状态、正在跑的任务都不变），接第二家时再把它们合成一个插件。

**Codex 的用量（已更新到正式版，2026-12-31）：** Codex 在懒鲸里用 ChatGPT 登录后，「模型」页的 Codex 那一行显示套餐、已用百分比和重置时间；Codex 自己的设置页显示累计 token 数和 12 个月的每日用量图。数据来自 Codex 的 `account/rateLimits/read` 和 `account/usage/read`；执行器插件用可选的 `usage` 方法提供（`app/packages/plugin-sdk`）。只用模拟账号试过，真实账号还没试。

**还没做：** 图里的 Gemini、默认用哪个、备用模型。

**对用户：只有一个入口「模型」**，和「通用」「任务」并列，不再出现单独的「Codex」。

```
模型

编程 Agent
 ● Claude Code   已登录 · 3 个账号                 [开]
 ● Codex         已登录                            [开]
 ○ OpenCode      已安装，还没设置                [设置]
 ○ Gemini        这台电脑没装                [怎么安装]
 ○ Grok          这台电脑没装                [怎么安装]

API
 ＋ 添加（官方：只填 key；自定义：地址 + key）

默认用哪个      新任务 [Claude Code]   后台 [Claude]
主模型用不了时  [换成 Codex]
```

**代码里：一个插件，里面每家一个小接入件。**

- 插件叫「模型」。`claude`、`codex`、`acp`（OpenCode、Gemini、Grok 共用）、`api` 各占一个文件夹，共用一套接口。
- 每家单独开关。一家启动失败只有它自己显示原因，其他照常。
- 不做成每家一个插件：所有插件本来就在同一个进程里，拆开不会更安全，用户却要多管五个开关。
- 仍然留着扩展点：别人写的 AI 可以作为外部插件接进来，也显示在「模型」页里。
- Claude Code 的运行方式现在写在核心里，先只在页面上和别家并列，代码以后再搬。
- 原来「Codex」插件的开关状态带过来，正在跑的 Codex 任务不受影响。

「连接」页照同样的办法：GitHub、Slack、Gmail 等只出现在「连接」里，不在插件列表里各占一行。

## Grok 和 Gemini：查到的资料

查于 2026-12-31。Grok 已经接好，实际做法见「Grok 怎么跑」。

**Grok（Grok Build，命令 `grok`）：可以做。**

- 官方文档写明可以接进别的应用：`grok agent stdio` 走 ACP（[文档](https://docs.grok.com/build/cli/headless-scripting)）。
- 登录：浏览器、设备码，或者 `XAI_API_KEY`。`GROK_HOME` 可以换掉放配置和登录的文件夹，所以能和用户自己的 `~/.grok` 分开。
- 模型地址可以改（`GROK_MODELS_BASE_URL`），能走懒鲸的模型端口。自带沙箱在 macOS 上不拦子进程的网络，所以用懒鲸自己的沙箱。
- 装上以后试过：ACP 里每一步都会来问，`mcpServers` 能用。没查到：对第三方应用的条款（x.ai 的条款页打不开）。

**Gemini：先不单独做。**

- 用 Gemini 的 API key 现在就行：设置 → 模型 → 添加 Google Gemini，由 OpenCode 干活。
- 用个人订阅只能走 Antigravity CLI（`agy acp`，[文档](https://antigravity.google/docs/cli/acp/)）。Google 论坛里的[一条回复](https://discuss.ai.google.dev/t/personal-app-using-the-official-agy-acp-binary-with-google-ai-pro-permitted/198889)说，自己一个人用的界面可以，但不能无人值守地跑，也不能套在别的 agent 里。懒鲸会在后台自己跑任务，不符合。这条回复没有标明是 Google 员工写的。

## 只在设置里选一次，任务不用选

状态：2026-12-31 提出（开新任务时不该选用哪个 agent，选择放在后台的设置里；用着用着要能换，对话接着走，上层不用知道）。**同一天已同意下面的做法，已做好（2026-12-31），只用假的 agent 和假模型试过。**

**用户看到的**

- 设置 → 模型，最上面一项「当前使用」：Claude Code、Codex，或者加过的某个 API。只选一次。
- 「+」只管开新任务，旁边的箭头去掉。任务页也不再区分 agent。
- 换了以后，所有任务都跟着换，包括旧任务、常驻的任务和保持唤醒的任务，没有例外：空闲的在下一条消息时换；正在回答的先把这条回答完，你这时发的消息留着，气泡下面写「等这条回复结束后，交给 Codex」，答完就交过去。还是同一个任务、同一个文件夹、同一段对话，对话里只多一行小字「从这里起由 Codex 继续」。
- 新的那个启动不了时：消息留着，写明原因，可以重试。不会悄悄发给原来的那个。
- 额度用完时：提醒你，点一下就换。可以打开「额度用完自动换」，默认关。

**底层怎么做：换 agent，不是只换模型**

- 不做「Claude Code 的壳 + 别家的模型」这种代理：Claude 的订阅只能在 Claude Code 里用，Codex 用 ChatGPT 订阅也是走 Codex 自己的登录。所以懒鲸在下面换掉整个 agent，用户感觉不到差别。
- API 由 OpenCode 干活，也算「当前使用」的一种。
- 懒鲸已经存着每一轮对话。换的时候结束旧 session，用新的 agent 开一个，交给它：任务目标、到目前为止的小结、最近几轮原文，再加完整记录的文件位置，需要时自己去翻。
- 审批门不变。等你批的卡片留着；批准后由新的 agent 去做那一步。

**代码在哪**

- `app/server/src/core/inUse.ts`：选了哪个、能选哪些、额度用完时的提醒和自动换。
- `app/server/src/core/handover.ts`：交接给新 agent 的内容。完整记录写在任务文件夹的 `.lazywhale/earlier-conversation.md`。
- `tasks.executor` 是应该用的 agent，`sessions.executor` 是正在跑的。两者不同，就在下一条消息时交接（`app/server/src/tasks.ts`）。启动时先修好交接到一半的任务（`mendHandOvers`），再让所有任务对上当前的选择（`alignTasks`）。
- 等着交接的消息在 `app/server/src/sessions.ts`（`keptFor`）：页面上是留着的气泡，送不出去时隔一会儿再试。
- 启动过程写在 `sessions/<id>.state`：窗口没了、程序退出了、一直没有开始听，各有各的说明，不再只说「启动失败」。
- 测试：`app/server/test/sessions/inuse.mts`。

**没有一家是必需的**（2027-01-01）：只连 Codex，或只填一个模型 API，主会话、后台工作和任务都能用。见下一节。

- 当前使用的那个没装、没登录或被关掉，而另一个能用时，懒鲸自动换过去，并告诉你（`inUse.ts` 的 `settle`）。一时的故障不换。
- 你自己选的那个不会被悄悄换掉：只有打开了「额度用完自动换」，或它已经没装、没登录时才换。
- 常驻的任务也跟着换（2027-01-02）。换之前由旧的 Claude Code 自己定下的时间，要等下一条消息才交过去。
- 只有 Claude 才有、缺了也不影响别的：claude.ai 的连接器和报告、多个 Claude 账号。

**做不到完全一样的地方**

- 新 agent 看得到说过的话和做过的事，看不到旧 agent 心里想的。很长的对话只交小结和最近几轮。
- 每换一次，要多花一次读对话的 token，所以不来回自动切换。
- Slack、Gmail、Jira、Confluence 现在通过 claude.ai 的连接器读，只有 Claude 能用。换到别家时，要用它们的任务会写明缺什么。「连接」页自己接的工具不受影响。

**顺序**：先接好 OpenCode（没有它，API 就没有 agent 干活），再做这一条；做完再接 Grok、Gemini。

## 一个问题：主会话和后台工作

主会话的每句话、懒鲸的摘要、分类、起标题，都是「问模型一个问题、不给工具」。全部走一个入口 `app/server/src/core/askAi.ts`，问当前使用的那个：

| 当前使用 | 怎么问 |
|---|---|
| Claude Code | `claude -p`，不给工具 |
| 插件里的 agent（Codex） | 插件的 `ask`：一次性的对话，只读沙箱，关掉所有工具 |
| 模型 API | 懒鲸直接请求，不经过 OpenCode；做任务才需要 OpenCode |

- 当前使用的没设置好时，问下一个设置好的；一个都没有，才说「还没有连接任何 AI」。
- 额度用完不会偷偷换一家：照「额度用完自动换」的设置办；后台的问题停 10 分钟再试。
- 要求按格式回答的，懒鲸自己核对；不对就再问一次，说明哪里不对。
- 新代码要问模型时，只用 `askAi`，不要直接运行 `claude`。
- 测试：`app/server/test/sessions/only.mts`（没有 Claude Code，只有 Codex；只有一个 API）、`plugins/codex/test/codex.mts`。

## 安全：不靠 agent 自己守门

别家的默认设置不够安全：OpenCode 默认全部放行；Gemini 和 Grok 的 hook 出错时会放行；ACP 只说 agent「可以」来问，不强制。

所以新 agent 都由懒鲸套上两道：

1. **断网沙箱**（macOS 自带的 `sandbox-exec`）。agent 只能连到懒鲸指定的模型出口，它跑的命令什么都连不上。
2. **每一步都问审批门**。只放行一次，从不选「以后都允许」。没回答、出错、断线都不执行。

要联网的命令（推送、`gh`、装依赖）走懒鲸的工具「在沙箱外执行」：先过门，批准后由懒鲸执行**批准的那一条原文**。

用 OpenCode 2.5.1 加假模型实测：

| 情况 | 结果 |
|---|---|
| 不套沙箱，放行联网命令 | 连出去了 |
| 套沙箱，拒绝 | 没执行 |
| 套沙箱，12 秒不回答 | 没执行 |
| 套沙箱，放行联网命令 | 命令执行了，但**连不上网**，连本机端口也不行 |
| 套沙箱时 OpenCode 自己调模型 | 正常，能拿到 token 数 |

`sandbox-exec` 被 Apple 标为过时，但现在能用。启动前先自检，断不了网就拒绝启动。

## 填 API

在设置的「模型」页，「API」一栏。

**已写好（2026-12-31，第 1 步）**：选服务商或自己填地址，填 key，读模型列表，测试通过才保存；列表里看用量、余额，换 key、换模型、再测试、移除。key 在钥匙串，和「连接」页的 key 同一个名字，审批门已经拦着 session 去读。任务通过 OpenCode 使用它们（见下一节）；有多个时用第一个能调用工具的。

**还没做**：额外请求头、上下文长度、手动改价、插件自己加服务商。

## OpenCode 怎么跑（第 2 步，已写好）

- **插件** `plugins/opencode`：只说 ACP，只认测过的版本（2.5.1），别的版本在「模型」页写明原因，不启动。
- **沙箱** `app/server/src/core/box.ts`：启动前先自检。只能写任务文件夹（其中的 `.git` 除外）和它自己的目录；读不到密钥、登录信息和懒鲸的数据，其他文件能读。它跑的命令完全没有网络。
- **转发口** `app/server/src/core/modelPort.ts`：只听本机。每次启动发一个通行码，停止、睡眠、进程死掉就失效；key 由懒鲸加上，agent 看不到。懒鲸自己的工具也走这个口。
- **沙箱外执行**：工具 `run_outside`。先过审批门，批准后懒鲸执行批准的原文。只有懒鲸自己能标「在沙箱外」，插件说的不算。
- **启动中收到的消息**会等启动完再送，不会启动第二个 agent（所有 agent 都一样）。
- **换 API 或格式**后，正在跑的 OpenCode 要停一次才用上新的。

**用 OpenCode 自己的模型（不用 API key）**：同一个插件里的第二个 agent，页面上叫「OpenCode」，代码里是 `opencode-go`（`plugins/opencode/src/account.ts`、`models.ts`、`question.ts`）。没有账号也能用它的免费模型；登录有 Go 订阅的账号，就多出订阅里的模型。程序只装一份，和 API key 那种接法分开：

- **登录**（可选）：设置向导里「OpenCode」那一行点「登录」。登录放在懒鲸的数据目录 `executors/opencode-go` 里，和用户自己终端里的登录分开；agent 读不到它。登录过期时要求重新登录，不会悄悄改用免费模型。
- **能连哪里**：和 Grok 一样，只能连插件清单 `box.hosts` 里写的网址，经过懒鲸端口上的代理。它要在本机开一个端口给自己用，启动参数里用 `confine.listens` 写明。
- **命令**：在第二个沙箱里跑，完全断网。
- **模型**：没订阅默认 DeepSeek V4.1 Flash Free，有订阅默认 DeepSeek V4.1 Flash，都可以在模型菜单里换。按用量收费的模型不列出，也启动不了。每次只放行所选模型的那一个来源。模型列表由 OpenCode 给出，懒鲸每天让它在后台更新一次。
- **免费模型和你的内容**：有些免费模型的提供方可能用内容改进模型，菜单里会注明；默认的 DeepSeek 免费版不会（opencode.ai/docs/zen，2027-01-02 查）。免费模型都是限时提供。懒鲸不会自己切到免费模型，只有用户走完设置向导或在设置里选了才用。
- **主聊天**：懒鲸的提问也由它回答。走 `opencode acp`，答完就删掉那段对话。它什么都做不了：只留着 `read` 这一个工具，每次用都被拒绝。不能连它也去掉，否则 OpenCode 的服务器会拒绝免费模型，还误报成「额度用完」（anomalyco/opencode#51241，2.5.1 仍是这样）。
- 测试：`plugins/opencode/test/opencodego.mts`，用真的 OpenCode 2.5.1 加假账号和假服务。`opencodefree.mts` 用真实的免费模型，只在设了 `LAZYWHALE_TEST_ONLINE=1` 时跑，2027-01-02 通过。真实的订阅还没试过。

**搜索文件要用 ripgrep**：OpenCode 在 PATH 里找 `rg`，找不到就想从 GitHub 下载，沙箱不让。Mac 应用的安装包自带一份；用源码安装的，需要这台 Mac 上有 `rg`。

测试：`plugins/opencode/test/opencode.mts`，用真的 OpenCode 2.5.1 加假模型，三种格式都跑；没装或版本不同时只跑第一段，并写明跳过。

**已知的限度**：OpenCode 自己的进程（不是它跑的命令）能连到这台 Mac 上的任何本机端口，不只是转发口；沙箱没法只放行一个端口。它连不到外网，自带的上网工具也已关掉。本机服务如果不设密码，理论上它能连到。

**官方，选了就只填 key**：

| 服务商 | 格式 |
|---|---|
| Anthropic（Claude） | Anthropic Messages |
| OpenAI | Responses（懒鲸用这个）、Chat Completions |
| Google Gemini | Chat Completions（兼容接口，测试版） |
| xAI（Grok） | Chat Completions（懒鲸用这个）、Responses |
| DeepSeek、Kimi、通义千问、MiniMax | Chat Completions、Responses、Anthropic Messages |
| 智谱 GLM | Chat Completions |
| OpenRouter（一个 key 用很多家） | 三种都有 |
| Ollama、LM Studio（本机模型，不用 key） | 三种都有 |

Kimi、通义千问、MiniMax、智谱 GLM 的国内、国际地址不同，key 也不通用，页面上要选地区。没有特别写明的，懒鲸都用 Chat Completions。千问和 GLM 的「编程套餐」限定了可用的工具，默认不当成可用。

**自定义**，填：名称、地址、key、格式（上面三种选一）、模型。高级里可填额外请求头、上下文长度、价格。

- 填完点「测试」：先读模型列表，再发一条很短的请求并试一次工具调用；说清楚是地址、key、模型还是格式不对。测试会花极少的费用。
- 读不到模型列表时手动填模型名。
- **key 存在这台 Mac 的钥匙串**，不进配置文件，页面不再显示原文。

**懒鲸的本机转发口**：agent 不直接拿 key，而是连懒鲸，由懒鲸加上 key 再转给服务商。这样 key 不会漏给 agent，用量也能统一记录。转发口只转发，不改格式。

## Grok 怎么跑（已写好）

代码在 `plugins/grok`，测试在 `plugins/grok/test/grok.mts`。和 OpenCode 一样走 ACP，不同的是它用自己的账号，必须连自家服务器：

- **能连哪里**：插件的 manifest 写明网址（`box: { hosts: [x.ai, grok.com, cursor.com, cursor.sh] }`，含子域名）。沙箱里只能连懒鲸的模型端口；端口上的代理核对这次会话的通行证，只放行这些网址的 443 端口，别的一律拒绝并写日志。
- **命令**：不给它 shell。命令用懒鲸的工具 `run`，在第二个沙箱里跑，完全断网，读不到懒鲸的数据；要联网的用 `run_outside`，照常过闸门。
- **登录**：放在懒鲸的数据目录 `executors/grok/.grok`，和用户自己的 `~/.grok` 分开。在终端运行「模型」页上给的那条命令就行。模型读不到这份登录：直接读、经过链接读、从上层文件夹搜索都会被拒绝。
- **仓库里的设置**：文件夹不标为「信任」，所以仓库带的 Grok、Claude、Cursor 的 hook、MCP 和权限都不生效。仓库的 `AGENTS.md`（没有就用 `CLAUDE.md`）由插件放进它的说明。
- **「全部放行」**：用 Grok 的强制设置锁死；以 `/` 开头的消息只当作普通文字。
- **版本**：只用测过的版本（`settings.ts` 的 `TESTED`），自动更新关掉。
- **现在不能一键安装**（2027-01-01）：测过的 2.0.31 官方已经不提供下载，能下载的是 1.0.122。1.0.122 跑安全测试没有通过：它的工具换了名字，插件认不出来（「Tool not found: CallMcpTool」）。适配并通过测试后，把它加进 `TESTED` 和清单的 `install`。在那之前，设置向导里写「还不能替你安装」。

## 用量怎么显示

| 来源 | 左下角显示 |
|---|---|
| 订阅，能读到额度（Claude、Codex） | 和现在一样：已用百分比和重置时间 |
| 订阅，读不到额度（其他） | 只显示 token，写明「读不到额度」 |
| API | 今天和本月花费，例如「今天 $1.20」；点开看明细 |
| API，能查余额（DeepSeek、Kimi、OpenRouter） | 再加上余额 |

新增「用量」页：按天看趋势；按模型、服务商、任务、后台功能分开统计；输入、缓存、输出分开。

- **费用要写明来源**：服务商返回的 / 按价格表估算的 / 未知。未知就写未知，不显示成 0。
- 订阅和 API 花费分开算，不加在一起。
- 价格表用公开的 models.dev（MIT 许可），随程序带一份，可以手动改价。
- 可设每月上限：到 80% 提醒；到 100% 暂停用这个 API 的任务并问你。默认不设。

## 后台的小调用

读消息、写摘要、给卡片写说明等，现在有十几处直接调用 `claude -p`。改成一个统一入口，在「模型」页选「后台用哪个模型」，默认仍是 Claude。没有任何模型时，这些功能关掉，其余照常用。

**这次换不掉的**：Slack、Gmail、Jira、Confluence 现在是通过 claude.ai 的连接器读的，离不开 Claude。这部分放到「拆消息监听」那一步解决。

## 页面用词

- 「Claude 账号」→「模型」，Claude 的多账号放在它下面。
- 「Claude session」「Claude 进程」→「agent」。
- 「Claude 优化」（语音）→「AI 优化」。
- 只有确实专指 Claude 的地方保留 Claude。
- 新建任务时选 agent 和模型，记住上次的选择。

## 怎么做扩展

- `executors`（已有）：加上「能用哪些格式的 API」和「需要懒鲸套沙箱」。
- `providers`（新增）：一个服务商就是一份数据：名称、地址、格式、怎么查余额。插件可以加新的，不用改核心。
- **留在核心**：审批门、沙箱、key、转发口、用量记录。

## 步骤


1. **API 接入**（已更新到正式版，2026-12-31）：「模型」页、key、测试、用量记录。
2. **OpenCode 干活**（已更新到正式版，2026-12-31）：ACP 插件、沙箱、沙箱外执行、转发口。安全测试全过；真实的 key 还没试。
3. **后台调用统一，页面用词改通用，用量页**。
4. **订阅 agent**：先核对条款，再接 Grok（已写好），然后 Gemini（顺序还没定，2026-12-31）。每个单独过安全测试。

## 还没验证

- ACP 会话中途懒鲸重启，能不能接着处理没回答的询问。
- 用真实的 API key 跑一个完整的任务。
- 用真实的 OpenCode 账号（有 Go 订阅）登录，跑一个任务。
- Grok 用真实账号跑一次：登录、真实模型、登录过期后的续期。沙箱和按网址放行已经用假模型测过。
- xAI 是否允许第三方软件使用订阅登录。查不到就只支持 xAI 的 API。
- xAI 的接口地址，资料里有两种写法。
- 真实 API 一个都没用 key 调用过：只用假服务测过三种格式；各家地址查了官方文档，不带 key 探过。智谱 GLM 和通义千问的模型列表地址没有找到文档，读不到时手动填模型名。
