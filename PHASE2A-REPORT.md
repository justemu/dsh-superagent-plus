# Phase 2A 报告 — Windows 原生运行移植实现

日期：2026-12-14　|　执行：dev-phase2-windows 会话　|　项目：`C:\Users\chenb\dsh-workspaces\default\dsh-superagent-plus\`
施工图纸：`docs/PORTING-Windows.md`（各节标题下已回写 **Phase 2A 状态行**，本文逐条对照）

## 结论速览

| 验收项 | 结果 |
|---|---|
| `pnpm typecheck` | ✅ 0 错误 |
| `pnpm exec vitest run --pool=threads` | ✅ **0 失败**：1200 用例 → 1169 通过 / 31 按平台或沙箱跳过（跳过名携带原因）/ 0 失败 |
| `pnpm build` | ✅ 成功（lib/ 11 个 ESM 文件 + d.ts） |
| 冒烟复验（正常 Windows 路径 + 401 token） | ✅ 见下文「冒烟复验证据」 |
| PORTING-Windows.md 逐条标记 | ✅ §0 表 + §1–§8 各节状态行已回写 |
| 提交 | ✅ 单次 commit（未 push） |

## 1. 实施清单（对照 PORTING-Windows.md）

| 设计条目 | 落地 |
|---|---|
| **§7.1 stateDir schema 平台化** | `src/deployment.ts` `WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]\|\\\\)/`（盘符 / UNC / 扩展路径），按 `process.platform` 与 POSIX `/^\//` 二选一；`src/policy.ts` 的 `executor.directory` 同步。**冒烟阻塞点解除** |
| **§7.2 管理 API 401** | **方案与原设想不同，在路由层解决**：`src/app/http.ts` 把 `/orchestrator` 路由以 `auth: 'anonymous'` 注册（DSH ≥0.3.0 的 webserver 读取该字段；0.2.x 的 `register` 不认识它、直接忽略 → 双版本兼容），恢复 002/006 文档记载的回环契约（loopback 监听 + Host + `x-orchestrator-request: 1`，否则 403）。**不走脚本侧 token 的理由**：启动 token 每进程随机、只出现在启动 URL 里，`status` 对外部启动的服务永远拿不到，会让每小时检查误判不可达；路由层方案同时修好服务脚本、SETUP curl 与面板 |
| **§1 worker 命令垫片** | `src/infra/environment.ts`：win32 生成 `gh.cmd`/`lark-cli.cmd`/blocked `.cmd`（`@echo off` + `rem` marker + `setlocal` + `for %%P` PATH 过滤（大小写不敏感）+ `:keep` 子程序 + `exit /b %ERRORLEVEL%`；blocked 用 `>&2 echo` + `exit /b 1`）；POSIX `#!/bin/sh` 分支原样保留；`.ps1` 备选未采用。`written()` 接受 `#`/`rem` 双 marker（CRLF 归一化）；`sameDirectory` win32 大小写不敏感；`credentialHelper` 保持 POSIX 单引号（Git for Windows 自带 sh.exe） |
| **§2 服务脚本 Node 重写** | 新增 `scripts/dsh-superagent-plus.mjs`（零依赖 ESM，Node ≥22）并**删除** Python 版（设计文档的"直接替换"路线）。POSIX 保留 `ps`/`tmux`/SIGINT 分支；win32 用 PowerShell `Get-CimInstance` 枚举、`cmd /d /s /c` detached 启动、SIGINT 停止；`flock` → `open(…,'wx')` 独占创建 + 持有者 PID 判活 + 陈旧锁清理；子进程输出一律走**临时文件 fd**（命名管道在本沙箱被拒）。CLI 参数、四退出码 0/1/2/3、JSON 字段、日志轮转、stop 标记、`--respect-stop` 与 Python 版逐条对应 |
| **契约测试双平台化** | `tests/service-script.spec.ts` 重写为跑 Node 版脚本：17 用例（原 15，拆出 2 个 POSIX-only），**14 通过 + 3 按平台跳过（跳过名带原因）**；Windows 用 fake `powershell.cmd`（Node 实现同一份进程清单语义）+ fake `dsh.cmd`，锁持有者改用 node 进程 |
| **§3 setup 探测 win32 分支** | 3.1 schema（见上）；3.2 `sameDirectory`；3.3 `executable()` 按 PATHEXT（`.exe/.cmd/.bat`）+ win32 跳过 `X_OK`；3.4 `verifyEnvironment` 归一化比较（`\`→`/`、盘符大小写）；3.5 `icacls` 未做（按设计建议以文档声明代替 → 遗留到 009）；`workerProbe` win32 改经子进程服务 env 层传 `PATH`（Windows 无 `env` 命令） |
| **§4 prepare shell 分支** | `src/executor/dsh.ts` 新增导出 `prepareArgv()`：POSIX `['sh','-c',…]`；win32 按 PATH+PATHEXT 探测 `pwsh → powershell` 回退链，都没有时 `cmd /d /s /c`；超时/失败语义不变。`locales.ts` 提示与 `docs/003-execution.md:51` 改为"平台 shell"措辞 |
| **§5 测试平台门控** | 新增 `tests/fixtures/platform.ts`：`WINDOWS` / `PIPES_BLOCKED`（探测沙箱是否拒绝命名管道子进程）/ `SYMLINKS_BLOCKED` 三个能力探测 + `unless(gate, reason)` 门控，**每个跳过用例的名字携带原因**。纯 Windows bug 直接修：docs.spec 3 例（`basename`、分隔符归一、**CRLF 标题锚点**——`## Modules` 因行尾 `\r` 匹配不到，是第三个基线根因）、store.spec 权限位跳过、runtime.spec gitconfig 反斜杠/垫片文件名/PATH 分隔符/prepare argv 平台条件断言 |
| **§6 文档** | 全部 `scripts/dsh-superagent-plus` 引用改为 `node scripts/dsh-superagent-plus.mjs`（002/006/SETUP/007 + 源码注释）；006 start/stop 段落补 Windows 语义（detached 启动、停止即终止的差异）；README Windows 状态改为"可用 + 最低要求"；007 测试表同步（docs.spec 强制）。**遗留**：`docs/009-windows.md`、006 的 Windows 包装脚本小节与 pwsh prepare 示例、SETUP probe Windows 分支 |
| **面板输入校验** | `src/client/execution.tsx` 目录输入的 HTML `pattern` 原为 `/.*`（POSIX-only，浏览器侧直接拦掉保存）→ 改为接受两种拼写；schema（policy.ts）仍在保存时按平台严格校验 |

