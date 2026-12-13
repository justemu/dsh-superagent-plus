# PORTING-Windows.md — Windows 原生运行移植设计（Phase 2 实施蓝本）

> **本文档只写设计，不包含实现。** 目标：把 dsh-superagent-plus（fork 自 `deepseek-ai/dsh-superagent-prototype`，MIT）从 POSIX-only（Linux/macOS + tmux + Python）移植为可在 Windows 11 原生运行。
> 所有"现状"均基于本仓库当前代码（Phase 1 改名后），行号以 Phase 1 结束时的文件为准。
> 两大新增特性中的"可选钉钉（DingTalk）源"不在本文范围（见 README 路线图）。

> **Phase 2A 状态（2026-12-14）**：§1–§5 与 §7.1/§7.2 已实现（各节标题下有状态行）；§6 部分同步，`docs/009-windows.md`、006 的 Windows 包装脚本小节、SETUP probe 的 Windows 分支仍为遗留；§5 的测试门控已落地（`tests/fixtures/platform.ts`）。

---

## 0. 移植范围总览

| # | 现状（POSIX 假设） | 位置 | 方案摘要 | 状态（Phase 2A） |
|---|---|---|---|---|
| 1 | worker CLI 垫片是 `#!/bin/sh` 脚本 | `src/infra/environment.ts` | win32 下生成 `.cmd`（必要时 `.ps1`）垫片 | ✅ 已实现：`.cmd`（`.ps1` 备选未采用） |
| 2 | 服务管理脚本是 Python + `fcntl` + `tmux` + `ps` | `scripts/dsh-superagent-plus`（250 行） | 用 Node 重写为跨平台 `scripts/dsh-superagent-plus.mjs`（或 `bin/` 下的 CLI），保留同一套退出码契约 | ✅ 已实现：`.mjs` 替换并删除 Python 版 |
| 3 | setup 探测隐含 POSIX shell / 路径语义 | `src/app/setup.ts`、`src/deployment.ts`、`src/infra/environment.ts` | 按 `process.platform` 分支：路径 schema、垫片、git 凭据校验 | ✅ 已实现 |
| 4 | prepare 命令写死用 `sh -c` 执行 | `src/executor/dsh.ts:254`；文档 `docs/003-execution.md:51`、`docs/006-deployment.md`、`src/client/locales.ts:376` | win32 用 `pwsh -NoProfile -Command`（或 `cmd /d /s /c`）执行，文档与 UI 提示同步 | ✅ 已实现（006 的 pwsh 示例为遗留） |
| 5 | 大量测试依赖 POSIX（`sh`、`ps`、`tmux`、`chmod`、symlink、pipe 型子进程） | `tests/*.spec.ts` | 平台门控（`describe.skipIf(process.platform === 'win32')`）+ 少量平台无关化改写 | ✅ 已实现（`tests/fixtures/platform.ts`，跳过名带原因） |
| 6 | 部署/运维文档全部假设 POSIX | `docs/006-deployment.md`、`SETUP.md`、`docs/003`、`docs/007` 等 | 新增 Windows 安装/服务/账号包装脚本章节，保留 POSIX 章节 | ⚠️ 部分：脚本引用/003/007/README 已同步；009 与 006 Windows 小节为遗留 |

Phase 1 已实测补充的两个**额外阻塞点**（不属于原六项，但 Phase 2 必须一并解决）：

- **§7.1 `stateDir` schema 只接受 `/` 开头的路径**（`src/deployment.ts:13`），Windows 绝对路径直接被拒——冒烟测试中实测拦截了插件挂载。
- **§7.2 DSH 0.3.0-rc.1 的 web 层对管理 API 返回 401**（需 token），服务脚本的健康检查（`GET /orchestrator/api/state`）在 0.3.0 下需要新的认证方式。

---

## 1. `src/infra/environment.ts`：shebang 垫片 → win32 `.cmd`/`.ps1`

> **状态：已实现（Phase 2A）。** win32 为 `gh`/`lark-cli`/blocked 命令生成 `.cmd`（`@echo off` + `rem` marker + `setlocal` + `for %%P` PATH 过滤 + `:keep` 子程序 + `exit /b %ERRORLEVEL%`；blocked 用 `>&2 echo` + `exit /b 1`）；`.ps1` 备选未采用。`written()` 接受 `#` 与 `rem` 两种 marker（CRLF 归一化），gitconfig 仍用 `#`。`sameDirectory` 在 win32 大小写不敏感比较；`verifyEnvironment` 对 `file:` 路径做分隔符/盘符大小写归一化后再比对。`credentialHelper` 保持 POSIX 单引号（Git for Windows 自带 `sh.exe` 执行 `!` helper；原生 Win32 git 构建的风险仍在）。`own()` 的原子 rename 未加 Windows 回退（Node 的 `MoveFileEx` 实测可覆盖既有文件）。

### 现状（含行号）

