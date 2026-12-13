# Phase 3 报告 — Windows 运维文档 + 商店上架前置 + 0.3.0 面板核验

日期：2026-12-14　|　执行：dev-phase3-docs 会话　|　项目：`C:\Users\chenb\dsh-workspaces\default\dsh-superagent-plus\`
基线：GitHub `main` @ `3dd61a2`（工作区干净起步）

## 结论速览

| 任务 | 结果 |
| --- | --- |
| 1. `docs/009-windows.md`（新） | ✅ 完成：服务脚本四命令 + 四退出码、`.cmd` 垫片机制、setup/prepare 分支、`schtasks` 计划任务示例、沙箱限制（含本次新实测的 WMI 拒绝）、故障排查表 |
| 2. `docs/006-deployment.md` 增补 | ✅ 完成：Windows 包装脚本小节、Install 的 Windows 分支、Start/stop 的 Windows 命令块、pwsh prepare 示例、`worker-bin` 的 `.cmd` 说明、0.3.0 回环准入说明；**POSIX 原文一字未动** |
| 3. `SETUP.md` probe 增补 | ✅ 完成：PowerShell 分支（无 tmux/Python、`Select-String` 替代 `grep`）+ 前置条件的 Windows 例外；原有 POSIX 流程不变 |
| 4. `README.md` 更新 | ✅ 完成：Status 表（Phase 1/2A/2B/3）、Windows 支持、钉钉路线图（引 DINGTALK-SPIKE 结论）、`link:` 安装与测试 profile、商店安装占位 |
| 5. 商店前置 | ⚠️ **部分补齐**：`icon.svg`、`docs/DETAIL.md`、`COMPATIBILITY.md` 已建；`package.json` 的 6 处缺口**按要求未自行修改**，见 §4 |
| 6. 0.3.0 面板核验 | ✅ **通过**：HTML/静态资源/3 条插件 bundle/管理 API 全 200，无 5xx；`stateDir` 以正常 Windows 路径回读；详见 §5 |
| 测试 | ✅ `tests/docs.spec.ts` 6/6 通过（我改动的文档全部通过其链接与顺序规则） |
| 提交 | ✅ 分层提交，**未 push** |

---

## 1. 交付物逐项状态

| 文件 | 动作 | 说明 |
| --- | --- | --- |
| `docs/009-windows.md` | 新建 | §1 环境前提 / §2 服务脚本（用法、选项、四退出码、启停语义、日志与控制文件）/ §3 `.cmd` 垫片机制 / §4 setup 与 prepare 的 Windows 分支 / §5 计划任务（`schtasks` + `sp-check.cmd`，语义对齐 006 自检提示词）/ §6 沙箱限制与"如何区分真故障" / §7 故障排查 17 行 / §8 与 POSIX 差异摘要 / §9 开发环境 |
| `docs/006-deployment.md` | 增补 | 7 处增补（见 §2）；POSIX 正文保留 |
| `SETUP.md` | 增补 | 2 处（probe 的 PowerShell 分支、Prerequisites 的 Windows 例外） |
| `README.md` | 重写增补 | Status / Windows / 钉钉路线图 / Install（含测试 profile）/ 商店占位 / 文档索引 |
| `icon.svg` | 新建 | 36×36，`viewBox="0 0 36 36"`，平涂 `#247bbf`（与 DSH 模板图标同色系），主体为路径绘制的 **S** + 右上 **+**；无背景块、无 `<text>`/`<style>`/滤镜，光暗两主题可读 |
| `docs/DETAIL.md` | 新建 | 中英描述、能力清单、配置项表（`cordis.patch.yml` + 面板四页 + 环境变量）、运行要求、4 个截图位占位；功能图行以 HTML 注释占位（`preview.svg` 未画，避免破图） |
| `COMPATIBILITY.md` | 新建 | 见 §5、§6 |
| `PHASE3-DOCS-REPORT.md` | 新建 | 本文 |

**未触碰**（按写范围纪律）：`src/`、`tests/`、`scripts/`、`package.json`、`cordis.patch.yml`、`locale/`、`skills/`、`docs/007`、`docs/008`、`docs/PORTING-Windows.md`、`docs/DINGTALK-SPIKE.md`、其它一切。

---

