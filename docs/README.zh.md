<div align="center">

[English](../README.md) | **简体中文**

# 懒鲸 LazyWhale

**通用、高度可定制、插件化的 Agent Harness**

把任务交给它，它会从头到尾管理每个任务，并在执行任何对外操作之前先请你批准。
它运行在你已有的编程助手之上。

![Node 24](https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![仅在本机运行](https://img.shields.io/badge/runs-127.0.0.1%20only-555)

[安装](#怎么安装) · [配置](CONFIG.md) · [架构](ARCHITECTURE.md) · [插件](PLUGINS.md) · [界面风格](THEMES.md) · [宠物](PETS.md) · [安全](SECURITY.md)

<sub>除安装指南外，以上文档目前只有英文版。</sub>

</div>

---

## 怎么安装

**1. 打开你的编程助手**：Claude Code、Codex、Claude 桌面应用的 Code 标签页，或 ChatGPT 桌面应用里的 Codex。

**2. 粘贴这段话：**

```text
请在这台 Mac 上帮我装好懒鲸（LazyWhale）并启动。按照这份指南操作：
https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/docs/INSTALL-FOR-AGENTS.md
```

**3. 就这么简单。** 助手会装好所有东西并启动懒鲸。如果浏览器弹出登录页面，登录即可，其余步骤会自动继续。完成后，懒鲸会在
浏览器中自动打开，地址是 **http://localhost:8860**。

整个过程只要几分钟，不需要输入 Mac 的密码。你需要一台 Mac，以及包含 Claude Code 或 Codex 的 Claude 或 ChatGPT 订阅。

> [!NOTE]
> **目前只在 macOS 上测试过。** Windows、Ubuntu 等其他系统都还没有测试，暂不支持，以后可能会逐步支持。

<details>
<summary><b>安装成 Mac 应用</b>（新功能，仍在测试）</summary>

<br>

在 [Releases](https://github.com/clchen-dev/LazyWhale/releases) 下载标有 **Latest** 的那一版 `.dmg`（Apple 芯片选 `macos-arm64`，Intel 选 `macos-x64`），打开后把 LazyWhale 拖到「应用程序」。应用没有使用
Apple 开发者账号签名，第一次打开会被 macOS 拦下：请在「系统设置 → 隐私与安全性」中点「仍要打开」。Claude Code 或 Codex
仍需自行安装并登录。详细说明（英文）：[MAC-APP.md](MAC-APP.md)。

</details>

<details>
<summary><b>不用编程助手</b></summary>

<br>

把这一行粘贴到「终端」中。脚本会询问一次，然后完成同样的安装：

```sh
curl -fsSL https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/scripts/setup.sh | bash
```

</details>

安装了哪些东西、如何上手、更新和卸载，见[安装指南](INSTALL.zh.md)。

## 懒鲸是什么

懒鲸是 AI Agent 的 harness，也就是 Agent 外面的那一层：给它分配工作，让它不偏离目标，并决定哪些事它可以自己做。懒鲸运行在你的 Mac 上，
为日常工作而设计。

- **以任务为中心，管理完整的生命周期。** 每件工作都是一个任务。懒鲸负责启动任务，为它分配 Agent 和项目的独立副本，让它休眠和唤醒，
  持续跟进，并在结束后清理。
- **所有操作，统一审批。** 发消息、写评论、推送代码、创建 PR，不论由哪个 Agent 发起，都会在同一个地方等你批准、修改或拒绝。
- **运行在已有的 Agent 之上。** 任务由 Claude Code 或 Codex 执行，使用你自己的订阅。你也可以用自己的密钥通过 API 添加模型；
  用这些模型执行任务的功能即将推出。
- **由插件组成。** Agent、应用连接、语音、自动执行和宠物都是插件。你可以只开启需要的，也可以自己编写：[docs/PLUGINS.md](PLUGINS.md)（英文）。

## 主要功能

| | |
|---|---|
| **一件事，一个任务** | 在对话框里说出要做的事，或者按 **+** 新建一个空任务。懒鲸会按模板（审查 PR、修复问题、回复消息、写报告等）建立任务，或转给已有的任务。每个任务都有独立的 Agent 会话和独立的 git 工作目录。 |
| **未经同意，不会对外发送** | 凡是对外的操作（Slack、Jira、Confluence、GitHub 评论和审查、`git push`），都会先被**操作闸门**拦下，变成一张卡片。卡片上写明助手有多大把握、依据是什么，由你批准、修改或拒绝。需要你拿主意的问题也用同样的方式提出。 |
| **一页看全** | 任务按状态分类：待处理、进行中、建议、休眠、已结束，还可以加标签、置顶、保持唤醒。每个任务都有时间线、操作记录、占用的资源，以及连接到会话的实时终端。 |
| **帮你留意消息** | 懒鲸按各自的频率查看 Slack、GitHub、Jira 和 Confluence：有新消息时查得勤一些，安静时放慢，其中 Slack 查得最勤。每条新消息只保存一次，并归入所属的对话，然后转给对应的任务、建议你新建任务，或直接显示给你；有人在等你时会发出桌面通知。 |
| **用完即清理** | 任务结束后，自动清理它的进程、tmux 窗口、工作目录和分支。如果还有未推送的改动，会停下来先问你。 |
| **可以聊天的宠物** | 懒鲸也可以是桌面上的小家伙，浮在所有应用之上，或待在页面一角。点一下就能打字或用语音和它说话。它平时安静地呼吸、眨眼，用动作告诉你懒鲸在忙什么，偶尔说上一句。你还可以换上自己的形象，见 [docs/PETS.md](PETS.md)。 |
| **还有** | 从你的纠正中积累的记忆；每日动态，展示今天的进展和以往每天完成的事；在本机运行的语音输入（Qwen3-ASR 或 Whisper），支持自定义词汇；定时自动执行；导出全部对话；浅色和深色外观；附带更新说明的自动更新。 |

## 工作原理

```mermaid
flowchart LR
  subgraph You["你"]
    B["浏览器<br/>React 页面"]
    T["终端<br/>tmux attach"]
  end

  subgraph LazyWhale["懒鲸服务 · 127.0.0.1:8860"]
    API["HTTP + WebSocket<br/>Fastify"]
    G{{"操作闸门"}}
    D["任务分派"]
    W["消息监听"]
    DB[("SQLite<br/>lazywhale.db")]
  end

  subgraph Sessions["tmux socket 'lazywhale'"]
    S1["Claude Code<br/>任务 M-12<br/>独立工作目录"]
    S2["Claude Code<br/>任务 M-13<br/>独立工作目录"]
  end

  subgraph Outside["外部服务"]
    SL["Slack"]
    GH["GitHub"]
    JI["Jira · Confluence"]
  end

  B <-->|"/api · /ws"| API
  T <--> S1
  API --- DB
  D -->|"启动 / 唤醒"| S1 & S2
  S1 & S2 -->|"hooks：每次工具调用"| G
  S1 & S2 -->|"MCP：propose_action、<br/>ask_user、report_done"| API
  G -->|"拦下，变成卡片"| B
  B -->|"批准 / 修改 / 拒绝"| G
  G -.->|"放行一次"| SL & GH & JI
  W -->|"定时查看"| SL & GH & JI
  W -->|"新消息"| D
```

每个会话都通过两条路与服务相连：

- **Claude Code hooks**：把每次工具调用、每条输入和每次停止都告诉服务。
- **MCP 服务**：为会话提供工具，用来说明打算做什么、汇报进展。

无论会话使用哪种权限模式，`PreToolUse` hook 都会运行，因此所有对外操作都必须经过闸门。

### 操作闸门

```mermaid
sequenceDiagram
  autonumber
  participant S as 任务会话
  participant G as 闸门（PreToolUse hook）
  participant P as 懒鲸页面
  participant U as 你
  S->>G: propose_action（内容、把握、依据）
  S->>G: 对外操作本身（例如发 Slack 消息）
  G-->>S: 暂不放行，已拦下，编号 A-42
  G->>P: 卡片 A-42，附上原文
  U->>P: 批准（或修改，或说明理由后拒绝）
  P->>S: "A-42 已批准"
  S->>G: 再次发起同一操作
  G-->>S: 30 分钟内放行一次
```

规则如下：

- 读取内容和修改本地文件直接通过，不产生卡片。
- `gh pr merge`、`kubectl` 等命令一律拒绝。
- 草稿修改后，新卡片会取代旧卡片，你不会误批过时的版本。

### 任务的生命周期

```mermaid
stateDiagram-v2
  direction LR
  state "建议" as proposed
  state "就绪" as ready
  state "进行中" as running
  state "等你处理" as waiting
  state "休眠" as sleeping
  state "已完成" as done
  [*] --> proposed: 来自一条消息
  [*] --> running: 在任务列表按 +
  proposed --> ready: 你按下开始
  ready --> running: 有空闲的会话名额
  running --> waiting: 有卡片或问题等你
  waiting --> running: 你作出答复
  running --> sleeping: 闲置 5 分钟
  sleeping --> running: 收到任何消息即唤醒
  running --> done: report_done
  done --> [*]: 10 分钟后清理
  done --> running: 你让它继续
```

### 消息监听

```mermaid
flowchart LR
  H["监听中心<br/>频率 · 时限 · 退避"] -->|查看| P["读取器<br/>Slack · GitHub · Jira · Confluence"]
  P -->|PollResult + commit| I["ingest<br/>一次事务"]
  I -->|"每条消息只存一次<br/>(INSERT OR IGNORE)"| C[("signals +<br/>conversations")]
  I -->|然后| K["推进该来源的读取位置"]
  I -->|发布| L1["通知<br/>每个对话一次"]
  I -->|发布| L2["分派<br/>任务 · 建议 · 记录"]
  I -->|发布| L3["卡片时效 ·<br/>审查任务 · 摘要"]
  H -.->|"查看卡住：中止并重试<br/>失败 3 次：标记断开并通知"| H
```

每个来源的间隔会自动调整：查到新消息（或你在那里发了消息）后，恢复到最短间隔；每次没有新消息，间隔就延长到 1.5 倍，
直到上限。页面上的标签显示最长间隔，鼠标悬停可查看当前间隔。

| 来源 | 工作时间 | 其他时间 | 关注的内容 |
|---|---|---|---|
| Slack | 2 → 10 分钟 | 5 → 30 分钟 | @ 你的消息、私信、你参与过的讨论串中的新回复 |
| Gmail | 5 → 30 分钟 | 15 分钟 → 1 小时 | 发给你的邮件、你回复过的邮件往来中的新回复 |
| 个人 Gmail、QQ 邮箱 | 5 → 15 分钟 | 10 → 30 分钟 | 同上；在 Connections 页面连接后，直接从邮箱读取（IMAP，只读） |
| GitHub | 5 → 30 分钟 | 15 分钟 → 1 小时 | 审查请求、@ 你的内容、指派给你的事项、你的 PR 的动态 |
| Jira | 10 → 30 分钟 | 30 分钟 → 1 小时 | 指派给你的工单、提到你或出现在你工单上的评论 |
| Confluence | 30 分钟 → 1 小时 | 1 小时 | 提到你的内容、你页面上的评论 |

为了让每个来源持续运转，并且消息不遗漏、不重复，监听中心遵循三条原则：

- **有时限。** 卡住的查看会被中止，迟到的结果会被丢弃。
- **先存储，再推进。** 消息保存之后，才推进该来源的读取位置。
- **按编号只存一次。** 每条消息按自己的编号只保存一次。

每个对话都保留较早消息的摘要，以及最近三条消息的原文。页面上已有的讨论串收到新回复时，会和第一条消息一样通知你。
详情见 [docs/ARCHITECTURE.md](ARCHITECTURE.md)（英文）。

## 运行环境

`scripts/setup.sh` 会准备好以下全部内容，`scripts/doctor.sh` 用来检查。

| | |
|---|---|
| macOS 13 或更高版本 | 目前唯一测试过的系统。懒鲸用到了 launchd、钥匙串和 macOS 通知，因此暂时无法在 Windows 和 Linux 上运行。 |
| Node 24 | 运行服务、构建页面。 |
| Claude Code 或 Codex | 使用你自己的登录。对话、摘要和消息监听需要 Claude Code；任务用两者之一即可运行。 |
| 存放项目的文件夹 | 默认是 `~/lazywhale-workspace`，由懒鲸自动创建，可以在「设置 → 通用」中更换。 |
| 可选 | `gh` 用于 GitHub；claude.ai 的连接器用于 Slack、Gmail、Jira 和 Confluence；ffmpeg 用于语音输入。 |

安装之后还可以添加的内容，见 [docs/AFTER-INSTALL.md](AFTER-INSTALL.md)（英文）。

## 开发

```sh
cd app
npm install
npm run dev              # 服务运行在 :8861，改动后自动重新加载；页面支持热更新
npm run typecheck        # 每次提交之前运行
npm test -- <name>       # 运行一个测试、一个模块或一个插件的测试，使用临时数据；--all 运行全部
```

- 请先阅读 [AGENTS.md](../AGENTS.md) 和 [docs/ARCHITECTURE.md](ARCHITECTURE.md)（均为英文），其中说明了：
  - 必须遵守的规则（闸门、密钥、只用临时数据测试）；
  - 每部分功能的代码在哪里；
  - 如何添加消息来源、设置项或界面风格。
- 提交说明就是更新说明，会显示在每位使用者的 Settings → Updates 中，并由提交钩子检查格式。
- 页面改动请在浏览器中检查：桌面和手机宽度，浅色和深色。

### 目录结构

共四个文件夹：应用本身，以及三类你可能会单独打开的内容。

```
app/                 懒鲸本身
  server/src/          服务端（Fastify、SQLite）
    index.ts             HTTP、WebSocket、定时器
    gate.ts              操作闸门
    tasks.ts             任务状态与清理
    sessions.ts          tmux、hooks、对话记录
    core/                消息总线、扩展宿主、编程助手、连接
    signals/             Slack、Jira、GitHub、Confluence 的读取器
    plugins/             懒鲸对话、消息监听、每日动态
    …                    记忆、收件箱、界面风格、自动更新
  server/test/         每项功能一个测试脚本
  web/src/             页面（React 19、TanStack Router 和 Query、xterm.js）
  shared/src/          服务端与页面共用的类型
  packages/            插件 SDK，以及插件运行所在的进程
  themes/              内置界面风格（lazywhale）
  pets/                内置宠物形象，即图标上的鲸鱼（lazywhale）
  looks/               编程助手在终端中的外观
  desktop/             宠物的桌面窗口（Electron，单独安装）
plugins/             Codex、Slack、Gmail、GitHub、Jira、Confluence、其他邮箱、语音、宠物、自动执行、对话历史
docs/                安装指南、配置、架构、插件、界面风格、宠物
scripts/             安装、检查、后台服务、更新、测试、提交说明检查、宠物绘制
```

## 更新

懒鲸每小时检查一次所跟随的分支。有新提交时，左栏底部会出现提示。Settings → Updates 会列出每个提交带来的变化，
点击按钮即可拉取代码、重新构建并重启服务。如果新版本无法启动，懒鲸会自动退回旧版本。

## 许可证

[MIT](../LICENSE)。下面提到的字体和价格表沿用各自的许可证。

## 致谢

会话的底层机制（tmux、hooks、对话记录跟踪、休眠与唤醒、网页终端）来自懒鲸的前身，即更早的几个工作台项目。

终端字体为 Meslo LGS（`app/web/src/fonts/`），版权归 André Berg 所有（2009、2010、2013），采用 Apache License 2.0
（`app/web/src/fonts/LICENSE.txt`）。

模型价格（`app/server/src/core/apiPrices.json`）来自 [models.dev](https://models.dev)，采用 MIT 许可证，版权归 models.dev 所有
（2025，`apiPrices.LICENSE`）。