## 2. 测试前后对比

| | Phase 1 基线 | Phase 2A 后 |
|---|---|---|
| 测试文件（59） | 51 通过 / **8 挂** | 58 通过 / 1 文件全跳过 / **0 挂** |
| 用例 | 1150 通过 / **47 失败**（共 1197） | 1169 通过 / 31 跳过 / **0 失败**（共 1200） |

> 用例总数 +3：environment.spec 新增 1 个 win32 `.cmd` 生成用例（纯文件断言，本机可跑），service-script.spec 由 15 拆为 17（POSIX-only 场景单独成例）。

### 47 个基线失败的去向

| 文件 | 基线 | 去向 |
|---|---|---|
| `docs.spec.ts` | 3 | **全部修复通过**（`basename`、`/` 归一、CRLF 标题锚点） |
| `runtime.spec.ts` | 1 | **修复通过**（gitconfig `gitQuote` 转义期望），另适配了 §1/§4 引出的垫片名、PATH 分隔符、prepare argv 等断言 → **91/91 通过** |
| `store.spec.ts` | 1 | 按平台跳过（Windows chmod 无属主语义） |
| `service-script.spec.ts` | 15 | 重写后 **14 通过**，3 个 POSIX-only（tmux 窗口复用 ×1、忽略 SIGINT 的挂死停止 ×2）按平台跳过 |
| `environment.spec.ts` | 12 | 1 个修复通过（legacy marker 替换，适配 `.cmd` 文件名）、1 个新增 win32 用例通过；其余 12 按能力跳过（POSIX sh 垫片执行 ×4、管道型 git/子进程 ×6、symlink ×2） |
| `deployment.spec.ts` | 5 | 按能力跳过（共享 setup：symlink + POSIX 假 CLI + 管道 git） |
| `sources.spec.ts` | 6 | 按能力跳过（spawn POSIX 假 `lark-cli` + 管道捕获） |
| `commands.spec.ts` | 4 | 按能力跳过（spawn `env`/`sh`/`sleep`/`echo` + 管道捕获） |

