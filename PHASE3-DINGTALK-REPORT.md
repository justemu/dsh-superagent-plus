# PHASE3-DINGTALK-REPORT — 钉钉可选源 MVP（Phase 3）

- **范围**：`docs/DINGTALK-SPIKE.md` 的实现层；cookbook `docs/008-cookbook.md`「Add a Source」十一步；镜像 `src/sources/feishu*.ts` 的三循环结构。
- **提交**（未 push，留给 lead）：
  - `49a29d3` 层1 — kind / 事件消费 / 补收与线程轮询 / Channel / KV / 构建注册 / 007 表 / 测试
  - `7bc46b2` 层2 — threadContext（`dingtalk/` 资源）/ `+my-groups` 群名刷新 / `find` / `repliesTo`
  - `ce7dacc` 层3 — worker skill / 执行环境补两个变量 / robot 轮询间隔
- **结论先行**：**MVP 可用（代码层）**——十一步全部落地并有测试覆盖，`pnpm typecheck`、`pnpm build`、全量测试通过；但**未做真实登录联调**（本沙箱写不了 `~/.dws`，dws 登录/事件订阅不可行），插件在 `cordis.patch.yml` 中 `disabled: true`，需在有可写配置目录的环境里按 §4 取证后才能上生产。

---

## 1. 十一步逐条勾选

| # | cookbook 步骤 | 状态 | 落点 / 说明 |
|---|---|---|---|
| 1 | 领域映射（Trigger/Thread/Actor/地址/接收范围） | ✅ | `src/sources/dingtalk-trigger.ts`：Trigger id = `key('dingtalk', message_id)`（事件、补收、话题三源同源去重）；Thread = `<conversationId>:<threadId ?? quoted_message.message_id ?? message_id>`；Actor = `sender_open_dingtalk_id`；地址 = `{conversationId, messageId, direct?, threadId?}`；scope 行 = 每个配置群 + `other` + `direct` |
| 2 | 配置 schema / fields / health / facts | ✅ | `src/sources/dingtalk.ts`：`cli/configDir/profile/identity/robotCode/chats/directMessages/otherChats/listenMode/pollSeconds/readPageSize`；`health: ['dingtalk', 'dingtalk-history']`；**facts 未提供**（cookbook 明说 setup 只检查 `SETUP_FIELDS` 里的 GitHub/飞书字段，新 kind 可不给 facts；且 `src/setup.ts` 不在写范围） |
| 3 | Trigger 翻译：稳定 id、幂等、丢自己的消息、富化 | ✅ | `dingtalkTrigger()` 统一三源；`ownId()`（`contact +me`）丢弃自己的消息；事件路径经 `+messages-mget` 富化 `senderType→human`、`threadId`、`quotedMessage→parentId`、`text`（富化失败则按事件原样入库，不丢消息）；@/直聊判定来自**事件的 `type` 字段**（见 §3 证据 A） |
| 4 | `scope`：从 `meta` 单独判定 | ✅ | `dingtalkKind.scope`：direct → `direct` 行；配置群 → 该行（`observed = listen==='all'`）；其他群 → `other` 行或拒绝 |
| 5 | Channel：幂等发送、`gone`、allowed、link | ✅ | `src/sources/dingtalk-channel.ts`：幂等键 = `message.id`；话题内 → `chat thread reply --conversation-id`；单聊 → `+messages-reply`（`--reply-in-thread` 与单聊互斥，见 help）；普通群消息 → `+messages-reply --reply-in-thread --create-thread --yes`；`gone` 只对「消息已撤回/不存在、会话解散」这类**明确文案**判死（错误码未取证，宁缺勿滥）；robot 分支 `+messages-send --as bot` + 进程内本地回执；link 返回空 url + 中文标签（G7） |
| 6 | threadContext（thread/root/parent/around + 图片） | ⚠️ 大部分 | `src/sources/dingtalk-read.ts`：`dingtalk/<trigger>/message|root|parent|thread|around`，话题分页带不透明 cursor、越界消息拒读、`around` 按时间窗（前5+本条+后5，再翻更早页）、无话题时回退 `chat_neighbours`。**`images()`/`image()` 未实现**——`resourceRefs` 结构未取证（G5），cookbook 允许省略（webhook 范例即省略） |
| 7 | Policy：allowed / rows / bots / sync | ✅ | `allowed`（openDingTalkId canonical，名字可选）、`syncChat` + `sync.run`（`+chat-members-list --member-types user --page-limit 500`，保序合并、缺席移除、名字就地更新、不完整即抛）、`bots` 行、`rows()`（配置群 / other / direct，cells 与 scope 的 row 严格一致）、`unnamed: 钉钉用户/钉钉机器人` |
| 8 | 执行环境变量 | ✅ | `DSH_SUPERAGENT_DINGTALK_IDENTITY / _CHAT / _DWS / _CONFIG_DIR`，非钉钉工单全为空；不含凭据（见 §3 偏差 D） |
| 9 | 插件入口 + 循环 + cursor 进 KV + health + abort | ✅ | `apply()` 注册 kind + 起 `runDingtalk`（abort 后 await）；循环 = `watch`（`dws event consume` 长连接）+ `backfillLoop`（时间窗补收，内含 `pollThreads`）+ `chatNamesLoop`；`KV.dingtalk.{chats,history,topics,seen,initialized}`；逐条容错（单条解析失败只记 health，不整批失败）；cursor 只在整窗 Trigger 落库后推进（`cursorAt` 回拨 5s）；逃逸失败由 `allSettled` 后写进 health，不产生 unhandled rejection；循环全部接 `signal` |
| 10 | 构建入口 / exports / cordis insert / 007 表 | ✅ | `tsdown.config.ts` entry `dingtalk-watch`、`package.json` exports `"./dingtalk-watch"`、`cordis.patch.yml` 新增 `dsh-superagent-plus-dingtalk`（**`disabled: true`**）、007 模块表 6 行 + 测试表 2 行；`locale/en.json`、`locale/zh.json` 的 `meta.description` 补钉钉（见 §4 遗留 2） |
| 11 | 测试（mock `Commands.run`） | ✅ | `tests/dingtalk.spec.ts`（19）+ `tests/dingtalk-read.spec.ts`（7）= **26 项**；全部 spy `Commands.prototype.run` / 注入假子进程，**零真实 dws 调用** |

