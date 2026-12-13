# 009 Windows — Windows 原生运行手册

本文件是本 fork 特有的运维手册：上游原型只支持 POSIX（tmux + Python），Phase 2A 起本仓库在 Windows 11 上**原生运行**。通用部署流程（账号、Install、Settings、Management API、Upgrade、Troubleshooting）仍以 [006 Deployment](006-deployment.md) 为准；本文只写 Windows 的差异、命令与故障处置。

- 移植设计与逐文件蓝本：`docs/PORTING-Windows.md`
- 兼容性证据（DSH 版本 / 测试矩阵 / 面板核验）：仓库根目录的 `COMPATIBILITY.md`
- POSIX 原文保持不变，本文不重复其内容。

## 1. 环境前提

| 项 | 要求 | 说明 |
| --- | --- | --- |
| 系统 | Windows 11（x64）实测 | 其他版本未覆盖 |
| Node.js | `engines.node`：`^22.16.0 \|\| >=24.0.0` | 下限即本机实测版本（全量测试在 22.16 跑绿，见 COMPATIBILITY），`>=24` 分支未复测 |
| DSH | `engines.dsh`：`^0.2.1-alpha.2 \|\| ^0.3.0-rc.1` | 冒烟与面板核验在 **0.3.0-rc.1** 完成 |
| git | 2.32+（Git for Windows） | 必须带 `sh.exe`：worker 的 git 凭据 helper 用 POSIX 单引号书写，靠 Git for Windows 的 shell 执行 |
| PowerShell | 内置 Windows PowerShell 5.1 即可 | `pwsh` 7 可选但**建议安装**：prepare 命令里的 `&&` 链需要它 |
| ~~tmux~~ / ~~Python~~ | **不再需要**（两平台皆然） | 服务脚本本身是 Node |

`dsh` CLI 必须在 `PATH` 上：`start` 通过 `which('dsh')` 查找，找不到会报 `dsh must be on PATH.`。

## 2. 服务脚本 `scripts/dsh-superagent-plus.mjs`

零依赖 ESM（Node ≥ 22），一份实现覆盖两平台；POSIX 分支保留 `ps`/`tmux`/SIGINT，win32 分支用 PowerShell 枚举进程、`cmd` detached 启动。CLI 参数、JSON 输出与四个退出码和上游 Python 版逐条对应。

```powershell
node scripts\dsh-superagent-plus.mjs start
node scripts\dsh-superagent-plus.mjs status
node scripts\dsh-superagent-plus.mjs stop
node scripts\dsh-superagent-plus.mjs restart
```

```
usage: dsh-superagent-plus [-h] {start,stop,restart,status}
       [--profile PROFILE] [--url URL] [--timeout N] [--stop-timeout N] [--respect-stop]
```

| 选项 | 默认 | 含义 |
| --- | --- | --- |
| `--profile` | `superagent`（或 `DSH_SUPERAGENT_PROFILE`） | DSH profile 名，须匹配 `^[A-Za-z0-9_][A-Za-z0-9_.-]*$` |
| `--url` | `http://127.0.0.1:3082`（或 `DSH_SUPERAGENT_URL`） | 管理 API 所在地址 |
| `--timeout` | `60` | `start` 等待运行时就绪/上报 setup 的秒数 |
| `--stop-timeout` | `300` | `stop`/`restart` 等待进程退出的秒数，**超时不强杀** |
| `--respect-stop` | 关 | `start`/`restart` 遇到人工停止标记时跳过（每小时自检用） |

### 2.1 四个退出码

| 码 | 含义 | 谁来修 |
| --- | --- | --- |
| 0 | 服务正常运行 | — |
| 1 | 没在跑 / 跑了两份 / 不应答 / `runtime` 报错；重启可能修好 | 自检可 `--respect-stop restart` |
| 2 | 在跑，但 `runtime` 之外的部件（Source、`sync:<source id>` 等）报错；重启修不好 | 人 |
| 3 | 在跑但等待 setup；重启修不好 | 人（按 `setup` 提示补配置） |

补充两条（Windows 上同样成立）：

- **参数用法错误**也返回 2，但输出是 `dsh-superagent-plus: error: …`（其余运行期错误返回 1 并打印 `error.message`）。判读时先看输出形态。
- 一个 Source 还在启动、或飞书 bot 这次 setup 没能检查，都算正常（不计入 2）。