- `:21` `shellQuote`：POSIX 单引号转义（`'…'\''…'`），用于生成 shell 脚本正文。
- `:23` `credentialHelper`：生成 git 凭据 helper `!<quoted-cli> auth git-credential`，依赖 git 用 POSIX shell 执行 `!` helper。
- `:60-65` `written()`：用 `MARKER`（`:14`，`# Written by dsh-superagent-plus…`）识别本插件写过的文件；`:16` 还识别三个历史产品名的 marker。
- `:66-73` `own()`：临时文件 + `rename` 原子写；`mode` 参数（`0o644`）在 Windows 上无权限语义。
- `:79-116` `writeEnvironment()`：
  - `:89` 垫片正文以 `#!/bin/sh` 开头、`mode: 0o755` 写入；
  - `:93-97` `withoutShims` 用 `IFS=:`、`for entry in $PATH` 遍历 PATH 并剔除垫片目录（POSIX shell 语法，PATH 分隔符还写死为 `:`）；
  - `:98` `run()`：`exec <quoted> "$@"`；
  - `:100-104` 为 `gh`、`lark-cli`、以及 `blockedCommands` 中的命令各生成一个垫片；
  - `:106-115` 写 `worker-gitconfig`：`gitQuote`（`:22`）转义、LFS filter、`insteadOf` 等，行尾用 `\n`。
- `:119-125` `applyEnvironment()`：用 `node:path` 的 `delimiter` 拼 PATH（Windows 上是 `;`，此处**已经**跨平台）。
- `:138-143` `verifyEnvironment()`：期望 git 返回 `file:<workerGitConfig>` + helper 原文，路径拼接方式跨平台，但 helper 内容依赖 §1 的 shell 引号语义。

### 改法（设计）

1. **按平台选择垫片形态**（`process.platform === 'win32'` 分支）：
   - **主方案：`.cmd` 垫片**。为 `gh`、`lark-cli` 与每个 blocked 命令写 `<name>.cmd`：
     ```bat
     @echo off
     rem Written by dsh-superagent-plus on every start; edits are lost.
     set "PATH=<worker-bin>;%PATH%" 的剔除逻辑（见下）
     <目标程序> %*
     ```
     - PATH 剔除：cmd 无原生"过滤 PATH 条目"语法，用一次性 `for` 循环或直接把垫片目录从 `%PATH%` 中做字符串剔除（注意大小写不敏感与尾分隔符）。
     - blocked 命令：`@echo off & echo <message> 1>&2 & exit /b 1`。
   - **备选：`.ps1` 垫片**，由一个固定的 `dsh-superagent-plus-shim.ps1` 转发（powershell `-File`），可读性更好，但多一次进程且受执行策略（ExecutionPolicy）约束。若采用，需要在 setup 中把执行策略设为 `-ExecutionPolicy Bypass -File` 调用。
   - **同时保留 `#!/bin/sh` 垫片**给 POSIX 平台；`written()` 的 marker 检查对两种形态都生效（marker 行放前两行；`.cmd` 用 `rem`，`.ps1` 用 `#`）。
2. **PATH 分隔**：`withoutShims` 的 shell 语法按平台生成；win32 分支不需要 shell 遍历（见上），POSIX 分支保持现状。
3. **git 凭据 helper（`:23`、`:111`）**：
   - Git for Windows 会用自带的 `sh.exe` 执行 `!` helper，POSIX 单引号 quoting 通常可用；但为稳妥，win32 分支改用 git 自己的 quoting 规则（双引号 + `\"`/`\\` 转义，即 `gitQuote`），或直接写 `helper = <absolute-path>.cmd auth git-credential`（git 支持直接执行可执行文件，不经 shell）。
   - `verifyEnvironment()`（`:141-142`）的期望值随 `credentialHelper()` 的平台分支同步。
4. **权限与 marker**：`own()` 的 `mode` 在 Windows 上忽略（`fs.writeFile` 的 mode 只对新建文件生效且被 umask 影响，无 ACL 语义）；如需"仅属主可读写"，win32 用 `icacls <file> /inheritance:r /grant:r "%USERNAME%":F` 实现（可选，见 §5 store 测试）。
5. **原子写**：`rename` 在 Windows 上对已存在目标会抛 `EPERM`（`fs.rename` 用 `MoveFileEx` 但 Node 对该错误的处理历史上有差异）——改法：先 `unlink` 目标再 `rename`，或用 `fs.rename` + 捕获后重试一次。风险：破坏"原子替换"承诺，存在极小窗口；缓解：worker 垫片目录只在 setup 时重写，且读取方按 marker 判定。

### 风险

- `.cmd` 垫片的 PATH 剔除逻辑容易出错（大小写、引号、空格路径）——垫片路径本身在 `stateDir` 下，可能含空格（`worker-bin` 前缀必须加引号处理）。
- git `!` helper 在 Windows 的 shell 语义依赖 Git for Windows 版本；若操作者用的是原生 Win32 git 构建（无 sh.exe），单引号 quoting 会坏——需要在 setup 探测里验证（§3）。
- 测试 `tests/environment.spec.ts` 现在用 `#!/bin/sh` 假 CLI（`:18`），需按平台生成 `.cmd` 假 CLI（§5）。

---

## 2. `scripts/dsh-superagent-plus`（Python + fcntl + tmux）→ Node 跨平台重写

> **状态：已实现（Phase 2A）。** 新增 `scripts/dsh-superagent-plus.mjs`（零依赖 ESM，Node ≥22），**删除** Python 版（设计文档的"直接替换"路线，避免两套实现漂移）。POSIX 保留 `ps`/`tmux`/SIGINT 分支（行为与 Python 版逐条对应）；win32 用 PowerShell `Get-CimInstance Win32_Process` 枚举、`cmd /d /s /c` detached 启动、`process.kill(pid,'SIGINT')` 停止（Windows 对 console 进程即立即终止，006 已注明差异；`taskkill` 无 `/F` 对 console 进程无效、`/F` 违反"从不强杀"故不采用）。`flock` → `open(..., 'wx')` 独占创建 + 持有者 PID 判活 + 陈旧锁清理。**子进程输出一律走临时文件 fd**（命名管道在沙箱中被拒），这也是本环境能跑契约测试的前提。CLI 参数、四退出码、JSON 字段、日志轮转、stop 标记、`--respect-stop` 全部不变；`service-script.spec.ts` 双平台化（17 例：14 跑通、3 例 POSIX-only 按平台跳过，跳过名带原因）。