> 另：worker skill `skills/dsh-superagent-plus-dingtalk/SKILL.md`（层3）已按飞书 skill 四段结构写好，但**尚未被运行时装载**（见 §4 遗留 1）。

---

## 2. 测试与构建结果

| 项 | 结果 |
|---|---|
| `pnpm typecheck`（`tsc --noEmit`） | ✅ 0 error |
| `pnpm build`（tsdown 双入口 + dts） | ✅ `lib/dingtalk-watch.js` 54.25 kB / `.d.ts` 1.55 kB |
| **全量 `pnpm exec vitest run --pool=threads`** | ✅ **60 文件通过 / 1 跳过（共 61）；1195 测试通过 / 31 跳过（共 1226）**，耗时 36.65s |
| 其中钉钉测试 | ✅ 26/26 通过（`dingtalk.spec` 19 + `dingtalk-read.spec` 7） |
| `tests/docs.spec.ts` | ✅ 通过（007 模块表/测试表与实际文件一一对应） |
| 跳过的 31 项 | 均为**既有平台门控**（`unless(PIPES_BLOCKED \|\| WINDOWS)`、POSIX-only、chmod/symlink 门），与钉钉无关；**钉钉的事件消费者测试没有走 POSIX 假 CLI 门控**——它把 `spawn` 做成可注入的接缝（`SpawnConsumer`），在 Windows 上也真实执行了 ready 判定、逐行消费、坏行降级、关停丢弃、45s 未就绪、退出重启、poll/robot 不建连等场景 |

**冒烟（sa-plus-test / 端口 3100）：未做。** 原因如实说明：本会话沙箱对 `~/.dws` 的写锁被拒（spike §0 已记录，本会话复现：`dws profile list`、`event consume --dry-run` 均死在 `Access is denied`），**dws 登录、事件订阅实跑、发消息取证都不可能在这里完成**；插件又默认 `disabled: true`，只验证「加载即禁用」收益过低。建议在可写配置目录的环境里按 §4 的取证清单做一次联调冒烟（真实群事件 → Ticket → 回复 → 断连补收）。

---

## 3. 本轮取证（spike 之后新增的实测证据）

都在只读/`--mock` 范围内，未做任何写操作、未登录：