## 2. `docs/006-deployment.md` 的 7 处增补（POSIX 原文未改）

1. **Accounts → 新增 `### Windows: agent CLI wrappers`**：`gh-agent.cmd` / `lark-bot.cmd` 模板（`setlocal` + 绝对路径调用真实二进制 + `exit /b %ERRORLEVEL%`），并解释 worker 垫片为何先从 `PATH` 剔除自身目录。
2. **Prerequisites**：补 PowerShell 5.1 足够、`pwsh` 7 用于 `&&` 链。
3. **Install → 新增 `### Windows`**：同一段命令的 PowerShell 写法（`link:$PWD` / `cmd.exe` 用 `link:%CD%`）、无 tmux/Python、`DSH_HOME` 默认位置、`engines.dsh` 与 0.3.0-rc.1 已验证、`.npmrc` 缓存重定向提示。
4. **Start and stop**：在 POSIX 命令块后加 PowerShell 命令块与"选项/退出码两平台一致"的说明。
5. **Hourly check**：补一句"DSH schedule 与平台无关；Windows 用 Task Scheduler 的话见 `docs/009-windows.md` §5"。
6. **Settings → Execution**：加 PowerShell prepare 示例（`$env:NAME`、`${VAR:-HEAD}` 的等价写法、`$LASTEXITCODE` 判定），并注明 `&&` 在 pwsh7/cmd 可用、Windows PowerShell 5.1 非法。
7. **Setup checks** 与 **Management API**：`worker-bin` 垫片在 Windows 是 `.cmd`；DSH ≥0.3.0 对 `/orchestrator` 路由的匿名回环准入（0.2.x 忽略该字段），以及"web UI 仍需 `?token=`、管理 API 不需要"。

---

## 3. 商店上架前置清单逐条核对

来源：`BadWolfZXY/dsh-emoji-panel` 的 `PUBLISHING.md`（raw 与 blob 在给定 commit 上均为 404，改读 `main` 分支的 `PUBLISHING.md`，内容一致可用）+ `dsh-market` 的 `publish-a-plugin.zh.html` + 本机 `dsh-doc` skill 的 `host-plugin.md` / `plugin-details.md`。

### 3.1 PUBLISHING「上线前清单」

| # | 项 | 现状 | 状态 |
| --- | --- | --- | --- |
| 1 | `npm view dsh-superagent-plus` 能查到版本 | 未发布（`package.json` `private: true`） | ⬜ 阻塞：需改字段 + `npm publish` |
| 2 | 干净 profile 用 `dsh plugin add <包名>` 装得上、面板能用 | 只验证过 `link:` 方式 | ⬜ 发布后验证 |
| 3 | GitHub 仓库 public、有 README、有 `screenshots.json`、有 `dsh-plugin` topic | repo public ✅、README ✅、topic **已打** ✅、**`screenshots.json` 缺失** ❌ | ⚠️ 缺 `screenshots.json`（不在我的写范围） |
| 4 | `package.json` 里 `dsh.bundle` + `dsh.client` 都在 | `dsh.bundle.patch` ✅、`dsh.client` ✅、`manifestVersion: 1` ✅ | ✅ |
| 5 | 版本号符合 SemVer | `0.1.0` ✅ | ✅ |
| 6 | PR 只有一个 YAML、category 固定、描述与实现一致 | 未提 PR；**仓库创建于 2026-12-13T14:51Z，未满 1 天**（`MIN_AGE_DAYS` 门槛到 2026-12-14T14:51Z 后才满足） | ⬜ 待时 + 待提 PR |

### 3.2 `publish-a-plugin` 指南的前置清单