### 现状（含行号，文件共 250 行）

- `:9-22` 依赖：`fcntl`（文件锁）、`signal.SIGINT`、`ps`/`tmux` 子进程、`urllib`。
- `:30-34` `control(profile)`：控制目录 `.artifacts/control/profiles/<profile>/`。
- `:37-39` `stopped()`：`manually-stopped` 标记文件（stop 语义，`--respect-stop` 依赖它）。
- `:42-54` `serves()`：解析 `/proc`-less 的 `ps` 输出，判断某 PID 的命令行是否为该 profile 的 DSH 主服务（含 `--profile <name>` 判定、排除 `dsh plugin` 子命令）。
- `:57-63` `ps()`：调用 POSIX `ps -ww -o pid=,ucomm=,args=`，按空白切分（路径含空格会碎——文档里已自认）。
- `:66-78` `running()`/`processes()`：`ps -p`/`ps -ax` + 读 `service.pid`，进程存活判定。
- `:81-95` `state(url)`：`GET <url>/orchestrator/api/state`，头 `x-orchestrator-request: 1`，超时 2s；把 `health/setup` 归一化为 `{health, errors, setup, feishu}`；**不可达返回 None**。
- `:98-119` 退出码契约：`0` 正常；`1` 停止/重复/不可达/运行时错误；`2` 某部件（非 runtime）报错；`3` 等待 setup。`outcome()` 由 PID 数量 + `runtime_up()` + `setup` + `part_errors()` 计算。
- `:122-129` `status()`：输出 JSON（pids/cwd/url/manually_stopped/health/errors/setup/feishu）+ 退出码。
- `:132-148` `stop()`：多实例拒绝 → 写 stop 标记 → `os.kill(pid, SIGINT)` → 轮询存活至 `--stop-timeout`（默认 300s）→ 删 `service.pid`；**从不强杀**。
- `:151-156` `prune_logs()`：保留最新 20 个 `dsh-superagent-plus-<profile>-YYYYMMDD-HHMMSS-<pid>.log`。
- `:159-206` `start()`：查 `tmux has-session` → 若 API 已有应答则拒绝重复启动 → `tmux new-session/new-window -d -P -F '#{pane_pid}'` 执行 `umask 077; exec dsh --profile <name> --no-open >> log 2>&1` → 记录 pane PID → 清 stop 标记 → 轮询 `state()` 至 runtime ready（默认 60s）→ 打印 setup/部件错误并返回对应退出码。
- `:209-242` `main()`：argparse（`start|stop|restart|status`，`--profile`（默认 `DSH_SUPERAGENT_PROFILE` 或 `superagent`）、`--url`（默认 `DSH_SUPERAGENT_URL` 或 `http://127.0.0.1:3082`）、`--timeout`、`--stop-timeout`、`--respect-stop`）→ **`fcntl.flock(LOCK_EX|LOCK_NB)` 独占控制操作锁**（并发控制操作拒绝）→ `--respect-stop` 短路 → 分发。

### 改法（设计）

**新文件 `scripts/dsh-superagent-plus.mjs`（Node ≥22，零依赖，ESM）**，保留原文件在 POSIX 上继续可用（或直接替换，见风险）：

1. **进程枚举替代 `ps`**（Windows 核心差异）：
   - win32：`wmic process get ProcessId,CommandLine /format:csv` 已弃用 → 用 **PowerShell `Get-CimInstance Win32_Process`**（`powershell -NoProfile -Command`，注意 §7 的子进程限制）或 `tasklist /fo csv /v`（`/v` 在部分版本被截断）。Node 侧解析后仍走 `serves()` 的命令行判定逻辑（该函数纯字符串处理，可原样保留；Windows 下还要识别 `dsh.cmd`/`node.exe` 的 `ucomm` 对应物——`processes()` 的 `name in ('node','dsh')` 判定改为按可执行文件名 `node.exe|dsh.exe|dsh.cmd`）。
   - POSIX：保留 `ps` 路径（分支封装成 `listProcesses(profile)` 一个函数）。
2. **`flock` 替代**：Windows 无 `flock`。用 **lockfile 独占创建**：`fs.open(path, 'wx')` 写 PID + 启动时间；已存在则读 PID 判活（PID 复用防护：记录创建时间 + 用 §1 的进程枚举确认存活），死锁文件按 stale（如 > `--stop-timeout`+buffer）清理。Node 22 有 `fs.open` 的 `wx`，语义等价于 `LOCK_EX|LOCK_NB`。
   - 也可用 `proper-lockfile`（本仓库已在 dependencies 里，`:58`）——它内部就是 mkdir/exclusive-create + stale 检测，直接复用，风险最低。
3. **`SIGINT` 优雅停止**：
   - POSIX：`process.kill(pid, 'SIGINT')` 保留。
   - win32：Node 无 `SIGINT` 跨进程语义。改法分层：① 先向 DSH web 优雅路径发信号——DSH 是否提供 `/api/shutdown` 需在 Phase 2 调研（冒烟发现的 401 见 §7.2）；② 退路：`taskkill /pid <pid>`（不带 `/F` = `WM_CLOSE`，对 console 子进程等价于关窗，node 会走 `SIGINT`-like 退出）；③ 超时后**仍不强杀**（保持现有契约），打印与现状一致的错误。
