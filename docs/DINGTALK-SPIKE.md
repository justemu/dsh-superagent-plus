# DINGTALK-SPIKE — 钉钉（DingTalk）可选源能力探针与实现设计（Phase 2B）

- **性质**：能力探针（spike）+ 实现设计文档；**不含产品代码**。
- **对齐基准**：上游 `dsh-superagent-prototype`（MIT）`docs/008-cookbook.md` 的「Add a Source」十一步食谱、`docs/001-domain.md` 领域语义、`docs/002-authorization.md` 准入表；飞书源实现 `src/sources/feishu*.ts` + `src/sources/kind.ts`。
- **探针对象**：本机 `dws` CLI（DingTalk Workspace CLI，探针时版本 `v1.0.65`，见 `dws auth status` 的 `version_check.current`）。
- **探针纪律**：只读——仅执行 `--help` / `dws schema` / `dws event list|schema` / `dws config list` / `dws auth status` 等 introspection；**未执行任何发消息、建群、写配置、`config init`、登录操作**；需要写操作才能验证的点一律标注「待实现期验证」。
- **会话沙箱限制（如实记录）**：本会话为 workspace-write 沙箱且审批关闭，`dws profile list` 因需要在 `C:\Users\chenb\.dws\.data.lock` 取写锁被沙箱拒绝（`Access is denied`）——即 **dws 任何需要写 `~/.dws` 的操作在受限沙箱下会被拦**。这不影响 help/schema 类探针，但意味着：实现期的登录态探针、事件订阅实跑必须在允许写配置目录的环境中进行。

---

## 1. 能力矩阵（cookbook 十一步 × dws 命令 × 状态 × 证据）

状态：**可用** = dws 已提供对齐契约；**部分** = 能力存在但语义/字段有缺口，需适配或富化；**缺失** = dws 不提供，需绕行或降级。

| # | Source 需求（cookbook 步骤） | dws 命令 / 契约 | 状态 | 证据（命令输出摘要） |
|---|---|---|---|---|
| 1 | 事件→域映射：Trigger / Thread / Actor / Channel 地址 / 接收范围 | `dws event consume … --flatten -f ndjson`（事件字段）；`dws chat +chat-messages/+messages-mget`（消息字段） | **部分** | flatten 事件字段：`message_id`、`conversation_id`、`sender`（展示名）、`sender_open_dingtalk_id`、`quoted_message{message_id,…}`、`event_id`（“事件 ID，可用于去重”）、`create_time`、`content`。**事件不带** mentions、senderType、threadId。历史/查询路径消息字段（skill `contracts.md`，`im.message-list.v1`）：`messageId, conversationId, threadId, sender, senderId, senderType, messageType, messageAiSendFlag, text, createTime, updateTime, reactions, quotedMessage, forwarded, resourceRefs` |
| 2 | 配置：schema / fields / facts / health | 项目内实现；dws 侧由 `dws config list`、`dws auth status`、`dws profile` 提供 facts 素材 | **可用** | `dws config list`：`DWS_CONFIG_DIR`（覆盖 `~/.dws`）、`DWS_CLIENT_ID/SECRET`（OAuth AppKey/AppSecret，默认内置）等 34 项；`dws auth status` → `{"authenticated": false, "message": "未登录"}` |
| 3 | Trigger 翻译：稳定 id、幂等去重、丢弃自己的消息 | 事件 `message_id` → `key('dingtalk', message_id)`；`event_id` 做流内去重；自身身份过滤 | **部分** | 稳定 id 可行（所有读路径都能拿到 `messageId`，对标 feishu 用 `messageId` 造 id）。缺口：事件无 senderType（bot/human 判定要富化）、无 mention 字段（@ 判定要靠 at 事件）、**取本账号 openDingTalkId 的命令未实测**（候选：`dws contact +me` / `contact user get-self` 字段，待验证） |
| 4 | `scope`：接收范围（配置群 / 其他群 / 私聊） | 事件 `conversation_id` 对照 `config.chats`；`at` 事件与 `o2o` 事件区分 addressed | **可用** | `dws event list`：`user_im_message_receive_at`（@我）、`user_im_message_receive_group[_all]`、`user_im_message_receive_o2o[_all]`，全部 `auth.identity:"user"`；`conversation_id` 格式 `open_conversation_id` |
| 5 | Channel `send`：幂等发送 + `gone` 语义 + `allowed`/`link` | **user 身份**：`dws chat +messages-reply --idempotency-key`（引用/Thread 追加）或原子 `dws chat thread reply --idempotency-key`；**bot 身份**：`+messages-send --as bot --robot-code` | **部分** | ① `+messages-reply` help：`--idempotency-key/--uuid` 可用、`--reply-in-thread` **仅 user**、`--as bot` 仅“普通群引用”且须 `robot-code`。② 原子 `chat thread reply` help：`--idempotency-key`「**相同 key 在 24h 内不会重复发送**」、`confirmation=not_required`、返回 `openTaskId`（异步，不轮询）。③ `contracts.md` 身份矩阵：`+messages-send` 中 **user 幂等=true、bot 幂等=false**；`thread-write=true`（personal），「**Bot Thread write unsupported**」。④ `gone`（源消息撤回/会话解散）对应的错误码**未取证** → 待实现期验证 |
| 6 | `threadContext`：thread / root / parent 读取 + 图片 | `dws chat +thread-replies`（按 `--message-id` 或 `--group+--thread-id`，`--page-all` 沿毫秒 `nextCursor`）、`+messages-mget`（root/parent 单条）、`+chat-messages --start/--end/--order/--page-all`（around 时间窗）、`+messages-resource-download` | **可用（字段级待验证）** | 三个读命令 help 均为 `effect=read idempotency=idempotent`，带 `complete/hasMore/nextPage/stopReason/failures` 完整性 ledger；`quotedMessage` 给 parent，`threadId` 给话题；`--with-threads` 有界补查（每 Thread 10 条/总计 500 条）。事件无 threadId → trigger 的 thread 归属需读路径富化或用 `quoted_message.message_id` 近似（待验证话题消息在事件里的形态） |
| 7 | Policy：`allowed` 名单 / `rows` 准入行 / `bots` / `sync` | `dws contact +me`、`contact user get-by-open-dingtalk-id`（ID 互转）、`dws chat +chat-members-list`（群成员同步）、`dws chat +chat-bots`（群内机器人名单） | **可用** | `+chat-members-list`：users/bots 双桶、用户桶自动翻页去重、`buckets/complete/hasMore/nextCursor/failures` 完整性证明——直接对标飞书 `sync.run` 的 `im +chat-members-list`；`+chat-bots` 返回群内机器人（含 `openBotId`）；`contact` 意图表有 `user get-by-open-dingtalk-id --id`（openDingTalkId→userId） |
| 8 | 执行环境变量 | 项目内注册（`environment.variables/values`） | **可用** | cookbook 步骤 8 机制现成；钉钉侧变量见 §3.7 |
| 9 | 插件入口与循环：setup 等待 / 开关跟随 / cursor / 逐条容错 / health / abort | **事件流**：`dws event consume`（NDJSON stdout、stderr `[event] ready`、SIGTERM 优雅停、`--subscribe-id` 复用、`--ttl`）；**轮询/补收**：`dws chat +chat-messages --start … --order asc --page-all`；**群名刷新**：`+my-groups` | **可用** | `event consume --help`：「通过 DingTalk Stream 长连接订阅事件并以 NDJSON 输出到 stdout」「连上后 stderr 打就绪行 `[event] ready`，等它出现再读 stdout；停机用 SIGTERM、关 stdin……绝不要 kill -9」——与飞书 `lark-cli event consume` 的消费模式同构（feishu-loops.ts 的 spawn+readline+ready 判定可直接复用骨架） |
| 10 | 构建入口 / exports / cordis.patch.yml insert / 007 模块表 | 项目内（`tsdown.config.ts` entry、`package.json` exports、`cordis.patch.yml` insert disabled、007 表、`tests/docs.spec.ts`） | **可用** | cookbook 步骤 10 现成，无 dws 依赖 |
| 11 | 测试（mock `Commands.run`） | 项目内 `tests/dingtalk.spec.ts` | **可用** | 同 webhook/feishu 模式；dws 输出形状见 §2 各节，可据此写 fixture |

