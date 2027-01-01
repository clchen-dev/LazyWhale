# 安装懒鲸（LazyWhale）

[English](INSTALL.md) · 中文

**最简单的办法：让你的编程助手来装。** 把下面这段话发给它：

> 请在这台 Mac 上帮我安装懒鲸（LazyWhale）。先阅读
> https://github.com/clchen-dev/LazyWhale/blob/main/docs/INSTALL-FOR-AGENTS.md ，然后按里面的步骤操作。

它会先列出缺少什么，征得你同意后再安装，需要登录时会打开一个窗口。在哪里发这段话：

| 你在用 | 看这一节 |
|---|---|
| 终端里的 Claude Code | [A](#a-终端里的-claude-code) |
| 终端里的 Codex | [B](#b-终端里的-codex) |
| Claude 桌面应用 | [C](#c-claude-桌面应用) |
| 带 Codex 的 ChatGPT 桌面应用 | [D](#d-带-codex-的-chatgpt-桌面应用) |
| 都还没有，或者想自己动手 | [E](#e-自己在终端中安装) |

## 需要准备什么

- 一台 Mac，系统为 macOS 13 或更高版本。目前只在 macOS 上测试过，Windows、Ubuntu 等其他系统尚未测试，暂不支持。
- 一个包含编程助手的订阅：**Claude**（Pro、Max、Team、Enterprise；免费版不包含 Claude Code），或者包含 Codex 的
  **ChatGPT**。使用 Claude 时，全部功能可用。只有 ChatGPT 时，任务由 Codex 执行，但对话、摘要和连接（Slack、Gmail、Jira）
  无法使用，这些功能需要 Claude。
- 大约 15 分钟，大部分时间在等待下载。

不需要提前安装别的东西。缺少的 Homebrew、Node 24、tmux 和助手的命令行程序，安装脚本都会补上。

## 安装前请了解

- **懒鲸只在你的 Mac 上运行**，地址是 http://localhost:8860，使用你自己的登录。登录 Mac 后自动启动。
- **任务不会每一步都问你。** 任务可以在你的 Mac 上读写文件、运行命令；凡是对外的操作（发消息、推送代码、提交 pull request），
  都会先变成一张卡片，等你在页面上批准。
- **任务使用你的订阅额度。** 后台工作（摘要、记忆，以及连接之后读取 Slack、Jira）也会使用。
- 懒鲸不会合并任何 pull request。

## A. 终端里的 Claude Code

1. 在任意文件夹中运行 `claude`。
2. 发送上面那段话，并允许它请求运行的命令。
3. 随后会打开一个「终端」窗口：按回车键同意，再按提示操作。你已经登录过，所以需要回答的很少。

## B. 终端里的 Codex

1. 在任意文件夹中运行 `codex`。
2. 发送上面那段话。Codex 在沙箱中工作，下载和安装之前会询问你，请允许。
3. 随后会打开一个「终端」窗口，并要求你再登录一次 ChatGPT：懒鲸使用自己的一份 Codex，版本经过测试，登录也是单独的。
   你原来的 Codex 不受影响。

## C. Claude 桌面应用

1. 打开 **Code** 标签页（普通聊天无法安装软件），选择一个文件夹，空文件夹也可以。
2. 发送上面那段话，并允许它请求运行的命令。
3. 随后会打开一个「终端」窗口，安装 Claude Code 命令行程序（懒鲸需要它，只有桌面应用还不够），并打开浏览器让你登录，
   请使用与桌面应用相同的账号。
4. Claude Code 会启动一次，询问配色等几个问题。回答完后输入 `/exit`，安装会继续进行。

## D. 带 Codex 的 ChatGPT 桌面应用

1. 在侧边栏选择 **Codex**（普通聊天无法安装软件），打开一个文件夹，空文件夹也可以。
2. 发送上面那段话，并允许它请求运行的命令。
3. 随后会打开一个「终端」窗口，为懒鲸安装 Codex，并打开浏览器让你登录，请使用与桌面应用相同的账号。

## E. 自己在终端中安装

打开「终端」（按 ⌘ 空格，输入「终端」，按回车键），粘贴下面这一行，再按回车键：

```sh
curl -fsSL https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/scripts/setup.sh | bash
```

脚本会列出缺少的部分，询问一次，然后一步步带你完成。如果想先看看脚本内容：

```sh
git clone https://github.com/clchen-dev/LazyWhale.git ~/lazywhale
cd ~/lazywhale
scripts/setup.sh
```

过程中可能需要你：

| 需要什么 | 原因 |
|---|---|
| 输入 Mac 的登录密码 | 安装 Homebrew 需要；输入时屏幕上不会显示 |
| 在浏览器中登录 | 登录 Claude 或 ChatGPT；密码只在它们自己的页面上输入 |
| 回答 Claude Code 的几个问题 | 首次启动时会询问；回答完后输入 `/exit` |

如果中途停下，重新运行即可，脚本只做还没完成的部分。`scripts/setup.sh --help` 会列出全部选项，例如用 `--workspace`
让任务在你已有的 git 仓库中工作。

## 开始使用

1. 打开 http://localhost:8860。页面默认是英文，在 Settings → General 中可切换为中文。
2. 使用 Claude Code 时：在对话框中写下要做的事，懒鲸会为它建立任务。只有 Codex 时：点击 **+** 旁边的箭头。
3. 需要 Slack、Gmail、Jira 等应用时，在「连接」页中连接。它们一开始都是关闭的。
4. 需要在 GitHub 上提交 pull request 时：先运行 `brew install gh`，再运行 `gh auth login`。

语音输入、令牌、多个账号和其他设置：[AFTER-INSTALL.md](AFTER-INSTALL.md)（英文）。

## 遇到问题

在懒鲸的文件夹中运行 `scripts/doctor.sh`，它会逐项检查，不做任何更改。

| 现象 | 处理办法 |
|---|---|
| 页面打不开 | 先运行 `scripts/service.sh status`，再运行 `scripts/service.sh restart`；查看日志：`scripts/service.sh logs` |
| 提示 8860 端口被占用 | 用 `lsof -nP -iTCP:8860` 查看是哪个程序，退出后重新运行安装脚本 |
| Claude Code 显示未登录 | 在终端运行 `claude auth login`，用已订阅的账号登录 |
| 提示尚未测试过某个 Codex 版本 | 运行 `scripts/setup.sh --agent codex`，会为懒鲸安装经过测试的版本 |
| 任务无法启动，工作区显示为红色 | `workspace.repo` 指向的文件夹不存在，或不是 git 仓库；请在 `~/.config/lazywhale/lazywhale.json` 中修改 |
| 提示 `Host … is not allowed` | 请用 http://localhost:8860 打开 |

## 更新

「设置 → 更新」会显示新内容，并提供更新按钮。手动更新：

```sh
cd ~/lazywhale && git pull && scripts/setup.sh && scripts/service.sh restart
```

重启期间，正在运行的任务不会中断。

## 卸载

```sh
cd ~/lazywhale
scripts/service.sh uninstall         # 停止运行，并取消登录后自动启动
tmux -L lazywhale kill-server        # 结束所有任务会话
```

你的数据会保留，直到你自己删除：`~/.local/state/lazywhale`（任务、卡片、对话）、`~/.config/lazywhale`（设置和令牌）、
`~/lazywhale-tasks` 和 `~/lazywhale-workspace`（任务处理过的文件，删除前请确认没有还需要的内容）。Homebrew、Node、tmux 和
编程助手都是普通程序，其他软件可能也在使用。