4. **tmux → 后台进程 + 日志**：
   - win32：`spawn('dsh', ['--profile', name, '--no-open'], { detached: true, stdio: ['ignore', logFd, logFd], cwd: ROOT })` + `unref()`；PID 直接可得（替代 `#{pane_pid}`）。
   - 关键语义差异：tmux 提供"会话存活于登录会话之外"；detached spawn 在 Windows 上随控制台关闭可能被带走（DSH 桌面宿主场景通常无此问题，但服务模式需验证）。备选：`schtasks /create /sc ONCE` 或 Windows 服务（NSSM/`sc.exe`）——**不建议** Phase 2 一步到位上 Windows 服务，先 detached + 计划任务兜底。
   - `--respect-stop`、stop 标记、`service.pid`、日志轮转（`:151-156`）逻辑与平台无关，原样移植。
5. **`state()` 健康检查**：保持 `GET /orchestrator/api/state`，但必须处理 §7.2 的 401——Phase 2 先调研 0.3.0 web 的 token 获取方式（`dsh` 启动输出里的 `?token=`，或配置关闭本地 token），拿到后再定 `state()` 的请求形态。**该函数的"不可达 → None → exit 1"契约不变**。
6. **退出码与 CLI 契约完全不变**（`:98-119`、argparse 参数、`DSH_SUPERAGENT_PROFILE`/`DSH_SUPERAGENT_URL` 环境变量、JSON 输出字段）——上层"每小时检查"提示词（`docs/006-deployment.md:138`）只依赖退出码，不受实现语言影响。
7. **POSIX 行为回归**：Phase 2 在 Linux CI（或本机 WSL，若可得）对照 Python 版跑 `tests/service-script.spec.ts` 的全部用例，确保两平台行为一致。

### 风险

- **行为漂移是最大风险**：该脚本的 15 个测试用例（`tests/service-script.spec.ts`）覆盖双实例拒绝、stop 标记、日志轮转、锁互斥、超时语义——Node 版必须逐条对应。
- Windows 进程枚举的命令行判定不如 `/proc` 精确（`tasklist /v` 截断、PowerShell 输出编码）；含空格路径/非 ASCII 路径是已知坑（原 Python 版自己在 `:58` 就承认 `ps` 切分的空格问题）。
- detached spawn 的日志句柄继承、以及"start 后控制台退出服务是否存活"需实测。

---

## 3. setup 探测的 win32 分支

> **状态：已实现（Phase 2A），3.5 除外。** 3.1 `stateDir` schema 按 `process.platform` 切分（win32：盘符 / UNC / 扩展路径，`src/deployment.ts` 的 `WINDOWS_ABSOLUTE`），`src/policy.ts` 的 `executor.directory` 同步；3.2 `sameDirectory` 大小写不敏感；3.3 `executable()` 按 PATHEXT 探测（`.exe/.cmd/.bat`）并在 win32 跳过 `X_OK`；3.4 `verifyEnvironment` 归一化比较；3.6 `mode` 保留。**遗留**：3.5 的 `icacls` 与"Windows 权限模型差异"文档声明（随 `docs/009-windows.md` 一起做）。`workerProbe` 改为在 win32 经子进程服务的 env 层传 `PATH`（Windows 没有 `env` 命令）。

### 现状（含行号）

- `src/deployment.ts:13`：`absolute()` 用 `pattern(/^\//)` 定义 `stateDir`——**只接受 POSIX 绝对路径**（冒烟实测：Windows 路径被 cordis 校验拒绝，插件不挂载）。同文件 `:16` 用它定义 `stateDir`。
- `src/policy.ts:94`：`executor.directory` 的 refine 要求 `path.startsWith('/')`（空值除外）——同样的 POSIX 假设。
- `src/app/setup.ts:34`：`withoutDirectory(process.env.PATH ?? '', workerBin(...))`——`process.env.PATH` 在 Windows 上大小写不敏感（`Path`/`PATH` 混存），`sameDirectory`（`environment.ts:25-28`）用 `realpathSync` 比较，大小写不同会漏判。
- `src/app/setup.ts:71-74`：`workerProbe()` 把 `stateDir` 作为探测 CLI 的 cwd——路径形态依赖 §1/上文 schema。
- `src/deployment.ts:73-120`：`resolveDeployment()` 用 `executable()` 在 PATH 上找 `gh`/`lark-cli` 并探测账号——`executable` 需支持 `.cmd/.exe` 后缀解析（Windows 上 `PATH` 查找不自动补后缀，除非走 `where`）。
- `src/infra/environment.ts:138-143` `verifyEnvironment()`：断言 git 读到的 helper 值与本地计算完全一致——Windows 下路径分隔符/大小写/`file:` 前缀形态都可能不同（git 输出用 `/` 还是 `\`？`file:C:/...` vs `file:C:\...`）。
- `src/app/runtime.ts:91`：`mkdirSync(stateDir, { recursive: true, mode: 0o700 })`——mode 在 Windows 无属主语义。

### 改法（设计）

1. **schema 平台化**（必须最先做，否则插件根本不挂载）：
   - `src/deployment.ts:13` 改为按平台选 pattern：POSIX `^\//`；win32 `^(?:[A-Za-z]:[\\/]|\\\\[?\\/])`（盘符绝对路径或 UNC/扩展路径）。schemastery/zod 的 pattern 不支持运行时切换的话，用 `z.union` 或 `superRefine` 按 `process.platform` 校验。
   - `src/policy.ts:94` 同步。
   - **兼容性注意**：`stateDir` 变更会 remount 插件（`deployment.ts:14` 注释），schema 放宽只增不减，旧配置不受影响。
