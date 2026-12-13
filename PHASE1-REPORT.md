# Phase 1 报告 — 基线 + 改名 + DSH 0.3.0 兼容冒烟 + Windows 移植设计

日期：2026-12-13　|　执行：dev-phase1 会话　|　项目：`C:\Users\chenb\dsh-workspaces\default\dsh-superagent-plus\`

## 结论速览

| 任务 | 结果 |
|---|---|
| 0. 必读文档 | ✅ README / SETUP / 006-deployment / 007-architecture / package.json / cordis.patch.yml 全部读完后才动代码 |
| 1. 基线（未改代码） | ✅ typecheck 0 错误；test 1150/1197 通过（8 个文件 47 例失败，全部归因为 POSIX/沙箱）；build 成功 |
| 2. 改名 rebrand | ✅ 完成；typecheck/build 仍 0 错误，测试失败集合与基线**逐条一致**（无新增失败） |
| 3. DSH 0.3.0-rc.1 冒烟 | ✅ **通过**：0.2.1-alpha.2 依赖编译的产物在 0.3.0-rc.1 下加载并完整挂载，无需换依赖重编译；发现 2 个移植缺口（见下） |
| 4. Windows 移植设计 | ✅ `docs/PORTING-Windows.md`（逐文件：现状+行号 / 改法 / 风险） |
| 残留进程 | ✅ 无（端口 3099 空闲、无 sa-plus-test 进程） |

---

## 0. 基线前提：本机工具链约束（实测，非仓库缺陷）

这些是"能跑起来"的前置条件，全部记录在 `docs/PORTING-Windows.md` §8：

1. **pnpm 缓存重定向**：写 `AppData` 会 EPERM。项目 `.npmrc` 设 `cache=.cache/npm`、`store-dir=.cache/pnpm-store`、`manage-package-manager-versions=false`（否则 pnpm 10 尝试自装 `packageManager` 钉住的 pnpm 11 到 AppData 直接失败）。
2. **hoisted 布局**：本机 Node 22.16 对**任意** junction `readlinkSync` 返回 EINVAL（用临时 junction 独立复现，与沙箱无关），pnpm 默认 junction 布局导致 ESM 解析失败（`ERR_MODULE_NOT_FOUND: @vitest/utils`）→ `.npmrc` 设 `node-linker=hoisted`。
3. **rolldown 原生绑定**：首次 hoisted 安装缺 `@rolldown/binding-win32-x64-msvc`，`pnpm install --force` 一次补齐。
4. **vite 加载配置会 `exec('net use')`**：沙箱禁止管道型子进程 → 同步 `spawn EPERM` 打断 vitest/tsdown → 用 `NODE_OPTIONS=--require .cache/exec-shim.cjs`（把 exec 同步失败转成回调错误）绕过。
5. **tsdown 配置加载器**：Node 22.16 默认 `process.features.typescript=false` → tsdown 自动选 `unrun`（未安装的可选 peer）→ `NODE_OPTIONS` 追加 `--experimental-strip-types` 走 native 加载器。
6. **vitest 池**：沙箱禁止 `child_process.fork`（IPC 管道 EPERM，默认 forks 池全部 worker 起不来）→ 用 `pnpm exec vitest run --pool=threads`。
7. **标准命令序列**：
   ```powershell
   $env:NODE_OPTIONS = "--require <项目>\.cache\exec-shim.cjs --experimental-strip-types"
   pnpm typecheck
   pnpm exec vitest run --pool=threads
   pnpm build
   ```
8. 环境事实核对：node v22.16.0（`C:\Program Files\nodejs`；pnpm 自报内部运行时 20.11.1，engines 警告 `^22.19.0` 但**不阻断**，未升级 node）；pnpm 10.12.2；dsh CLI 0.3.0-rc.1；npm registry 可达。

## 1. 基线结果（原型文件原样复制，未改任何代码）

复制：robocopy 排除 `.git` → 216 个文件入 `dsh-superagent-plus\`。

| 检查 | 结果 | 说明 |
|---|---|---|
| `pnpm typecheck` | ✅ exit 0 | 仅 engines 警告 |
| `pnpm test`（`--pool=threads`） | ⚠️ exit 1 | **59 文件：51 过 / 8 挂；1197 用例：1150 过 / 47 挂** |
| `pnpm build` | ✅ exit 0 | `lib/` 11 个 ESM 文件 + d.ts 生成成功 |

### 基线失败清单与归因（47 例）

| 文件 | 失败 | 根因（实测报错） | 归类 |
|---|---|---|---|
| `service-script.spec.ts` | 15/15 | `python3` 跑 POSIX 脚本、`ps/tmux/sh` 假二进制、`spawn EPERM`（沙箱禁管道子进程） | POSIX 专属 |
| `environment.spec.ts` | 12/13 | `#!/bin/sh` 假 CLI、`symlink EPERM`、`spawn EPERM` | POSIX + 沙箱 |
| `deployment.spec.ts` | 5/5 | `symlinkSync EPERM`（`:33`）+ POSIX 假 CLI | POSIX + 沙箱 |
| `sources.spec.ts` | 6/71 | Feishu consumer 用例 spawn 假 `lark-cli` shell 脚本，10s 超时 | POSIX + 沙箱 |
| `commands.spec.ts` | 4/19 | `sh -c` / `sleep` / 管道 spawn EPERM | POSIX + 沙箱 |
| `docs.spec.ts` | 3/6 | **纯 Windows 路径 bug**：`lastIndexOf('/')`（`:45`）、`join` 分隔符混用（`:30`） | Windows bug |
| `store.spec.ts` | 1/17 | 断言 `0o700/0o600` 权限位（`:252`），Windows chmod 无属主语义 | POSIX 语义 |
| `runtime.spec.ts` | 1/91 | gitconfig 中 Windows 路径反斜杠被转义为 `\\`，与 POSIX 期望不符 | Windows 行为差异 |

