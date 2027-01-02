# 安装懒鲸（LazyWhale）

[English](INSTALL.md) · 中文

**最简单的办法：让你的编程助手来装。** 打开它，粘贴这段话：

```text
请在这台 Mac 上帮我装好懒鲸（LazyWhale）并启动。按照这份指南操作：
https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/docs/INSTALL-FOR-AGENTS.md
```

它会告诉你正在做什么，装好缺少的部分，需要登录时打开浏览器，最后在浏览器中打开懒鲸：http://localhost:8860 。在哪里粘贴：

| 你在用 | 粘贴到哪里 | 说明 |
|---|---|---|
| Claude Code | 在任意文件夹中运行 `claude` | 你已经登录过，通常什么都不用做 |
| Claude 桌面应用 | **Code** 标签页，任选一个文件夹（普通聊天无法安装软件） | 会补上 Claude Code 命令行程序（懒鲸需要它，只有桌面应用还不够），并打开浏览器让你登录，请使用与桌面应用相同的账号 |
| Codex | 在任意文件夹中运行 `codex` | Codex 离开沙箱前会询问你，请允许。懒鲸使用自己的一份 Codex，版本经过测试，所以会打开浏览器让你再登录一次 ChatGPT。你原来的 Codex 不受影响 |
| ChatGPT 桌面应用 | 侧边栏的 **Codex**，任选一个文件夹（不是普通聊天） | 与 Codex 相同 |
| Grok、Gemini 等其他助手 | 平时让它在你的 Mac 上干活的地方 | 它可以帮你安装懒鲸，但执行任务需要 Claude 或 ChatGPT 订阅 |

助手请求运行命令时，请允许。还没有编程助手？见[自己在终端中安装](#自己在终端中安装)。

## 需要准备什么

- 一台 Mac，系统为 macOS 13 或更高版本。目前只在 macOS 上测试过，Windows、Ubuntu 等其他系统尚未测试，暂不支持。
- 一个包含编程助手的订阅：**Claude**（Pro、Max、Team、Enterprise；免费版不包含 Claude Code），或者包含 Codex 的
  **ChatGPT**。任选一个就够，对话、后台工作和任务都能用。只有通过 claude.ai
  连接器读取的应用（Slack、Gmail、Jira、Confluence）需要 Claude；Slack 和 Jira 也可以用你自己的令牌。
- 几分钟时间，大部分在等待下载。

不需要提前安装别的东西。缺少的 Node 24、tmux、git 和助手的命令行程序，安装脚本都会补上。装有 Homebrew 时用它安装；没有时，
装到懒鲸自己的文件夹中（`~/.local/share/lazywhale-tools`），因此不需要输入 Mac 的密码。

## 安装前请了解

- **懒鲸只在你的 Mac 上运行**，地址是 http://localhost:8860，使用你自己的登录。登录 Mac 后自动启动。
- **任务会在你的 Mac 上读写文件、运行命令。** 使用 Claude Code 时默认先问你；设置向导和「设置 → 自动驾驶」中还可以选
  「只问危险的」或「全部放行（Bypass）」。懒鲸识别出的对外操作（发消息、推送代码、提交 pull request）都会先变成一张卡片，等你批准。
  它看不到哪些情况：[SECURITY.md](SECURITY.md)（英文）。
- **任务使用你的订阅额度。** 后台工作（摘要、记忆，以及连接之后读取 Slack、Jira）也会使用。
- 懒鲸不会合并任何 pull request。

## 自己在终端中安装

打开「终端」（按 ⌘ 空格，输入「终端」，按回车键），粘贴下面这一行，再按回车键：

```sh
curl -fsSL https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/scripts/setup.sh | bash
```

脚本会列出缺少的部分，询问一次，然后完成其余步骤。需要登录 Claude 或 ChatGPT 时，浏览器会自动打开，密码只在它们自己的页面上
输入。如果想先看看脚本内容：

```sh
git clone https://github.com/clchen-dev/LazyWhale.git ~/lazywhale
cd ~/lazywhale
scripts/setup.sh
```

如果中途停下，重新运行即可，脚本只做还没完成的部分。`scripts/setup.sh --help` 会列出全部选项。

你的项目放在 `~/lazywhale-workspace`，这个文件夹由懒鲸自动创建。如果想用已有的文件夹，可以在「设置 → 通用」中更换。任务只在项目的
独立副本（git worktree）中工作，不会直接改动原项目。

如果 Claude Code 从未启动过，安装脚本会替你跳过它首次启动时的问题（配色），否则任务会停在那里。之后随时可以在 Claude Code
中用 `/theme` 更改。

## 开始使用

1. 打开 http://localhost:8860。页面跟随这台 Mac 的语言，在「设置 → 通用」中可以切换。
2. 设置向导会自己打开。走完后，在对话框中写下要做的事，懒鲸会为它建立任务。
3. 需要 Slack、Gmail、Jira 等应用时，在「设置 → 连接器」中连接。它们一开始都是关闭的。
4. 需要在 GitHub 上提交 pull request 时：先安装 [`gh`](https://cli.github.com)，再运行 `gh auth login`。

语音输入、令牌、多个账号和其他设置：[AFTER-INSTALL.md](AFTER-INSTALL.md)（英文）。

## 遇到问题

在懒鲸的文件夹中运行 `scripts/doctor.sh`，它会逐项检查，不做任何更改。

| 现象 | 处理办法 |
|---|---|
| 页面打不开 | 先运行 `scripts/service.sh status`，再运行 `scripts/service.sh restart`；查看日志：`scripts/service.sh logs` |
| 提示 8860 端口被占用 | 用 `lsof -nP -iTCP:8860` 查看是哪个程序，退出后重新运行安装脚本 |
| Claude Code 显示未登录 | 在终端运行 `claude auth login`，用已订阅的账号登录 |
| 提示尚未测试过某个 Codex 版本 | 运行 `scripts/setup.sh --agent codex`，会为懒鲸安装经过测试的版本 |
| 任务无法启动，「工作区仓库」显示为红色 | 只有在 `workspace.repo` 中指定了自己的仓库时才会出现：该文件夹不存在，或不是 git 仓库；请在 `~/.config/lazywhale/lazywhale.json` 中修改或删除 |
| 提示 `Host … is not allowed` | 请用 http://localhost:8860 打开 |

## 更新

「设置 → 更新」会显示新内容，并提供更新按钮。手动更新：

```sh
cd ~/lazywhale && git pull && scripts/setup.sh && scripts/service.sh restart
```

重启期间，正在运行的任务不会中断。

## 卸载

先在页面上删掉模型 API（设置 → 模型）和添加的工具（设置 → 连接器），这样它们的密钥会从钥匙串中删除。

```sh
cd ~/lazywhale
scripts/service.sh uninstall         # 停止运行，并取消登录后自动启动
tmux -L lazywhale kill-server        # 结束所有任务会话
```

你的数据会保留，直到你自己删除：`~/.local/state/lazywhale`（任务、卡片、对话）、`~/.config/lazywhale`（设置和令牌）、
`~/lazywhale-tasks`（任务处理过的文件，删除前请确认没有还需要的内容）、`~/lazywhale-workspace`（你的项目，请保留）、
`~/.local/share/lazywhale-workspace`，以及
`~/.local/share/lazywhale-tools`（如果有，是懒鲸自己的 Node、tmux 和 git）。通过 Homebrew 安装的程序和编程助手都是普通程序，其他软件可能也在使用。