2. **`sameDirectory`（`environment.ts:25-28`）**：win32 用 `realpathSync.native` + `toLowerCase()` 比较（保留 `realpathSync` 失败时的 `resolve` 回退）。
3. **`executable()`（`src/deployment.ts` 内）**：win32 依次探测 `<name>.exe`、`<name>.cmd`、`<name>.bat`、`<name>`；找到后**记录绝对路径**（垫片里写绝对路径，避免再次 PATH 解析）。
4. **`verifyEnvironment()` 断言放宽**：win32 分支对 helper 期望值做规范化比较（统一 `/`、统一盘符大小写），或直接调 `git config --get-origin` 后用 `path.normalize` 对比。
5. **属主权限（可选）**：若 Phase 2 要求与 POSIX 等价的"仅属主可读"，win32 在 setup 写完 `worker-gitconfig` 后执行 `icacls … /inheritance:r /grant:r <user>:F`；否则在文档里声明 Windows 下的权限模型差异（推荐后者，省掉一堆 ACL 复杂度）。
6. **`mode: 0o700/0o644`**：保留（无害），文档注明 Windows 下不生效。

### 风险

- schema 放宽后，POSIX 上仍会收到 Windows 形态路径吗？不会（按 `process.platform` 切），但**同一份配置目录在双系统间迁移**（如网络盘）可能出现 schema 与实际平台不符——文档提示 stateDir 不可跨平台迁移。
- git 输出的路径形态随 Git for Windows 版本变化，断言放宽过度可能漏掉真实的 helper 错配——建议放宽为"包含关系 + 规范化"而非全等。

---

## 4. prepare 命令的 shell 分支

> **状态：已实现（Phase 2A）。** `src/executor/dsh.ts` 新增导出 `prepareArgv(command)`：POSIX `['sh','-c',…]`；win32 按 PATH+PATHEXT 探测 `pwsh` → `powershell` 回退链，都没有时 `cmd /d /s /c`（超时/失败语义不变）。`locales.ts` 的 prepare 提示与 `docs/003-execution.md:51` 已改为"平台 shell"措辞。**遗留**：`docs/006-deployment.md` 的 pwsh 语法示例与 SETUP 提问环节的 Windows 提示。

### 现状（含行号）

- `src/executor/dsh.ts:254`：`runAsWorker(subprocess, ['sh', '-c', command], dirname(directory), signal, env)`——**写死 `sh -c`**。这是全仓库 src 下唯一硬编码的 shell（已 grep 确认）。
- `src/client/locales.ts:376`：UI 提示文案"在根目录下用 **sh** 运行一次"（中英双语）。
- `docs/003-execution.md:51`："the prepare command runs once with **`sh`** in the execution root"。
- `docs/006-deployment.md:149-154`：示例 prepare 命令是 POSIX shell 语法（`git -C … && git worktree …`，含 `${VAR:-HEAD}` 展开）。
- `src/policy.ts:95`：`prepare` 只是 4000 字符的任意字符串（不限定 shell）。
- `tests/fixtures/host.ts:153` 注释确认 prepare 走 `sh -c`；`tests/runtime.spec.ts:1091/1602/1621` 用 `sh -c exit 3` 作为伪造命令的 key。

### 改法（设计）

1. **执行器分支**（`src/executor/dsh.ts:254`）：
   - POSIX：保持 `['sh', '-c', command]`。
   - win32：**首选 `['pwsh', '-NoProfile', '-NonInteractive', '-Command', command]`**（PowerShell 5.1 用 `powershell`，Phase 2 需探测两者可用性，回退链：`pwsh` → `powershell` → `cmd /d /s /c`）。理由：DSH 自身在 Windows 上的 shell 就是 pwsh（见 `cordis.patch.yml:51-62` 的 pwsh-sandbox 分支），与 worker Session 内执行的语义一致；`$DSH_SUPERAGENT_*` 变量在 PowerShell 里以 `$env:DSH_SUPERAGENT_DIR` 读取，与现有"环境变量"契约兼容。
   - 实现成小函数 `prepareShell(): { program, args }`，便于测试注入。
2. **超时/失败语义不变**（`:252-259` 的 `PREPARE_TIMEOUT_MS`、空目录清理、`PrepareFailed`）。
3. **文档与 UI 同步**：`locales.ts:376` 文案按平台渲染（或改成"用配置的 shell 运行"）；`docs/003-execution.md:51`、`docs/006-deployment.md` 示例区加"Windows: pwsh 语法示例"（`git -C $env:DSH_SUPERAGENT_DIR …`）。
4. **默认 prepare 的跨平台写法**：文档给出一份两平台通用的最小示例（POSIX sh 与 pwsh 各一段），因为 prepare 是**操作者配置**的字符串，插件无法自动翻译。

### 风险