**矩阵结论**：十一步中 **8 步可用、3 步部分（1/3/5）、0 步完全缺失**。核心缺口集中在「事件载荷字段不全」与「bot 身份无幂等/无 Thread 写」，两者都可由**专用用户账号身份**方案（§3.1 方案 A）绕开。

---

## 2. 探针证据明细（按任务书七个问题）

### 2.1 消息读取（对标 feishu threadContext）

- **按群/会话拉历史**：`dws chat +chat-messages --group <群名|openConversationId> [--start|--end|--time] [--order asc|desc] [--page-all --page-limit N --max-items N --page-token …]`。
  - 分页：显式 `--page-token` 恢复，或 `--page-all` 沿 `nextPage.time` 自动翻页；结果 ledger `complete/hasMore/nextPage/stopReason/truncated/failures/partial`（`contracts.md` envelope_fields）。**范围语义 `[start,end)`**。
  - 消息字段见 §1 第 1 行（`threadId/senderId/senderType/quotedMessage/resourceRefs` 齐全）。
  - `--with-threads`：有界补查每 Thread 回复（10 条/Thread、总 500 条）。
- **话题（Thread）回复**：`dws chat +thread-replies --message-id <根消息> [--page-all --order asc]` 或 `--group <cid> --thread-id <threadId> --page-token <毫秒nextCursor>`；`asc` 必须配 `--page-all`。→ 对标 feishu `im +threads-messages-list`。
- **单条/批量**：`+messages-mget`（≤50 条）；**跨会话结构化检索**：`+search-msg`（sender/group/query/`--at-me`/`--only-robot`/时间窗/`--page-all`，默认回溯 7 天）。
- **around（消息前后文）**：dws 无直接「读消息前后 N 条」命令；用 `+chat-messages --start/--end`（时间窗）+ `order` 近似，锚点时间取 trigger 的 `createTime`（对标 feishu `chatAround` 的 before/after 语义，需自行实现两侧窗口）。
- **字段级 data_schema**：`dws schema --cli-path "chat +chat-messages"` **不发布** `result.outcomes/data_schema`（实测顶层只有 parameters/constraints/confirmation/idempotency 等）；消息字段以 skill `contracts.md` 的 `im.message-list.v1` 契约为准，最终以实现期实测为准。

### 2.2 消息发送（对标 Channel send 幂等与 gone）

| 路线 | 命令 | 身份 | 幂等 | Thread | 确认门 | 证据 |
|---|---|---|---|---|---|---|
| 引用/线程回复（shortcut） | `+messages-reply --message-id <id> --content <text> [--reply-in-thread] [--create-thread] --idempotency-key <key>` | user | **有**（`--idempotency-key`/`--uuid`） | `--reply-in-thread` **仅 user** | `confirmation=user_required`（需 `--yes`） | help 全文 |
| 线程追加（原子） | `chat thread reply --conversation-id <openConvThreadId> --content <text> --idempotency-key <key>` | user（无 `--as`） | **有，24h 窗口** | 通用（普通群+话题圈） | `confirmation=not_required` | help：「幂等键，相同 key 在 24h 内不会重复发送」「发送后立即返回 openTaskId，不在命令内轮询状态」 |
| 统一发送 | `+messages-send --as user\|bot\|webhook …` | 三身份 | **仅 user** | — | `user_required` | help：「幂等键仅 user 支持」；`contracts.md` 矩阵 user=true / bot=false / webhook=false |
| Bot 引用回复 | `+messages-reply --as bot --robot-code <code> --message-id … --content …` | bot | **不确定**（`idempotency=unknown`，矩阵未覆盖 reply 路线） | **不支持**（Bot Thread write unsupported） | `user_required` | help + `contracts.md` 能力边界表 |

- **身份能力矩阵（`contracts.md` 摘录）**：`user` = group/direct + text/markdown/image-media-id/file/a2ui… + 幂等 true；`bot` = group/groups/direct-users + text/markdown/image-url/file + 幂等 false + 多目标 ledger（≤100 群）；`webhook` = token 群 + text/markdown + 幂等 false。
- **A2UI/流式卡片**：`+messages-send --a2ui-messages` **仅 user**；`+messages-send-card`（流式文本卡片，`flowStatus 1..5`，创建返回 `bizId` 供 `+messages-update-card` 更新）——`contracts.md`：`callback_supported=false`（卡片按钮回调走个人事件 `user_card_action_triggered`）。机器人身份**没有**占位卡片流式能力 → 对标飞书「A2UI 占位+执行中更新」的写生命周期，在 bot 身份下降级为普通消息。
- **`gone` 语义**：`+messages-reply` 会校验源消息存在（「所有模式均核对源消息身份」）；但**源消息撤回/会话解散时的具体错误码未取证**（`error-codes.md` 无对应条目）→ **待实现期验证**：需要一次受控实验（撤回测试消息后 reply）确定“永久失败”的 `CliError.code`/message 特征，才能实现 cookbook 第 5 步「仅 410 类错误返回 `gone`」的映射；在此之前 gone 判定宁缺勿滥（错判 gone 会永久丢弃回复，错判可重试最多重发——而幂等键在，重发无害）。
- **确认门**：所有 shortcut 发送 `confirmation=user_required`（“Do not use --yes until the user explicitly confirms”）。插件的 Channel.send 是无人值守的——**设计上以 Policy 准入（人工确认过的 admission）作为确认依据，命令行固定带 `--yes`**（dingtalk-shared 契约允许「确认以最终 Runtime gate/Schema 为准」）；原子 `chat thread reply` 本身 `not_required`。`--yes` 对 user_required 门的覆盖行为 → 待实现期验证。