`status` 输出一行 JSON：`pids`、`cwd`、`url`、`manually_stopped`、`health`、`errors`、`setup`、`feishu`。**`pids` 为空且管理 API 也应答不了**才是"没在跑"——只看 `pids` 会误判，见 §5。

### 2.2 Windows 上的启动与停止语义

| | POSIX | Windows |
| --- | --- | --- |
| 启动 | `tmux new-session/new-window -d`，`exec` 后 pane pid 即服务进程 | `cmd /d /s /c` **detached** spawn `dsh --profile <name> --no-open`，`unref()` 后脚本可退出，服务独立存活 |
| 日志 | 同一文件（shell 重定向） | 同一文件（脚本把 stdout/stderr 接到文件 fd） |
| 进程枚举 | `ps -ww -ax -o pid=,ucomm=,args=` | `powershell Get-CimInstance Win32_Process`（结果写临时 JSON 文件再读，规避沙箱禁管道） |
| 停止 | 发 `SIGINT`，等待优雅退出 | `process.kill(pid,'SIGINT')`——**Windows 上等价于立即终止**（没有 console 中断信号），子进程的信号处理器不会执行 |
| 控制操作锁 | `flock LOCK_EX\|LOCK_NB` | `open(…,'wx')` 独占创建 + 持有者 PID 判活 + 陈旧锁自动清理 |

因此在 Windows 上：

1. **先让 Executor 跑完当前一步再 `stop`**（006 的说明同样适用）：停止信号是立即生效的，不存在"优雅收尾"窗口。
2. 脚本仍**从不强杀**（不使用 `taskkill /F`）；`--stop-timeout` 内没退出就报 `Graceful stop timed out; no forced kill was sent.` 并保留进程。
3. 重复启动会被拒绝两次：进程枚举发现已有实例（打印 `already running (PID …)`），或 `GET state` 已应答（抛 `An existing orchestrator answers at this URL; refusing duplicate startup.`）。

### 2.3 日志与控制文件

与 006 相同，都在仓库根的 `.artifacts/` 下：

- 启动日志：`dsh-superagent-plus-<profile>-<YYYYMMDD>-<HHMMSS>-<pid>.log`，只留最新 20 份。
- 控制文件：`control/profiles/<profile>/` 下的 `manually-stopped`（人工停止标记，带时间戳）、`service.pid`、`operation.lock`。

只有 `stop` 写标记，`start` 清除标记，`restart` 不写——`--respect-stop` 据此保留一次有意的停止。

## 3. `.cmd` 垫片机制（`<stateDir>/worker-bin`）

setup 会把 worker 的命令入口写进 `<stateDir>/worker-bin`，并保证它排在 `PATH` 最前。Windows 上这些入口是 **`.cmd` 文件**（靠 `PATHEXT` 让 `gh` 解析到 `gh.cmd`），POSIX 上是无扩展名的 `#!/bin/sh` 脚本。

生成的文件：

| 文件 | 内容 |
| --- | --- |
| `gh.cmd` | 转发到 Source 配置的 agent CLI（`github.cli`） |
| `lark-cli.cmd` | 转发到 bot CLI；未启用飞书时是一段报错（`lark-cli is unavailable: …`） |
| `<blocked>.cmd` | 对 `blockedCommands` 里的每个命令：`>&2 echo <提示>` + `exit /b 1` |

结构（Phase 2A 实现，见 `src/infra/environment.ts`）：

```bat
@echo off
rem Written by dsh-superagent-plus …            ← marker，setup 用它认领文件
setlocal
set "SELF=<worker-bin 绝对路径>"
set "NEWPATH="
for %%P in ("%PATH:;=";"%") do call :keep "%%~P"
set "PATH=%NEWPATH%"
"<目标程序>" %*
exit /b %ERRORLEVEL%
:keep
if /I "%~1"=="%SELF%" exit /b 0
if defined NEWPATH (set "NEWPATH=%NEWPATH%;%~1") else (set "NEWPATH=%~1")
exit /b 0
```

要点：