| 项 | 现状 | 状态 |
| --- | --- | --- |
| 分发方式优先 npm（含编译产物） | 未发布；`files` 已含 `lib/`（312 kB / 35 文件，`npm pack --dry-run` 实测） | ⬜ 发布后生效 |
| `repository` 指向准确的 GitHub 仓库 | `https://github.com/justemu/dsh-superagent-plus`，实测存在且 public | ✅ |
| `main` / `exports` 指向打进包的编译后 JS | `main: lib/index.js`、`exports["."]→./lib/index.js`、`./client`、`./github-watch`、`./feishu-watch`、`./locale/*.json` | ✅ |
| 宿主版本范围不锁死旧预览版 | `engines.dsh: ^0.2.1-alpha.2 \|\| ^0.3.0-rc.1`（双范围） | ✅ |
| 尽量不带安装期脚本 | 无 `postinstall`/`prepare` 等 | ✅ |
| `screenshots.json`（1–8 张） | 缺失 | ❌ 待补（不在写范围） |
| 一句话简介说清解决什么问题 | `description` 具体（fork 出处 + GitHub/飞书监听 + Ticket 执行 + 路线图），非空话 | ✅ |
| README 写明安装命令 / 需要的配置 / 读写哪些文件与外部服务 | 安装命令 ✅、配置入口 ✅（SETUP/006）；**"读写哪些文件、连哪些外部服务"只在 006 里有，README 未集中说明** | ⚠️ 建议补一段 |
| 提 PR 到 `awesome-dsh-plugin`（`data/plugins/<owner>__<repo>.yml`） | 未提 | ⬜ 依赖 #6 的仓库时龄 |
| GitHub 仓库加 `dsh-plugin` topic | **已打**（实测 topics 含 `dsh-plugin`，另有 `windows`/`dingtalk`/`feishu`/`deepseek-harness` 等） | ✅ |

### 3.3 `dsh-doc` 的插件元数据/详情页清单

| 项 | 现状 | 状态 |
| --- | --- | --- |
| `locale/en.json` + `locale/zh.json` 的 `meta.title` / `meta.description` | 都有，中英齐全（`Superagent Plus`） | ✅ |
| `meta.detail` 指向 `docs/DETAIL.md` | **未声明**（`locale/` 属禁改范围） | ❌ 待补：`locale/en.json`、`locale/zh.json` 各加 `"detail": "docs/DETAIL.md"` |
| 详情文档存在且 ≤1 MiB | `docs/DETAIL.md` 已建（约 4 KB） | ✅ |
| `exports` 含 `./icon` | **缺** `"./icon": "./icon.svg"` | ❌ 待补 |
| `files` 含 icon、docs | **缺 `icon.svg`、`docs`** | ❌ 待补 |
| 图标文件本身 | `icon.svg` 已建，SVG 有效、自包含、无文字元素 | ✅（安装后的渲染效果属人工复核） |
| 安装后在 Plugin Manager 核验标题/描述/详情/图标 | 未做 | ⬜ 部署期人工复核 |

---

## 4. `package.json` 待改项（**我没有改**，请协调）

按写范围纪律，`package.json` 一律不动；以下按优先级列出，供协调后统一修改：

| # | 字段 | 现值 | 建议 | 必要性 |
| --- | --- | --- | --- | --- |
| 1 | `private` | `true` | 改 `false`（或删除） | **发布硬阻塞** |
| 2 | `files` | `lib, cordis.patch.yml, locale/*.json, README.md, prompts, skills` | 追加 `icon.svg`、`docs`；并决定是否加 `scripts`（服务脚本——npm 装完后用户跑 `node <包目录>/scripts/dsh-superagent-plus.mjs`，否则运维必须有 checkout）与 `examples`（006 要求复制 `examples/profile.cordis.patch.yml`，npm 包里没有该文件） | **高**（缺 icon/docs 会让详情页与图标在打包安装时丢失） |
| 3 | `exports` | 无 `./icon` | 追加 `"./icon": "./icon.svg"` | **高**（`host-plugin.md` 要求导出 `./locale/*.json` 与 `./icon`） |
| 4 | `keywords` | 无 | 加 `["dsh-plugin", "deepseek-harness", "coding-agent", "windows", "feishu", "dingtalk"]` | 中（生态检索/收录） |
| 5 | `publishConfig` | 无 | 加 `"publishConfig": { "access": "public" }` | 低（非 scope 包不强制，建议） |
| 6 | `author` | `DeepSeek Harness Team <team@dsh.dev>` | 改为本 fork 作者 | 低（上游遗留） |
| 7 | `homepage` / `bugs` | 无 | 指向 GitHub 仓库 | 低 |
| 8 | `version` | `0.1.0` | 发布时按 SemVer 决定首发号 | 发布时 |

**另外两项不在 `package.json` 但属清单项**：

