<!--
  Superagent Plus — plugin detail page.

  dsh-doc convention (references/plugin-details.md): once a feature image exists, this
  document becomes exactly one image line — `![…](preview.svg)` — while functionality and
  usage live in locale `meta.description`. The image line is kept commented out below so
  no broken image renders before `preview.svg` is drawn (screenshot slots are listed at
  the end). The bilingual description, capability list and configuration reference the
  detail page carries today are the longer-form text for the store listing.
-->

# Superagent Plus — detail

## Description (English)

Proactive coding agent for one GitHub repository, packaged as a DeepSeek Harness bundle. It watches GitHub (and optionally Feishu) for requests from an allowed list, turns each authorized request into a Ticket, runs it in its own agent Session and worktree, and answers back in the original conversation — often with a pull request. A web panel shows what needs a person: open requests, sources, policy, execution and prompt settings. Ships with native Windows support.

## 描述（中文）

面向单个 GitHub 仓库的主动式编码代理，以 DeepSeek Harness bundle 形式交付。它监听 GitHub（以及可选的飞书）里来自准入名单的请求，把每个获授权的请求变成 Ticket，在独立的 Agent 会话与 worktree 中执行，并回到原会话作答——通常是一个 PR。Web 面板呈现需要人工处理的内容：待办请求、数据源、准入策略、执行配置与提示词设置。已支持 Windows 原生运行。

## Capabilities / 能力

- **Sources**：GitHub 仓库轮询（Issue / PR / 评论 / CI），可选飞书群消息；同一套 Source 插件架构（见 `docs/008-cookbook.md`）。
- **Policy**：准入名单与逐源准入行（allowed / bots / admission），只有名单里的人能把请求变成 Ticket。
- **Execution**：每个 Ticket 独立目录 + prepare 命令（POSIX `sh -c`，Windows `pwsh`/`powershell`/`cmd`），worker 使用独立的 `worker-bin` 命令垫片与 `worker-gitconfig` 凭据配置。
- **Panel**：Overview / Sources / Policy / Execution / Prompts，以及管理 HTTP API（回环 + `x-orchestrator-request: 1`）。
- **Service runner**：`node scripts/dsh-superagent-plus.mjs {start|stop|restart|status}`，四个退出码契约，日志轮转、人工停止标记、每小时自检可接入。
- **Windows 原生**：`.cmd` 垫片、平台化的路径 schema、detached 启动、任务计划示例，见 `docs/009-windows.md`。

## Configuration / 配置项

| 位置 | 键 | 说明 |
| --- | --- | --- |
| `cordis.patch.yml`（profile） | `stateDir` | 绝对路径：数据库、锁、`worker-bin`、`worker-gitconfig`、Ticket 目录；升级前备份 |
| 同上 | `promptMaxChars` / `admissionContextMaxPages` / `admissionContextTimeoutMs` | 提示词上限与评估读取页数/超时 |
| 同上 | `webserver` | 面板端口 |
| 面板 → Sources | `repository`、`cli`（及飞书 `cli`/`chats`/…） | 仓库与 agent CLI / bot CLI |
| 面板 → Policy | `rules`、`sources.<id>.allowed/bots/admission` | 谁可以派活 |
| 面板 → Execution | `directory`、`prepare`、`blockedCommands`、`model`、`maxWorkers` | 工作目录与命令 |
| 面板 → Prompts | 团队段落 | 披露行、review bot、提交作者、auto-merge 条件 |
| 环境变量 | `DSH_SUPERAGENT_PROFILE`、`DSH_SUPERAGENT_URL` | 服务脚本默认 profile / URL |
| 环境变量 | `DSH_HOME` | 重定位 `~/.dsh`（测试 profile 用） |

## Requirements / 运行要求

- DeepSeek Harness within `engines.dsh` (`^0.2.1-alpha.2 || ^0.3.0-rc.1`)；Node `^22.19.0 || >=24.0.0`；git 2.32+（Git for Windows）；GitHub CLI 2.48+。
- POSIX 上需 tmux；**Windows 不需要 tmux / Python**。
- 一个 github.com 仓库与一个专用 agent 账号（不是你自己的账号）。

## Screenshot slots / 截图位（占位，待补）

- [ ] Overview：待处理请求列表与运行状态
- [ ] Sources 设置页：GitHub 仓库与 agent CLI
- [ ] Ticket 详情：会话、worktree、交付回执
- [ ] Execution 设置：目录与 prepare 命令（Windows 分支）

<!--
  ![Superagent Plus overview](preview.svg)
-->