- **先把自己从 `PATH` 里剔除**再执行目标：包装脚本（如 `gh-agent.cmd`）内部按名字找 `gh` 时才能到达真二进制，而不是再次命中垫片造成自递归。比较大小写不敏感，与 Windows 的路径解析一致。
- `setlocal` 在最前：外层批处理 `call` 进来时，PATH 改动不会泄漏出去。
- marker 用 `rem`（POSIX 用 `#`）；`written()` 两种拼写都认，并对 CRLF 归一化。**目录里出现外来文件会让 setup 以 `foreignFile` 失败**——把 `<stateDir>/worker-bin` 里的陌生文件挪走即可。
- 每个垫片先写临时文件再 `rename` 原子替换，worker 并发时不会读到半截文件。
- 权限位（`0o755`）在 Windows 无属主语义，不设也不影响执行。

操作员自己写的 `gh-agent` / `lark-bot` 包装脚本在 Windows 上也是 `.cmd`，示例见 006 的 *Windows: agent CLI wrappers* 小节。

## 4. setup 与 prepare 的 Windows 分支

### 4.1 setup 探测

| 环节 | Windows 行为 |
| --- | --- |
| 路径 schema | `stateDir`、`executor.directory` 接受盘符（`C:\…`）、UNC（`\\server\…`）与扩展路径（`\\?\C:\…`）；POSIX 仍是 `/` 开头。**Phase 1 的 `//?/` 绕过不再需要** |
| `executable()` | 按 `PATHEXT` 依次尝试 `'' / .exe / .cmd / .bat`，并**跳过 `X_OK` 检查**（Windows 无执行位）；命令名或绝对路径都接受 |
| 目录比较 | `sameDirectory` 大小写不敏感 |
| `verifyEnvironment` | 先把 `\`→`/`、盘符小写归一化再比较 |
| `workerProbe` | Windows 没有 `env` 命令：`PATH` 覆盖改由子进程服务的显式 env 层注入（POSIX 走 `env KEY=VAL …`） |
| 权限（icacls） | **未实现**：不为 `stateDir`/`worker-bin` 设置 ACL。以部署约定代替——`stateDir` 放在仅当前用户可写的目录（用户 profile 或专用数据目录），不要放在共享目录 |

setup 校验的其余内容（仓库、push 权限、github.com 凭据配置、worker 环境写入）与 006 描述一致。

### 4.2 prepare 命令

`src/executor/dsh.ts` 的 `prepareArgv()`：

1. POSIX：`['sh', '-c', command]`（不变）。
2. win32：在 `PATH`+`PATHEXT` 上探测 `pwsh` → `powershell`，命中则 `[shell, '-NoProfile', '-NonInteractive', '-Command', command]`。
3. 两者都没有：`['cmd', '/d', '/s', '/c', command]`。

**后果是 prepare 命令必须按平台写**：006 里的 `git … && git …` 示例依赖 `&&`，在 `pwsh` 7 与 `cmd` 下都能跑，但在内置的 **Windows PowerShell 5.1 下 `&&` 非法**。Windows 上的推荐写法见 006 *Execution* 小节的 PowerShell 示例；要保证 `&&` 可用就安装 PowerShell 7。

### 4.3 git 凭据 helper

`worker-gitconfig` 里的 `credential.helper = !'<cli>' auth git-credential` 保持 POSIX 单引号写法，依赖 **Git for Windows 自带的 `sh.exe`** 执行 `!` helper。原生 Win32 构建的 git（不带 sh）未覆盖——这是设计文档已登记的风险；排查时用 `git config --show-origin --get credential.https://github.com.helper` 确认 helper 原文与 git 的安装形态。

## 5. 计划任务（替代 tmux 里的每小时自检）

006 的 *Hourly check* 用 DSH 自带的 schedule 工具创建，**与平台无关，Windows 原样可用**，优先使用它。只有在不方便用 DSH 调度时，才用 Windows 任务计划：

```powershell
# 每小时整点，以当前用户身份运行（无需保存密码）
schtasks /Create /TN "dsh-superagent-plus-hourly" /SC HOURLY /RU "$env:USERNAME" /TR "cmd /d /c C:\src\dsh-superagent-plus\scripts\sp-check.cmd"
schtasks /Run /TN "dsh-superagent-plus-hourly"   # 先手动跑一次验证
schtasks /Query /TN "dsh-superagent-plus-hourly"
```