- `screenshots.json`（+ `screenshots/`）缺失 —— 市场详情弹窗与截图墙要用。
- `locale/*.json` 的 `meta.detail` 缺失 —— 与 #2 的 `docs` 配套，否则详情页回落到 README。

**一致性提醒（非字段缺口）**：`engines.node` 声明 `^22.19.0 || >=24.0.0`，而全部测试矩阵在 **Node 22.16.0** 上跑通（pnpm 只告警不阻断）。要么改 `engines.node`，要么在 22.19+/24+ 上复测一次——见 `COMPATIBILITY.md` §5 限制 #6。

---

## 5. 0.3.0 面板核验结果（sa-plus-test，端口 3099）

**配置**：`DSH_HOME=<checkout>\.cache\dsh-home`（未碰 desktop profile）、profile `sa-plus-test`、`stateDir` 正常 Windows 路径 `C:\…\.cache\sa-plus-state`、dsh CLI 0.3.0-rc.1。

**启动输出**（仅两行，无 `entries did not activate`）：

```text
dsh web: http://127.0.0.1:3099/?token=…
[status: running]
```

| 探测 | 结果 |
| --- | --- |
| `GET /`（无 token） | 401 `text/html` —— 0.3.0 web UI 会话认证（预期） |
| `GET /?token=…` | 303 + `Set-Cookie` → `Location: ./` |
| `GET /`（带 cookie） | **200**，50,071 B，`<title>DeepSeek Harness</title>` |
| `manifest.webmanifest` / `apple-touch-icon.png` / `favicon.svg` / `favicon-dark.svg` | 200 ×4 |
| `assets/index-DhwETCdw.js` / `assets/index-B-Ft6Qw2.css` | 200 / 200 |
| `plugins/??…&rev=…` 三条组合 bundle | **200 ×3**（6,758,425 B / 4,038,665 B / 40,861 B）；第二条含 **`dsh-superagent-plus/client.js`**（`Superagent Plus` ×4、`dsh-superagent-plus` ×63） |
| `GET /orchestrator/api/state`、`settings`、`sources`、`prompts`（带 `x-orchestrator-request: 1`） | **200 ×4** `application/json` |
| 不带该头 | 403；带跨站 `Origin` | 403（回环准入契约与 0.2.x 一致） |
| 未知路由 `/orchestrator/api/does-not-exist` | **404** `application/json` —— **无任何 5xx** |

> 探测脚本陷阱（记录以免复现时误判）：HTML 里 `src`/`href` 的 `&amp;` 必须还原成 `&` 再请求，否则 `plugins/??…&amp;rev=…` 会 404；还原后全部 200。

**`GET state` 关键内容**：`setup.machine.stateDir` 回读为 `C:\Users\…\.cache\sa-plus-state`（Phase 1 的 `//?/` 绕过与 schema 拒绝均已消失）；`health.runtime = {state: paused, code: setupPending, detail: "Waiting for the deployment check"}`，`relay/notice/launch/delivery/assessment/reply/evals` 全部 `ready`；`setup.problem = {place: github, code: repositoryUnset}`。

**判定**：面板 HTML 外壳、静态资源、插件客户端 bundle（含本插件的 `client.js`）、管理 API **全部可达且无 5xx**；`paused/setupPending` 是"测试 profile 没配仓库"的配置状态，不是加载失败（服务脚本据此返回退出码 3）。

**清理**：核验结束 → 端口 3099 无监听、**无 `node`/`dsh` 残留进程**（复查两次）。

**部署期人工复核项（如实记录）**：

1. **setup CLI 探测**：本次未触发 setup 检查（测试 profile 无仓库，`setup/check` 会重启服务）。Phase 2A 已实测：配置仓库后 `PUT settings/source:github` 返回 400 `agentCliSignedOut / spawn EPERM`——**DSH 自身的子进程探测被沙箱"禁命名管道"拦下**，`runtime` 停在 `setupPending`。另外**本机没有 `gh`**（不在 PATH，实测报"术语 'gh' 不会被识别"；Phase 2A 用离线编译的 fake `gh` 探测），真实账号校验从未在本机跑过。普通终端/生产环境装好 `gh` 后可走完 setup 到 `ready`，**需部署期人工复核一次**。
2. **面板视觉渲染**：只做了 HTTP 层核验，**未在浏览器里确认侧栏 `Superagent Plus` 入口与图标渲染**。
3. **长时运行**：Source 轮询 / Session 事件在 0.3.0 下的长时行为仍未长跑（Phase 1/2A 已登记）。