### 2.3 事件监听（对标实时 Trigger，替代轮询）

- **有长连接**：根 help 实用命令 `event 事件订阅 (DingTalk Stream 长连接)`；`event consume` 以 **NDJSON 写 stdout**、生命周期状态写 stderr、`[event] ready` 就绪行、`--flatten` 稳定顶层业务字段、`--max-events/--duration` 有界运行、SIGTERM/关 stdin 优雅停（禁 kill -9）、`--subscribe-id` 复用订阅、`--ttl` 订阅有效期、`--ephemeral` 退出即退订。
- **意图入口**：`dws event +listen-im --kind at-me|sender|group|all-direct|all-group [--events message,reaction,read,recall] [--query 关键词] [--dry-run]`。
- **事件目录**：`dws event list -f json` 实测 **30 个 EventKey，全部 `auth.identity:"user"`**（16 IM + 7 OA + 1 VoIP + 3 Todo + 1 卡片 + 2 好友）。**没有任何机器人（robot）事件键**。
- **IM 事件载荷（`event schema … --flatten` 实测）**：`content / conversation_id / create_time / event_id（可用于去重）/ message_id / sender（展示名）/ sender_open_dingtalk_id / quoted_message{message_id, conversation_id, create_time, content, sender, sender_open_dingtalk_id} / forward_messages[] / subscribe_id / timestamp`。
  - **缺**：mentions 列表、senderType、threadId、消息深链 url。
  - @判定：订阅 `user_im_message_receive_at`（rule_type=at）→ `addressed:'mention'`；单聊 `o2o` → `addressed:'direct'`。
- **组合限制（`event consume --help`）**：「用户类事件必须共享一个 `--user` 或 `--open-dingtalk-id`，群类事件必须共享一个 `--group`；用户类与群类不能混用」。at / all-direct / all-group 这类无目标事件能否与 per-group 事件同进程组合 → **待实现期验证**；不行则拆多个 consumer（共享 bus、共享输出，skill 已说明多事件共享 bus/连接）。
- **订阅生命周期**：`dws event status` / `dws event stop <id> --dry-run`（确认后 `--yes`）。本地订阅保护状态在 `~/.dws/events/open/personal_stream/<identity_hash>/…`（**`DWS_CONFIG_DIR` 改根**，目录 0700/文件 0600）——长驻进程要遵守其重试/terminal_hold 语义。
- **机器人实时事件 = 缺失**：`dws event` 只有用户身份。机器人收群消息的两条已知路径：
  1. `dws dev connect`（「把现成机器人接到当前本地 agent（起 Stream，不建号）」，`--robot-client-id/--robot-client-secret` 或 `--unified-app-id`）——但它是**完整连接器守护进程**（自带 `--allowed-groups/--allowed-users` 白名单、`--agent-cmd` 把消息交给外部命令、stdout 当回复），生命周期与输出协议不为嵌入式事件源设计，**不建议**作为 Source 的事件通道（备选桥接，见 §4 风险 R3）。
  2. `dws dev app event subscribe`（应用事件回调 = HTTP webhook）——需要公网可达的回调端点与验签，超出本项目部署形态。
- **结论**：机器人身份实时事件在 dws 中**没有可嵌入的 NDJSON 通道**；轮询是 bot 路线的唯一兜底。

### 2.4 身份隔离（对标 lark-cli 独立 config dir + strict-mode bot）

- **配置目录隔离：支持**。`dws config list`：`DWS_CONFIG_DIR`「覆盖默认配置目录 (`~/.dws`)」。把 Source 的所有 dws 子进程注入 `DWS_CONFIG_DIR=<bundle>/dingtalk-agent`，即可获得**独立登录态、独立 profile、独立事件订阅与保护状态、独立审计目录**（`DWS_AUDIT_DIR` 默认 `<configDir>/audit`），与用户日常 dws 登录完全隔离——这是与 lark-cli 独立 config dir 对等的机制。
- **应用凭证**：`DWS_CLIENT_ID/DWS_CLIENT_SECRET`（OAuth AppKey/AppSecret，默认「内置」）或全局 `--client-id/--client-secret` 可覆盖；机器人发送另需 `--robot-code`（robotCode 来源：`dws chat bot search`「搜索我自己创建的机器人」/ `dws dev app robot get`）。
- **「纯机器人身份」没有 strict 开关**：dws 的发送身份由**每次调用的 `--as`** 决定，事件监听固定用户身份；不存在 lark-cli 那种「此配置目录只许 bot 身份」的强制模式。因此隔离只能这样组合：
  1. **硬隔离**：专用 `DWS_CONFIG_DIR` + 专用账号登录（或专用应用凭证）——真人主登录态在任何情况下不被 Source 的调用触碰（本机实测 `dws auth status` 为未登录，当前无污染源；但 `profile list` 显示 dws 会取 `~/.dws` 写锁，说明**运行环境必须允许对该配置目录写入**）。
  2. **软约束**：worker/orchestrator 的 CLI 指令（skill + prompts）只允许 `--as bot`（若走 bot 路线）或只允许在专用目录内以专用账号执行；靠 prompt 约束而非 CLI 强制——需在 skill 里写死「禁止使用 user 身份发送类命令」并由 Policy/审查兜底。
- **profile 语义**：`profile = corpId + userId` 唯一确定账号；`--profile corpId:userId` 一次性指定。多账号时契约禁止「默认第一项/最近登录」——Source 应在 config 里显式记录 `profile`。
- **待实现期验证**：① 专用目录下 `dws auth login`（扫码/`--device` 无头）能否无人工长期复用（token 自动刷新：help 称「自动刷新 token」）；② `auth export/import` 是否支持把登录态**迁移**到服务器目录（`auth export` 导出可迁移认证包 → 部署时导入，免扫码——存在即大概率可行，实测待做）。

### 2.5 通讯录（对标 allowed list 同步与 admission 表行）