`scripts/sp-check.cmd`（语义与 006 的自检提示词一致：0 静默、2/3 上报不重启、1 才重启且尊重人工停止）：

```bat
@echo off
setlocal
cd /d "C:\src\dsh-superagent-plus"
node scripts\dsh-superagent-plus.mjs --profile superagent status >nul 2>&1
set RC=%ERRORLEVEL%
if %RC%==0 exit /b 0
if %RC%==1 goto recover
echo dsh-superagent-plus status exit %RC% - see docs/006-deployment.md Troubleshooting. 1>&2
exit /b %RC%
:recover
node scripts\dsh-superagent-plus.mjs --profile superagent --respect-stop restart
exit /b %ERRORLEVEL%
```

注意：

- 任务计划默认在**用户登录后**的会话里运行；服务本身是 detached 进程，不依赖窗口存活。
- 该脚本的 `status` 依赖进程枚举（§5 的沙箱限制），**务必在非沙箱的普通终端语境下运行**，否则会把在跑的服务判为 1 而反复重启。
- 想保留完整输出，把 `>nul 2>&1` 换成 `>> .artifacts\sp-check.log 2>&1`。

## 6. 本机已知沙箱限制（DeepSeek Harness workspace 沙箱内）

这些是**开发/CI 环境**的限制，不是代码缺陷；生产服务运行在普通终端，不受影响。逐条实测于 2026-12-13/14，Windows 11 + Node 22.16。

| 能力 | 现象 | 影响 | 处置 |
| --- | --- | --- | --- |
| 命名管道子进程（`spawn`/`spawnSync` 带 pipe） | `EPERM` | vitest 默认 `forks` 池起不来 → 用 `--pool=threads`；vite 加载配置时的 `exec('net use')` 打断工具链 → `NODE_OPTIONS=--require .cache/exec-shim.cjs` | 见 PORTING §8 的标准命令序列 |
| WMI：`Get-CimInstance Win32_Process` | `拒绝访问`（本会话直跑实测） | **服务脚本 `status` 枚举不到进程 → `pids: []`**，即使服务在跑也会被判 exit 1；`start` 的重复启动判定同样受影响 | 以管理 API 为准（下表"如何区分真故障"）；在普通终端跑 `status` |
| symlink / `tasklist` | `EPERM` | 相关测试用例跳过（跳过名带原因） | 普通终端可跑全量 |
| 写 `~/.dsh` | `EPERM` | 不能直接建 profile | `DSH_HOME` 重定向到项目 `.cache\dsh-home`（冒烟即如此），**也保证不碰 desktop profile** |
| 写 `AppData`（pnpm/npm 缓存） | `EPERM` | 装包失败 | 项目 `.npmrc` 把 cache/store 重定向到 `.cache/` |
| `child_process.fork`（IPC 管道） | `EPERM` | vitest `forks` 池不可用 | `--pool=threads` |

**`status` 在沙箱内的表现**（务必区分）：

```text
沙箱内：{"pids": [], "health": null, …}  → exit 1   ← 枚举失败，不等于服务没在跑
普通终端：{"pids": [12345], "health": {"runtime": "ready"/"paused", …}} → 0/2/3
```

判活的可靠办法（两处等价）：

```powershell
# 1) 管理 API（需回环 + x-orchestrator-request 头，见 006 Management API）
Invoke-RestMethod -Uri http://127.0.0.1:3082/orchestrator/api/state -Headers @{ 'x-orchestrator-request' = '1' }
# 2) 看监听端口
Get-NetTCPConnection -State Listen -LocalPort 3082
```

## 7. 故障排查（Windows）

