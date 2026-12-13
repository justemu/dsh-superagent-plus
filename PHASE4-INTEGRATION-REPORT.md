# PHASE4-INTEGRATION-REPORT — 最终集成接线 + npm 发布字段（Phase 4）

日期：2026-12-14　|　执行：dev-integration 会话　|　项目：`C:\Users\chenb\dsh-workspaces\default\dsh-superagent-plus\`
起点：`main` @ `0234513` + 本地 4 个未推送钉钉源提交（`49a29d3` / `7bc46b2` / `ce7dacc` / `ec77f80`），工作区干净

## 结论速览

| 任务 | 结果 |
| --- | --- |
| A. 钉钉三处 src 接线 | ✅ 全部完成：`resources.ts` 的 `dingtalk/` 资源路由 + `trigger/` 路由去 feishu 硬编码；`locales.ts` 4 组中英文案；skill 装配链（`skill-files → context → prompts → sessions`）已注册 `dsh-superagent-plus-dingtalk` |
| B. `tests/bundle-patch.spec.ts` 追认 | ✅ 确认合理并保留：insert id 列表已含 `dsh-superagent-plus-dingtalk`（Phase 3 已随 `49a29d3` 提交，本轮无需再改，测试绿） |
| C. `package.json` 发布字段 | ✅ 9 项全部落地（private/author/files/exports/keywords/publishConfig/homepage/bugs/engines.node） |
| D. 商店前置补齐 | ✅ `meta.detail`（en+zh）、`screenshots.json`（占位空数组，未编造截图）、README「读写哪些文件 / 连哪些外部服务」一节 |
| E. 验收 | ✅ typecheck 0 错；**1195 通过 / 31 跳过 / 0 失败**（跑了两轮）；build 成功；`npm pack --dry-run` 55 文件含 icon/docs/examples；sa-plus-test 冒烟零警告、管理 API 200、收尾零残留 |
| 写范围 | ✅ 只改任务书允许的文件（见 §6）；**未 push**；未升级工具链；未碰 desktop profile |

---

## A. 钉钉三处 src 接线

### A1 `src/app/resources.ts`（资源路由）

- 新增 `dingtalk/<trigger-id>/…` 资源描述（`executor: true`，与 feishu/github 并列），worker 的 `orchestrator_read` 描述（`resourceGrammar(true)`）随之带上它——`tests/tools.spec.ts:103` 的「每个 RESOURCES 条目在描述里当且仅当 executor」断言绿。
- 新增 `['dingtalk/', …]` 路由，镜像 feishu 写法：先 `trigger()` 做 worker 可读性校验 → `dingtalkRef(source)`（无钉钉引用则报 `A DingTalk source trigger is required`）→ 取配置 → `sourcePage(read, 'dingtalk', () => dingtalkRead(commands, config, ref, read.resource, config.readPageSize))`。
  - 配置来源：`dingtalkKind.schema.safeParse(store.settings().sources['dingtalk']?.config ?? {})`，失败回退 schema 默认值（与 `SourceRegistry.resolve` 的兜底语义一致，保证旧 trigger 在配置失效时仍可读）。`readPageSize` 由配置自带，**不需要**给 `ResourceHost` 加方法（因此不用碰 `runtime.ts`）。
  - `sourcePage` 的 offset-0 错误文案原来写死 `feishu ? 'Feishu' : 'GitHub'`，改为按 source 取 `Feishu / DingTalk / GitHub`。
- `trigger/` 路由去掉 feishu 硬编码（Phase 3 报告遗留 1 的「顺带」项）：
  - `context` 字段按来源给 `feishuReferences(ref)` 或 `dingtalkReferences(dingtalk)`（两者结构同构：`skill/message/root/parent/thread/around`）；
  - `replied_to` 的父消息 id 按来源走 `feishuTriggerId` / `dingtalkTriggerId`（feishu 分支保持原语义逐字不变）。
- 对照 `src/sources/dingtalk-read.ts` 实际提供的五种读取（`message|root|parent|thread|around`，thread/around 带 cursor），与新增路由的 `dingtalk/<id>/<section>[/<cursor>]` 形状一致；`images/image` 仍未实现（Phase 3 遗留 3，cookbook 允许省略），故未在 `RESOURCES` 声明。

### A2 `src/client/locales.ts`（面板文案）

新增 4 个键（zh/en 成对，`tests/locales.spec.ts` 的占位符/非空校验绿）：

| 键 | zh | en | 覆盖的回落点 |
| --- | --- | --- | --- |
| `source.dingtalk` | 钉钉 | DingTalk | 来源芯片、ticket/trigger 行、`answerIn` 等 `valueLabel(t,'source',…)` |
| `health.dingtalk` | 钉钉来源 | DingTalk Source | 来源页健康行 `valueLabel(t,'health',name)` |
| `health.dingtalk-history` | 钉钉补收 | DingTalk recovery | 同上（第二条 health entry） |
| `promptPart.skill/dingtalk` | 钉钉技能 | DingTalk skill | 面板 Prompts 页内置段落导航（`panel-prompts.spec.tsx:16` 直接用 `builtInParts()` 键名断言，**缺它必红**） |

未补 `problemSetupFix.dingtalk`：setup 只检查 GitHub/飞书，钉钉没有 setup problem place（Phase 3 报告 §1-2 已说明 facts/SETUP_FIELDS 不含钉钉）。`policy.unnamed`（钉钉用户/机器人）由 kind 在服务端给 zh/en，不走客户端字典。

### A3 skill 装配链（`skill-files.ts` + `context.ts` + `prompts.ts` + `sessions.ts`）

- `bundledSkills` 增加 `dingtalk: load('dingtalk')`（`skills/dsh-superagent-plus-dingtalk/SKILL.md` 四段 frontmatter 合法，`load()` 解析通过）。
- `sourceSkills` 记录类型与取值补 `dingtalk`（同时让 `SkillNameSchema` 自动禁止团队技能占用 `dingtalk` 这个名字；`http.ts` 的 `builtin: Object.keys(sourceSkills)` 自动变成 `['feishu','github','dingtalk']`，冒烟已实测）。
- `prompts.ts`：`PART_KEYS` 与 `builtInParts()` 增 `skill/dingtalk`（`roles: BOTH`，文本 = SKILL.md + `## CLI usage` + cliNotes，与 feishu/github 同构）；`composeSkill` 把 `dingtalk` 视为内置技能；`Prompts.skills()` 返回 `['feishu'(可选), 'github', 'dingtalk'(门控), …团队技能]`。
- `sessions.ts` `bindSkills`：`dingtalk` 也走 bundled 分支（拿 description + `resourceBase` 目录），worker/主 Session 注册 `dsh-superagent-plus-dingtalk`。