---

## 6. `COMPATIBILITY.md` 覆盖内容

§1 DSH 版本（0.3.0-rc.1 冒烟 + 两个缺口的修复）· §2 0.2.1-alpha.2 开发依赖说明（**用 0.2.1-alpha.2 编译的 `lib/` 在 0.3.0-rc.1 下加载成功、无需重编译**）· §3 测试矩阵（**Windows 11 + Node 22.16：1200 用例 → 1169 通过 / 31 平台或沙箱跳过 / 0 失败**，含跳过两轴归因与 Phase 1 基线对照）· §4 本次 0.3.0 面板核验（逐路由状态表 + `GET state` 内容 + 回环准入 + 清理 + 3 项人工复核）· §5 已知限制 9 条 · §6 复现步骤。

---

## 7. 过程中发现的文档约束（已遵守）

`tests/docs.spec.ts` 有一条容易踩的规则：**编号文档（`000`–`009`）只能链接到"更早的编号文档"**，且链接目标必须是 `docs/` 内的 `.md`——因此 006 **不能**前向链接 `009-windows.md`，任何编号文档也不能链接 `PORTING-Windows.md` / `DINGTALK-SPIKE.md` / `../COMPATIBILITY.md`（非编号 `.md`）。

处置：006 与 009 里对这些文档的**前向/非编号引用一律改为反引号纯文本路径**（如 `` `docs/009-windows.md` §5 ``），README / SETUP（非编号入口）保留可点击链接。改动后 `tests/docs.spec.ts` **6/6 通过**。

---

## 8. 遗留问题

1. **`package.json` 8 项 + `screenshots.json` + `locale meta.detail`**（§4）——需协调修改，我未触碰。
2. **npm 发布**：未执行任何发布；商店安装命令在 README 中以占位形式给出。
3. **awesome-dsh-plugin PR**：仓库需满 1 天（2026-12-14T14:51Z 之后），且需先补齐 `screenshots.json` 与描述。
4. **`docs/preview.svg` 功能图**：`DETAIL.md` 里以注释占位；按 `artwork.md` 应在插件可用后绘制（截图位 4 条已列出）。
5. **安装后渲染核验**：详情页/图标在 Plugin Manager 的实际显示（中英两语言）未验证——本轮无浏览器核验环节。
6. **README 建议补一段"读写哪些文件、连接哪些外部服务"**（市场指南要求），我未加，避免与其它代理的 README 改动冲突。
7. **`engines.node` 与实测 Node 22.16 不一致**（§4 末）。
8. 未跑全量测试：本轮只跑 `tests/docs.spec.ts`（与我改动直接相关）。全量矩阵以 [PHASE2A-REPORT.md](PHASE2A-REPORT.md) 为准；另一个代理正在改 `src/`，全量结果会受其在途改动影响。

---

## 9. 纪律自查

- **写范围**：只改/建 `docs/009-windows.md`、`docs/006-deployment.md`、`SETUP.md`、`README.md`、`icon.svg`、`docs/DETAIL.md`、`COMPATIBILITY.md`、`PHASE3-DOCS-REPORT.md`；`git status` 变更集与之一一对应，**未碰** `src/ tests/ scripts/ package.json cordis.patch.yml locale/ skills/ docs/007 docs/008 docs/PORTING-Windows.md`。
- **进程与端口**：面板核验用端口 **3099**，`DSH_HOME` 指向项目 `.cache\dsh-home`；结束时任务已终止、3099 无监听、无 `node`/`dsh` 残留。
- **未 push**：仅本地分层提交。
- **未升级工具链**：node/pnpm/dsh 版本未动；`NODE_OPTIONS`（exec-shim + strip-types）与 `--pool=threads` 照 PORTING §8 使用。
- **未发布任何东西**；除读取两份公开文档（`web_fetch`）与 GitHub 公开元数据外无网络写操作。
- `npm pack --dry-run` 只读执行，**未生成 `.tgz`**（已确认）。
