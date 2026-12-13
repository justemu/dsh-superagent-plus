# COMPATIBILITY — 兼容性证据

本文件记录 dsh-superagent-plus 在哪些环境下被**实测验证**过，以及证据来自哪一次运行。所有结论都可复现；复现步骤见每节。仅供技术评估，不构成任何承诺。

最后更新：2026-12-14（Phase 3）

---

## 1. 支持的 DeepSeek Harness 版本

`package.json` 声明：

```json
"engines": { "node": "^22.16.0 || >=24.0.0", "dsh": "^0.2.1-alpha.2 || ^0.3.0-rc.1" }
```

> `engines.node` 下限在 Phase 4 由 `^22.19.0` 放宽为 `^22.16.0`：全量 `pnpm exec vitest run --pool=threads` 在 **Node 22.16.0** 上 **1195 通过 / 31 跳过 / 0 失败**（2026-12-14，Phase 4 集成轮），实测即声明；`>=24` 分支未在本机复测。

| DSH 版本 | 结论 | 证据 |
| --- | --- | --- |
| **0.3.0-rc.1** | ✅ 加载 + 启动 + 面板核验通过 | 见 §1.1 与 §4 |
| 0.2.1-alpha.2 | ✅ 开发/构建基线（见 §2） | `pnpm typecheck / test / build` 全绿 |

### 1.1 DSH 0.3.0-rc.1 冒烟（Phase 1，2026-12-13）

1. `dsh plugin --profile sa-plus-test add "link:<checkout>"` → exit 0。
2. `--dump-config` 输出含完整插件层 `# == dsh-superagent-plus`（5 个 entry：主插件 + github + feishu + 两个 preset）。
3. 第一次启动暴露两个移植缺口，**均与 DSH 版本无关**：`stateDir` 的 POSIX 路径正则拒绝 Windows 路径（阻塞挂载）、0.3.0 web 层对管理 API 返回 401。
4. 绕过后第二次启动**无任何 `entries did not activate` 警告**，`orchestrator.sqlite` 被创建 → Runtime 完整挂载（stateDir 创建、目录锁、Store 打开、schema 迁移）。

### 1.2 两个缺口的修复（Phase 2A）

- `stateDir` / `executor.directory` schema 按 `process.platform` 平台化（盘符 / UNC / 扩展路径），**正常 Windows 路径可直接使用**。
- `/orchestrator` 路由以 `auth: 'anonymous'` 注册：DSH ≥0.3.0 读取该字段恢复回环契约，0.2.x 忽略 → 双版本兼容。管理 API **不需要** 0.3.0 的会话 token（token 只用于 web UI）。

复验（Phase 2A，2026-12-14）：带 `x-orchestrator-request: 1` → 200；不带头 → 403；`stateDir` 以 `C:\…` 原样回读；启动输出只有 URL 与 `[status: running]`。

---

## 2. 0.2.1-alpha.2 开发依赖说明

- `devDependencies` 全部钉在 **0.2.1-alpha.2**（另有 `@deepseek-ai/cordis 4.0.5-alpha.1`、`@deepseek-ai/schemastery 3.18.5-alpha.1`）；`peerDependencies` 为 `^0.2.1-alpha.2`。
- **产物不需要换依赖重编译**：用 0.2.1-alpha.2 依赖构建的 `lib/` 在 0.3.0-rc.1 运行时下加载成功——模块被 import（Config schema 执行）、无 `incompatible-version`、无 `Failed to load plugins`（Phase 1 §3）。
- 构建链：`tsdown 0.22.14` + `typescript 6.0.3` + `vitest 4.1.8`；产物为 `lib/` 下 11 个 ESM 文件 + `.d.ts`。
- 升级 DSH 到 `engines.dsh` 范围内的其他版本时，按 [docs/PORTING-Windows.md](docs/PORTING-Windows.md) 与 `dsh-upgrade-plugin` 的流程重新验证，不要默认沿用本表。

---

## 3. 测试矩阵

