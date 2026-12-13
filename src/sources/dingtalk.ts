/** DingTalk source kind definition, policy synchronization, and Cordis plugin entry. */
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { validItems } from '../infra/commands.ts'
import { dingtalkLink, sendDingtalk } from './dingtalk-channel.ts'
import { dws, useDingtalkConfig } from './dingtalk-cli.ts'
import { refreshChatNames, runDingtalk } from './dingtalk-loops.ts'
import { dingtalkThreadContext } from './dingtalk-read.ts'
import { SOURCE, dingtalkTriggerId } from './dingtalk-trigger.ts'
import { sourceContext } from './host.ts'
import type { Localized, SourceKind } from './kind.ts'
import type { SourceRegistry } from './registry.ts'

const DingtalkConfigSchema = z.object({
  cli: z.string().trim().min(1).default('dws'),
  /** Injected as `DWS_CONFIG_DIR`, so this account's login, subscriptions and audit stay apart from the daily `dws`. */
  configDir: z.string().trim().default(''),
  profile: z.string().trim().default(''),
  /** `user` is the dedicated account the events, idempotent replies and thread writes need; `robot` degrades to polling. */
  identity: z.enum(['user', 'robot']).default('user'),
  robotCode: z.string().trim().default(''),
  chats: z.array(z.object({
    conversationId: z.string().min(1),
    name: z.string().trim().max(60).optional(),
    listen: z.enum(['mentions', 'all']),
  }).strict()).refine(chats => new Set(chats.map(chat => chat.conversationId)).size === chats.length, 'Duplicate conversation IDs')
    .default([]),
  directMessages: z.boolean().default(true),
  otherChats: z.enum(['none', 'mentions']).default('none'),
  listenMode: z.enum(['events', 'poll']).default('events'),
  pollSeconds: z.number().int().min(10).max(3600).default(30),
  readPageSize: z.number().int().min(1).max(50).default(20),
}).strict()
export type DingtalkConfig = z.infer<typeof DingtalkConfigSchema>
/** One member of the sync chat as `+chat-members-list` projects it; the id space is the one the events report. */
const MemberSchema = z.looseObject({
  openDingTalkId: z.string().nullish(), userId: z.string().nullish(), id: z.string().nullish(),
  name: z.string().nullish(), nick: z.string().nullish(), nickName: z.string().nullish(),
})
const MembersSchema = z.looseObject({
  buckets: z.looseObject({ users: z.array(z.unknown()).nullish() }).nullish(), users: z.array(z.unknown()).nullish(),
  complete: z.boolean().nullish(), hasMore: z.boolean().nullish(), failures: z.array(z.unknown()).nullish(),
})
/** The people of a member page, each with the id the Source's allowed list names and the name the chat shows. */
function membersOf(page: z.infer<typeof MembersSchema>): { id: string; name?: string }[] {
  return validItems(MemberSchema, page.buckets?.users ?? page.users ?? []).flatMap(member => {
    const id = member.openDingTalkId ?? member.userId ?? member.id
    const name = member.name ?? member.nick ?? member.nickName ?? undefined
    return id ? [{ id, ...name ? { name } : {} }] : []
  })
}