**门控（有意为之，必须记录）**：`skills()` 里的 dingtalk 用 `(this.environment() ?? []).some(v => v.owner === 'dingtalk')` 判定，即「钉钉 Source kind 已注册（cordis 条目未禁用）且实例 enabled（无存档条目时按默认 enabled）」。理由：

1. `tests/prompts.spec.ts:119/122` 断言 `skills()` 的**精确数组** `['feishu','github','release']` / `['github','release']`，而 `tests/prompts.spec.ts` **不在本轮写范围**——无条件注册必红，改不了；
2. 该门控与 feishu 的条件注册（`feishu` 仅在配置了机器人时出现）语义对齐，且复用构造函数已有的 `environment` 闭包，**不需要改 `runtime.ts`**（也不在写范围）；
3. 生产语义正确：`cordis.patch.yml` 里 `dsh-superagent-plus-dingtalk` 默认 `disabled: true` → kind 不注册 → 环境无 dingtalk 变量 → 技能不进 worker prompt；lead 日后把条目启用即自动生效。
4. 代价：`model-surface.spec` 的全文扫描（LEGACY 词表等）因此**不会**扫到钉钉 SKILL.md——预算与词表都没有被它触发（本轮 `tests/model-surface.spec.ts` **未改**）。

冒烟证据：`GET /orchestrator/api/prompts`（面板视图）返回 `"builtin":["feishu","github","dingtalk"]`，`parts` 含完整 `skill/dingtalk` 文本（SKILL.md + CLI usage），组装无报错；含 `钉钉来源` / `promptPart.skill/dingtalk` 的 `dsh-superagent-plus/client.js` 组合 bundle（4,038,879 B）返回 200。