- 操作者从上游沿用的 POSIX prepare 命令在 Windows 上会直接失败（Ticket failed + 输出展示）——这是预期行为，但 SETUP 流程需要在提问环节提示"Windows 下请写 pwsh 语法"。
- `pwsh -Command` 对多行命令、退出码（`$LASTEXITCODE`/`exit`）的语义与 `sh -c` 不同：`pwsh -Command` 返回最后一条语句的退出码，若命令只写了 `git … && git …`，PowerShell 的 `&&` 在 5.1 不可用（pwsh 7 可用）——**最低要求 pwsh 7**，setup 探测里校验版本。
- 与 §1 的垫片交互：prepare 在 worker 环境（PATH 含 worker-bin）运行，`gh` 解析到 `.cmd` 垫片——pwsh 调用 `.cmd` 需要显式 `&` 或全路径，文档示例用 `$env:…` 全路径更稳。

---

## 5. 需要按平台门控的测试

> **状态：已实现（Phase 2A）。** 新增 `tests/fixtures/platform.ts`：`WINDOWS` / `PIPES_BLOCKED`（探测命名管道子进程是否被沙箱拒绝）/ `SYMLINKS_BLOCKED` 三个能力探测 + `unless(gate, reason)` 门控（跳过用例的**名字携带原因**）。docs.spec 的纯 Windows bug（`lastIndexOf('/')`、`join` 混用、CRLF 标题锚点）直接修复；store.spec 权限位、runtime.spec gitconfig 转义/垫片文件名/PATH 分隔符/prepare argv 改为平台条件断言。最终 Windows 结果：**1169 通过 / 31 按平台或沙箱跳过 / 0 失败**。§5.4 的 `vitest.config.ts` 池改动未做（沿用 §8 的 `--pool=threads` 命令序列，保持对上游配置的最小改动）。

### 基线事实（Phase 1 在 Windows 11 + DSH 沙箱内实测，未改代码）

`pnpm exec vitest run --pool=threads`：**59 个测试文件，51 通过 / 8 失败；1197 个用例，1150 通过 / 47 失败**。失败归类：

| 测试文件 | 失败数 | 根因 | 归类 |
|---|---|---|---|
| `tests/service-script.spec.ts` | 15/15 | 用 `python3` 跑 POSIX 脚本；`ps`/`tmux`/`sh` 假二进制；`execFile` 管道型子进程在本机沙箱 EPERM | POSIX 专属（§2 重写后需全量改写为 Node 版脚本的测试） |
| `tests/environment.spec.ts` | 12/13 | `#!/bin/sh` 假 CLI（`:18`）、symlink 创建 EPERM、管道型 spawn EPERM | POSIX + 沙箱（§1 垫片改写后按平台生成假 CLI） |
| `tests/deployment.spec.ts` | 5/5 | `symlinkSync` EPERM（`:33`）+ POSIX 假 CLI | POSIX + 沙箱 |
| `tests/sources.spec.ts` | 6/71 | Feishu event consumer 用例 spawn 假 `lark-cli` shell 脚本（`:1048`），10s 超时 | POSIX + 沙箱 |
| `tests/commands.spec.ts` | 4/19 | 用 `sh -c`、`sleep`、管道 spawn（`:175/196/210`） | POSIX + 沙箱 |
| `tests/docs.spec.ts` | 3/6 | 路径分隔符假设：`lastIndexOf('/')`（`:45`）、`join(directory, name)` 混用分隔符（`:30`） | **纯 Windows bug，可直接修** |
| `tests/store.spec.ts` | 1/17 | 断言 `0o700/0o600` 权限位（`:252`），Windows chmod 无属主语义 | POSIX 语义（按 §3.6 决定门控或改 ACL 断言） |
| `tests/runtime.spec.ts` | 1/91 | gitconfig 里 Windows 路径反斜杠被转义为 `\\`，与 POSIX 单反斜杠期望不符 | **Windows 行为差异，改期望为平台条件断言** |

（注：另有 README→`docs/PORTING-Windows.md` 的链接检查在本文档创建前失败，创建后已消除，不算回归。）

### 改法（设计）

1. **纯平台 bug 直接修**（不门控）：
   - `docs.spec.ts:45`：`linked.slice(linked.lastIndexOf('/') + 1)` → 用 `basename()`（`node:path`）；`:30` 的 `join` 与 `dirname` 统一走 `node:path`（表格里的源文本是 `/` 形态，解析时先 `split('/')` 再 `join`）。这类修复对 POSIX 无行为变化，**Phase 2 第一批就做**，能让 docs.spec 在两平台全绿。
2. **语义门控**（`const posix = process.platform !== 'win32'` + `describe.skipIf` / `it.skipIf`）：
   - `service-script.spec.ts`：整个文件门控到 POSIX，**同时**为 Node 版脚本（§2）新增 `service-script.win32.spec.ts`（或平台参数化），覆盖同一契约：双实例拒绝、stop 标记、`--respect-stop`、日志轮转、锁互斥、退出码 0/1/2/3。
   - `environment.spec.ts`、`deployment.spec.ts`、`commands.spec.ts`、`sources.spec.ts` 的 POSIX 专属用例（sh 假 CLI、symlink、`sh -c`）逐条 `skipIf`，并为 §1 的 win32 垫片补 `.cmd` 假 CLI 用例（生成 `gh.cmd` 内容断言、blocked 命令断言、PATH 剔除断言）。
   - `store.spec.ts` 权限用例：win32 跳过，或改用 `icacls` 断言（推荐先跳过，权限模型单独立项）。