> 预期中的 `service-script.spec` 确实全挂；额外确认了 `docs.spec` 的路径分隔符问题（可直接修）与 `store/runtime` 的权限/转义差异。

## 2. 改名 rebrand 概要

**规则**：`dsh-superagent` → `dsh-superagent-plus`（负向断言保护已含 `-plus` 的串）；独立 `Superagent` → `Superagent Plus`（`(?<!sh)` 保护 `DshSuperagent`/`dshSuperagent`）。**保留不改**：`DSH_SUPERAGENT_*` 环境变量前缀（25 个文件中的出现全部完好）、`orchestrator_*` 工具名、内部模块/类名与 camelCase 命名空间（`dshSuperagent` locale NS、`DshSuperagentKey` 类型）、历史产品 marker（`dsh-tag/dsh-go/dsh-freelancer`）。

**执行**：216 文件扫描、83 文件改写（排除 `node_modules/`、`lib/`、`.cache/`、`.git/`、`pnpm-lock.yaml`；保留 BOM；二进制跳过）+ 3 个目录/文件改名。

改动面：

| 位置 | 内容 |
|---|---|
| `package.json` | `name`→`dsh-superagent-plus`；`description` 重写（点明 fork + Windows 原生进行中 + 钉钉源路线图）；新增 `repository`→`https://github.com/justemu/dsh-superagent-plus`；version 保持 0.1.0；`engines.dsh`→`^0.2.1-alpha.2 \|\| ^0.3.0-rc.1`（任务 3） |
| `cordis.patch.yml` | 插件 entry id/name（`dsh-superagent-plus`、`-github`、`-feishu` 及 `/github-watch`、`/feishu-watch` 子路径）、preset entry id、preset config id（`dsh-superagent-plus-worker`/`-router`）、preset name/description（中文）、注释 |
| `examples/profile.cordis.patch.yml` | profile 配置 entry 键（`- id: dsh-superagent-plus`、注释的 `-feishu` 键） |
| `src` | 三个插件 `export const name`（index/github/feishu）；`sessions.ts:48` `WORKER_PRESET/ROUTER_PRESET` 值；`client/index.tsx` `PANEL_ID/ENTRY`；`github-channel.ts` GitHub 评论 marker `<!-- dsh-superagent-plus:… -->`；`infra/environment.ts` MARKER；`setup.ts` 错误文案；`index.ts` 启动日志；`executor/dsh.ts` 停止/重启文案；`core/reasons.ts` `hostRestarted`；`locales.ts` 全部面板文案与 `Superagent Plus` 标题/侧栏标签；`feishu-read.ts` skill 名；`tsdown.config.ts` 客户端模块加载 id |
| `skills/` | 目录改名 `dsh-superagent-plus-github` / `-feishu` + SKILL.md frontmatter |
| `scripts/` | 文件改名 `scripts/dsh-superagent-plus` + 脚本内部全部用户可见串（tmux 会话名、日志前缀、提示语） |
| `locale/en.json`、`zh.json` | `meta.title`→`Superagent Plus` |
| `README.md` | 整篇重写：新定位、两大新特性（Windows=进行中、钉钉=路线图）、明确 fork 自 `deepseek-ai/dsh-superagent-prototype`、上游研究代码声明、LICENSE 版权归属说明、文档索引含 PORTING |
| `tests/` | 与上述耦合的断言全部同步（bundle-patch/client/delivery/runtime/model-surface/tools/migration/panel-*/service-script 等） |
| `docs/` | 产品名与耦合标识（preset id、脚本路径、skill glob、grep 探测模式、日志名、侧栏名）同步；领域术语（Ticket/Trigger/Policy…）原样保留 |