**环境**：Windows 11（x64）· Node v22.16.0 · pnpm 10.12.2 · DSH CLI 0.3.0-rc.1 · DeepSeek Harness workspace 文件沙箱（workspace-write）。

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck` | ✅ 0 错误 |
| `pnpm exec vitest run --pool=threads` | ✅ **1200 用例 → 1169 通过 / 31 跳过 / 0 失败**（58 个测试文件通过，1 个文件按平台全跳过） |
| `pnpm build` | ✅ 成功（`lib/` 11 个 ESM + d.ts） |

> 必须带的环境（见 [docs/PORTING-Windows.md](docs/PORTING-Windows.md) §8、[docs/009-windows.md](docs/009-windows.md) §9）：
> `NODE_OPTIONS="--require .cache/exec-shim.cjs --experimental-strip-types"` 与 `--pool=threads`。

### 3.1 31 个跳过的归因（跳过名均携带原因字符串）

- **平台轴**：POSIX 专属语义 —— `sh` 假 CLI、tmux 会话复用、`env` 命令、忽略 SIGINT 的挂死停止、`chmod` 属主位。
- **沙箱轴**：本机 DSH 沙箱拒绝**命名管道子进程**（`spawn` 带 pipe → `EPERM`）、**symlink**、**`tasklist`**、**WMI** —— 依赖这些能力的用例跳过；普通终端（未沙箱）可跑。
- 两轴可同时命中同一用例。**0 失败**意味着没有任何用例是"因为环境而红"。

### 3.2 基线对照

| | Phase 1 基线（未移植） | Phase 2A 后 |
| --- | --- | --- |
| 测试文件 | 51 通过 / **8 挂** | 58 通过 / 1 全跳过 / **0 挂** |
| 用例 | 1150 通过 / **47 失败**（共 1197） | 1169 通过 / 31 跳过 / **0 失败**（共 1200） |

47 个基线失败的逐条去向见 [PHASE2A-REPORT.md](PHASE2A-REPORT.md) §2。

### 3.3 GitHub Actions 跨平台矩阵（持续验证）

`.github/workflows/ci.yml`：`ubuntu-latest × Node 22/24` + `windows-latest × Node 22`，push/PR 触发，步骤为 corepack → `pnpm install --frozen-lockfile` → typecheck → test → build。

- 首轮 CI（run #1）红，暴露 **5 个此前从未执行过的用例问题**（POSIX-only 与能力门控用例在本机全部被跳过）：tmux 目标名期望被过度改名、新版 git 对 `file:` 路径的引号与 `\\` 转义、跨盘符 `relative()` 返回绝对路径、PATH 夹具写死 `:` 分隔符、共享 runner 上 5s 默认超时不足。三轮修复后 **run #4 三个 job 全绿（2026-12-14）**。
- Ubuntu job **真实执行全部 POSIX 套件**（本机 Windows 跳过的平台轴用例），Windows job 复验平台门控 —— 这是"POSIX 行为未因移植回退"的持续证据。

---

## 4. DSH 0.3.0 面板核验（Phase 3，2026-12-14）

**配置**：profile `sa-plus-test`；`DSH_HOME=<checkout>\.cache\dsh-home`（未触碰 desktop profile）；端口 **3099**；`stateDir` 为正常 Windows 路径 `C:\Users\…\.cache\sa-plus-state`；dsh CLI 0.3.0-rc.1。

**启动**：`dsh sa-plus-test --no-open` → 输出仅

```text
dsh web: http://127.0.0.1:3099/?token=…
[status: running]
```

**没有** `entries did not activate` / schema 校验警告（Phase 1 的 `$.stateDir expect string to match regexp /^\//` 已消失）。

### 4.1 资源路由探测（node `fetch`，带 `x-orchestrator-request: 1`）

