/** DingTalk outbound channel: idempotent replies under the source message, the robot route's local receipts, and links. */
import type { OutboundMessage } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { checkedImText } from '../infra/text.ts'
import { currentDingtalkConfig, dws } from './dingtalk-cli.ts'
import { dingtalkTriggerId } from './dingtalk-trigger.ts'
import type { SourceContext } from './host.ts'
import type { ChannelLink, ChannelLinks } from './kind.ts'
import type { DingtalkConfig } from './dingtalk.ts'

/**
 * True when dws permanently refuses a reply because the source message or the conversation is gone. The error codes of a
 * recalled message and of a disbanded conversation are not recorded yet (docs/DINGTALK-SPIKE.md §4.3), so only explicit
 * wording counts: misjudging `gone` drops a reply for good, whereas a retryable failure is sent at most once more, and the
 * idempotency key keeps a repeated send from doubling.
 */
const gone = (error: unknown): boolean => error instanceof CliError
  && /(?:源?消息|message)[^,，。;；\n]*(?:不存在|已撤回|已被撤回|已删除|已被删除|not found|does not exist|recalled|withdrawn|deleted)|会话[^,，。;；\n]*(?:解散|不存在)/i
    .test(error.message)
/**
 * Receipts of the robot route, which the remote side cannot repeat for us: `+messages-send` has no idempotency key for a
 * bot. Kept for this process, so a retry after a failure the remote did accept sends twice only across a restart.
 */
export const sentReceipts = new Set<string>()

/** Replies under the source message once: the topic thread of a group message, a plain reply in a direct chat. */
export async function sendDingtalk(host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const address = message.channel.address
  const conversationId = address.conversationId, messageId = address.messageId
  if (!conversationId || !messageId) throw new Error('Missing DingTalk reply target')
  const config = currentDingtalkConfig()
  const text = checkedImText(message.text)
  if (config.identity === 'robot') return sendRobot(host, config, message, conversationId, text)
  // A reply in a direct chat cannot join a thread, and a topic's thread is appended to with its own command.
  const args = address.direct === 'true'
    ? ['chat', '+messages-reply', '--message-id', messageId, '--content', text, '--idempotency-key', message.id, '--yes']
    : address.threadId
      ? ['chat', 'thread', 'reply', '--conversation-id', address.threadId, '--content', text, '--idempotency-key', message.id]
      : ['chat', '+messages-reply', '--message-id', messageId, '--content', text, '--reply-in-thread', '--create-thread',
        '--idempotency-key', message.id, '--yes']
  try { await dws(host, config, args) }
  catch (error) { if (gone(error)) return 'gone'; throw error }
  return 'sent'
}
/** The robot route of a degraded deployment: no idempotency and no thread writes, so a local receipt stands in for both. */
async function sendRobot(host: Pick<SourceContext, 'commands'>, config: DingtalkConfig, message: OutboundMessage,
  conversationId: string, text: string): Promise<'sent' | 'gone'> {
  if (sentReceipts.has(message.id)) return 'sent'
  if (!config.robotCode) throw new Error('The robot identity of the DingTalk Source needs a robot code')
  try {
    await dws(host, config, ['chat', '+messages-send', '--as', 'bot', '--robot-code', config.robotCode, '--group',
      conversationId, '--markdown', text, '--yes'])
  } catch (error) { if (gone(error)) return 'gone'; throw error }
  sentReceipts.add(message.id)
  return 'sent'
}
/**
 * The conversation of an address, labelled in both languages. DingTalk message deep links are not recorded yet
 * (docs/DINGTALK-SPIKE.md G7), so the link is empty and the Trigger's own reference is preferred when it has one.
 */
export const dingtalkLink = (address: Record<string, string>, _links: ChannelLinks): ChannelLink => ({
  url: '', label: { zh: `钉钉会话 ${address.conversationId ?? ''}`, en: `DingTalk conversation ${address.conversationId ?? ''}` },
  ...address.messageId ? { triggerId: dingtalkTriggerId(address.messageId) } : {},
})