3. **沙箱 vs 平台的区分**（重要）：本机基线失败里有一类是 **DSH 沙箱禁止管道型子进程/ symlink**（`spawn EPERM`），并非 Windows 本身——在未沙箱的普通终端里 `git`、`echo` 等是可跑的。Phase 2 验收时应在**普通 PowerShell** 与**沙箱内**各跑一遍，把"平台失败"与"沙箱失败"分开归因；对沙箱失败，短期方案是在文档声明"测试需在非沙箱终端运行"，长期方案（超出 Phase 2）是给测试进程申请豁免。
4. **`--pool=threads` 问题**：本机沙箱禁止 `child_process.fork`（IPC 管道 EPERM），vitest 默认 `forks` 池全部 worker 起不来。当前用 `--pool=threads` 绕过（见 §8）。Phase 2 若需在沙箱内跑测试，把 `vitest.config.ts` 加 `pool: process.platform === 'win32' ? 'threads' : 'forks'`（或恒为 threads 并验证无共享状态问题）——这是对上游配置的最小可合并改动。

### 风险

- 门控过多会掩盖真回归——约定：**每个 skipIf 必须写明原因字符串**（`skipIf(win32, 'POSIX sh shim')`），并保证等价 win32 用例存在或在本文档登记缺口。
- `threads` 池与 `forks` 池的隔离差异（共享进程内存）可能暴露测试间的隐性耦合——基线已用 threads 跑通 1150 例，风险可控但需留意偶发串扰。

---

## 6. 文档改动清单

> **状态：部分完成（Phase 2A）。** 已做：全部 `scripts/dsh-superagent-plus` 引用改为 `node scripts/dsh-superagent-plus.mjs`（002/006/SETUP/007 + 源码注释）、003 的 prepare 措辞、007 测试表、README 的 Windows 状态、006 的 start/stop/停止语义段。**遗留**：新增 `docs/009-windows.md`、006 的 Windows 包装脚本小节与 pwsh prepare 示例、SETUP probe 的 Windows 分支。

| 文件 | 现状 | 改法 |
|---|---|---|
| `docs/006-deployment.md` | 全篇 POSIX：`:23-27` 前置条件（tmux/Python3）、`:36-45` `#!/bin/sh` 的 `gh-agent` 包装脚本、`:54-63` lark 包装脚本、`:75-81` 安装块（`npm i -g`、`pnpm`）、`:100-141` start/stop（tmux）、`:149-154` prepare 示例（sh）、`:138` 每小时检查提示词（引用 `scripts/dsh-superagent-plus`） | 保留 POSIX 章节；新增"Windows"小节：`.cmd` 包装脚本（`@set GH_CONFIG_DIR=… & gh %*`）、无 tmux 的服务管理（Node 版脚本）、pwsh prepare 示例、权限差异说明；`:138` 提示词中脚本调用改为 `node scripts/dsh-superagent-plus.mjs …`（两平台同一条命令，POSIX 也改用 Node 版——需与 §2 决策一致） |
| `docs/003-execution.md` | `:51` "runs once with `sh`" | 改为"用平台 shell（POSIX `sh` / Windows `pwsh`）"，并指向 §4 的示例 |
| `SETUP.md` | `:20-25` probe 命令（`tmux -V`、`python3`、`gh --version \| head -1`、`grep`）、`:24` `id: dsh-superagent\b` grep、`:49/67` POSIX 包装脚本 | probe 增加 Windows 分支（`Get-Command`、pwsh 版本、`gh --version`）；已有 profile 探测的 grep 在 Windows 改为 `Select-String`；包装脚本给 `.cmd` 版本 |
| `docs/007-architecture.md` | `:439` 测试表提到 `scripts/dsh-superagent-plus` against fake `ps/tmux/dsh`；`:600` `skills/dsh-superagent-plus-*` | Node 版脚本落地后更新测试表与模块表（**docs.spec 会强制同步**，`:63-66` 断言"每个 tests 文件都出现在 007 表格里"） |
| `README.md` | 已在 Phase 1 重写，含 PORTING 链接 | Phase 2 完成后把"Windows support — in progress"改为可用状态与最低版本要求 |
| `docs/PORTING-Windows.md`（本文） | — | Phase 2 每完成一项，把对应章节标注"已实现 + 提交号" |

新增文档（Phase 2）：`docs/009-windows.md`（Windows 运维手册：安装、包装脚本、服务管理、排障表——对齐 006 的 Troubleshooting 结构）。

---

## 7. 冒烟测试发现的额外阻塞点（Phase 1 实测）

### 7.1 `stateDir` schema 拒绝 Windows 路径（阻塞挂载）

> **状态：已实现（Phase 2A）。** `src/deployment.ts` 的 `WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\)/`（盘符、UNC、扩展路径），按 `process.platform` 与 POSIX `/^\//` 二选一；`src/policy.ts` 的 `executor.directory` 同步。冒烟复验：正常 `C:\…` 路径配置 → 启动零警告（见 `PHASE2A-REPORT.md`）。

- **证据**：DSH 0.3.0-rc.1 下启动 sa-plus-test profile，stderr：
  `dsh-superagent-plus (dsh-superagent-plus): ValidationError: invalid config: - $.stateDir expect string to match regexp /^\// (at stateDir)`，随后 `2 entries did not activate`。
- **根因**：`src/deployment.ts:13` 的 `absolute()` → `pattern(/^\//)`。
- **临时绕过（仅冒烟用，非实现）**：profile 配置写 `stateDir: '//?/C:/…'`——扩展长度前缀既过 `^\//` 校验，又是合法 Node fs 路径（实测 `mkdir/realpath` 正常）。**正式修法见 §3.1。**
- **判定**：这不是 DSH 0.3.0 兼容问题，是移植缺口；0.3.0 运行时对插件的加载/校验链路完全正常。