- **A（关键）**：`dws event schema user_im_message_receive_at --flatten -f json` 显示扁平载荷带 **`type` 字段，「事件类型，固定为当前 event_key」**。⇒ 单个 consumer 进程里就能区分这条消息是被 `@` 投递还是直聊投递——这是「@判定走 `user_im_message_receive_at` 事件」可行的前提，也让 mention 与直聊不会互相覆盖。
- **B**：`dws event list -f json` 全量 30 个 EventKey + 约束：`user_im_message_receive_at`（rule=at，无目标）、`user_im_message_receive_o2o`（rule=singleChat，**必须 `--user`/`--open-dingtalk-id`**）、`user_im_message_receive_group`（rule=group，**必须 `--group`**）、`*_all` 三个（rule=all，无目标）。⇒ spike §2.3 的「用户类与群类不能混用」是**针对带目标的两类**；本实现因此只订阅**无目标的 `at` + `o2o_all`**，从构造上不可能触发混用限制。
- **C**：`event consume --help`：多事件共享 bus/输出；就绪行为 `[event] ready event_count=<n> bus_pid=<pid>`；单事件为 `[event] ready event_key=… subscribe_id=…`；停机用 SIGTERM/关 stdin。⇒ 消费者实现按 `line.startsWith('[event] ready')` 判定，两种形态都覆盖（测试两种都喂过）。
- **D**：发送侧 help 实测：`+messages-reply` 的 `--reply-in-thread` **与单聊互斥**（「Thread 仅 user，与单聊和 ref-sender 互斥」）⇒ 单聊走不带 thread 参数的普通回复；`chat thread reply --conversation-id` 的 `--conversation-id` 是 `openConvThreadId`，而 `+thread-replies` 明说 `--thread-id`「可直接使用消息列表返回的 threadId」⇒ 两者同值（仍建议联调时复核一次）。
- **E**：`--mock` 探针拿到两份真实信封：`+my-groups` → `{groups[], complete, hasMore, pagesFetched, stopReason, failures, truncated…}`；`+messages-mget` → `{contractVersion:'im.message-list.v1', messages[], complete, hasMore, nextCursor, enrichment, failures…}`。⇒ 群名刷新与 mget 富化按真实字段实现（群对象的 id/名字段名仍未取证，做了宽容解析）。
- **F**：错误走 **stderr 的 JSON**（`{error:{code,message,…}}`），另有 `{ok:false,error:{message,…}}` 形态；`commandError` 两者都能转成 `CliError`。⇒ `gone` 只能靠文案判定（代码是 1/3/5 这类小整数，不是 HTTP 语义）。
- **G**：`contact +me` 的 help 投影是 `{name,userId,mobile,dept,org,email}`——**没有 openDingTalkId**（spike §4.3 #8 的候选命令）。⇒ 自我消息过滤实现为：优先 `openDingTalkId`，缺则用 `userId`，同时比对事件的 `sender_open_dingtalk_id` 与读路径的 `senderId`。

### 与 spike 的偏差（都有理由）

| 偏差 | 理由 |
|---|---|
| **D. 事件键只用 `at` + `o2o_all`，不订 `group(_all)`**（spike §3.2 主计划是 at + 每群 group + o2o） | ① 混用限制对带 `--group` 的键未取证；② `group_all` 会把账号所在**全部群**的每条消息灌进来（默认 `chats: []` 时也会），既费 API 又在库里堆 filtered 触发；③ at 与 group 对同一条消息的**双投递存在先到者定 `addressed` 的竞态**，会让 @ 降级甚至丢明确请求。代价：`listen:'all'` 群里**未 @ 的消息由补收循环读取，最长延迟一个补收周期**（已写进该字段的 hint）。若联调确认无混用限制且需要秒级未 @ 消息，可再加 per-group consumer（拆进程即可绕开限制） |
| **B. health 第二项叫 `dingtalk-history` 而不是 spike 的 `history`** | `history` 已被飞书源注册（`feishu.ts: health: ['feishu','history']`），两个源同时启用会 `Source kind … declares the health entry …` 直接崩 |
| **C. 执行环境比 spike §3.7 多两个变量**（`_DWS`、`_CONFIG_DIR`） | worker 读不了 `settings/source:dingtalk`（`resources.ts` 的 `settings/` 路由是 main-Session only），而 `dingtalk/` 资源路由不在写范围（遗留 1）；不给这两个变量，worker 的 `dws` 会落到**默认 `~/.dws`**，破坏「专用账号硬隔离」。路径不是凭据，cookbook 禁的是 credentials |
| **A. `identity` 枚举用 `'user' \| 'robot'`** | 按任务书（spike 写的是 `'account' \| 'robot'`） |
| **KV 不加 spike 草案里的单个 `cursor`** | 时间游标按会话分键更正确（`dingtalk-history:<conv>`），单游标会把多会话读串 |
| **`dws()` 在 `configDir` 非空时自建 `Commands`** | `Commands` 的环境变量在**构造时**固定（`src/infra/commands.ts`），没有 per-call env 注入口；自建实例仍走同一个 `run`，测试照常 spy `Commands.prototype.run` |

---

## 4. 遗留问题（按需要谁处理排序）

1. **需要 lead 放开写范围的三处接线**（都在禁止碰的 `src/` 其它文件里，我一律没动）：
   - `src/app/resources.ts`：没有 `dingtalk/…` 路由 ⇒ worker 无法 `orchestrator_read dingtalk/<trigger>/…`，只能按 skill 直接跑 `dws`（这正是 §3-C 补两个环境变量的原因）；顺带 `trigger/` 路由里的 `feishuRef`/`feishuTriggerId` 是写死的。
   - `src/client/locales.ts`：缺 `source.dingtalk`、`health.dingtalk`、`health.dingtalk-history` ⇒ 面板上来源芯片与健康名会回落成原始 key（`dingtalk` / `dingtalk-history`）。`locale/*.json` 只有插件元信息，我只能改到 `meta.description` 这一层。
   - `src/app/skill-files.ts` / `prompts.ts` / `sessions.ts` / `context.ts`：`bundledSkills` 只硬编码 feishu/github ⇒ 新的 `SKILL.md` 已就位但**不会进 worker prompt**。