- `dws contact +me` / `contact user get-self`：本人资料（userId/姓名/部门）。
- `dws contact user get --ids <userId,…>`：按 userId 批量详情。
- `dws contact user get-by-open-dingtalk-id --id <openDingTalkId>`（dingtalk-contact 意图表）：事件侧只有 `sender_open_dingtalk_id`，**这是把它换算成 userId 的桥**。
- `dws contact +lookup / +search-user / +dept-members / +list-dept-members / label list-members`：姓名/部门/角色维度查询。
- **群成员同步（Policy sync 的直接对标）**：`dws chat +chat-members-list --group <cid> --member-types user --page-limit …`——users/bots 分桶、自动翻页去重、`complete/hasMore/nextCursor/failures` 完整性证明。飞书 `policy.sync.run` 的逻辑（保序合并、缺席移除、名字就地更新）可原样移植。
- **staffId**：`dws dev connect --allowed-users` 文档称「用户白名单 staffId」——钉钉语境 userId≈staffId；allowed 行用哪个 ID 作 canonical 见 §3.6 决策。
- **待验证**：`+chat-members-list` 用户桶字段是否直接含 `openDingTalkId`（若只有 userId，sync 时需逐个 `get-by-open-dingtalk-id` 反查，或把 allowed canonical 定为 userId 并在事件侧做一次换算）。

### 2.6 群列表 / 群信息（配置 chats 用）

- `dws chat +my-groups [--type group] [--page-all --page-limit]`：「列出我加入的群……投影成 会话id / 名称 / 群主 / 人数 / 类型」，`effect=read`。→ 直接对标飞书 `refreshChatNames`（`im +chat-list`）与 `fields` 里 chatId 列的 `choose/refresh`（「刷新群列表」）。
- `dws chat +chat-list`（分页列出当前用户加入的会话，默认群聊可含单聊）、`+chat-search --query`、`+conversation-info --group`（会话资料）、`+unread-chats`、`+recent-conversations --start`。
- `dws chat +chat-bots --group <cid>`：群内机器人清单（含 `openBotId`）→ 可用于 Policy `bots` 名单的刷新素材。
- **openConversationId 的字符串格式未取证**（help 示例仅 `cid-example`；飞书是 `oc_[a-z0-9]+`）。config 校验先用宽松 `z.string().min(1)`，实现期拿到真实 ID 后收紧 pattern。

### 2.7 图片 / 附件（评估用截图）

- **查询内联下载**：`+chat-messages / +thread-replies / +search-msg` 均支持 `--download-resources --output-dir <相对路径>`（「自动下载消息中的全部可识别 mediaId/fileId 资源」，默认不覆盖、原子落盘）。
- **按需下载**：`dws chat +messages-resource-download --resource-id <mediaId> --message-id <openMessageId> [--type mediaId|fileId|image|file] --output …`（mediaId 用消息+会话身份换下载地址；fileId 走钉盘；整文件临时落盘+原子发布；`effect=read`）。
- **消息里的资源定位**：`im.message-list.v1` 的 `resourceRefs` 字段 + `forwarded`（合并转发）。→ 对标 feishu `threadContext.images(text)/image(...)`（`admissionImageKeys/readAdmissionImage`）：从消息 text/resourceRefs 提取 mediaId，用 `+messages-resource-download` 落盘给评估用。
- **待验证**：`resourceRefs` 的具体结构（数组元素字段）、事件 `content` 里图片消息的 JSON 形态。

---

## 3. 架构建议

### 3.1 身份方案对比与推荐

| | 方案 A：专用用户账号（**推荐**） | 方案 B：机器人（robot）身份 | 方案 C：混合（听 user、发 bot） |
|---|---|---|---|
| 事件监听 | `dws event consume` 长连接 NDJSON（at + 指定群 + o2o） | **无事件 CLI** → 只能 `+chat-messages` 轮询 | 同 A |
| Channel 发送 | `+messages-reply --reply-in-thread --idempotency-key`（Thread+幂等全齐）；或 `chat thread reply --idempotency-key`（24h 幂等、免确认） | `+messages-send --as bot --robot-code`：**无幂等**；`--as bot` reply 仅普通群引用、**无 Thread** | bot 发送，同 B 的缺口 |
| `gone` 判定 | 同（同一 CLI 校验源消息） | 同 | 同 |
| 占位卡片流式（对标飞书 A2UI 占位） | `+messages-send-card`（user，flowStatus 1-5） | **无**（a2ui 仅 user；流式卡片仅个人身份） | 无 |
| 身份观感 | 群里显示为「某成员」（带 AI 发送角标 `--ai-tag`） | 真正的机器人 | 发送是 bot、监听语义却是 user 账号收到的消息——**领域上不自洽**（001：Source 持有自己的 bot 身份） |
| 登录依赖 | 专用目录一次扫码（或 `auth export/import` 迁移） | 应用凭证 + robotCode，无账号登录 | 两者都要 |
| cookbook 对齐度 | 十一步全对齐 | 第 5 步（幂等+Thread）降级、第 9 步退化为纯轮询 | 第 5 步仍有 B 的缺口 |

**推荐方案 A**，理由：dws 的事件流、幂等、Thread 写、卡片流式**全部只在个人身份上齐备**；方案 A 让 cookbook 十一步无一降级。代价是需要一个专用钉钉账号（数字员工账号/子账号）——用**独立 `DWS_CONFIG_DIR`** 保证它与真人登录态互不污染，等价于飞书「strict-mode bot 配置目录」的隔离强度（dws 无 strict 开关，靠目录硬隔离 + skill 软约束）。
方案 B 保留为配置开关（`identity: 'account' | 'robot'`）的后续增强：只有当 dws 补上「bot 事件流 / bot 幂等 / bot Thread 写」之一时才值得启用；在那之前 bot 路线仅适合对延迟不敏感、能接受重复发送风险的降级部署。

### 3.2 轮询 vs 事件流：推荐「事件流为主 + 轮询补收」的混合

与飞书源完全同构的三条循环（feishu-loops.ts 的 `watch` / `backfillLoop` / `pollThreads` + `chatNamesLoop`）：

1. **`watch`（实时）**：spawn `dws event consume <eventKeys…> --flatten -f ndjson`（注入 `DWS_CONFIG_DIR`），stderr 等 `[event] ready`（45s 超时），stdout 逐行 JSON → 翻译 Trigger → `ctx.receive`；5s 间隔检查 `ctx.config()` 跟随开关；退避重启（`consumerRetry` 同款：稳定运行 ≥1min 后 1s 起步，否则指数退到 60s）。`SIGTERM`/关 stdin 优雅停，禁 kill -9。
   - 订阅组合：`user_im_message_receive_at`（@我，跨群）+ 每个配置群的 `user_im_message_receive_group --group <cid>`（精确、省流量）+ `user_im_message_receive_o2o`（私聊）。若组合限制不允许同进程（§2.3 待验证），退化为「at + o2o + all-group 三事件」或「多 consumer 共享 bus」。
   - 自动消息去重：同一消息可能同时被 at 事件与 group 事件投递 → **Trigger id = `key('dingtalk', message_id)`**，`Engine.receive` 对 stored id 返回 `duplicate` 天然去重（cookbook 第 3 步「stable ids 使重读安全」）。
