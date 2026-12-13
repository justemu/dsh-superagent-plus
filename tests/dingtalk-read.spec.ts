import { afterEach, expect, it, vi } from 'vitest'
import { Commands } from '../src/infra/commands.ts'
import { dingtalkRead, dingtalkReferences, dingtalkResource, dingtalkView, readDingtalk } from '../src/sources/dingtalk-read.ts'
import type { DingtalkRef } from '../src/sources/dingtalk-trigger.ts'
import { dingtalkTrigger } from '../src/sources/dingtalk-trigger.ts'
import { dingtalkKind } from '../src/sources/dingtalk.ts'
import { testDeployment } from './fixtures/deployment.ts'

const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
const config = dingtalkKind.schema.parse({ cli: 'dws' })
const ref: DingtalkRef = { triggerId: 'source', conversationId: 'oc_chat', messageId: 'msg_source',
  at: '2026-09-11T12:00:00.000Z' }
const source = { messageId: 'msg_source', conversationId: 'oc_chat', threadId: 'thr_1',
  quotedMessage: { messageId: 'msg_parent' }, sender: 'Alice', senderId: 'ou_alice', senderType: 'user',
  text: 'the question', createTime: '2026-09-11 11:59:00' }
/** Answers `dws` from a table of JSON payloads keyed by the subcommand that follows `chat`. */
function dws(answer: (args: string[]) => unknown) {
  return vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => JSON.stringify(answer(args)))
}
const ids = (args: string[]) => args[args.indexOf('--msg-ids') + 1] ?? ''
afterEach(() => vi.restoreAllMocks())