**改后验证**：`pnpm typecheck` ✅ 0 错误；`pnpm build` ✅；`pnpm exec vitest run --pool=threads` → **47 失败 / 1150 通过，与基线失败集合逐条一致**（唯一差异是一条测试标题随改名变化：`replace only what dsh-superagent wrote` → `…dsh-superagent-plus wrote`）。**无新增失败。**

> 过程中出现过一个临时新增失败：README 链接 `docs/PORTING-Windows.md` 在该文档创建前不满足 `docs.spec` 的"本地链接必须存在"——文档创建后已消除（终跑确认）。

## 3. DSH 0.3.0-rc.1 兼容冒烟 — 结论：**通过**

步骤与证据：

1. **engines**：`package.json` `engines.dsh` → `^0.2.1-alpha.2 || ^0.3.0-rc.1`（改名后、安装前完成）。
2. **profile 创建**：`dsh sa-plus-test --from-default-profile web --dump-config`。⚠️ 直接跑会因沙箱写 `~/.dsh` 被 EPERM——将 `DSH_HOME` 重定向到项目内 `.cache\dsh-home` 后成功（**顺带保证完全未触碰现有 desktop profile**）。
3. **安装 bundle**：`dsh plugin --profile sa-plus-test add "link:C:\…\dsh-superagent-plus"` → exit 0（DSH 自带 pnpm 11.28.5 转发；peerDependencies 警告为 link: 协议的正常提示）。
4. **配置检查**：`dsh sa-plus-test --dump-config` 输出含完整插件层 `# == dsh-superagent-plus`：5 个 entry（主插件 + github + feishu + 两个 preset）及其中文 name/description 全部就位。
5. **真实挂载**（profile `cordis.patch.yml` 设 webserver 端口 **3099**、stateDir 指到项目 `.cache\sa-plus-state`，`--no-open` 短暂启动）：
   - **第一次启动**：`dsh: warning: 2 entries did not activate`，其中主插件 `ValidationError: invalid config: - $.stateDir expect string to match regexp /^\// (at stateDir)`——**根因是插件自身 schema（`src/deployment.ts:13` 的 POSIX 路径正则）拒绝 Windows 路径，不是 DSH 0.3.0 不兼容**；github source 正常进入 `pending (waiting for service: orchestrator)`。
   - **绕过后第二次启动**：stateDir 改用 `//?/C:/…`（扩展路径前缀，既过 `^\//` 又是合法 Node fs 路径，仅冒烟用）→ 启动输出**只有 URL 与 `[status: running]`，无任何 activate 警告**；webserver 在 3099 应答；**`.cache\sa-plus-state\orchestrator.sqlite`（+shm/wal）被创建**——证明 Runtime 完整挂载：stateDir 创建、目录锁获取、Store 打开、schema 迁移执行。