2. **`tests/bundle-patch.spec.ts` 被我改了 1 处**（`cordis.patch.yml` 的 insert id 列表加了 `dsh-superagent-plus-dingtalk`）：不改则该测试必红。它不在白名单里，请 lead 追认。
3. **图片/附件读取未实现**（`threadContext.images/image`）：`resourceRefs` 结构与事件 `content` 里图片的 JSON 形态未取证（G5/§4.3 #9）；cookbook 允许省略。要补的话照 `feishu-image.ts` 走 `+messages-resource-download`。
4. **ID 空间未对齐（最值得联调时验一次）**：事件侧是 `sender_open_dingtalk_id`，读路径（`im.message-list.v1`）只有 `senderId`——若它是 userId，则**补收/话题路径的发送者对不上 allowed 名单**（表现为 `not_a_member` 而不是准入单元格）。当前实现按「读路径的 senderId 顶替事件的 open id」处理并加了注释；`+chat-members-list` 用户桶到底给哪个 id 也未取证（§4.3 #6）。验证方法：同一人在事件与 `+chat-messages` 各取一次，比对 id 是否同值；必要时用 `contact user get-by-open-dingtalk-id` 换算，或把 canonical 改成 userId。
5. **未取证、按保守实现的三处**：
   - `gone` 错误码（§4.3 #4）——现在只认「消息已撤回/不存在、会话解散」等明确文案，其余一律抛给 Outbox 重试（幂等键在，重发无害）。
   - `+thread-replies` 续页时 `--order asc` + `--page-token` 是否可与 `--page-all` 同传（help 只说「asc 必须与 --page-all 一起使用」）。当前同传；若联调报参数冲突，把续页改成 `--order desc` + 页内反转。
   - openConversationId / openMessageId 的真实 pattern（config 仍用宽松 `min(1)`，`find` 用「≥12 位 id 形 token」泛匹配）。
6. **`--yes` 与 `chat thread reply` 的 `openTaskId` 投递状态**（§4.3 #5）未验证：当前按 spike 固定 `--yes`（确认依据 = Policy 准入），`openTaskId` 按已发送处理不重发。
7. **robot 降级的重复发送窗口（R4）**：远端对 bot 无幂等，本地回执是**进程内** `Set`（`channel.send` 只拿得到 `commands`，拿不到 KV；要落 KV 需要改 `kind.ts`/`registry.ts` 的签名）。重启后「已发送但记录丢失」的窗口仍在，方案 A 不受影响。
8. **真实联调未做**（登录、事件实跑、双投递实况、`--download-resources` 下载一张图）——沙箱限制，见 §2。

---

## 5. 交付物清单

| 文件 | 说明 |
|---|---|
| `src/sources/dingtalk.ts` | kind + 插件入口（schema/fields/health/scope/channel/threadContext/find/repliesTo/policy/environment/refreshLabels） |
| `src/sources/dingtalk-trigger.ts` | 三源归一的 Trigger 翻译、时间解析、消息/分页契约与游标 |
| `src/sources/dingtalk-cli.ts` | `dws` 传输：`DWS_CONFIG_DIR` 注入、Channel 的配置捕获、JSON 解析 |
| `src/sources/dingtalk-loops.ts` | `watch`（长连接消费，`SpawnConsumer` 可注入）/ `backfillLoop`（时间窗补收 + `pollThreads`）/ `chatNamesLoop` |
| `src/sources/dingtalk-channel.ts` | 幂等回复三路由、保守 `gone`、robot 本地回执、link |
| `src/sources/dingtalk-read.ts` | `dingtalk/` 五种资源读取 + `dingtalkThreadContext` |
| `src/kv.ts` | `KV.dingtalk.*` 家族（键字面量只在注册表） |
| `tsdown.config.ts` / `package.json` / `cordis.patch.yml` / `locale/*.json` | 构建与 bundle 注册（默认禁用）+ 插件元信息 |
| `docs/007-architecture.md` | 模块表 6 行、测试表 2 行 |
| `skills/dsh-superagent-plus-dingtalk/SKILL.md` | worker skill（四段结构，待接线） |
| `tests/dingtalk.spec.ts`、`tests/dingtalk-read.spec.ts` | 26 项测试 |
| `tests/bundle-patch.spec.ts` | 1 处 id 列表同步（越界改动，见遗留 2） |