it('resolves the source message and reads the message it answers as its own resource', async () => {
  const parent = { ...source, messageId: 'msg_parent', threadId: null, quotedMessage: null, text: 'the earlier question' }
  const run = dws(args => ids(args) === 'msg_parent' ? { messages: [parent] } : { messages: [source] })
  const page = await readDingtalk(commands, config, ref, 'dingtalk/source/message', 20)
  expect(page).toMatchObject({ status: 'available', messages: [{ messageId: 'msg_source' }], next_resource: null })
  const root = await readDingtalk(commands, config, ref, 'dingtalk/source/root', 20)
  expect(root.messages.map(message => message.messageId)).toEqual(['msg_parent'])
  const parentPage = await readDingtalk(commands, config, ref, 'dingtalk/source/parent', 20)
  expect(parentPage.messages[0]).toMatchObject({ messageId: 'msg_parent', text: 'the earlier question' })
  // Each section re-reads the source to learn what it answers, then reads exactly what the section asked for.
  expect(run.mock.calls.map(call => ids(call[1]!)))
    .toEqual(['msg_source', 'msg_source', 'msg_parent', 'msg_source', 'msg_parent'])
})
it('reports a topic whose first message no read path names, and a message that answers nothing', async () => {
  dws(() => ({ messages: [{ ...source, quotedMessage: null }] }))
  await expect(readDingtalk(commands, config, ref, 'dingtalk/source/root', 20)).resolves.toMatchObject({ status: 'no_root' })
  dws(() => ({ messages: [{ ...source, threadId: null, quotedMessage: null }] }))
  // Without a topic the message itself starts its thread, and it answers nothing.
  await expect(readDingtalk(commands, config, ref, 'dingtalk/source/root', 20))
    .resolves.toMatchObject({ status: 'available', messages: [{ messageId: 'msg_source' }] })
  await expect(readDingtalk(commands, config, ref, 'dingtalk/source/parent', 20)).resolves.toMatchObject({ status: 'no_parent' })
  await expect(readDingtalk(commands, config, ref, 'dingtalk/source/thread', 20)).resolves.toMatchObject({ status: 'no_thread' })
})
it('paginates a topic with an opaque cursor and refuses messages of another conversation or topic', async () => {
  const reply = { messageId: 'msg_reply', conversationId: 'oc_chat', threadId: 'thr_1', sender: 'Bob',
    senderId: 'ou_bob', senderType: 'user', text: 'and the details', createTime: '2026-09-11 12:01:00' }
  const run = dws(args => args.includes('+thread-replies')
    ? { messages: [reply], complete: true, hasMore: true, nextPage: { cursor: 'a/b+next=' } }
    : { messages: [source] })
  const page = await readDingtalk(commands, config, ref, 'dingtalk/source/thread', 20)
  expect(page).toMatchObject({ status: 'truncated', messages: [{ messageId: 'msg_reply' }],
    next_resource: 'dingtalk/source/thread/a%2Fb%2Bnext%3D' })
  const thread = run.mock.calls.find(call => call[1].includes('+thread-replies'))![1]
  expect(thread).toEqual(expect.arrayContaining(['--group', 'oc_chat', '--thread-id', 'thr_1', '--order', 'asc',
    '--page-all', '--page-size', '20']))
  await readDingtalk(commands, config, ref, 'dingtalk/source/thread/a%2Fb%2Bnext%3D', 20)
  expect(run.mock.lastCall![1]).toContain('a/b+next=')
  dws(args => args.includes('+thread-replies')
    ? { messages: [{ ...reply, conversationId: 'oc_other' }], complete: true, hasMore: false }
    : { messages: [source] })
  await expect(readDingtalk(commands, config, ref, 'dingtalk/source/thread', 20))
    .rejects.toThrow('outside the source thread')
})
it('reads the chat around a message by time: five before it, the message and five after, then earlier pages', async () => {
  const at = Date.parse('2026-09-11T12:00:00Z')
  const item = (n: number) => ({ messageId: `msg_${n}`, conversationId: 'oc_chat', sender: 'Alice', senderId: 'ou_alice',
    senderType: 'user', createTime: String(at + n * 1000), text: `message ${n}` })
  const run = dws(args => args.includes('+chat-messages')
    ? (args.includes('--order') && args[args.indexOf('--order') + 1] === 'desc'
      ? { messages: [0, -1, -2, -3, -4, -5].map(item), complete: true, hasMore: true, nextPage: { time: 'older' } }
      : { messages: [0, 1, 2].map(item), complete: true, hasMore: false })
    : { messages: [source] })
  const around = await dingtalkRead(commands, config, ref, 'dingtalk/source/around', 20)
  expect(around).toMatchObject({ status: 'available', next_resource: 'dingtalk/source/around/older' })
  expect(around.messages.map(message => [message.id, message.text]))
    .toEqual([-5, -4, -3, -2, -1, 0, 1, 2].map(n => [`msg_${n}`, `message ${n}`]))
  const earlier = run.mock.calls.find(call => call[1].includes('--order')
    && call[1][call[1].indexOf('--order') + 1] === 'desc')![1]
  expect(earlier).toEqual(expect.arrayContaining(['--end', new Date(at + 1).toISOString(), '--order', 'desc', '--limit', '6']))
  const later = run.mock.calls.find(call => call[1].includes('--order')
    && call[1][call[1].indexOf('--order') + 1] === 'asc')![1]
  expect(later).toEqual(expect.arrayContaining(['--start', new Date(at).toISOString(), '--limit', '6']))
  // The next page resumes the earlier side of the window and drops the message the window already held.
  dws(args => args.includes('+chat-messages')
    ? { messages: [-6, -7].map(item), complete: true, hasMore: false }
    : { messages: [source] })
  const earlierPage = await dingtalkRead(commands, config, ref, 'dingtalk/source/around/older', 20)
  expect(earlierPage.messages.map(message => message.id)).toEqual(['msg_-7', 'msg_-6'])
  expect(run.mock.lastCall![1]).toEqual(expect.arrayContaining(['--page-token', 'older', '--limit', '10']))
})
it('reads a message as a model reads it: id, author, ISO time, text and the message it answers', async () => {
  const reply = { messageId: 'msg_parent', conversationId: 'oc_chat', sender: 'Bob', senderId: 'ou_bob',
    senderType: 'bot', text: 'done', createTime: '2026-09-11 12:00', quotedMessage: { messageId: 'msg_source' } }
  dws(args => ids(args) === 'msg_parent' ? { messages: [reply] } : { messages: [source] })
  const page = await dingtalkRead(commands, config, ref, 'dingtalk/source/parent', 20)
  expect(page.messages).toEqual([{ id: 'msg_parent', from: 'Bob', at: new Date('2026-09-11T12:00:00').toISOString(),
    text: 'done', bot: true, reply_to: 'msg_source' }])
  expect(dingtalkView({ messageId: 'msg_x', sender: null, senderId: 'ou_x', senderType: 'user', createTime: 'soon' }))
    .toMatchObject({ id: 'msg_x', from: 'ou_x', at: 'soon' })
})
it('rejects unrelated paths and cross-conversation reads before any request', async () => {
  const run = dws(() => ({ messages: [source] }))
  await expect(readDingtalk(commands, config, ref, 'dingtalk/other/thread', 20)).rejects.toThrow('source trigger')
  await expect(readDingtalk(commands, config, ref, 'dingtalk/source/message/cursor', 20)).rejects.toThrow('Use dingtalk')
  await expect(readDingtalk(commands, config, ref, 'dingtalk/source/around', 20)).rejects.toThrow('around')
  expect(run).not.toHaveBeenCalled()
  dws(() => ({ messages: [{ ...source, conversationId: 'oc_other' }] }))
  await expect(readDingtalk(commands, config, ref, 'dingtalk/source/message', 20)).rejects.toThrow('does not match')
  // The reference a Trigger publishes and the paths a model may read agree.
  expect(dingtalkReferences(ref)).toEqual({ skill: 'dsh-superagent-plus-dingtalk', message: 'dingtalk/source/message',
    root: 'dingtalk/source/root', parent: 'dingtalk/source/parent', thread: 'dingtalk/source/thread',
    around: 'dingtalk/source/around' })
  expect(dingtalkResource('dingtalk/source/thread/a%2Fb')).toEqual({ triggerId: 'source', section: 'thread', cursor: 'a/b' })
})
it('gives assessments the chat around a trigger when its message belongs to no topic', async () => {
  const trigger = dingtalkTrigger({ message_id: 'msg_source', conversation_id: 'oc_chat', create_time: '1757376000000' })!
  const plain = { ...source, threadId: null, quotedMessage: null }
  const at = Date.parse(trigger.at)
  const item = (n: number) => ({ messageId: `msg_${n}`, conversationId: 'oc_chat', sender: 'Alice', senderId: 'ou_alice',
    senderType: 'user', createTime: String(at + n * 1000), text: `message ${n}` })
  dws(args => args.includes('+chat-messages')
    ? { messages: [-1, 0].map(item), complete: true, hasMore: false }
    : { messages: [plain] })
  const context = dingtalkKind.threadContext!
  const page = await context.read(commands, trigger, 'thread', undefined, config)
  expect(page.status).toBe('chat_neighbours')
  expect(page.messages.map(message => message.id)).toEqual(['msg_0', 'msg_-1'])
  expect(context.messageId(trigger)).toBe('msg_source')
})
