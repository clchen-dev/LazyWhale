<div align="center">

# 懒鲸 LazyWhale

**Claude Code 与 Codex 的个人任务工作台**

在一个本地页面上，查看所有编程助手正在做什么，以及有哪些事情在等你处理。

[English](README.md) · 中文

[安装](docs/INSTALL.zh.md) · [安装之后](docs/AFTER-INSTALL.md) · [配置](docs/CONFIG.md) · [架构](docs/ARCHITECTURE.md) · [安全](SECURITY.md)

</div>

---

## 安装

**让你的编程助手来装。** 把下面这段话发给 Claude Code、Codex、Claude 桌面应用的 Code 标签页，或 ChatGPT 桌面应用里的 Codex：

> 请在这台 Mac 上帮我安装懒鲸（LazyWhale）。先阅读
> https://github.com/clchen-dev/LazyWhale/blob/main/docs/INSTALL-FOR-AGENTS.md ，然后按里面的步骤操作。

**或者自己动手**，在「终端」中运行：

```sh
curl -fsSL https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/scripts/setup.sh | bash
```

两种方式都会先列出缺少什么，征得你同意后再安装，并带你完成登录。你需要一台 Mac，以及包含 Claude Code 或 Codex 的
Claude 或 ChatGPT 订阅。如果你只有桌面应用，安装脚本会补上命令行程序。各种情况的详细步骤见[安装指南](docs/INSTALL.zh.md)。

## 能做什么

| | |
|---|---|
| **一件事，一个任务** | 在对话框里说出要做的事，懒鲸会为它建立任务，或转给已有的任务。每个任务都有独立的会话和独立的 git 工作目录。 |
| **未经同意，不会对外发送** | 发消息、写评论、推送代码、提交 pull request 之前，都会先变成一张卡片，由你批准、修改或拒绝。 |
| **一页看全** | 任务按状态分类：待处理、进行中、建议、休眠、已结束。每个任务都有对话、终端、时间线和它占用的资源。 |
| **帮你留意消息** | 连接 Slack、Gmail、GitHub、Jira、Confluence 之后，新消息会转给对应的任务，或建议你新建任务；有人在等你时会发出通知。 |
| **用完即清理** | 任务结束后，自动清理它的进程、工作目录和分支。如果还有未推送的改动，会先问你。 |
| **还有** | 桌面宠物、在本机运行的语音输入、定时自动执行、对话导出、从你的纠正中积累的记忆，以及浅色和深色外观。 |

## 安全

懒鲸只在你的 Mac 上运行，使用你自己的登录。任务可以直接读写文件、运行命令，凡是对外的操作都要经过你批准。
详情见 [SECURITY.md](SECURITY.md)（英文）。

## 许可证

[MIT](LICENSE)。工作原理、开发方式和致谢见 [English README](README.md)。