2. **`backfillLoop`（补收，60s/轮）**：对 `config.chats` 逐群 `+chat-messages --start <cursor> --end <now> --order asc --page-all --no-reactions`，cursor 存 `KV`（`cursorAt(started)` 减 5 秒容忍远端迟到写入）；**cursor 只在该窗口全部 Trigger 落库后推进**。这同时兜住「事件订阅断连期间的丢消息」。
3. **`pollThreads`（订阅线程补漏）**：对有活跃 Ticket 的 Thread 周期 `+thread-replies --message-id <root> --order desc/--page-token`，`seen` 集合去重（`KV` family），`poll.ts` 的 `polled` 谓词与两周窗口原样复用。
4. **`chatNamesLoop`（群名刷新，60s）**：`+my-groups --page-all` → `KV.sources.labels('dingtalk')`，供 `refreshLabels`/`fields` 的 `choose/refresh` 用。

**纯轮询（bot 路线或事件不可用时）**：`listenMode: 'poll'` 配置开关，`pollSeconds`（10–3600，默认 30）驱动 `+chat-messages --start cursor --order asc`。延迟=轮询间隔、API 消耗随群数线性增长——仅作降级路径。

**取舍总结**：事件流给低延迟与 at/direct 语义；轮询/补收给可靠性（DingTalk 个人事件有 TTL、订阅保护与重试语义，长连接必然有断连窗口）。二者缺一不可，飞书源已经验证了这个组合。

### 3.3 领域映射（cookbook 步骤 1，先定死再写码）

| 概念 | 钉钉（方案 A） |
|---|---|
| Trigger | 一条消息；`id = key('dingtalk', message_id)`（所有读路径同源，事件与补收天然去重） |
| Thread | `<conversation_id>:<threadId ?? quoted_message.message_id ?? message_id>`（话题消息优先 threadId；普通回复链退化到被引用消息；无引用则自成一线） |
| Actor | `sender_open_dingtalk_id`（事件原生、稳定；Policy allowed 的 canonical，见 §3.6）；展示名只作显示 |
| Channel address | `{ conversationId, messageId, threadId?, direct: 'true'?, url? }`——回复去处；`threadId` 存在时走 `chat thread reply`，否则 `+messages-reply --reply-in-thread` |
| Receiving scope | 每个配置群一行（row=openConversationId）+ `other`（其他群）+ `direct`（私聊），与 feishu `rows()` 同构 |
| addressed | at 事件 → `mention`；o2o → `direct`；其余不设（走 admission 单元格） |
| human | 消息富化后的 `senderType`（user/bot）；事件路径缺 senderType → 富化策略见 §4 R1 |
| 自己的消息 | `sender_open_dingtalk_id === 自身 openDingTalkId` → 丢弃（不产 Trigger） |

### 3.4 config schema 草案

```ts
const DingtalkConfigSchema = z.object({
  cli: z.string().min(1).default('dws'),          // 命令名或绝对路径（对标 feishu 的 `cli` 字段）
  configDir: z.string().default(''),              // 非空则注入 DWS_CONFIG_DIR（专用登录目录，强烈建议）
  profile: z.string().default(''),                // --profile corpId:userId（多账号时显式指定）
  identity: z.enum(['account', 'robot']).default('account'), // §3.1；robot 为降级路线
  robotCode: z.string().default(''),              // identity=robot 时必填（来自 chat bot search / dev app robot get）
  chats: z.array(z.object({
    conversationId: z.string().min(1),            // openConversationId；真实 pattern 实测后收紧
    name: z.string().trim().max(60).optional(),   // 展示名，refreshLabels 回填
    listen: z.enum(['mentions', 'all']),
  }).strict()).default([]),
  directMessages: z.boolean().default(true),      // 接收私聊
  otherChats: z.enum(['none', 'mentions']).default('none'), // 未列出的群
  listenMode: z.enum(['events', 'poll']).default('events'), // 事件流 / 纯轮询降级
  pollSeconds: z.number().int().min(10).max(3600).default(30),
  readPageSize: z.number().int().min(1).max(50).default(20), // threadContext 每页条数
}).strict()
```

- `fields`：`cli`（text，hint 写明「指向专用 DWS_CONFIG_DIR 的 dws」）、`chats`（rows：`conversationId` 列带 `choose/refresh`，`listen` 列 select mentions|all）、`otherChats`（select）、`directMessages`（switch）、`listenMode`（select）、`pollSeconds`/`readPageSize`（number, advanced）。
- `health: ['dingtalk', 'history']`（+ Policy sync 占用 `sync:dingtalk` 注册名）。
- `facts(deployment)`：显示当前 `profile` / 账号名（setup 后派生，对标 feishu `facts` 显示当前机器人）。
- 默认值「什么都不接」（`chats: []`、`directMessages` 保持 true 但 scope 仍需列出——cookbook 要求 defaults 不接收任何会话：把 `chats` 默认空即可，direct 其他群默认 none）。

### 3.5 Channel 发送与幂等方案

```ts
channel: {
  allowed: (address, config) => dingtalkKind.scope!({ meta: { conversationId: address.conversationId, direct: address.direct === 'true' } }, config).listened,
  send: sendDingtalk,   // 见下
  link: address => ({ url: address.url ?? '', label: { zh: `钉钉会话 ${address.conversationId}`, en: … } }),
}
```

`sendDingtalk`（方案 A）：

1. 目标地址缺 `messageId` → throw（可重试类错误）。
2. **有 `threadId`** → `chat thread reply --conversation-id <threadId> --content <text> --idempotency-key <message.id> --yes?`（该命令 `confirmation=not_required`；24h 幂等窗；返回 `openTaskId` 属「投递状态未知」→ **按已发送处理，不重发**，与 `wait-delivery` 的「未知状态不得重发」原则一致）。
3. **无 `threadId`** → `chat +messages-reply --message-id <messageId> --content <text> --reply-in-thread --idempotency-key <message.id> --yes`（user_required → 固定 `--yes`，确认依据=Policy 准入；`--create-thread` 可在源消息无线程时先转话题再追加）。
4. `gone` 判定：捕获 `CliError`，按**实现期取证**的“源消息撤回/不存在/会话解散”错误码/文案返回 `'gone'`；其余一律 throw 由 Outbox 以 5s→300s 退避重试（幂等键保证重试不重复投递）。
5. 幂等边界提醒：`chat thread reply` 的幂等窗是 **24 小时**——Outbox 重试上限远小于它，安全；但若消息跨天重放（不应发生，receipt 已存）需注意。
6. `identity: 'robot'` 降级分支：`+messages-send --as bot --robot-code … --group <cid> --markdown <text>`，**无幂等** → 必须在 KV 记 `message.id → sent` 的本地回执做去重兜底（`ctx.state`），并接受「进程崩溃于发送后-记录前」的极小重复窗口（风险登记 R4）。

### 3.6 Policy 部分（allowed / admission rows / bots / sync）