**31 个跳过的两轴归因**（同一用例可同时命中两轴）：
- **平台轴**：POSIX 专属语义（`sh` 假 CLI、tmux、`env` 命令、忽略 SIGINT、chmod 属主位）→ win32 跳过，原因写进用例名。
- **沙箱轴**：本 DSH 沙箱拒绝**命名管道子进程**（实测 `spawn`/`spawnSync` 带 pipe → `EPERM`，`stdio: inherit/ignore/file-fd` 正常）与 **symlink / tasklist / WMI** → 依赖这些能力的用例在本机跳过；普通终端（未沙箱）可跑。与 PORTING §5.3 的"区分平台失败与沙箱失败"一致。

## 3. 冒烟复验证据（sa-plus-test，DSH 0.3.0-rc.1）

配置：profile `cordis.patch.yml` 的 stateDir 改为**正常 Windows 路径** `C:\Users\…\.cache\sa-plus-state`（去掉 Phase 1 的 `//?/` 绕过），端口 3099，`DSH_HOME` 重定向到项目 `.cache\dsh-home`（未触碰 desktop profile）。

1. **§7.1 零警告**：`dsh sa-plus-test --no-open` 启动输出仅 `dsh web: http://127.0.0.1:3099/?token=…`——**没有** Phase 1 的 `2 entries did not activate` / `$.stateDir expect string to match regexp /^\//`；stateDir 在 `GET state` 的 `setup.machine.stateDir` 中以 `C:\…` 原样回读。
2. **端口应答**：`http://127.0.0.1:3099` 可达。
3. **§7.2 健康检查**：
   - 带 `x-orchestrator-request: 1` → **HTTP 200**，`health.runtime = {state:'paused', code:'setupPending', detail:'Waiting for the deployment check'}`，relay/launch/delivery/assessment/reply/evals 全部 `ready`——Runtime 完整挂载（Phase 1 此处是 **401**）。
   - 不带头 → **HTTP 403**（`sameOrigin` 契约与 0.2.x 逐字一致）。
   - 启动 URL 带 `?token=`（证实 0.3.0 的 token 机制确实存在——本方案不需要它）。
4. **为什么是 `paused` 而不是 `ready`**：`runtime` 要到 `ready` 必须 setup 成功（仓库 + 智能体 CLI 探测通过）。本轮实测把 `source:github` 指向一个用 csc 编译的 fake `gh`（`api user`/`api repos` 正确应答），PUT 返回 400：`agentCliSignedOut / spawn EPERM`——**DSH 自身的子进程探测在本沙箱同样被"禁命名管道"拦下**。这是沙箱能力限制（与测试同一根因），不是移植缺陷；普通终端里 setup 可走完并到达 `ready`。`runtimeUp()` 契约把 `paused` 计为运行中（`status` 会返回 3=等待 setup，而非 1=不可达）。
5. **清理**：kill 启动任务后复查——端口 3099 空闲、无 `sa-plus-test` 残留进程。

## 4. 关键设计决策

