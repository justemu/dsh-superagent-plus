/** Trigger-scoped DingTalk context reader; retrieved messages are returned for model inspection without entering intake. */
import type { Trigger } from '../core/index.ts'
import { validItems, type Commands } from '../infra/commands.ts'
import { dws } from './dingtalk-cli.ts'
import { DingtalkMessageSchema, DingtalkPageSchema, dingtalkHuman, dingtalkRef, dingtalkTime, pageMessages, pageToken,
  type DingtalkMessage, type DingtalkRef } from './dingtalk-trigger.ts'
import type { ContextMessage, ThreadContext } from './kind.ts'
import type { DingtalkConfig } from './dingtalk.ts'

/** Resource references anchored to an accepted trigger instead of arbitrary chat or message IDs. */
export function dingtalkReferences(ref: DingtalkRef) {
  const read = (section: string) => `dingtalk/${ref.triggerId}/${section}`
  return { skill: 'dsh-superagent-plus-dingtalk', message: read('message'), root: read('root'), parent: read('parent'),
    thread: read('thread'), around: read('around') }
}
/** Validates a model-supplied resource string before any network request; only `thread` and `around` take pagination cursors. */
export function dingtalkResource(resource: string) {
  const match = /^dingtalk\/([^/]+)\/(message|root|parent|thread|around)(?:\/([^/]+))?$/.exec(resource)
  if (!match || (match[3] && match[2] !== 'thread' && match[2] !== 'around')) {
    throw new Error('Use dingtalk/<trigger-id>/message, /root, /parent, /thread or /around; follow returned next_resource for another page')
  }
  return { triggerId: match[1]!, section: match[2]!, cursor: match[3] ? decodeURIComponent(match[3]) : undefined }
}
/** One read answer: the messages the section holds, its status and the resource of its next page. */
export interface DingtalkReadResult { status: string; messages: DingtalkMessage[]; next_resource?: string | null }

const call = <T>(commands: Commands, config: DingtalkConfig, args: string[], signal?: AbortSignal): Promise<T> =>
  dws<T>({ commands }, config, args, signal)
/** Reads the source message alone, to learn its topic and the message it answers before reading either. */
async function sourceOf(commands: Commands, config: DingtalkConfig, ref: DingtalkRef): Promise<DingtalkMessage> {
  const page = DingtalkPageSchema.parse(await call(commands, config, ['chat', '+messages-mget', '--msg-ids', ref.messageId,
    '--no-reactions', '--no-threads']))
  const source = validItems(DingtalkMessageSchema, pageMessages(page)).find(item => item.messageId === ref.messageId)
  if (!source) throw new Error('The source DingTalk message is unavailable; retained trigger text is still readable')
  if (source.conversationId && source.conversationId !== ref.conversationId) {
    throw new Error('DingTalk source conversation does not match the accepted trigger')
  }
  return source
}

/**
 * Reads one message of a Trigger's source (`message`), the message it answers (`parent`), the first message of its thread
 * (`root`) or a bounded page of that thread (`thread`), with an explicit resource for the next page.
 */