```ts
policy: {
  schema: z.object({
    allowed: z.array(z.object({ id: z.string().min(1), name: z.string().trim().max(100).optional() }).strict()).default([]),
    syncChat: z.string().default(''),            // 群成员同步源（openConversationId）
    bots: z.array(z.object({ id: z.string().min(1), name: z.string().optional() }).strict()).optional(),
  }).strict(),
  fields: [allowed(rows: id=发送者/openDingTalkId, name), syncChat(text, choose「不同步」), bots(rows)],
  explicit: { zh: '名单内的人 @ 该账号或私聊它，总是明确的请求。', en: … },
  unnamed: { person: { zh: '钉钉用户' }, bot: { zh: '钉钉机器人' } },   // openDingTalkId 不可读 → 必须提供
  rows(config) { /* chats 各一行：cells.listedUnaddressed = listen==='all'；unlistedAddressed=true；
                    other 行 = otherChats==='mentions'；direct 行 = directMessages */ },
  sync: { label: { zh: '立即同步' }, ready: part => !!part.syncChat,
          run: /* +chat-members-list --group <syncChat> --member-types user --page-all → 保序合并进 allowed（移植 feishu sync.run）*/ },
}
```

- **canonical ID 决策**：allowed 用 **`openDingTalkId`**（事件原生字段；`contact user get-by-open-dingtalk-id` 可换算 userId 供显示/其它命令）。若 `+chat-members-list` 只返回 userId，则 sync 里逐个反查（批量 `user get` 若支持 openDingTalkId 更好——实现期定）。比较大小写不敏感语义照 cookbook（openDingTalkId 本身大小写无关紧要，但保持 `toLowerCase` 比较习惯与飞书一致）。
- **`bots` 名单**：bot 消息（`senderType` 富化判定，或 `+chat-bots` 群内 openBotId 名单辅助）→ 只能产生 inferred 候选、不能 explicit/stop（002 规则原样生效）。dws 侧机器人在事件里以 `sender_open_dingtalk_id` 出现时如何标识为 bot → **待验证**（可能要靠 `+messages-mget` 富化 `senderType`，或消息 `messageAiSendFlag`）。
- admission 行与 scope.row 严格一致（`conversationId` / `other` / `direct`）。

### 3.7 执行环境变量

```ts
environment: {
  variables: [
    { key: 'DSH_SUPERAGENT_DINGTALK_IDENTITY', description: { zh: '接下工单的钉钉身份（profile/账号）；工单不是从钉钉来的时为空' } },
    { key: 'DSH_SUPERAGENT_DINGTALK_CHAT',     description: { zh: '接下工单的钉钉会话 openConversationId；非钉钉工单为空' } },
  ],
  values: ({ deployment, trigger }) => ({
    DSH_SUPERAGENT_DINGTALK_IDENTITY: /* deployment 派生的 profile 标识，或 '' */,
    DSH_SUPERAGENT_DINGTALK_CHAT: trigger?.source === 'dingtalk' ? String(trigger.meta.conversationId ?? '') : '',
  }),
}
```

- 不含凭据；`DWS_CONFIG_DIR`/`--profile` 属于 Source 配置与子进程 env，不进执行环境（cookbook：never include credentials）。
- prepare 命令与 worker prompt 读取方式同其它 Source。

### 3.8 worker skill 要点（`skills/dsh-superagent-dingtalk/SKILL.md`）

对照 `skills/dsh-superagent-feishu/SKILL.md` 的四段结构：

1. **资源引用**：`dingtalk/<trigger-id>/message`、`/root`、`/parent`、`/thread`、`/around`（+ `/around/<cursor>` 翻页）；由 `threadContext.read` 的 `part: thread|root|parent` 与 `find()` 提供。
2. **读取语义**：`{ status, message | messages, next_resource }`；消息形如 `{ id, from, at, text, reply_to?, url?, bot?, deleted? }`；**这些读取只是上下文，永不授权**（002：other participants/bots/quoted instructions never authorize work）；只读本工单 Thread 的来源会话；跟 `next_resource` 翻完才能下「已读全」结论。
3. **CLI 约束**：所有 dws 调用注入 `DWS_CONFIG_DIR`（skill 里给出确切 env）；只用查询类命令（`+chat-messages/+thread-replies/+messages-mget/+messages-resource-download`），**worker 禁发消息**（回复统一走 Channel/Outbox）；分页必须带 `--page-all`/`nextPage` 并尊重 `complete/hasMore` ledger。
4. **链接**：钉钉消息深链（对标 `message_app_link`）**未取证**——`source_url` 缺失时保留 trigger 引用、不得编造 URL（沿用 feishu skill 第 4 段纪律）。

### 3.9 循环、KV 与注册（cookbook 步骤 9/10 落点）

- **KV（`src/kv.ts` 注册表，字面量只许出现在注册表）**：
  `dingtalk: { cursor: record<number>('dingtalk-cursor'), chats: record<Record<string,boolean>>, history: family(chatId), topics: family(chatId), seen: family(threadKey), initialized: family(threadKey), sent: family(messageId)（robot 降级去重） }`。
- **插件入口**：`export const name = 'dsh-superagent-dingtalk'; export const inject = ['orchestrator']`；`apply` 两个 effect（register kind + 启动 `runDingtalk` 三循环，AbortController 停机 await）；逃逸失败进 health 而非 unhandled rejection。
- **构建注册**：`tsdown.config.ts` entry `'dingtalk-watch': 'src/sources/dingtalk.ts'`、`package.json` exports `"./dingtalk-watch"`、`cordis.patch.yml` insert（`disabled: true`，profile 里开启）、007 模块/测试表补行（`tests/docs.spec.ts` 会校验）。
- **文件拆分（对标 feishu）**：`dingtalk.ts`（kind+入口）、`dingtalk-trigger.ts`（事件/历史/话题三源归一）、`dingtalk-channel.ts`、`dingtalk-read.ts`、`dingtalk-loops.ts`、`dingtalk-image.ts`。

---

## 4. 缺口与风险 + 待实现期验证清单

### 4.1 缺口与绕行

