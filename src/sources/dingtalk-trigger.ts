/** Normalizes DingTalk live events, chat history pages and topic replies into domain Triggers. */
import { z } from 'zod'
import { key, type ChannelRef, type Trigger } from '../core/index.ts'

export const SOURCE = 'dingtalk'
/** The event keys the Source subscribes to; every flattened line names the one that delivered it in `type`. */
export const MENTION_EVENT = 'user_im_message_receive_at'
export const DIRECT_EVENT = 'user_im_message_receive_o2o_all'
/** A DingTalk reply address: where a reply goes, carrying the message's topic thread when it belongs to one. */
export const dingtalkChannel = (conversationId: string, messageId: string, direct = false, threadId?: string): ChannelRef =>
  ({ source: SOURCE, thread: `dingtalk:${conversationId}`,
    address: { conversationId, messageId, ...direct ? { direct: 'true' } : {}, ...threadId ? { threadId } : {} } })
/** A message's Thread in its conversation: its topic, else the message it answers, else the message itself. */
export const dingtalkThreadId = (conversationId: string, threadId: string | undefined, quoted: string | undefined,
  messageId: string): string => `${conversationId}:${threadId ?? quoted ?? messageId}`
/** Deterministic trigger ID for a DingTalk message; every read path for this message produces the same ID. */
export const dingtalkTriggerId = (messageId: string): string => key('dingtalk', messageId)

/**
 * Parses a DingTalk message time into ISO-8601: the read paths report epoch milliseconds, epoch seconds or a local
 * timestamp such as `2026-09-11 12:00`.
 */
export function dingtalkTime(value: string): string {
  const time = /^\d{10}$/.test(value) ? Number(value) * 1000 : /^\d+$/.test(value) ? Number(value) : Date.parse(value)
  if (!Number.isFinite(time)) throw new Error(`Unreadable DingTalk message time: ${value}`)
  return new Date(time).toISOString()
}
/** Whether a sender is a person; the read paths report `senderType`, and only the bot-like values are not human. */
export const dingtalkHuman = (senderType: string | null | undefined): boolean =>
  !senderType || !/^(bot|app|robot|webhook)$/i.test(senderType)

/** One message as the flattened event stream prints it; the history and topic paths build the same shape. */
export const DingtalkEventSchema = z.looseObject({
  message_id: z.string().min(1), conversation_id: z.string().min(1),
  sender: z.string().nullish(), sender_open_dingtalk_id: z.string().nullish(),
  content: z.string().nullish(), create_time: z.string().nullish(),
  type: z.string().nullish(), thread_id: z.string().nullish(),
  quoted_message: z.looseObject({ message_id: z.string().optional() }).nullish(),
})
export type DingtalkEvent = z.infer<typeof DingtalkEventSchema>
/** What a read path adds to an event before it becomes a Trigger: the sender's kind, the topic, and who the message answers. */
export interface DingtalkEnrichment {
  human?: boolean; threadId?: string; parentId?: string; senderId?: string; text?: string; direct?: boolean; mentioned?: boolean
}
/** Retained source message reference anchoring context reads; `at` is the time a read of the chat around it starts from. */
export interface DingtalkRef { triggerId: string; conversationId: string; messageId: string; at?: string }

/**
 * Converts a normalized message into a Trigger, returning undefined for the agent's own messages. `enrichment` carries what
 * the read paths add, and `self` is the account's own id, which every path compares against.
 */
