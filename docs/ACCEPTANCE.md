# ACCEPTANCE — 部署期验收清单 / Deployment acceptance checklist

这份清单回答一个问题：**怎么最终判定 dsh-superagent-plus 功能符合预期、可以正常运行。**
本机开发环境（Windows + DSH 沙箱）已完成的部分见下表；剩余项需要在**普通终端的部署环境**里按本文步骤走完。

This checklist answers one question: how to finally confirm that dsh-superagent-plus works as
intended. What the development machine (Windows + the DSH workspace sandbox) already proved is
listed below; the rest must be walked through in a real deployment on an ordinary terminal.

## 已验证（无需重做 / Already verified）

| 项 | 证据 |
| --- | --- |
| 构建与全量测试 | typecheck 0 错；1195 通过 / 31 平台跳过 / 0 失败；CI 三矩阵（ubuntu22/24 + windows22）全绿，Ubuntu 真实执行全部 POSIX 套件 |
| DSH 0.3.0-rc.1 加载与启动 | 冒烟：4 条 bundle entry 挂载、零警告、`orchestrator.sqlite` 建库、管理 API 200/403/404 契约 |
| 面板渲染 | 浏览器实开：侧栏入口、六个中文标签页、概览/设置/执行页内容（截图见 `assets/`、`screenshots.json`） |
| 服务脚本 | start/status/stop/restart 真实走通；77 分钟长跑八健康项无错误态（见 `COMPATIBILITY.md` §3.3/§4.5） |
| 安装链路 | Release tarball → 全新 profile `dsh plugin add` → dump-config 四条 entry 齐 |

## 部署环境前提 / Prerequisites

在**普通终端**（非 DSH 工作区沙箱）准备：

1. Node 22.16+/24+、git 2.32+、DSH 在 `engines.dsh` 范围内且已配置模型。
2. **GitHub CLI**：安装 `gh` 并用**专用机器人账号**（不是你本人的账号）登录——`gh-agent` 包装方式见 `docs/006-deployment.md` Accounts 节。
3. 一个 github.com 仓库，机器人账号有写权限。
4. （可选）钉钉：按 `docs/DINGTALK-SPIKE.md` 方案 A 准备专用 `DWS_CONFIG_DIR` 账号；（可选）飞书：bot 身份 `lark-cli`。

## 步骤 1 — 安装与启动 / Install and start

```sh
# 三选一：npm（发布后）/ Release tarball / 源码 link:
dsh plugin add dsh-superagent-plus@0.1.0        # pnpm 有 24h 发布等待期，首发需显式版本
# 或: dsh plugin add https://github.com/justemu/dsh-superagent-plus/releases/download/v0.1.0/dsh-superagent-plus-0.1.0.tgz

node scripts/dsh-superagent-plus.mjs start      # Windows 与 POSIX 同一命令
node scripts/dsh-superagent-plus.mjs status     # 必须 exit 0
```

**通过标准**：`status` 退出码 0；面板打开后"系统问题"为空（或仅剩你尚未填写的配置项）。

## 步骤 2 — 配置（或按 SETUP.md 走问答式）

面板 → 设置，最小闭环四项：

1. **来源**：GitHub 仓库 `owner/name` + 机器人 `gh` CLI 绝对路径 → 保存后自动重新检查。
2. **评估**：允许名单加上**你自己的 GitHub login**（否则没有任何请求能成为工单）。
3. **执行**：`directory`（准备命令用 `git worktree`，见 006 §Execution 的示例，Windows 用 pwsh 分支）。
4. **提示词**：披露行、commit 作者、auto-merge 条件（按团队需要）。

**通过标准**：`status` 仍为 0；概览页"部署检查未通过"与"名单为空"两条消失。

## 步骤 3 — 端到端验收 A：真实 issue → PR（核心闭环）

用**允许名单里的账号**在被监听仓库发一条评论：`@<机器人账号> 修一下 <某处小问题>`，然后逐环核对：

| # | 观察点 | 通过标准 |
| --- | --- | --- |
| 1 | 1 分钟内 | 面板概览出现工单（触发→评估→接单） |
| 2 | 原线程 | 出现**一条**确认回复（ack，点名改动对象与预期结果） |
| 3 | 执行目录 | 新建工单目录与 `agent/<工单名>` 分支（`git worktree`） |
| 4 | worker Session | 独立 `worker-<id>` 会话在干活；进度**不**刷原线程 |
| 5 | GitHub | 机器人账号开出 PR（PR 描述按交付要求含证据；UI 改动须有 Before/After） |
| 6 | 原线程 | **只在 PR 就绪时**收到一条交付消息（≤100 词、含 PR 链接） |
| 7 | 人在 PR 提修改意见 | 意见到达 worker、修复推送；已解决的评审线程静默 resolve |
| 8 | 面板 | 工单状态随阶段流转（working → awaiting review → ended），结束后线程内后续人类消息可恢复它 |

**通过标准**：8 环全部符合；任何一环不符，按 `docs/006-deployment.md` Troubleshooting 定位并记录。

## 步骤 4 — 验收 B：observe 模式（主动式评估）

1. 面板 → 评估：accept mode 置 `observe`。
2. 让**不在允许名单**的人（或你自己不开 @）在仓库里产生一段"讨论定案"的对话。
3. **通过标准**：评估页出现一条判定记录（"本会接单"类），但**没有**真的开工——确认观察模式只记录不执行后，再按 000 哲学的原则决定是否切 `auto`。

## 步骤 5 — 验收 C：可选 IM 源（钉钉 / 飞书）

- **钉钉**：专用 `DWS_CONFIG_DIR` 登录 → 面板启用钉钉来源 → 群里 @ 机器人派活 → 核对 `docs/DINGTALK-SPIKE.md` §4.3 的 10 项待验清单，重点：**事件侧与读取侧的 sender id 是否同一 ID 空间**（不一致会导致白名单对不上）、线程回复幂等（同 key 24h 不重发）、`gone`（撤回/解散）的保守处理。
- **飞书**：bot 身份 `lark-cli` 配置 → 同样走 @ 派活 → 回复落在原话题。

**通过标准**：IM 侧完成 ack → PR → 交付的完整一轮，且重复消息不产生重复工单（Trigger id 全路径去重）。

## 步骤 6 — 验收 D：值守与长跑

- 按 `docs/009-windows.md` §5（Windows 计划任务）或 `docs/006-deployment.md` Hourly check（POSIX）建立**每小时自检**：`status` exit 0 静默、exit 2/3 上报。
- 连续运行 ≥24 小时后复查：健康项无 error、`orchestrator.sqlite` 增长正常、无重复进程。

## 最终判定 / Final verdict

- 步骤 1–3 全过 = **核心功能符合预期**（这是判定的最小充分集）。
- 步骤 4–6 按启用的特性选做；钉钉源在真实联调通过前保持默认 `disabled`。
- 已知未验证项与环境限制的完整清单见 `COMPATIBILITY.md` §4.5 与 §5。