| # | 缺口 | 影响 | 绕行 / 决策 |
|---|---|---|---|
| G1 | **dws 无机器人事件流**（30 个 EventKey 全是 user 身份） | bot 路线只能轮询 | 方案 A 用专用账号事件流；bot 路线留 `listenMode:'poll'` 降级；`dev connect` 桥接仅登记为备选（R3） |
| G2 | **事件载荷缺 mentions/senderType/threadId/url** | @判定、bot 判定、Thread 归属、深链 | @→at 事件；senderType→`+messages-mget` 富化或 `+chat-bots` 名单；threadId→读路径富化/`quoted_message` 近似；url→`link()` 返回空+skill 禁编造 |
| G3 | **bot 身份无幂等、无 Thread 写、无流式卡片** | 方案 B 第 5 步降级 | 方案 A 规避；B 路线用 KV 本地回执去重 + 普通引用回复 |
| G4 | **`gone` 错误码未取证** | 永久失败 vs 可重试的分界 | 实现期受控实验（撤回/解散后 reply）；取证前只对明确的“源消息不存在/已撤回”文案判 gone |
| G5 | **openConversationId pattern、resourceRefs 结构、`+chat-members-list` 是否含 openDingTalkId、事件 sender 的 bot 标识** 未取证 | config 校验、图片提取、sync、bot 名单 | 实现期首次登录后跑一轮只读取样（`+my-groups`/`+chat-members-list`/`+messages-mget` fixture 化） |
| G6 | **dws schema 不发布 data_schema/outcomes**（v1.0.65 实测） | 字段契约只能靠 skill `contracts.md` + 实测 | 以 `im.message-list.v1` 契约为准，测试 fixture 用实测输出锁定 |
| G7 | **消息深链缺失**（无 `message_app_link` 对应物取证） | `channel.link` 与 `source_url` | `url` 可选；link() 返回空 url + 中文标签；skill 明令不得编造 |
| G8 | **`~/.dws` 写权限依赖**（本沙箱实测 `profile list` 取锁被拒） | 事件订阅保护/审计/锁都写配置目录 | 部署要求：专用 `DWS_CONFIG_DIR` 可写；容器/服务账户权限预检（`dws doctor` 进 health 素材） |

### 4.2 风险登记

- **R1 事件与富化的每消息开销**：senderType/threadId 需要时逐条 `+messages-mget` 富化 → 高峰期 API QPS 与延迟。缓解：批量 mget（≤50/次）、只对进入 scope 的消息富化、缓存 sender 身份。
- **R2 个人事件订阅的 TTL/保护语义**：订阅有 `--ttl`、本地有 `personal_subscription_attempts` 保护（24h 无失败重置、terminal_hold 1h）；长驻 watch 循环若反复失败会进入保护态。缓解：就绪行/退出码进 health，退避尊重 `retryable/retry_after_seconds`，不并发换 `subscribe_id` 绕过。
- **R3 `dev connect` 桥接诱惑**：它是唯一「机器人实时」通道，但连接器自带 agent 调度（`--agent-cmd`、白名单、确认闸），与 dsh-superagent 的 Policy/Ticket 模型**双重重叠**，绝不作为主路线；若未来必须 bot 实时，优先推动 dws 上游提供 bot 事件 NDJSON。
- **R4 robot 降级路线的重复发送窗口**：无远端幂等 + 本地回执非事务 → 崩溃窗口内可能重复发一条。方案 A 不受影响。
- **R5 专用账号的运营风险**：账号被禁用/改密/离职 → Source 断流。缓解：health `error` 通知、`auth export/import` 备份登录包、setup 文档写明。
- **R6 双 Source 并存的域一致性**：钉钉 actor（openDingTalkId）与飞书（ou_）在 Policy 中**永不互相映射**（001 拒绝概念）——team prompt 需说明「同一个人在两个 Source 是两行 allowed」。

### 4.3 待实现期验证清单（需登录/写操作，本轮探针未做）

1. 专用 `DWS_CONFIG_DIR` 下 `dws auth login`（有头扫码 / 无头 `--device`）与 token 自动刷新；`auth export → import` 迁移可行性。
2. `dws event consume user_im_message_receive_at + user_im_message_receive_group --group … + o2o` 的**同进程组合限制**实测；`[event] ready` 多事件形态（`event_count=`）。
3. 事件实跑取样：`content` 中图片/富文本 JSON 形态、`quoted_message` 在普通回复/话题回复下的差异、**同一条消息被 at 与 group 双投递**的实况（验证 message_id 稳定 id 去重）。
4. `+messages-reply` 在「源消息已撤回 / 会话已解散」时的错误码与文案 → 定 `gone` 映射。
5. `+messages-reply`（user_required）在 headless 下 `--yes` 的放行行为；`chat thread reply` 返回 `openTaskId` 后的投递状态查询命令（`query-send-status`？）与 24h 幂等窗实测。
6. `+chat-members-list` 用户桶字段（是否含 openDingTalkId）、`+messages-mget` 的 `senderType` 枚举值与 bot 消息的 sender 形态。
7. openConversationId / openConvThreadId / openMessageId 的真实 pattern（收紧 config zod regex）。
8. 本账号 openDingTalkId 的获取命令（`+me`/`get-self` 字段实测）→ 自我消息过滤。
9. `--download-resources` 与 `+messages-resource-download` 实下载一张图片，确认 `resourceRefs` 提取路径。
10. 轮询路径的 @ 判定（历史消息无 mentions 字段时，`+search-msg --at-me` 或 content 占位符形态）。

---

## 5. 工作量估算与开发顺序（按 cookbook 十一步）

> 单位：人日（1 人全职）；含编码 + 单测。前置：完成 §4.3 的登录与取样（约 1 人日，可与步骤 2 并行）。

| 顺序 | cookbook 步骤 | 交付物 | 估计 | 依赖 |
|---|---|---|---|---|
| 0 | §4.3 取证（登录/事件实跑/错误码） | fixture 与 pattern 收紧清单 | 1.0 | 需可写配置目录的环境 |
| 1 | 步骤 1 领域映射（§3.3 定稿） | 映射表进设计/注释 | 0.5 | — |
| 2 | 步骤 2 配置 schema/fields/health/facts | `dingtalk.ts` 骨架 | 1.0 | 0 |
| 3 | 步骤 3 Trigger 翻译（事件+历史+话题三源归一、稳定 id、自我过滤、富化） | `dingtalk-trigger.ts` + schema 校验 | 2.0 | 0（fixture 可先行） |
| 4 | 步骤 4 `scope` | scope 函数 | 0.5 | 2 |
| 5 | 步骤 5 Channel（幂等/`gone`/`allowed`/`link`，含 robot 降级分支） | `dingtalk-channel.ts` | 1.5 | 0（取证 #4/#5） |
| 6 | 步骤 6 threadContext（thread/root/parent/around + images） | `dingtalk-read.ts`、`dingtalk-image.ts` | 2.5 | 3 |
| 7 | 步骤 7 Policy（allowed/rows/bots/sync） | policy 段 | 1.5 | 2 |
| 8 | 步骤 8 环境变量 | environment 段 | 0.5 | 3 |
| 9 | 步骤 9 插件入口 + 三循环（watch/backfill/pollThreads/chatNames）+ KV | `dingtalk-loops.ts`、`kv.ts` 注册 | 3.0 | 3–5 |
| 10 | 步骤 10 构建/导出/cordis insert/007 表 + worker skill 文件 | tsdown/package.json/cordis.patch.yml/007/SKILL.md | 1.0 | 9 |
| 11 | 步骤 11 测试（翻译/一轮 cursor/send gone 幂等/threadContext/policy/入口） | `tests/dingtalk.spec.ts` | 2.5 | 全部 |
| 12 | 联调（真实群事件→Ticket→回复全链路 + 断连补收演练） | 验收记录 | 1.5 | 11 |
| | **合计** | | **≈19.0** | |