export const dingtalkKind: SourceKind<DingtalkConfig> = {
  kind: SOURCE,
  refreshLabels: (host, signal) => refreshChatNames(sourceContext(host, dingtalkKind), signal),
  title: { zh: '钉钉', en: 'DingTalk' },
  description: { zh: '接收下列群和私聊中发给专用账号的消息，补收会话历史并轮询订阅的线程。',
    en: 'Receives messages to the dedicated account in these chats and direct messages, recovers conversation history and polls subscribed Threads.' },
  schema: DingtalkConfigSchema,
  fields: [
    { key: 'cli', type: 'text', label: { zh: 'dws 命令', en: 'dws command' },
      hint: { zh: '命令名或绝对路径，指向钉钉工作台 CLI（dws）；本源与执行器都以它调用钉钉。',
        en: 'A command name or absolute path of the DingTalk workspace CLI (dws); the Source and its workers call DingTalk through it.' } },
    { key: 'configDir', type: 'text', label: { zh: '专用配置目录', en: 'Dedicated configuration directory' },
      hint: { zh: '非空则给 dws 注入 DWS_CONFIG_DIR：这个账号的登录态、事件订阅与审计都留在该目录里，与你日常使用的 dws 互不污染。强烈建议填写。',
        en: 'When set, dws runs with DWS_CONFIG_DIR, so this account\'s login, event subscriptions and audit stay in that directory, apart from the dws you use yourself. Strongly recommended.' } },
    { key: 'identity', type: 'select', label: { zh: '身份', en: 'Identity' },
      options: [{ value: 'user', label: { zh: '专用账号', en: 'Dedicated account' } },
        { value: 'robot', label: { zh: '机器人（降级）', en: 'Robot (degraded)' } }],
      hint: { zh: '专用账号有事件流、幂等回复和话题追加，推荐。机器人在 dws 里没有事件流，只能轮询，发送也没有远端幂等；只在无法准备账号时使用。',
        en: 'A dedicated account has the event stream, idempotent replies and topic writes; recommended. A robot has no event stream in dws, so it polls and its sends have no remote idempotency; use it only when no account is available.' } },
    { key: 'chats', type: 'rows', label: { zh: '接收的群', en: 'Chats' },
      hint: { zh: '“仅 @”接收 @ 该账号的消息（事件实时到达）；“全部消息”还接收其余消息，它们由补收循环读取，最长延迟一个补收周期。谁的消息能发起工作看策略里的准入。',
        en: '"@ only" receives messages that mention the account, live from the event stream; "All" also receives the rest, read by the recovery loop, up to one recovery cycle late. Whose messages may originate work is the Policy\'s admission.' },
      columns: [
        { key: 'conversationId', type: 'text', label: { zh: '会话', en: 'Conversation' },
          choose: { zh: '选择已加入的群', en: 'Choose a chat the account has joined' } },
        { key: 'listen', type: 'select', label: { zh: '接收', en: 'Receive' },
          options: [{ value: 'mentions', label: { zh: '仅 @', en: '@ only' } }, { value: 'all', label: { zh: '全部消息', en: 'All' } }] },
      ] },
    { key: 'otherChats', type: 'select', label: { zh: '其他群', en: 'Other chats' },
      options: [{ value: 'none', label: { zh: '不接收', en: 'Not received' } }, { value: 'mentions', label: { zh: '仅 @', en: '@ only' } }],
      hint: { zh: '该账号已加入、但没列在上面的群。“仅 @”接收那里 @ 它的消息；谁的消息能发起工作看策略里的准入。',
        en: 'Chats the account has joined that are not listed above. "@ only" receives messages there that mention it; whose messages may originate work is the Policy\'s admission.' } },
    { key: 'directMessages', type: 'switch', label: { zh: '接收私聊', en: 'Direct messages' } },
    { key: 'listenMode', type: 'select', label: { zh: '接收方式', en: 'Listening' },
      options: [{ value: 'events', label: { zh: '事件流 + 补收', en: 'Events and recovery' } },
        { value: 'poll', label: { zh: '仅轮询', en: 'Polling only' } }],
      hint: { zh: '事件流走 dws 的长连接，实时到达；补收循环始终运行，读取轮询间隔内错过的消息。仅轮询不建长连接，延迟等于轮询间隔。',
        en: 'The event stream runs over dws\'s long connection and delivers live; the recovery loop always runs and reads what the stream missed. Polling only opens no connection, and its delay is the polling interval.' } },
    { key: 'profile', type: 'text', advanced: true, label: { zh: '账号 profile', en: 'Account profile' },
      hint: { zh: '多账号时显式指定，形如 corpId:userId（dws profile list 返回的值）。留空用当前登录态。',
        en: 'Names the account explicitly when several are logged in, as corpId:userId from dws profile list. Empty uses the current login.' } },
    { key: 'robotCode', type: 'text', advanced: true, label: { zh: '机器人 Code', en: 'Robot code' },
      hint: { zh: '身份为“机器人”时必填，来自 dws chat bot search。', en: 'Required for the robot identity; from dws chat bot search.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 10, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' },
      hint: { zh: '仅轮询方式下读取新消息的间隔；事件流方式下补收循环固定每分钟一次。',
        en: 'How often new messages are read in polling mode; with the event stream the recovery loop runs every minute.' } },
    { key: 'readPageSize', type: 'number', advanced: true, min: 1, max: 50, label: { zh: '每页消息数', en: 'Messages per page' },
      hint: { zh: '读取线程和会话历史时每页的消息数。', en: 'Messages per page when reading Threads and conversation history.' } },
  ],
  health: ['dingtalk', 'dingtalk-history'],
  scope({ meta }, config) {
    if (meta.direct === true) {
      return config.directMessages ? { listened: true, observed: false, row: 'direct' }
        : { listened: false, reason: 'direct_messages_not_allowed' }
    }
    const chat = config.chats.find(item => item.conversationId === meta.conversationId)
    if (chat) return { listened: true, observed: chat.listen === 'all', row: chat.conversationId }
    return config.otherChats === 'mentions' ? { listened: true, observed: false, row: 'other' }
      : { listened: false, reason: 'chat_not_allowed' }
  },
  // A reply goes only to a conversation the Source still receives; the check also records what a send may run under.
  channel: {
    allowed: (address, config) => {
      useDingtalkConfig(config)
      return dingtalkKind.scope!({ meta: { conversationId: address.conversationId ?? '', direct: address.direct === 'true' } },
        config).listened
    },
    send: sendDingtalk, link: dingtalkLink,
  },
  threadContext: dingtalkThreadContext,
  // A message id in the query, such as one pasted from a conversation, searches the Triggers that carry it.
  find: query => ({ threads: [], terms: [...new Set(query.match(/\b[A-Za-z0-9][A-Za-z0-9_-]{11,}\b/g) ?? [])] }),
  // A message's Trigger is named after the message, so the one it answers is named after the message it quoted.
  repliesTo: trigger => typeof trigger.meta.parentId === 'string' ? dingtalkTriggerId(trigger.meta.parentId) : undefined,
  policy: {
    unnamed: { person: { zh: '钉钉用户', en: 'DingTalk user' }, bot: { zh: '钉钉机器人', en: 'DingTalk bot' } },
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().min(1), name: z.string().trim().max(100).optional() }).strict())
        .refine(users => new Set(users.map(user => user.id)).size === users.length, 'Duplicate sender ids').default([]),
      syncChat: z.string().default(''),
      bots: z.array(z.object({ id: z.string().min(1), name: z.string().trim().max(100).optional() }).strict())
        .refine(bots => new Set(bots.map(bot => bot.id)).size === bots.length, 'Duplicate bot ids').optional(),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的钉钉用户', en: 'DingTalk users who may originate work' },
        columns: [{ key: 'id', type: 'text', label: { zh: 'openDingTalkId', en: 'openDingTalkId' } },
          { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
      { key: 'syncChat', type: 'text', label: { zh: '同步来源群', en: 'Sync chat' }, choose: { zh: '不同步', en: 'Do not sync' },
        hint: { zh: '同步时，名单变成这个群里的人：新成员加入，离开的人移除，名字取群里的名字。启动时和点同步时进行。',
          en: 'Syncing makes the list the people in this chat: new members join, people who left are removed, and names follow the chat. It runs at startup and on Sync.' } },
      { key: 'bots', type: 'rows', label: { zh: '消息可以成为候选的机器人', en: 'Bots whose messages may become candidates' },
        hint: { zh: '名单里的机器人在接收的会话里发的消息成为推断的候选，交给评估；它们不能发起明确的请求，也不能停止工单。其他机器人的消息不接收。',
          en: 'Messages of a bot on this list, in conversations the Source receives, become inferred candidates for an assessment; they never make an explicit request or stop a ticket. Other bots\' messages are not admitted.' },
        columns: [{ key: 'id', type: 'text', label: { zh: 'openDingTalkId', en: 'openDingTalkId' } },
          { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '名单内的人 @ 该账号或私聊它，总是明确的请求，不需要配置。',
      en: 'Someone on the list who mentions the account or messages it directly always makes an explicit request; that needs no setting.' },
    rows(stored) {
      const config = DingtalkConfigSchema.parse(stored)
      const mentions = { zh: '仅 @', en: '@ only' }
      return [
        ...config.chats.map(chat => ({ id: chat.conversationId, label: chat.name || chat.conversationId,
          note: chat.listen === 'all' ? { zh: '全部消息', en: 'All' } : mentions,
          cells: { listedUnaddressed: chat.listen === 'all', unlistedAddressed: true, unlistedUnaddressed: chat.listen === 'all' } })),
        { id: 'other', label: { zh: '其他群', en: 'Other chats' },
          note: config.otherChats === 'mentions' ? mentions : { zh: '不接收', en: 'Not received' },
          cells: { listedUnaddressed: false, unlistedAddressed: config.otherChats === 'mentions', unlistedUnaddressed: false } },
        { id: 'direct', label: { zh: '私聊', en: 'Direct messages' },
          note: config.directMessages ? { zh: '接收', en: 'Received' } : { zh: '不接收', en: 'Not received' },
          cells: { listedUnaddressed: false, unlistedAddressed: config.directMessages, unlistedUnaddressed: false } },
      ]
    },
    sync: {
      label: { zh: '立即同步', en: 'Sync now' },
      ready: part => !!part.syncChat,
      async run(host, part, signal) {
        const ctx = sourceContext(host, dingtalkKind)
        const config = ctx.config<DingtalkConfig>(SOURCE)
        if (!config) throw new Error('The DingTalk Source is off')
        const chat = String(part.syncChat)
        const page = MembersSchema.parse(await dws(ctx, config, ['chat', '+chat-members-list', '--group', chat,
          '--member-types', 'user', '--page-limit', '500'], signal))
        const members = membersOf(page)
        if (page.complete === false || page.hasMore === true || (page.failures ?? []).length) {
          throw new Error('DingTalk returned an incomplete member list')
        }
        // Preserve existing member order so policy version hashes stay stable; update names in place and append new members.
        const names = new Map(members.map(member => [member.id, member.name]))
        const known = new Set(part.allowed.map(entry => entry.id))
        return { ...part, allowed: [...part.allowed.filter(entry => names.has(entry.id))
          .map(entry => ({ ...entry, name: names.get(entry.id)! })),
          ...members.filter(member => !known.has(member.id)).map(member => ({ id: member.id, ...member.name ? { name: member.name } : {} }))] }
      },
    },
  },
  environment: {
    variables: [
      { key: 'DSH_SUPERAGENT_DINGTALK_IDENTITY', description: {
        zh: '接下工单的钉钉身份（profile/账号）；工单不是从钉钉来的时为空',
        en: 'The DingTalk identity (profile or account) that took the ticket; empty when the ticket did not start on DingTalk' } },
      { key: 'DSH_SUPERAGENT_DINGTALK_CHAT', description: {
        zh: '接下工单的钉钉会话 openConversationId；非钉钉工单为空',
        en: 'openConversationId of the DingTalk conversation that started the ticket; empty when the ticket did not start on DingTalk' } },
      { key: 'DSH_SUPERAGENT_DINGTALK_DWS', description: {
        zh: '本源调用钉钉的 dws 命令；非钉钉工单为空',
        en: 'The dws command this Source calls DingTalk with; empty when the ticket did not start on DingTalk' } },
      { key: 'DSH_SUPERAGENT_DINGTALK_CONFIG_DIR', description: {
        zh: 'dws 的专用配置目录（DWS_CONFIG_DIR），执行器读取消息时必须注入；非钉钉工单为空',
        en: 'The dedicated dws configuration directory (DWS_CONFIG_DIR) a worker injects when it reads messages; empty when the ticket did not start on DingTalk' } },
    ],
    values: ({ config, trigger }) => {
      const ours = trigger?.source === SOURCE
      return {
        DSH_SUPERAGENT_DINGTALK_IDENTITY: ours ? config.profile || config.identity : '',
        DSH_SUPERAGENT_DINGTALK_CHAT: ours ? String(trigger.meta.conversationId ?? '') : '',
        DSH_SUPERAGENT_DINGTALK_DWS: ours ? config.cli : '',
        DSH_SUPERAGENT_DINGTALK_CONFIG_DIR: ours ? config.configDir : '',
      }
    },
  },
}
/** Returns the DingTalk Source's settings, falling back to schema defaults while the DingTalk plugin is disabled. */
export const dingtalkSettings = (sources: SourceRegistry): DingtalkConfig =>
  sources.instance<DingtalkConfig>(SOURCE)?.config ?? DingtalkConfigSchema.parse({})

export const name = 'dsh-superagent-plus-dingtalk'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(dingtalkKind), 'dingtalk: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = runDingtalk(sourceContext(ctx.orchestrator, dingtalkKind), controller.signal)
    return async () => { controller.abort(); await running }
  })
}