| 路由 | 状态 | 备注 |
| --- | --- | --- |
| `GET /`（无 token） | **401** `text/html` | 0.3.0 的会话认证，面向 web UI |
| `GET /?token=…` | **303** + `Set-Cookie` | 换取会话 cookie 后 `Location: ./` |
| `GET /`（带 cookie） | **200** `text/html`，50,071 B，`<title>DeepSeek Harness</title>` | HTML 外壳正常 |
| `./manifest.webmanifest` | 200 `application/manifest+json` | |
| `./apple-touch-icon.png` / `./favicon.svg` / `./favicon-dark.svg` | 200 | |
| `./assets/index-DhwETCdw.js` | 200 `text/javascript` | 主 JS bundle |
| `./assets/index-B-Ft6Qw2.css` | 200 `text/css` | |
| `plugins/??…&rev=…`（3 条组合 bundle） | **200** `text/javascript`，6,758,425 B / 4,038,665 B / 40,861 B | 含 **`dsh-superagent-plus/client.js`**：第二条 bundle 中 `Superagent Plus` 出现 4 次、`dsh-superagent-plus` 出现 63 次 |
| `GET /orchestrator/api/state` | **200** `application/json` | 见 §4.3 |
| `GET /orchestrator/api/settings` / `sources` / `prompts` | **200** `application/json` | |
| `GET /orchestrator/api/does-not-exist` | **404** `application/json` | 未知路由返回 JSON 404，**不是 500** |

**没有发现任何 5xx。** 三条 404/401 均为预期语义（未认证、未知路由）。

> 探测注意：HTML 里 `src`/`href` 的 `&amp;` 必须还原成 `&` 再请求，否则 `plugins/??…&amp;rev=…` 会得到 404 —— 那是探测脚本的问题，不是服务端问题（还原后全部 200）。

### 4.2 回环准入契约

| 请求 | 状态 |
| --- | --- |
| 带 `x-orchestrator-request: 1`（回环 Host） | 200 |
| 不带头 | 403 `application/json` |
| 带跨站 `Origin: https://evil.example` | 403 |

与 0.2.x 的文档契约逐字一致。

### 4.3 `GET state` 内容

```jsonc
{
  "setup": { "machine": { "stateDir": "C:\\…\\.cache\\sa-plus-state", … },
             "problem": { "place": "github", "code": "repositoryUnset",
                          "detail": "The GitHub Source names no repository." },
             "feishuProblem": null, "accounts": null },
  "health": { "runtime": { "state": "paused", "code": "setupPending",
                           "detail": "Waiting for the deployment check" },
              "relay/notice/launch/delivery/assessment/reply/evals": "ready",
              "github": { "state": "paused", "code": "setupPending" } },
  "load": { "running": 0, "queued": 0, "maxWorkers": 3 },
  "paused": false, "masterId": true
}
```

- `stateDir` 以**正常 Windows 路径**回读，schema 平台化生效。
- `runtime: paused / setupPending` 是**配置状态**，不是加载失败：测试 profile 尚未配置 GitHub 仓库（`repositoryUnset`）。其余部件全部 `ready`，说明插件各模块挂载正常。
- 服务脚本的 `runtimeUp()` 把 `paused` 计为运行中，`status` 因此返回 **3（等待 setup）** 而不是 1（不可达）——与 [docs/009-windows.md](docs/009-windows.md) §2.1 的退出码表一致。

### 4.4 清理

核验结束后：端口 3099 无监听、**无 `node`/`dsh` 残留进程**、`.cache\dsh-home` 之外无写入。

### 4.5 部署期人工复核项（沙箱阻碍，如实记录）

1. **setup CLI 探测**：Phase 2A 实测，配置 GitHub 仓库后 `PUT settings/source:github` 返回 400 `agentCliSignedOut / spawn EPERM` —— **DSH 自身的子进程探测被沙箱"禁命名管道"拦下**，`runtime` 因此停在 `paused/setupPending`。本阶段的面板核验**未触发 setup 检查**（测试 profile 没配仓库，`setup/check` 会重启服务），沿用 Phase 2A 的实测结论。
   另外，**本机没有 GitHub CLI**（`gh` 不在 `PATH`，实测 `gh: 术语 'gh' 不会被识别…`；Phase 2A 因此用离线编译的 fake `gh` 做探测），所以真实的 `gh` 账号/仓库校验从未在本机跑过。
   → **普通终端 / 生产环境中装好 `gh` 后 setup 可走完并到达 `ready`，需在部署期人工复核一次。**