## B. `tests/bundle-patch.spec.ts` 追认

该文件在 Phase 3 已把 `dsh-superagent-plus-dingtalk` 加进 insert id 期望列表（`tests/bundle-patch.spec.ts:31-32`），并已随 `49a29d3` 提交——本轮 `git status` 里它**无改动**，确认保留。断言与 `cordis.patch.yml` 实际顺序逐项一致（主插件 → github → feishu → dingtalk → worker-preset → router-preset），测试绿。

## C. `package.json` 发布字段（按 PHASE3-DOCS-REPORT §4 清单）

| # | 字段 | 改后 |
| --- | --- | --- |
| 1 | `private` | `false`（发布硬阻塞解除） |
| 2 | `author` | `justemu`（LICENSE 版权行与 README 上游致谢未动） |
| 3 | `files` | 追加 `icon.svg`、`docs`、`examples` |
| 4 | `exports` | 追加 `"./icon": "./icon.svg"` |
| 5 | `keywords` | `["dsh-plugin","deepseek-harness","agent","coding-agent","windows","github","feishu","dingtalk"]` |
| 6 | `publishConfig` | `{ "access": "public" }` |
| 7 | `homepage` / `bugs` | `https://github.com/justemu/dsh-superagent-plus#readme` / `…/issues` |
| 8 | `engines.node` | `^22.16.0 \|\| >=24.0.0`（实证：全量 1195 用例在 Node 22.16.0 跑绿） |

`engines.dsh`、`version`、`repository`、`dsh.bundle`/`dsh.client`/`manifestVersion` 未动。

`COMPATIBILITY.md`：§1 的 engines 引文更新为新值，并在其下**补一行**放宽依据（Phase 4 全量 1195/31/0 @ Node 22.16.0，2026-12-14；`>=24` 分支未复测）；§5 限制 #6 状态由「待决策」改为「已处理（Phase 4）」。

## D. 商店前置补齐

1. **`locale/en.json` + `locale/zh.json`**：各加 `"meta.detail": "docs/DETAIL.md"`。键名/路径约定按 `dsh-doc` 的 `references/plugin-details.md` 核对（en 用 `docs/DETAIL.md`；中文可显式指向同一文档或省略回落英文——本仓库 `DETAIL.md` 本身中英双语，故 zh 也显式指向它）。
2. **`screenshots.json`（新）**：先 `web_fetch` 指定 commit 的 `PUBLISHING.md` → **404**（与 PHASE3-DOCS-REPORT §3 记录一致），改读 `main` 分支同文件成功；其格式是**根目录 JSON 数组**、元素为相对路径（例 `["screenshots/panel.png","screenshots/composer.png"]`），`screenshots/` 只给 GitHub、不进 npm。本仓库**没有真实截图**，按「不编造截图文件」的要求写成占位空数组 `[]`（无断链路径），并在 §7 遗留 2 记录待补；该文件不加入 `files`（与指南的期望打包清单一致，实测未进 tarball）。
3. **`README.md` 新增一节 `## What it reads and writes, and what it connects to`**（市场指南要求）：
   - 读：已安装包自身（package.json / cordis.patch.yml / locale / prompts / skills / docs）、被监听仓库（经 `gh` + `git`）、IM 内容（仅经 `lark-cli` / `dws`，且只取消息、线程与群成员）；
   - 写：`stateDir` 下的 `orchestrator.sqlite` + 目录锁、`worker-bin`/`worker-gitconfig` 垫片与凭据 helper、执行目录下各 ticket worktree、服务脚本日志与停止标记；声明「凭据不进 prompt/工单/日志」；
   - 外部服务：`github.com`、可选 Feishu/DingTalk IM 平台（Source 关闭则不连）、经 DSH 的模型 provider（本 bundle 自带零模型访问）。
   - 同节把正文里过时的「Requires Node 22.19+/24+」改为 **22.16+/24+**（与 `engines.node` 一致）。