| 现象 | 原因与处置 |
| --- | --- |
| `dsh must be on PATH.` | `start` 找不到 `dsh`；把 CLI 的 `bin` 目录加入 `PATH`（本机为 `…\DeepSeek Harness\resources\runtime\cli\bin`），或在同一条命令里补 `PATH` |
| `status` 恒为 exit 1、`pids: []`，但面板能打开 | 沙箱拒绝 WMI（§6）。在普通终端重跑，或用管理 API 探活 |
| `Another dsh-superagent-plus control operation is in progress.` | 同一 profile 有并发控制操作；若上次异常退出留下陈旧锁，下一次运行会自动清理（持有者 PID 已死则删锁），稍候重试即可 |
| `Multiple dsh-superagent-plus processes found; refusing …` | 手动起过一份（不带 `--profile` 的 `dsh <name>` 写法不会被 `serves()` 识别，或历史残留）。人工收敛到一份后再 start/stop |
| `An existing orchestrator answers at this URL; refusing duplicate startup.` | 端口上已有实例（可能来自别的 profile）；核对 `--url` 与 `DSH_SUPERAGENT_URL` |
| `Graceful stop timed out; no forced kill was sent.` | `--stop-timeout`（默认 300 s）内进程没退出；查 Executor 是否卡住，必要时调大 `--stop-timeout`。脚本不会强杀 |
| `Startup health check timed out; inspect the log.` | 60 s 内运行时没到 `ready`/`paused`；看 `.artifacts/dsh-superagent-plus-<profile>-*.log` 末尾 |
| 启动即 `invalid config: … stateDir … regexp` | 插件是 Phase 2A 之前的版本（POSIX-only schema）；升级本仓库并 `pnpm build`，`stateDir` 用 `C:\…` 正常写法 |
| 面板打开是 401 | DSH ≥0.3.0 的 token 机制：用启动日志里带 `?token=` 的 URL 打开；管理 API 不需要 token，但必须带 `x-orchestrator-request: 1` |
| 管理 API 返回 403 | 缺 `x-orchestrator-request` 头、`Host` 不是 `127.0.0.1:<port>`/`localhost:<port>`，或带了跨站 `Origin` |
| `The prepare command failed: …` | prepare 的 shell 语法与实际 shell 不符（见 §4.2）；装 PowerShell 7 或改用 `;`/`if` 写法，然后重试 Ticket |
| `… is not an executable file on PATH` | CLI 路径写错或没装；Windows 接受 `gh`、`gh.cmd`、`C:\…\gh.exe` 任一写法 |
| `git does not read the github.com credential configuration …` | git < 2.32，或用的是不带 `sh.exe` 的原生 Win32 git（§4.3） |
| worker 里 `gh` 递归/找不到真二进制 | 手工改过 `worker-bin` 里的 `.cmd`；删掉让 setup 重写（外来文件会触发 `foreignFile`） |
| 每小时任务反复重启服务 | 任务在沙箱语境里跑，`status` 误判 exit 1（§6）；改在普通终端/用户会话中运行 |
| 中文或带空格的路径出错 | 脚本对 `cmd` 参数做了引用（`cmdQuote`）；若仍异常，把 `stateDir` 与 checkout 放到仅 ASCII 的路径下再试 |

## 8. 与 POSIX 的差异摘要

| 方面 | POSIX | Windows |
| --- | --- | --- |
| 服务载体 | tmux 会话 `dsh-<profile>` | detached 后台进程 |
| 停止信号 | SIGINT（优雅） | SIGINT（立即终止），需先等 Executor 收尾 |
| 进程枚举 | `ps` | PowerShell `Get-CimInstance`（沙箱内被拒，见 §6） |
| 控制锁 | `flock` | 独占创建 + PID 判活 |
| umask | 启动时 `0o077` | 跳过（无语义） |
| worker 垫片 | `#!/bin/sh` 无扩展名 | `.cmd` + `PATHEXT` |
| prepare shell | `sh -c` | `pwsh` → `powershell` → `cmd` |
| 权限位 / ACL | chmod 有属主语义 | 不设 ACL，靠目录约定（§4.1） |
| 每小时自检 | DSH schedule（推荐） | DSH schedule 或 `schtasks`（§5） |

## 9. 开发与测试环境

在 DeepSeek Harness workspace 沙箱里跑 typecheck / test / build 必须带（详见 PORTING §8，本文件不复制其内容）：

```powershell
$env:NODE_OPTIONS = "--require <checkout>\.cache\exec-shim.cjs --experimental-strip-types"
pnpm typecheck
pnpm exec vitest run --pool=threads
pnpm build
```

测试矩阵与跳过项的完整归因见 `COMPATIBILITY.md`。