export function dingtalkTrigger(input: unknown, enrichment: DingtalkEnrichment = {}, self = ''): Trigger | undefined {
  const event = DingtalkEventSchema.parse(input)
  const senderId = enrichment.senderId ?? ''
  if (self && (senderId === self || event.sender_open_dingtalk_id === self)) return undefined
  const direct = enrichment.direct ?? event.type === DIRECT_EVENT
  const mentioned = enrichment.mentioned ?? event.type === MENTION_EVENT
  const threadId = enrichment.threadId ?? event.thread_id ?? undefined
  const parentId = enrichment.parentId ?? event.quoted_message?.message_id
  const meta: Record<string, unknown> = { conversationId: event.conversation_id, messageId: event.message_id, direct, mentioned }
  if (threadId) meta.threadId = threadId
  if (parentId) meta.parentId = parentId
  return {
    id: dingtalkTriggerId(event.message_id), source: SOURCE,
    threads: [{ source: SOURCE, id: dingtalkThreadId(event.conversation_id, threadId, parentId, event.message_id) }],
    actor: { source: SOURCE, id: event.sender_open_dingtalk_id ?? '' },
    human: enrichment.human ?? true,
    ...(direct ? { addressed: 'direct' as const } : mentioned ? { addressed: 'mention' as const } : {}),
    at: dingtalkTime(event.create_time ?? ''), text: enrichment.text?.trim() ? enrichment.text : (event.content ?? ''),
    channel: dingtalkChannel(event.conversation_id, event.message_id, direct, threadId),
    meta,
  }
}
/** The retained source message of a Trigger of this Source. */
export function dingtalkRef(trigger: Trigger): DingtalkRef | undefined {
  const meta = trigger.meta as { conversationId?: string; messageId?: string }
  if (trigger.source !== SOURCE || !meta.conversationId || !meta.messageId) return undefined
  return { triggerId: trigger.id, conversationId: meta.conversationId, messageId: meta.messageId, at: trigger.at }
}

/** One message as `+chat-messages`, `+messages-mget` and `+thread-replies` print it under `im.message-list.v1`. */
export const DingtalkMessageSchema = z.looseObject({
  messageId: z.string().min(1), conversationId: z.string().nullish(), threadId: z.string().nullish(),
  sender: z.string().nullish(), senderId: z.string().nullish(), senderType: z.string().nullish(),
  messageType: z.string().nullish(), text: z.string().nullish(), createTime: z.string().nullish(),
  quotedMessage: z.looseObject({ messageId: z.string().optional() }).nullish(),
})
export type DingtalkMessage = z.infer<typeof DingtalkMessageSchema>
/** A page of messages as the read commands answer, whose array the three commands name differently. */
export interface DingtalkPage {
  messages?: unknown[] | null; replies?: unknown[] | null; items?: unknown[] | null
  complete?: boolean | null; hasMore?: boolean | null; nextPage?: unknown; nextCursor?: unknown; failures?: unknown[] | null
}
/** A page as the read commands answer it: the three name their message array differently and carry their own ledger. */
export const DingtalkPageSchema = z.looseObject({
  messages: z.array(z.unknown()).nullish(), replies: z.array(z.unknown()).nullish(), items: z.array(z.unknown()).nullish(),
  complete: z.boolean().nullish(), hasMore: z.boolean().nullish(), nextPage: z.unknown().nullish(),
  nextCursor: z.unknown().nullish(), failures: z.array(z.unknown()).nullish(),
})
/** The messages of a page: `+chat-messages` and `+messages-mget` answer `messages`, `+thread-replies` may answer `replies`. */
export const pageMessages = (page: DingtalkPage): unknown[] => page.messages ?? page.replies ?? page.items ?? []
/** The continuation of a paged read, whichever shape the command reports it in. */
export function pageToken(page: DingtalkPage): string | undefined {
  const value = page.nextPage ?? page.nextCursor
  if (typeof value === 'string') return value || undefined
  if (value && typeof value === 'object') {
    for (const key of ['cursor', 'time', 'token', 'value']) {
      const inner = (value as Record<string, unknown>)[key]
      if (typeof inner === 'string' && inner) return inner
      if (typeof inner === 'number') return String(inner)
    }
  }
  return undefined
}
/**
 * Builds the event shape of a message read from `+chat-messages` or `+thread-replies`. The read paths report their own
 * stable sender id, which stands in for the event's `sender_open_dingtalk_id`; whether both are one id space is a recorded
 * verification item (docs/DINGTALK-SPIKE.md §4.3).
 */
export function historyEvent(message: DingtalkMessage, direct: boolean, conversationId = ''): DingtalkEvent {
  return { message_id: message.messageId, conversation_id: message.conversationId || conversationId, sender: message.sender ?? '',
    sender_open_dingtalk_id: message.senderId ?? '', content: message.text ?? '', create_time: message.createTime ?? '',
    thread_id: message.threadId ?? undefined,
    quoted_message: message.quotedMessage?.messageId ? { message_id: message.quotedMessage.messageId } : undefined }
}