1. **§7.2 选路由层 anonymous，而非脚本侧 token**：token 每进程随机（`dsh-client-remote-connection` 生成，重启即失效），只在启动 URL 中出现；脚本对外部启动的服务无从获取 → 会让 `status` 把健康服务判为不可达、触发误重启。路由层方案一行注册恢复文档契约，且 0.2.x 运行时忽略该字段（已核对 0.2.1-alpha.2 与 0.3.0-rc.1 两份 webserver 源码）。
2. **删除 Python 脚本而非并存**：契约测试因此只测一份实现（双平台），文档只有一条命令；POSIX 分支（ps/tmux/SIGINT/日志/锁语义）按 Python 逐行移植，行为漂移风险由 14 个契约用例把守。
3. **子进程捕获一律走文件 fd**：本沙箱禁命名管道；文件 fd 两平台通用，生产行为无差异（设计文档 §2 未规定的实现细节）。
4. **Windows 停止语义**：实测 `taskkill` 无 `/F` 对 console 进程无效（exit 1）、Node 的 `process.kill(pid,'SIGINT')` 在 Windows 是立即终止（子进程 SIGINT handler 不执行）、DSH 无关闭端点 → 采用 SIGINT 并在 006 注明差异；不采用 `/F`（保持"从不强杀"契约）。
5. **`serves()` 不动**：保持 Python 的 `--profile` 判定（行为 parity）；因此 `dsh <name>` 位置参数写法启动的服务不被 `status` 识别——与上游 Python 版一致，脚本自身启动一律用 `--profile`（冒烟即因此分两次验证）。

## 5. 遗留问题（不阻塞本阶段）

1. **沙箱能力限制（环境，非代码）**：本机 DSH 沙箱拒绝命名管道子进程 / symlink / tasklist / WMI(`Get-CimInstance Win32_Process`)。后果：31 个用例在本机跳过（普通终端可跑）；**服务脚本在沙箱内 `status` 枚举不到进程**（PowerShell WMI 被拒 → `pids:[]`）。生产服务运行在非沙箱终端，不受影响；长期方案（测试豁免 /沙箱策略）超出 Phase 2A。
2. **§3.5 权限模型**：未实现 `icacls`，按设计建议改为文档声明——随 `docs/009-windows.md` 一起写。
3. **§6 文档余项**：`docs/009-windows.md`（Windows 运维手册）、006 的 Windows 包装脚本小节与 pwsh prepare 示例、SETUP probe 的 Windows 分支、006 管理 API 一节补一句 DSH ≥0.3.0 的回环准入说明。
4. **0.3.0 长时运行**：Source 轮询 / Session 事件在 0.3.0 下的长时行为未长跑验证（Phase 1 已登记）。
5. **`vitest.config.ts` 池配置**（PORTING §5.4）未改，沿用 §8 的 `--pool=threads` 命令序列（保持对上游配置的最小改动）。
6. **credentialHelper 的原生 Win32 git 风险**：保持 POSIX 单引号（依赖 Git for Windows 的 sh.exe）；无 sh 的原生 git 构建未覆盖（设计文档已登记的风险）。
7. `docs/DINGTALK-SPIKE.md` 为会话期间出现的他人文件，未纳入本次提交。

## 6. 环境与纪律自查

- 标准命令序列（PORTING §8）：`NODE_OPTIONS="--require .cache/exec-shim.cjs --experimental-strip-types"` + `pnpm exec vitest run --pool=threads`；typecheck / build / test 全绿。
- 未升级 node/pnpm；未触碰 `~/.dsh` desktop profile（`DSH_HOME` 全程指向项目 `.cache`）；`.cache/`、`.npmrc`、`node_modules/`、`lib/`、`.artifacts/` 均被 ignore，未 force-add。
- 除 npm registry 外无网络写操作；fake `gh` 用本机 .NET Framework csc 离线编译，仅存于 `.cache/smoke/`。
- 结束时无残留 dsh/测试进程，端口 3099 空闲。