export async function readDingtalk(commands: Commands, config: DingtalkConfig, ref: DingtalkRef, resource: string,
  pageSize: number, order: 'asc' | 'desc' = 'asc'): Promise<DingtalkReadResult> {
  const request = dingtalkResource(resource)
  if (request.triggerId !== ref.triggerId) throw new Error('A DingTalk source trigger is required')
  if (request.section === 'around') throw new Error('The chat around a message is read with dingtalkRead')
  const source = await sourceOf(commands, config, ref)
  if (request.section === 'thread') {
    // A message that answers another one without a topic has no thread of its own to read.
    if (!source.threadId) return { status: 'no_thread', messages: [] }
    const page = DingtalkPageSchema.parse(await call(commands, config, ['chat', '+thread-replies', '--group',
      ref.conversationId, '--thread-id', source.threadId, '--order', order, '--page-all', '--page-limit', '5',
      '--page-size', String(pageSize), '--no-reactions', ...request.cursor ? ['--page-token', request.cursor] : []]))
    const tally = { skipped: 0 }
    const messages = validItems(DingtalkMessageSchema, pageMessages(page), tally)
    const outside = messages.some(message => (message.conversationId && message.conversationId !== ref.conversationId)
      || (message.threadId && message.threadId !== source.threadId))
    if (outside) throw new Error('DingTalk returned messages outside the source thread')
    const token = pageToken(page)
    return { status: page.hasMore === true ? 'truncated' : 'available', messages,
      ...token ? { next_resource: `dingtalk/${ref.triggerId}/thread/${encodeURIComponent(token)}` } : { next_resource: null } }
  }
  // The message record names the message it answers but not the first message of a topic, which no read path reports.
  const target = request.section === 'parent' ? source.quotedMessage?.messageId
    : request.section === 'root' ? source.quotedMessage?.messageId ?? (source.threadId ? undefined : source.messageId)
      : source.messageId
  if (!target) return { status: `no_${request.section}`, messages: [] }
  if (target === source.messageId) return { status: 'available', messages: [source], next_resource: null }
  const page = DingtalkPageSchema.parse(await call(commands, config, ['chat', '+messages-mget', '--msg-ids', target,
    '--no-reactions', '--no-threads']))
  const message = validItems(DingtalkMessageSchema, pageMessages(page)).find(item => item.messageId === target)
  if (!message) throw new Error('The requested DingTalk message is unavailable; do not infer its contents')
  if (message.conversationId && message.conversationId !== ref.conversationId) {
    throw new Error('DingTalk returned a message outside the source conversation')
  }
  return { status: 'available', messages: [message], next_resource: null }
}
/** Reads the chat around `ref.at`: five messages before it, the message and five after it, then earlier pages. */
async function chatAround(commands: Commands, config: DingtalkConfig, ref: DingtalkRef, cursor: string | undefined,
  before = 5, after = 5): Promise<DingtalkReadResult> {
  const anchor = Date.parse(ref.at ?? '')
  if (!Number.isFinite(anchor)) throw new Error('The source DingTalk message has no time to read the chat around')
  const list = async (parameters: Record<string, string>) => {
    const page = DingtalkPageSchema.parse(await call(commands, config, ['chat', '+chat-messages', '--group',
      ref.conversationId, '--no-reactions',
      ...Object.entries(parameters).flatMap(([key, value]) => [`--${key}`, value])]))
    const tally = { skipped: 0 }
    return { page, messages: validItems(DingtalkMessageSchema, pageMessages(page), tally)
      .filter(message => !message.conversationId || message.conversationId === ref.conversationId) }
  }
  // A range ends exclusively, so a millisecond past the anchor holds the message itself among the earlier ones.
  const earlier = await list({ end: new Date(anchor + 1).toISOString(), order: 'desc', limit: String(cursor ? 10 : before + 1),
    ...cursor ? { 'page-token': cursor } : {} })
  const later = cursor ? [] : (await list({ start: new Date(anchor).toISOString(), order: 'asc', limit: String(after + 1) })).messages
  const seen = new Set<string>()
  const messages = [...earlier.messages.reverse(), ...later].filter(item => !seen.has(item.messageId) && seen.add(item.messageId))
  const token = pageToken(earlier.page)
  return { status: 'available', messages,
    ...token ? { next_resource: `dingtalk/${ref.triggerId}/around/${encodeURIComponent(token)}` } : { next_resource: null } }
}
/** Formats a message for model inspection: id, sender, ISO time, text and the message it answers. */
export function dingtalkView(message: DingtalkMessage): ContextMessage {
  return { id: message.messageId, from: message.sender || message.senderId || message.messageId, at: viewTime(message.createTime),
    text: message.text ?? '', ...!dingtalkHuman(message.senderType) ? { bot: true as const } : {},
    ...message.quotedMessage?.messageId ? { reply_to: message.quotedMessage.messageId } : {} }
}
const viewTime = (value: string | null | undefined): string => {
  try { return dingtalkTime(value ?? '') } catch { return value ?? '' }
}
/** Reads the messages of a resource as a model reads them: id, author, ISO time, text and the message each answers. */
export async function dingtalkRead(commands: Commands, config: DingtalkConfig, ref: DingtalkRef, resource: string,
  pageSize: number): Promise<{ status: string; messages: ContextMessage[]; next_resource: string | null }> {
  const request = dingtalkResource(resource)
  if (request.section === 'around') {
    if (request.triggerId !== ref.triggerId) throw new Error('A DingTalk source trigger is required')
    await sourceOf(commands, config, ref)
    const around = await chatAround(commands, config, ref, request.cursor)
    return { status: around.status, messages: around.messages.map(dingtalkView), next_resource: around.next_resource ?? null }
  }
  const page = await readDingtalk(commands, config, ref, resource, pageSize)
  return { status: page.status, messages: page.messages.map(dingtalkView), next_resource: page.next_resource ?? null }
}
function sourceRef(trigger: Trigger): DingtalkRef {
  const ref = dingtalkRef(trigger)
  if (!ref) throw new Error('A DingTalk source trigger is required')
  return ref
}
/** Gives assessments a Trigger's message, the message it answers, its topic and the chat around it, page by page. */
export const dingtalkThreadContext: ThreadContext<DingtalkConfig> = {
  messageId: trigger => String(trigger.meta.messageId ?? ''),
  read: async (commands, trigger, part, cursor, config) => {
    const ref = sourceRef(trigger)
    const resource = `dingtalk/${trigger.id}/${part}${cursor ? '/' + encodeURIComponent(cursor) : ''}`
    const body = await dingtalkRead(commands, config, ref, resource, config.readPageSize)
    if (part === 'thread' && body.status === 'no_thread') {
      // Fall back to the chat around the trigger when its message belongs to no topic.
      const around = await dingtalkRead(commands, config, ref, `dingtalk/${trigger.id}/around`, config.readPageSize)
      return { messages: around.messages, body: { status: 'chat_neighbours', messages: around.messages },
        status: 'chat_neighbours' }
    }
    const next = body.next_resource ? decodeURIComponent(body.next_resource.split('/').at(-1)!) : undefined
    return { messages: body.messages, next, body: { ...body }, status: body.status }
  },
}