6. **管理 API 观察**：`GET /orchestrator/api/state`（带 `x-orchestrator-request: 1`）返回 **401**（0.2.x 语义应为 403/200）——0.3.0 web 层加了 token 认证。**这是服务脚本健康检查的兼容缺口**，已记入 PORTING §7.2。
7. **清理**：kill 启动任务 → 端口 3099 空闲、无 `sa-plus-test`/`dsh-home` 相关进程残留（复查两次，最终确认 ✅）。

**判定**：
- ✅ **0.2.1-alpha.2 依赖编译出的产物在 0.3.0-rc.1 运行时下加载成功**——模块被 import（Config schema 执行）、无 `incompatible-version`、无 `Failed to load plugins`、Runtime 完整挂载。**不需要换 0.3.0 依赖重编译。**
- ⚠️ 两个移植缺口（均与 DSH 版本无关，属 Phase 2）：① `stateDir` schema 的 `/^\//` 拒绝 Windows 路径（阻塞挂载，PORTING §7.1）；② 0.3.0 管理 API 需 token（服务脚本 status 轮询会误判不可达，PORTING §7.2）。
- 未覆盖（记为 Phase 2 验证项）：panel 客户端在 0.3.0 Web UI 的渲染、Source 轮询/Session 事件的长时运行行为。

## 4. Windows 移植设计文档

`docs/PORTING-Windows.md`：按任务要求六大项逐文件给出**现状（含行号）/ 改法 / 风险**——

1. `src/infra/environment.ts` shebang 垫片 → win32 `.cmd`（主）/`.ps1`（备），PATH 剔除、git `!` helper quoting、原子写与权限差异；
2. `scripts/dsh-superagent-plus`（250 行 Python，含逐函数行号）→ Node 零依赖重写：进程枚举替代 `ps`、`proper-lockfile` 替代 `flock`、`taskkill`/API 优雅停止、detached spawn 替代 tmux、退出码契约（0/1/2/3）与 CLI 参数完全不变；
3. setup 探测 win32 分支：schema 平台化、`sameDirectory` 大小写、`executable()` 解析 `.exe/.cmd`、`verifyEnvironment` 路径规范化；
4. prepare 命令：`src/executor/dsh.ts:254` 的 `['sh','-c',…]` → win32 `pwsh -NoProfile -NonInteractive -Command`（回退链 + 版本要求），文档/UI 提示同步；
5. 测试平台门控：基线 8 个失败文件逐条给出门控/修复方案（`docs.spec` 纯 Windows bug 直接修；`skipIf` 必须带原因字符串；区分"平台失败"与"沙箱失败"）；
6. 文档改动清单（006/003/SETUP/007/README + 新增 `docs/009-windows.md`）。

另含 §7（冒烟发现的两个阻塞点 + 引擎范围验证结论）与 §8（本机工具链约束，Phase 2 开发者必读）。

## 5. 交付物与遗留

- `PHASE1-REPORT.md`（本文）
- `docs/PORTING-Windows.md`
- `README.md`（重写）
- `package.json`（name/description/repository/engines）
- `.npmrc`（环境约束固化，含注释）
- `.cache/exec-shim.cjs`（环境垫片，非仓库源码）

遗留（不阻塞 Phase 1 收尾）：
- 测试/构建必须带 `NODE_OPTIONS` 与 `--pool=threads`（见 §0，已写入 PORTING §8；是否固化进 `vitest.config.ts` 留给 Phase 2 与上游合并时决策）。
- `.cache/dsh-home`、`.cache/sa-plus-state`、`.cache/*-test.log` 为冒烟残留的测试数据，留在项目 `.cache` 内（已被排除在代码扫描外），可随时删除。
- `lib/` 为最新一次 rebrand 后的构建产物，与源码一致。

**全程纪律自查**：未发布任何东西；除 npm registry 拉包外无网络写操作；`DSH_HOME` 全程指向项目 `.cache`，未触碰 desktop profile；未升级 node/pnpm；原型目录只读未改动；结束时无残留 `dsh sa-plus-test` 进程。