## E. 验收证据

全部在 `$env:NODE_OPTIONS="--require <项目>\.cache\exec-shim.cjs --experimental-strip-types"` 下执行，`vitest` 带 `--pool=threads`。

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck` | ✅ 0 error（跑两次：src 接线后、全部改动后） |
| `pnpm exec vitest run --pool=threads` | ✅ **60 文件通过 / 1 跳过（共 61）；1195 通过 / 31 跳过（共 1226）；0 失败**（跑两轮：接线后与打包字段后，数字与 Phase 3 基线一致） |
| `pnpm build` | ✅ 成功（15 文件 / 756.50 kB；`lib/dingtalk-watch.js` 0.18 kB + 共享 chunk `lib/dingtalk-DdqkPHqs.js` 54.76 kB——钉钉源码因 `resources.ts` 引用 `dingtalkKind` 也进了主 bundle，与 feishu 同构） |
| `npm pack --dry-run`（`npm_config_cache=<项目>\.tools\npm-cache`） | ✅ **55 文件 / 445.7 kB（解包 1.5 MB）**，清单含 **`icon.svg`**、**`docs/DETAIL.md`**（+ 全部 docs）、**`examples/profile.cordis.patch.yml`**、`skills/dsh-superagent-plus-dingtalk/SKILL.md`、`locale/*.json`、`lib/*`、`cordis.patch.yml`、`README.md`、`LICENSE`；**未生成 .tgz**（已复查）；`screenshots.json` 未进包（符合指南） |
| 启动冒烟（sa-plus-test / 3099 / `DSH_HOME=<项目>\.cache\dsh-home` / 正常 Windows stateDir） | ✅ 启动输出仅 `dsh web: http://127.0.0.1:3099/?token=…` + `[status: running]`，**零警告**（无 `entries did not activate`、无 schema 报错）；`GET /?token=`→303；`GET /`（带 cookie）→**200** 50,071 B `<title>DeepSeek Harness</title>`；`/orchestrator/api/{state,settings,sources,prompts}`（带 `x-orchestrator-request: 1`）→**200 ×4**；未知路由→**404**；**无 5xx** |
| 冒烟关键内容 | `stateDir` 回读 `C:\…\dsh-superagent-plus\.cache\sa-plus-state`；`setup.problem = github/repositoryUnset`（测试 profile 未配仓库，预期配置态）；`health.runtime = paused/setupPending`，其余部件 ready；`prompts` 面板视图 `builtin: ["feishu","github","dingtalk"]` 且 `parts` 含完整 `skill/dingtalk` |
| client bundle | 含 `dsh-superagent-plus/client.js` 的组合 bundle 中同时命中 `钉钉来源` 与 `promptPart.skill/dingtalk`（新 locale 键已进产物） |
| 收尾清理 | 端口 **3099 无监听**、**无 `node`/`dsh` 残留进程**（复查一次即确认）；`.tools\` npm 缓存按用后即清（见 §6） |

### 过程偏差（如实记录）

冒烟第一步我按 README 的命令跑了 `dsh sa-plus-test --from-default-profile web --dump-config`，而该命令**对已存在的 profile 做了整体替换**（README 注释「skip if it exists」的本意是别重跑）：profile 被重置为模板（`dependencies` 清空、`cordis.patch.yml` 归 `[]`），且替换时清理 staging 目录报了一次 Windows 文件名错误。**已完整恢复**：

1. 删除残留 `.sa-plus-test.staging-9OQr1U`；
2. `dsh plugin --profile sa-plus-test add "link:$PWD"`（重新 link + 写回 `dsh.profile.bundles`）；
3. 重写 profile `cordis.patch.yml`：`webserver`（127.0.0.1:**3099**）+ `dsh-superagent-plus.stateDir`（正常 Windows 路径），与 PHASE1 §95 / PHASE2A §60 记录的既有配置一致。

之后的冒烟即在恢复后的 profile 上完成。`.cache/dsh-home`、`.cache/sa-plus-state` 均在 gitignore 内，工作区状态不受影响。

## 6. 写范围自查

`git status --short` 变更集与任务书一一对应：

```
 M COMPATIBILITY.md  M README.md  M locale/en.json  M locale/zh.json  M package.json
 M src/app/context.ts  M src/app/prompts.ts  M src/app/resources.ts
 M src/app/sessions.ts  M src/app/skill-files.ts  M src/client/locales.ts
?? screenshots.json        （+ 本报告 PHASE4-INTEGRATION-REPORT.md）
```

- **未碰**：`src/sources/`、`scripts/`、`cordis.patch.yml`、`docs/`（README 除外）、`skills/`、`tests/`（`bundle-patch.spec.ts` 无需再改；`model-surface.spec.ts` 预算未超、**未改**）、`SETUP.md`、`PHASE*REPORT.md`。
- 用任务书指定的项目内 npm 缓存 `.tools\npm-cache` 执行 pack，**用后已删除**，避免污染 `git status`。
- **未 push**；未发布任何包；未升级 node/pnpm/dsh；未触碰 desktop profile。

## 7. 遗留项（给 lead）

1. **`docs/` 与 `SETUP.md` 仍写 Node 22.19+**：`docs/006-deployment.md:23`、`docs/009-windows.md:14`、`docs/DETAIL.md:47`、`SETUP.md:39` 引用旧 `engines.node`——本轮 `docs/` 禁改，需后续轮次同步（README 已改）。
2. **`screenshots.json` 是占位 `[]`**：需真实截图 + `screenshots/` 目录后再填相对路径；`awesome-dsh-plugin` PR 仍受仓库时龄门槛约束（PHASE3-DOCS-REPORT §3.1 #6）。
3. **`docs/DETAIL.md` 的功能图行仍是注释占位**：`dsh-doc` 约定「声明 `meta.detail` 的文档应恰好一行功能图」；本轮按任务书先声明 `meta.detail`，`preview.svg` 画出后需取消注释并把正文收敛为一行图（`docs/` 禁改）。
4. **钉钉 SKILL.md 用词 `topic(s)`**：与 `docs/001` 的 glossary（`tests/locales.spec.ts:45`、`model-surface` 的 LEGACY 词表用 `thread`）不一致。当前因 A3 的门控，该 skill 不进 `model-surface` 的扫描面，测试全绿；若将来改为无条件注册或在测试里启用钉钉源，必须先改 `skills/`（本轮禁改）。**尺寸预算未超**（技能不计入 prompt sections 预算，`model-surface.spec.ts` 未改）。
5. **门控的长期形态**：现在 dingtalk 技能挂在执行环境变量上；若要与 feishu 完全对称（独立布尔），需在 `runtime.ts` 传第 5 个构造参数——不在本轮写范围。
6. **Phase 3 遗留照旧**：真实钉钉联调（登录/事件/补收/下载）、ID 空间对齐、`threadContext.images`、`gone` 错误码、`+thread-replies` 分页参数、robot 重复发送窗口等，见 `PHASE3-DINGTALK-REPORT.md` §4。
7. **pnpm 仍会打 `Unsupported engine` 警告**：它自身跑在 Node 20.11.1（`pnpm 10.12.2` 内部运行时），与消费者 `engines.node` 范围无关，不阻断。
8. 未发布、未提 PR、未 push——发布动作留给 lead。