2. **面板视觉渲染**：✅ **已核验（2026-12-14，浏览器实开）**——token 登录打开 `http://127.0.0.1:3099`，侧栏 `Superagent Plus` 入口、六个中文标签页（概览/来源/触发/评估/执行/设置）、概览四区块与重命名后的提示文案（`dsh-superagent-plus`）全部正常渲染；截图入库 [assets/panel-overview.png](assets/panel-overview.png)（同时作为市场 screenshots.json 首图）。
3. **长时运行**：✅ **已部分核验（2026-12-14，77 分钟）**——sa-plus-test 服务 05:14–06:32 连续运行，八个健康项全程 ready/paused、无错误态、无重启（runtime `at` 保持启动时刻），端口与进程清理干净。更长时长与真实 Source 轮询/Session 事件的数小时行为仍留部署期复核。

---

## 5. 已知限制

| # | 限制 | 影响 | 状态 |
| --- | --- | --- | --- |
| 1 | 沙箱拒绝命名管道子进程 / symlink / `tasklist` / WMI | 31 个用例在本机跳过；**服务脚本 `status` 在沙箱内枚举不到进程 → `pids: []` → 误判 exit 1** | 环境限制，非代码缺陷；处置见 [docs/009-windows.md](docs/009-windows.md) §6 |
| 2 | 未实现 `icacls` ACL | `stateDir` 权限靠目录约定（仅当前用户可写） | 文档声明代替（PORTING §3.5） |
| 3 | `credentialHelper` 保持 POSIX 单引号 | 依赖 Git for Windows 自带 `sh.exe`；不带 sh 的原生 Win32 git 构建未覆盖 | 已登记风险 |
| 4 | Windows 的停止信号立即终止 | `stop` 前需等 Executor 跑完一步；无优雅收尾窗口 | 006 / 009 已注明 |
| 5 | `serves()` 只认 `--profile` 写法 | 用 `dsh <name>` 位置参数启动的服务不被 `status` 识别（与上游 Python 版一致） | 有意保持 parity |
| 6 | `engines.node` 曾为 `^22.19.0 \|\| >=24.0.0`，而测试矩阵在 **Node 22.16** 上通过 | 声明范围与实测版本不一致（pnpm 只告警不阻断） | **已处理（Phase 4）**：放宽为 `^22.16.0 \|\| >=24.0.0`，依据见 §1 的实测说明；`>=24` 分支未复测 |
| 7 | 未发布到 npm | 商店安装命令尚未生效（见 [README.md](README.md) 的 store 占位） | 待发布 |
| 8 | `vitest.config.ts` 池配置未改 | 沙箱内必须手动 `--pool=threads` | 沿用上游配置的最小改动 |
| 9 | macOS / Linux 上本 fork 的真实主机回归 | POSIX 分支由 14 个契约用例把守，但未在真实 Linux/macOS 主机跑过 | 未覆盖 |

---

## 6. 如何复现

```powershell
# 1) 工具链（Windows + 沙箱）
$env:NODE_OPTIONS = "--require <checkout>\.cache\exec-shim.cjs --experimental-strip-types"
pnpm typecheck; pnpm exec vitest run --pool=threads; pnpm build

# 2) 测试 profile + 面板核验（端口 3099）
$env:DSH_HOME = "<checkout>\.cache\dsh-home"
dsh sa-plus-test --from-default-profile web --dump-config
dsh plugin --profile sa-plus-test add "link:<checkout>"
dsh sa-plus-test --no-open
#   node fetch：GET /orchestrator/api/state（x-orchestrator-request: 1）→ 200
#   GET /?token=… → 303+cookie → GET / → 200 HTML；三条 plugins/??… bundle → 200
# 3) 结束：结束 dsh 进程，确认 3099 无监听
```

逐文件的移植设计与状态见 [docs/PORTING-Windows.md](docs/PORTING-Windows.md)；各阶段执行记录见 [PHASE1-REPORT.md](PHASE1-REPORT.md)、[PHASE2A-REPORT.md](PHASE2A-REPORT.md)、[PHASE3-DOCS-REPORT.md](PHASE3-DOCS-REPORT.md)。