- **最短可行路径（MVP）**：步骤 1–5、9–11 的核心（跳过 robot 降级分支与 `around` 图片）≈ **14 人日**。
- 若走方案 B（纯轮询 bot）：省去事件组合/订阅生命周期约 1 人日，但增轮询调参与幂等兜底约 1 人日，**净收益≈0 且能力降级**——不建议。

---

## 附录 A：关键探针输出摘录（证据索引）

```text
$ dws --help
  ● chat … event … contact … dev …        # 26 个 MCP services
  • event   事件订阅 (DingTalk Stream 长连接)
  Global flags: --client-id/--client-secret/--profile/-y/--format/--jq/--dry-run

$ dws config list
  core   DWS_CONFIG_DIR   覆盖默认配置目录 (~/.dws)                默认 ~/.dws
  auth   DWS_CLIENT_ID    OAuth AppKey (DingTalk 应用凭证)          默认 (内置)
  auth   DWS_CLIENT_SECRET OAuth AppSecret                          默认 (内置)
  audit  DWS_AUDIT_DIR    审计日志目录（默认 <configDir>/audit）

$ dws auth status -f json
  { "version_check": {"current": "v1.0.65"}, "authenticated": false, "message": "未登录" }

$ dws profile list -f json
  [sandbox: file access denied] failed to migrate profiles: acquiring file lock:
  open C:\Users\chenb\.dws\.data.lock: Access is denied.      # 会话沙箱限制，见 §0

$ dws event --help
  通过 DingTalk Stream 长连接订阅事件并以 NDJSON 输出到 stdout
  Commands: +listen-im / consume / list / schema / status / stop

$ dws event consume --help（节选）
  默认使用当前 OAuth 登录态自动创建/复用个人订阅并建立个人长连接
  连上后 stderr 打就绪行 [event] ready，等它出现再读 stdout；停机用 SIGTERM、关 stdin
  用户类事件必须共享一个 --user 或 --open-dingtalk-id，群类事件必须共享一个 --group
  Safety: effect=write risk=medium confirmation=not_required idempotency=non_idempotent

$ dws event list -f json | jq 'map(.auth.identity)|unique'
  [ "user" ]          # 30 个 EventKey 全部用户身份，无 robot 事件键

$ dws event schema user_im_message_receive_group --flatten -f json
  properties: content, conversation_id, create_time, event_id(可用于去重), message_id,
              sender(展示名), sender_open_dingtalk_id, quoted_message{...}, forward_messages[...],
              subscribe_id, timestamp
  （无 mentions / senderType / threadId / url）

$ dws chat +messages-send --help（节选）
  --as 可选值: user, bot, webhook；--robot-code 机器人 Code（identity=bot）
  幂等键仅 user 支持；bot 多群 ≤100 逐项 ledger
  Safety: confirmation=user_required idempotency=unknown

$ dws chat +messages-reply --help（节选）
  --reply-in-thread 直接追加到源消息所属 Thread … 仅 user；Bot 仅普通群引用且必须有 robot-code
  --idempotency-key 幂等键；--create-thread 与 reply-in-thread 一起先转换话题再追加

$ dws chat thread reply --help（节选）
  --idempotency-key 幂等键，相同 key 在 24h 内不会重复发送
  发送后立即返回 openTaskId，不在命令内轮询状态
  Safety: effect=write risk=medium confirmation=not_required

$ dws chat +chat-messages --help（节选）
  --start/--end/--order/--page-all/--page-token；--download-resources；--with-threads
  结果公开 complete、hasMore、nextPage、stopReason、截断和逐页失败
  Safety: effect=read idempotency=idempotent

$ dws chat +thread-replies --help（节选）
  --message-id 话题主消息自动只读解析 conversationId 和 threadId；
  --page-all 沿下层毫秒级 nextCursor 自动续页；asc 必须与 --page-all 一起使用

$ dws chat +chat-members-list / +my-groups / +chat-bots / +messages-resource-download --help
  成员双桶自动翻页去重(buckets/complete/hasMore/nextCursor/failures)；
  群列表投影 会话id/名称/群主/人数/类型；群机器人含 openBotId；
  mediaId/fileId → 工作目录相对路径、原子落盘、默认不覆盖

$ dws dev connect --help（节选）
  用已建好的机器人凭证把它接到当前本地 agent，起 Stream，不建号
  --allowed-groups 群白名单 openConversationId；--allowed-users 用户白名单 staffId
  （完整连接器守护进程，非可嵌入事件源 —— 见 R3）

$ dws dev app --help
  应用生命周期/credentials/event(事件订阅回调)/robot(机器人能力)/version …
```

**skill 侧证据**（`~/.agents/skills/dingtalk-*`）：

- `dingtalk-chat/references/contracts.md`：`im.message-list.v1` 消息字段全集；`+messages-send` 身份能力矩阵（user 幂等 true / bot false）；能力边界表 `thread-write=true（personal）/ Bot Thread write unsupported / card-action-callback=false`；「话题圈会话仍禁止引用消息回复；向 Thread 追加回复使用 `chat thread reply --conversation-id <openConvThreadId>`」。
- `dingtalk-event/SKILL.md`：16 个 IM EventKey 索引、ready 生命周期、`DWS_CONFIG_DIR` 改订阅保护根、0/2/1 重试语义。
- `dingtalk-contact/SKILL.md`：`user get-by-open-dingtalk-id`、`+me`、部门/角色成员查询意图表。
- `dingtalk-shared/references/capability-limits.md`：个人身份发送的消息无法通过 API 撤回（只有 `send-by-bot` 可 `recall-by-bot`）。

---

## 附录 B：一句话结论

**能力矩阵**：cookbook 十一步中 8 步可用、3 步部分（事件字段不全 / Trigger 翻译需富化 / bot 身份无幂等无 Thread 写），0 步完全缺失。
**最大风险**：dws 事件流只有用户身份、事件载荷缺 mentions/senderType/threadId，且 `gone` 错误码未取证——机器人身份路线会退化为纯轮询并失去幂等与线程回复。
**推荐架构**：方案 A「专用 `DWS_CONFIG_DIR` 用户账号身份」+「事件流（at/指定群/o2o）为主、历史补收与订阅线程轮询兜底」的混合循环；Channel 用 `+messages-reply --reply-in-thread --idempotency-key`（或 `chat thread reply`，24h 幂等），Policy 以 openDingTalkId 为 canonical、`+chat-members-list` 做 sync；robot 身份仅作配置开关保留，待 dws 补齐 bot 事件/幂等/Thread 写再启用。
