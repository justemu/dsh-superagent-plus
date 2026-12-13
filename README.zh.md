# dsh-superagent-plus

[English](README.md)

> **[`deepseek-ai/dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype) 的增强 fork**（MIT，原始版权声明见 [LICENSE](LICENSE)）。上游是一个**仅供参考的研究原型，并非 DeepSeek 官方产品**——请将其视为研究代码，在自己的环境中使用前先审查并改造。本 fork 保留该免责声明：全文见上游 README。

dsh-superagent-plus 是一个面向单个 GitHub 仓库的主动式编码 agent，以 bundle 形式打包给 [DeepSeek Harness](https://www.deepseek.com/en/harness/)。它监听 GitHub，并可选地监听 Feishu。当某个被允许的人向 agent 请求工作时，它会开一个 work item，在自己的 agent 会话与目录中完成它，并在原始会话中作答，例如给出一个 pull request。一个 web 面板展示哪些事需要人来处理。

这也是一种与 agent 共事的方式：**占用尽可能少的人类注意力，产出尽可能多的价值。** [上游 docs/000-philosophy.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/000-philosophy.md) 解释了这一原则以及它对操作者的要求。

![Superagent Plus overview panel](https://raw.githubusercontent.com/justemu/dsh-superagent-plus/main/assets/panel-overview.png)

## 状态

| 阶段 | 范围 | 状态 |
| --- | --- | --- |
| 1 | 基线、重命名为 `dsh-superagent-plus`、DSH 0.3.0-rc.1 兼容性冒烟、Windows 移植设计 | ✅ [PHASE1-REPORT.md](PHASE1-REPORT.md), [docs/PORTING-Windows.md](docs/PORTING-Windows.md) |
| 2A | 原生 Windows 运行时：平台感知的路径 schema、`.cmd` worker 垫片、替代 Python 脚本的 Node 服务脚本、`pwsh`/`powershell` 准备命令、平台门控测试 | ✅ [PHASE2A-REPORT.md](PHASE2A-REPORT.md); typecheck 0 错误, **1169 tests pass / 31 skipped with reasons / 0 fail**, build OK |
| 2B | DingTalk source：能力探针与实现设计 | ✅ [docs/DINGTALK-SPIKE.md](docs/DINGTALK-SPIKE.md); 产品代码已在下面的 dingtalk 阶段落地 |
| 3 (dingtalk) | DingTalk source MVP：带负载增强的事件流消费、回填 + 线程轮询循环、允许列表成员同步、幂等线程回复、worker skill、26 tests | ✅ [PHASE3-DINGTALK-REPORT.md](PHASE3-DINGTALK-REPORT.md); 以 `disabled: true` 发布, 测试对真实 `dws` 零调用; 真实登录集成待完成 |
| 3 (docs) | Windows 运维手册、商店上架前置条件、DSH 0.3.0 面板验证 | ✅ [docs/009-windows.md](docs/009-windows.md), [docs/DETAIL.md](docs/DETAIL.md), [COMPATIBILITY.md](COMPATIBILITY.md) |
| 4 | 集成：DingTalk 接线（resources/locales/skill 链）、npm 发布字段、商店前置条件；面板浏览器渲染已用截图验证 | ✅ [PHASE4-INTEGRATION-REPORT.md](PHASE4-INTEGRATION-REPORT.md); 全套件 **1195 pass / 31 skipped / 0 fail** |

已在 **Windows 11 + Node 22.16 + DeepSeek Harness 0.3.0-rc.1** 上验证；兼容性证据、测试矩阵与已知限制见 [COMPATIBILITY.md](COMPATIBILITY.md)。

## 本 fork 新增了什么

有两个特性使本 fork 区别于上游原型：

- **原生 Windows 支持**——*自 Phase 2A 起可用*。上游假定 POSIX 主机；本 fork 可原生运行于 Windows 11：跨平台 Node 服务 runner（`scripts/dsh-superagent-plus.mjs`：start/stop/status/restart、日志、停止标记、API 健康检查、同样四个退出码）、`.cmd` 命令垫片、平台感知的 setup 探测与路径 schema、`pwsh`/`powershell` 准备命令，以及平台门控测试。需要 Node 22.16+/24+ 与 git 2.32+（Git for Windows）；两个平台上都不再需要 tmux 和 Python。Windows 日常运维——服务脚本、垫片、setup/prepare、任务计划程序每小时检查、沙箱限制与故障排查——见 [docs/009-windows.md](docs/009-windows.md)；移植设计与工具链的环境变通办法见 [docs/PORTING-Windows.md](docs/PORTING-Windows.md)。
- **可选的 DingTalk source**——*在阶段 3 实现，默认关闭*。在既有 GitHub 与 Feishu source 之外，DingTalk source 让团队从 DingTalk 群聊中请求工作，遵循 [docs/008-cookbook.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/008-cookbook.md) 中记录的同一套 Source 插件架构。[docs/DINGTALK-SPIKE.md](docs/DINGTALK-SPIKE.md) 中的探针以只读方式试用了 `dws` CLI（11 个 cookbook 步骤：8 ready、3 partial、0 missing），并选定 **Plan A——一个专属 DingTalk 用户账号、独立的 `DWS_CONFIG_DIR`、以事件流为主触发、轮询为回退**，把 bot 身份仅留作未来开关，待 `dws` 提供 bot 事件、幂等发送与线程写入后再启用。实现（[PHASE3-DINGTALK-REPORT.md](PHASE3-DINGTALK-REPORT.md)）交付了带负载增强的事件消费、回填与线程轮询循环、允许列表成员同步、幂等线程回复以及一个 worker skill，由 26 个测试覆盖且对真实 `dws` **零调用**；该 source 以关闭状态发布，等待一次真实的 `dws` 登录集成（部署时进行）。

## 安装

### 从本仓库（我们测试的方式）

```sh
pnpm install && pnpm build
dsh superagent --from-default-profile web --dump-config   # creates the profile; skip if it exists
dsh plugin --profile superagent add "link:$PWD"
node scripts/dsh-superagent-plus.mjs start
```

在 Windows 上，同样的命令在 PowerShell 中运行（`link:$PWD` 是检出路径；`cmd.exe` 使用 `link:%CD%`），不涉及 tmux 或 Python——见 [docs/006-deployment.md](docs/006-deployment.md) §Windows 与 [docs/009-windows.md](docs/009-windows.md)。

### 测试 profile（仅用于验证）

要在不触碰你日常使用的 profile 的情况下试用本 bundle，把 `DSH_HOME` 重定向到检出目录并使用一个一次性的 profile——[COMPATIBILITY.md](COMPATIBILITY.md) 中的兼容性冒烟就是这样跑的：

```powershell
# PowerShell; on POSIX: export DSH_HOME=<checkout>/.cache/dsh-home
$env:DSH_HOME = "$PWD\.cache\dsh-home"
dsh sa-plus-test --from-default-profile web --dump-config
dsh plugin --profile sa-plus-test add "link:$PWD"
dsh sa-plus-test --no-open          # panel on 127.0.0.1:3099
```

事后删除 `.cache\dsh-home` 即可清除所有痕迹。

### 从商店安装

- **预构建 tarball——现已可用**（v0.1.0 release asset，无需构建步骤）：

  ```sh
  dsh plugin add https://github.com/justemu/dsh-superagent-plus/releases/download/v0.1.0/dsh-superagent-plus-0.1.0.tgz
  ```

- **npm（推荐）**：`dsh plugin add dsh-superagent-plus` —— 包发布后即生效（发布进行中）。注意 pnpm 解析到的版本至少已有 24 小时，因此首次发布后要显式指定版本：`dsh plugin add dsh-superagent-plus@0.1.0`。
- 在其中任一方式可用之前，用 `link:` 从本检出安装（如上）。商店上架前置条件记录在 [PHASE3-DOCS-REPORT.md](PHASE3-DOCS-REPORT.md)。

### 用 agent 完成设置

设置有许多步骤，所以由一个 agent 陪你完成。对你的编码 agent 说：

> 读取本仓库的 SETUP.md，帮我设置 dsh-superagent-plus。

它每次只问一个简短问题，完整计划只展示一次，然后安装并配置好一切。[SETUP.md](SETUP.md) 是它遵循的依据（其探测逻辑有 Windows 分支）。

## 它读写什么、连接什么

**它读取的文件**

- 自身已安装的包（`package.json`、`cordis.patch.yml`、`locale/*.json`、`prompts/`、`skills/`、`docs/`）以及该 profile 的 `cordis.patch.yml`——bundle 补丁与 agent 预设就在那里。
- 它监视的那一个 GitHub 仓库，通过 `gh` CLI 与 `git`。
- IM 内容只经由已配置的 CLI 读取——Feishu 用 `lark-cli`、DingTalk 用 `dws`——且仅限 Source 收到的那些会话；除消息、线程与群成员关系外，不从这些平台读取任何其他内容。

**它写入的文件**（仅限 profile 的 `stateDir`、执行目录以及每个 ticket 的 worktree 之内）

- `orchestrator.sqlite` —— 触发器、ticket、决策、prompt 修订与 KV —— 外加 `stateDir` 目录锁。
- `worker-bin` / `worker-gitconfig`：命令垫片与专用的 git credential helper，worker 的 shell 在其下运行，因此 worker 绝不会使用你自己的凭证。
- 每个 ticket 在执行目录下的 worktree（默认 `stateDir/work`），由 `git` 创建。
- 服务 runner 的日志文件与手动停止标记（`scripts/dsh-superagent-plus.mjs`）。

任何凭证、token 或密钥都不会写入 prompt、ticket 或日志。

**它连接的外部服务**

- `github.com` —— 被监视仓库的 issue、pull request、check 与评论，经 HTTPS 通过 `gh` 与 `git` 访问。
- 你启用的那个可选 Source 背后的 IM 平台：**Feishu**（`lark-cli`）和/或 **DingTalk**（`dws`，默认关闭）；Source 关闭时不会连接该平台。
- DeepSeek Harness 中配置的模型 provider —— prompt 与工具调用经 DSH 到达它；本 bundle 自身不提供任何模型访问。

## 文档

编号文档来自上游原型，仍描述共享的领域模型；凡本 fork 重命名了用户可见标识符（插件入口 id、agent 预设 id、服务脚本）之处，以本仓库的副本为准。

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md): 手动设置、配置、升级与故障排查（含 Windows 章节）
- [007 Architecture](docs/007-architecture.md)
- [008 Cookbook](docs/008-cookbook.md): 添加一个 Source
- [009 Windows](docs/009-windows.md): Windows 运维手册（本 fork）
- [PORTING-Windows.md](docs/PORTING-Windows.md): Windows 移植设计（本 fork）
- [DINGTALK-SPIKE.md](docs/DINGTALK-SPIKE.md): DingTalk source 能力探针与设计（本 fork）
- [COMPATIBILITY.md](COMPATIBILITY.md): DSH 版本、测试矩阵与面板验证证据（本 fork）
- [DETAIL.md](docs/DETAIL.md): 插件详情页内容（本 fork）

## 开发

`pnpm check` 运行 typecheck、测试与构建。

在 Windows 上，见 [docs/PORTING-Windows.md](docs/PORTING-Windows.md)，了解当前在 DeepSeek Harness 工作区沙箱内运行工具链所需的环境变通办法；简版见 [docs/009-windows.md](docs/009-windows.md) §9。在那里测试必须以 `--pool=threads` 运行。

## 许可证

[MIT](LICENSE) —— 版权归 `deepseek-ai/dsh-superagent-prototype` 的原作者所有，如 LICENSE 中所记录。