### 7.2 管理 API 在 0.3.0-rc.1 下要求认证（401）

> **状态：已实现（Phase 2A），方案与本节原设想不同——在路由层解决，而非服务脚本侧取 token。** `src/app/http.ts` 把 `/orchestrator` 前缀路由以 `auth: 'anonymous'` 注册（DSH ≥0.3.0 的 webserver 读取该字段；0.2.x 的 `register` 不认识它、直接忽略，双版本兼容），恢复 002/006 文档一直记载的回环契约：`registerHttp` 拒绝非回环监听 + `sameOrigin` 要求 `127.0.0.1/localhost` Host 与 `x-orchestrator-request: 1`（否则 403），与 0.2.x 行为逐字一致。**不取 token 的理由**：启动 token 每进程随机、只出现在启动 URL 里，`status` 对**外部启动**的服务永远拿不到，脚本侧方案会让"每小时检查"误判不可达；路由层方案同时修好服务脚本、SETUP 的 curl 示例与面板浏览器。冒烟复验：`GET state` 200 且 `runtime` ready。

- **证据**：插件挂载后 `GET http://127.0.0.1:3099/orchestrator/api/state`（带 `x-orchestrator-request: 1`）返回 **401**（0.2.x 文档语义是缺头才 403）。
- **影响**：`scripts/dsh-superagent-plus` 的 `state()`（`:81-95`）与所有自动化健康检查都会被判"不可达"→ exit 1 → 每小时检查误重启。
- **Phase 2 待办**：调研 DSH 0.3.0 web 的本地 token 机制（启动日志打印的 `?token=`）、或提供免认证的本机开关；确认后改 `state()`（带 token 或改走其他本地端点）。**在解决前，服务脚本在 0.3.0 下的 status/start 轮询不可用。**

### 7.3 引擎范围与加载结论（Phase 1 已验证通过）

> **状态：Phase 2A 增补** —— panel 客户端在 0.3.0 Web UI 下的渲染由 `panel-*.spec`（本轮全绿）与冒烟启动覆盖；Source 轮询与 Session 事件的**长时运行**行为仍未在 0.3.0 下长跑验证（遗留）。

- `package.json` `engines.dsh` 已改为 `^0.2.1-alpha.2 || ^0.3.0-rc.1`；`dsh plugin add link:` 安装时 pnpm/DSH 均未拒绝。
- **结论：用 0.2.1-alpha.2 依赖编译出的 `lib/` 产物在 0.3.0-rc.1 运行时下加载成功**：无 `incompatible-version`、无 `Failed to load plugins`；插件 Config schema 被执行（即模块已 import）；换用合法 stateDir 后 Runtime 完整挂载（`orchestrator.sqlite` + WAL 创建、迁移执行、webserver 在 3099 应答）。**无需换 0.3.0 依赖重编译。**
- 待 Phase 2 验证的兼容面：panel 客户端（`lib/client.js`）在 0.3.0 Web UI 下的渲染、Source 轮询与 Session 事件接口的运行时行为（本次冒烟只验证了挂载与 API 层）。

---

## 8. 本机工具链约束（Windows + DSH 沙箱，Phase 1 实测）

Phase 2 开发者必读——这些是**环境**约束，不是仓库缺陷：

1. **pnpm 缓存/store 必须重定向**：写 `AppData` 会 EPERM。项目 `.npmrc` 已含 `cache=.cache/npm`、`store-dir=.cache/pnpm-store`、`manage-package-manager-versions=false`（否则 pnpm 10 会尝试自装 `packageManager` 钉的 pnpm 11 到 AppData 而失败）。
2. **node_modules 必须用 hoisted 布局**：本机 Node 22.16 对**任意** junction `readlink` 返回 EINVAL（已用临时 junction 复现），pnpm 默认 junction 布局会让 ESM 解析失败（`ERR_MODULE_NOT_FOUND: @vitest/utils`）。`.npmrc` 已设 `node-linker=hoisted`。**若换机器，先验证 `node -e "require('fs').readlinkSync('node_modules/vitest')"`。**
3. **`rolldown` 原生绑定**：首次 hoisted 安装后可能缺 `@rolldown/binding-win32-x64-msvc`（vitest 报 `Cannot find native binding`），`pnpm install --force` 一次可补齐。
4. **vite 配置加载会 `exec('net use')`**：沙箱禁止管道型子进程 → 同步 `spawn EPERM` 打断 vitest/tsdown。用 `NODE_OPTIONS=--require .cache/exec-shim.cjs`（把 `exec` 的同步失败转成回调错误）绕过。
5. **tsdown 配置加载**：Node 22.16 默认无类型剥离 → tsdown 自动选 `unrun` 加载器（未安装的可选 peer）→ 报错。`NODE_OPTIONS` 加 `--experimental-strip-types` 即可走 native 加载器。
6. **vitest 池**：沙箱禁止 `child_process.fork`（IPC 管道）→ 必须 `--pool=threads`（见 §5.4）。
7. **标准命令序列**（Phase 1 验证可用）：
   ```powershell
   $env:NODE_OPTIONS = "--require <项目>\.cache\exec-shim.cjs --experimental-strip-types"
   pnpm typecheck
   pnpm exec vitest run --pool=threads
   pnpm build
   ```
8. **DSH 测试 profile**：`DSH_HOME` 必须指向工作区内（如 `.cache\dsh-home`），否则 `~/.dsh` 写入被沙箱拒绝；严禁触碰现有 `desktop` profile。
