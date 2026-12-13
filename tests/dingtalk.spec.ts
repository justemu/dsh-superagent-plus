import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Engine, key, type Assessor, type Executor, type OutboundMessage, type Trigger } from '../src/core/index.ts'
import { Store } from '../src/app/store.ts'
import { sourceContextOf, type SourceContextDeps } from '../src/app/source-context.ts'
import { SettingsSchema, settingsPolicy } from '../src/policy.ts'
import { Commands, commandError } from '../src/infra/commands.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { KV } from '../src/kv.ts'
import { useDingtalkConfig } from '../src/sources/dingtalk-cli.ts'
import { dingtalkLink, sendDingtalk, sentReceipts } from '../src/sources/dingtalk-channel.ts'
import { backfillChat, consumerRetry, ingest, refreshChatNames, runDingtalk, type EventChild, type SpawnConsumer }
  from '../src/sources/dingtalk-loops.ts'
import { DIRECT_EVENT, MENTION_EVENT, dingtalkRef, dingtalkTime, dingtalkTrigger, dingtalkTriggerId }
  from '../src/sources/dingtalk-trigger.ts'
import { apply as applyDingtalk, dingtalkKind } from '../src/sources/dingtalk.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { testDeployment } from './fixtures/deployment.ts'

const MEMBER = 'ou_alice'
const SELF = 'ou_self'
function host(overrides: Partial<SourceContextDeps> = {}, config: Record<string, unknown> = {}) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'dingtalk-')), 'db.sqlite'))
  store.saveSettings(SettingsSchema.parse({
    policy: { sources: { dingtalk: { allowed: [{ id: MEMBER, name: 'Alice' }], syncChat: 'oc_team' } } },
    eval: { mode: 'auto' },
    sources: { dingtalk: { enabled: true, config: { chats: [{ conversationId: 'oc_team', listen: 'mentions' },
      { conversationId: 'oc_observed', listen: 'all' }], directMessages: true, ...config } } },
  }))
  const board = new HealthBoard()
  const sources = new SourceRegistry(() => store.settings(), board)
  sources.register(dingtalkKind)
  const deployment = testDeployment()
  const assessor: Assessor = { request: vi.fn(async () => {}) }
  const executor: Executor = { start: vi.fn(async () => {}), deliver: vi.fn(async () => {}), stop: vi.fn(async () => {}) }
  const outbox = { send: () => {}, status: () => undefined, withdraw: () => {} }
  const engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources), assessor, executor, outbox })
  const commands = new Commands(() => deployment, {}, new AbortController().signal)
  const receive = vi.fn(async (trigger: Trigger) => { const result = engine.receive(trigger); engine.evaluateDue(); return result })
  const parts: SourceContextDeps = { store, engine, outbox: { send: message => { store.receipts.add(message) } }, commands, sources,
    deployment, ready: Promise.resolve(), configured: () => true, receive, ...overrides }
  const value = { ...parts, context: (kind: { kind: string; health: readonly string[] }) => sourceContextOf(parts, kind) }
  const ctx = sourceContextOf(parts, dingtalkKind)
  const health = overrides.sources ? healthOf.get(overrides.sources)!.all : board.all
  return { ...value, ctx, health, store, engine, commands, receive }
}
const healthOf = new WeakMap<SourceRegistry, HealthBoard>()
function emptyRegistry(): SourceRegistry {
  const board = new HealthBoard()
  const sources = new SourceRegistry(() => SettingsSchema.parse({}), board)
  healthOf.set(sources, board)
  return sources
}
/** Answers `dws` calls from a table of JSON payloads keyed by the subcommand that follows `chat` or `contact`. */
function dws(h: ReturnType<typeof host>, answer: (args: string[]) => unknown) {
  return vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => JSON.stringify(answer(args)))
}
const config = (fields: Record<string, unknown> = {}) => dingtalkKind.schema.parse({ cli: 'dws',
  chats: [{ conversationId: 'oc_team', listen: 'mentions' }, { conversationId: 'oc_observed', listen: 'all' }], ...fields })
const outbound = (id: string, address: Record<string, string>, text = 'done'): OutboundMessage =>
  ({ id, text, kind: 'reply', channel: { source: 'dingtalk', thread: `dingtalk:${address.conversationId}`, address } })
afterEach(() => { vi.restoreAllMocks(); sentReceipts.clear() })

describe('dingtalk source', () => {
  it('registers its kind and names on its health what setup still needs', async () => {
    const run = async (overrides: Partial<SourceContextDeps>) => {
      // The fixture's registry already holds the kind; this one starts empty so the plugin's registration shows.
      const value = host({ sources: emptyRegistry(), ...overrides })
      const disposers: (() => unknown)[] = []
      applyDingtalk({ orchestrator: value, effect: (effect: () => () => unknown) => { disposers.push(effect()) } } as never)
      await vi.waitFor(() => expect(value.health['dingtalk-history']).toBeDefined())
      const registered = value.sources.kind('dingtalk')
      const health = { ...value.health }
      for (const dispose of disposers) await dispose()
      return { ...value, registered, health }
    }
    const refused = await run({ configured: () => false })
    expect(refused.registered).toBe(dingtalkKind)
    expect(refused.health.dingtalk).toEqual({ state: 'paused', detail: 'Waiting for the deployment check', code: 'setupPending' })
    expect(refused.health['dingtalk-history']).toEqual({ state: 'paused', detail: 'Waiting for the deployment check', code: 'setupPending' })
    // Disposing unregisters the kind and releases its health entries.
    expect(refused.sources.kind('dingtalk')).toBeUndefined()
  })
  it('translates live events into triggers keyed by the message, with the topic of the message', () => {
    const trigger = dingtalkTrigger({ message_id: 'om_2', conversation_id: 'oc_1', sender: 'Alice', sender_open_dingtalk_id: MEMBER,
      content: 'hi', create_time: '1757376000000', type: MENTION_EVENT, quoted_message: { message_id: 'om_1' } },
      { human: true, threadId: 'thr_9' }, SELF)!
    expect(trigger).toMatchObject({ id: key('dingtalk', 'om_2'), source: 'dingtalk',
      threads: [{ source: 'dingtalk', id: 'oc_1:thr_9' }], actor: { source: 'dingtalk', id: MEMBER }, human: true,
      addressed: 'mention', at: '2025-09-09T00:00:00.000Z',
      channel: { source: 'dingtalk', address: { conversationId: 'oc_1', messageId: 'om_2', threadId: 'thr_9' } },
      meta: { conversationId: 'oc_1', messageId: 'om_2', direct: false, mentioned: true, threadId: 'thr_9', parentId: 'om_1' } })
    // The subscription that delivered the line decides how the message addresses the agent.
    expect(dingtalkTrigger({ message_id: 'om_3', conversation_id: 'oc_1', create_time: '1', type: DIRECT_EVENT })!.addressed).toBe('direct')
    expect(dingtalkTrigger({ message_id: 'om_4', conversation_id: 'oc_1', create_time: '1',
      type: 'user_im_message_receive_group_all' })).not.toHaveProperty('addressed')
    // Without a topic the message answers, a plain reply is its own thread, and a quoted one joins the message it answers.
    expect(dingtalkTrigger({ message_id: 'om_5', conversation_id: 'oc_1', create_time: '1' })!.threads[0]!.id).toBe('oc_1:om_5')
    expect(dingtalkTrigger({ message_id: 'om_6', conversation_id: 'oc_1', create_time: '1',
      quoted_message: { message_id: 'om_1' } })!.threads[0]!.id).toBe('oc_1:om_1')
    // The account's own messages produce no Trigger, by either id the paths report.
    expect(dingtalkTrigger({ message_id: 'om_7', conversation_id: 'oc_1', sender_open_dingtalk_id: SELF, create_time: '1' }, {}, SELF))
      .toBeUndefined()
    expect(dingtalkTrigger({ message_id: 'om_8', conversation_id: 'oc_1', create_time: '1' }, { senderId: SELF }, SELF)).toBeUndefined()
    // A sender the read paths report as a bot is not a person, and one they cannot classify stays one.
    expect(dingtalkTrigger({ message_id: 'om_9', conversation_id: 'oc_1', create_time: '1' }, { human: false })!.human).toBe(false)
    expect(dingtalkRef(trigger)).toEqual({ triggerId: trigger.id, conversationId: 'oc_1', messageId: 'om_2', at: trigger.at })
  })
  it('reads message times given as epoch milliseconds, epoch seconds or local times, and refuses others', () => {
    expect(dingtalkTime('1757376000000')).toBe('2025-09-09T00:00:00.000Z')
    expect(dingtalkTime('1757376000')).toBe('2025-09-09T00:00:00.000Z')
    expect(dingtalkTime('2026-09-11 12:00')).toBe(new Date(2026, 8, 11, 12, 0).toISOString())
    expect(() => dingtalkTime('soon')).toThrow('Unreadable DingTalk message time')
  })
  it('receives only the conversations it lists, with the cells their listening decides', () => {
    const scope = (meta: Record<string, unknown>) => dingtalkKind.scope!({ meta }, config())
    expect(scope({ conversationId: 'oc_team' })).toEqual({ listened: true, observed: false, row: 'oc_team' })
    expect(scope({ conversationId: 'oc_observed' })).toEqual({ listened: true, observed: true, row: 'oc_observed' })
    expect(scope({ conversationId: 'oc_elsewhere' })).toEqual({ listened: false, reason: 'chat_not_allowed' })
    expect(scope({ direct: true })).toEqual({ listened: true, observed: false, row: 'direct' })
    expect(scope({ direct: true, conversationId: 'oc_x' })).toEqual({ listened: true, observed: false, row: 'direct' })
    expect(dingtalkKind.scope!({ meta: { direct: true } }, config({ directMessages: false })))
      .toEqual({ listened: false, reason: 'direct_messages_not_allowed' })
    expect(scope({ conversationId: 'oc_elsewhere' })).toEqual({ listened: false, reason: 'chat_not_allowed' })
    expect(dingtalkKind.scope!({ meta: { conversationId: 'oc_elsewhere' } }, config({ otherChats: 'mentions' })))
      .toEqual({ listened: true, observed: false, row: 'other' })
    const rows = dingtalkKind.policy!.rows!({ chats: [{ conversationId: 'oc_team', listen: 'all' }],
      otherChats: 'mentions', directMessages: true })
    expect(rows).toEqual([
      { id: 'oc_team', label: 'oc_team', note: { zh: '全部消息', en: 'All' },
        cells: { listedUnaddressed: true, unlistedAddressed: true, unlistedUnaddressed: true } },
      { id: 'other', label: { zh: '其他群', en: 'Other chats' }, note: { zh: '仅 @', en: '@ only' },
        cells: { listedUnaddressed: false, unlistedAddressed: true, unlistedUnaddressed: false } },
      { id: 'direct', label: { zh: '私聊', en: 'Direct messages' }, note: { zh: '接收', en: 'Received' },
        cells: { listedUnaddressed: false, unlistedAddressed: true, unlistedUnaddressed: false } }])
  })
  it('takes in one chat window once, skips what it cannot read, and refuses a message of another chat', async () => {
    const h = host()
    const since = new Date(Date.now() - 60_000).toISOString()
    const message = (id: string, fields: Record<string, unknown> = {}) => ({ messageId: id, conversationId: 'oc_team',
      senderId: MEMBER, senderType: 'user', text: `hi ${id}`, createTime: String(Date.now()), ...fields })
    dws(h, args => args.includes('+chat-messages')
      ? { messages: [message('om_good'), { messageId: 'om_odd' }, message('om_time', { createTime: 'soon' }),
        message('om_self', { senderId: SELF }), message('om_bot', { senderType: 'bot' })], complete: true, hasMore: false }
      : { userId: SELF })
    const tally = { skipped: 0 }
    await backfillChat(h.ctx, config(), 'oc_team', false, since, new Date().toISOString(), new AbortController().signal, tally)
    // The unreadable time is counted and skipped; the account's own message is dropped; the rest become Triggers.
    expect(tally.skipped).toBe(2)
    expect(h.receive.mock.calls.map(([trigger]) => trigger.meta.messageId)).toEqual(['om_good', 'om_bot'])
    expect(h.receive.mock.calls.map(([trigger]) => trigger.human)).toEqual([true, false])
    // A page holding a message of another chat is refused whole, so the cursor cannot move past a wrong read.
    dws(h, () => ({ messages: [message('om_1', { conversationId: 'oc_other' })], complete: true, hasMore: false }))
    await expect(backfillChat(h.ctx, config(), 'oc_team', false, since, new Date().toISOString(), new AbortController().signal))
      .rejects.toThrow('outside the requested chat')
    // A window the CLI could not finish in full is refused too, and a message it cannot classify alone does not stop it.
    dws(h, () => ({ messages: [{ messageId: 'om_odd' }], complete: false, hasMore: false }))
    await expect(backfillChat(h.ctx, config(), 'oc_team', false, since, new Date().toISOString(), new AbortController().signal))
      .rejects.toThrow('incomplete chat history')
    h.store.close()
  })
  it('waits a second before restarting the event consumer after a run that stayed up for a minute, and backs off otherwise', () => {
    expect(consumerRetry(undefined, 0)).toBe(1000)
    expect(consumerRetry(1000, 500)).toBe(2000)
    expect(consumerRetry(32_000, 500)).toBe(60_000)
    expect(consumerRetry(60_000, 120_000)).toBe(1000)
  })
  it('syncs its part of the Policy from the sync chat: people who left are removed, names follow the chat, new people are appended', async () => {
    const h = host()
    const withSignal = vi.spyOn(h.commands, 'withSignal').mockReturnValue(h.commands)
    dws(h, () => ({ buckets: { users: [{ openDingTalkId: 'ou_carol', name: 'Carol' }, { openDingTalkId: MEMBER, name: 'Alice Li' }] },
      complete: true, hasMore: false, failures: [] }))
    const sync = dingtalkKind.policy!.sync!
    expect(sync.ready({ allowed: [] })).toBe(false)
    const signal = new AbortController().signal
    expect(await sync.run(h, { allowed: [{ id: MEMBER, name: 'Alice' }, { id: 'ou_bob', name: 'Bob' }], syncChat: 'oc_team' }, signal))
      .toEqual({ allowed: [{ id: MEMBER, name: 'Alice Li' }, { id: 'ou_carol', name: 'Carol' }], syncChat: 'oc_team' })
    expect(withSignal).toHaveBeenCalledWith(signal)
    dws(h, () => ({ buckets: { users: [] }, complete: false, hasMore: true, failures: [] }))
    await expect(sync.run(h, { allowed: [], syncChat: 'oc_team' }, new AbortController().signal))
      .rejects.toThrow('incomplete member list')
    h.store.close()
  })
  it('declares the execution environment of a DingTalk ticket and empty values for another Source', () => {
    const environment = dingtalkKind.environment!
    expect(environment.variables.map(variable => variable.key))
      .toEqual(['DSH_SUPERAGENT_DINGTALK_IDENTITY', 'DSH_SUPERAGENT_DINGTALK_CHAT', 'DSH_SUPERAGENT_DINGTALK_DWS',
        'DSH_SUPERAGENT_DINGTALK_CONFIG_DIR'])
    const deployment = testDeployment()
    const trigger = dingtalkTrigger({ message_id: 'om_1', conversation_id: 'oc_team', create_time: '1' })!
    expect(environment.values({ deployment, config: config({ profile: 'corp:user', configDir: 'C:/dws-agent' }), trigger }))
      .toEqual({ DSH_SUPERAGENT_DINGTALK_IDENTITY: 'corp:user', DSH_SUPERAGENT_DINGTALK_CHAT: 'oc_team',
        DSH_SUPERAGENT_DINGTALK_DWS: 'dws', DSH_SUPERAGENT_DINGTALK_CONFIG_DIR: 'C:/dws-agent' })
    expect(environment.values({ deployment, config: config(), trigger: undefined }))
      .toEqual({ DSH_SUPERAGENT_DINGTALK_IDENTITY: '', DSH_SUPERAGENT_DINGTALK_CHAT: '',
        DSH_SUPERAGENT_DINGTALK_DWS: '', DSH_SUPERAGENT_DINGTALK_CONFIG_DIR: '' })
  })
  it('refreshes the names of the joined chats, and reads a message id out of a query', async () => {
    const h = host()
    dws(h, args => args[1] === '+my-groups'
      ? { groups: [{ openConversationId: 'oc_team', name: '项目群' }, { conversationId: 'oc_obs', title: '观察群' },
        { openConversationId: 'oc_unnamed' }], complete: true, hasMore: false }
      : { messages: [], complete: true, hasMore: false })
    expect(await refreshChatNames(h.ctx)).toEqual({ oc_team: '项目群', oc_obs: '观察群' })
    expect(h.store.get(KV.sources.labels('dingtalk'))).toEqual({ oc_team: '项目群', oc_obs: '观察群' })
    expect(dingtalkKind.find!('see om_ABC123def456 and abc123')).toEqual({ threads: [], terms: ['om_ABC123def456'] })
    const quoted = dingtalkTrigger({ message_id: 'om_1', conversation_id: 'oc_team', create_time: '1',
      quoted_message: { message_id: 'om_parent' } })!
    expect(dingtalkKind.repliesTo!(quoted)).toBe(key('dingtalk', 'om_parent'))
    expect(dingtalkKind.repliesTo!(dingtalkTrigger({ message_id: 'om_2', conversation_id: 'oc_team', create_time: '1' })!))
      .toBeUndefined()
    h.store.close()
  })
})

describe('dingtalk channel', () => {
  it('replies under the source message: into a topic, in a direct chat, and under a plain group message', async () => {
    const h = host()
    useDingtalkConfig(config())
    const run = dws(h, () => ({ messageId: 'out' }))
    expect(await sendDingtalk(h.ctx, outbound('msg1', { conversationId: 'oc_team', messageId: 'om_1', threadId: 'thr_1' })))
      .toBe('sent')
    expect(run.mock.lastCall![1]).toEqual(['chat', 'thread', 'reply', '--conversation-id', 'thr_1', '--content', 'done',
      '--idempotency-key', 'msg1'])
    expect(await sendDingtalk(h.ctx, outbound('msg2', { conversationId: 'oc_dm', messageId: 'om_2', direct: 'true' }))).toBe('sent')
    expect(run.mock.lastCall![1]).toEqual(['chat', '+messages-reply', '--message-id', 'om_2', '--content', 'done',
      '--idempotency-key', 'msg2', '--yes'])
    expect(await sendDingtalk(h.ctx, outbound('msg3', { conversationId: 'oc_team', messageId: 'om_3' }))).toBe('sent')
    expect(run.mock.lastCall![1]).toEqual(['chat', '+messages-reply', '--message-id', 'om_3', '--content', 'done',
      '--reply-in-thread', '--create-thread', '--idempotency-key', 'msg3', '--yes'])
    await expect(sendDingtalk(h.ctx, { ...outbound('msg4', { conversationId: 'oc_team' }) })).rejects.toThrow('reply target')
    h.store.close()
  })
  it('answers gone only for an explicit refusal of the source message, and retries anything else', async () => {
    const h = host()
    useDingtalkConfig(config())
    const address = { conversationId: 'oc_team', messageId: 'om_1' }
    vi.spyOn(Commands.prototype, 'run').mockRejectedValue(commandError({ stderr: JSON.stringify({ error: { code: 7,
      message: '源消息已撤回，无法回复' } }) }))
    expect(await sendDingtalk(h.ctx, outbound('msg1', address))).toBe('gone')
    // A failure that may succeed later is thrown, so the Outbox retries it under the same idempotency key.
    vi.spyOn(Commands.prototype, 'run').mockRejectedValue(commandError({ stderr: JSON.stringify({ error: { code: 5,
      message: '网络超时，请重试' } }), code: 1 }))
    await expect(sendDingtalk(h.ctx, outbound('msg2', address))).rejects.toThrow('网络超时')
    vi.spyOn(Commands.prototype, 'run').mockRejectedValue(new Error('the robot code is unknown'))
    await expect(sendDingtalk(h.ctx, outbound('msg3', address))).rejects.toThrow('robot code')
    h.store.close()
  })
  it('keeps a local receipt for the robot route, which the remote side cannot repeat for us', async () => {
    const h = host()
    useDingtalkConfig(config({ identity: 'robot', robotCode: 'rc_1' }))
    const run = dws(h, () => ({ messageId: 'out' }))
    const message = outbound('msg1', { conversationId: 'oc_team', messageId: 'om_1' })
    expect(await sendDingtalk(h.ctx, message)).toBe('sent')
    expect(run.mock.lastCall![1]).toEqual(['chat', '+messages-send', '--as', 'bot', '--robot-code', 'rc_1', '--group',
      'oc_team', '--markdown', 'done', '--yes'])
    expect(await sendDingtalk(h.ctx, message)).toBe('sent')
    expect(run).toHaveBeenCalledTimes(1)
    useDingtalkConfig(config({ identity: 'robot' }))
    await expect(sendDingtalk(h.ctx, { ...message, id: 'msg2' })).rejects.toThrow('robot code')
    h.store.close()
  })
  it('labels a conversation without inventing a link, and names the Trigger whose own link is preferred', () => {
    expect(dingtalkLink({ conversationId: 'oc_team', messageId: 'om_1' }, {}))
      .toEqual({ url: '', label: { zh: '钉钉会话 oc_team', en: 'DingTalk conversation oc_team' }, triggerId: dingtalkTriggerId('om_1') })
  })
})

/** A scripted `dws event consume` child: the test writes its output and observes the signal it was stopped with. */
class FakeChild extends EventEmitter implements EventChild {
  stdin = { end: vi.fn() }
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  killed: NodeJS.Signals | undefined
  kill(signal: NodeJS.Signals) { this.killed = signal; setImmediate(() => this.emit('close', null, signal)) }
}
describe('dingtalk event consumer', () => {
  let controller: AbortController
  let running: Promise<unknown> | undefined
  const until = { timeout: 10_000 }
  beforeEach(() => { controller = new AbortController() })
  afterEach(async () => { controller.abort(); await running; running = undefined; vi.useRealTimers() })
  /** A Source whose event stream runs under a scripted child, with the reads the consumer enriches through answered. */
  function consumerSource(config: Record<string, unknown> = {}) {
    const h = host({}, { listenMode: 'events', ...config })
    dws(h, args => args[1] === '+messages-mget'
      ? { messages: [{ messageId: 'om_1', conversationId: 'oc_team', senderId: MEMBER, senderType: 'user', text: 'fix it',
        createTime: String(Date.now()), threadId: 'thr_1' }] }
      : args[1] === '+me' ? { userId: SELF }
        : { messages: [], complete: true, hasMore: false })
    return h
  }
  const event = (id: string, type = MENTION_EVENT, conversation = 'oc_team') => JSON.stringify({ message_id: id,
    conversation_id: conversation, sender: 'Alice', sender_open_dingtalk_id: MEMBER, content: 'fix it',
    create_time: String(Date.now()), type })
  it('takes in the event lines it reads, enriches them, and reports a malformed line without stopping', async () => {
    const child = new FakeChild()
    const spawn = vi.fn(() => child)
    const h = consumerSource()
    running = runDingtalk(h.ctx, controller.signal, spawn as SpawnConsumer)
    child.stderr.write('[event] ready event_count=2 bus_pid=1\n')
    await vi.waitFor(() => expect(h.health.dingtalk).toMatchObject({ state: 'ready', detail: 'Listening for DingTalk events' }), until)
    child.stdout.write(`${event('om_1')}\nnot json\n${event('om_2', DIRECT_EVENT, 'oc_dm')}\n`)
    await vi.waitFor(() => expect(h.store.triggers.get(dingtalkTriggerId('om_2'))).toBeDefined(), until)
    // The mention is addressed and carries what `+messages-mget` added; the direct message addresses the agent directly.
    expect(h.store.triggers.get(dingtalkTriggerId('om_1'))).toMatchObject({ addressed: 'mention', human: true,
      threads: [{ source: 'dingtalk', id: 'oc_team:thr_1' }], meta: { direct: false, threadId: 'thr_1' } })
    expect(h.store.triggers.get(dingtalkTriggerId('om_2'))).toMatchObject({ addressed: 'direct', meta: { direct: true } })
    expect(h.health.dingtalk).toMatchObject({ state: 'error', detail: expect.stringContaining('JSON') })
    // Each conversation the events named is known as direct or not, so recovery reads the direct ones too.
    expect(h.store.get(KV.dingtalk.chats)).toEqual({ oc_team: false, oc_dm: true })
    controller.abort(); await running; h.store.close()
  }, 20_000)
  it('drops the events it reads once the Source is off', async () => {
    const child = new FakeChild()
    const h = consumerSource()
    running = runDingtalk(h.ctx, controller.signal, (() => child) as SpawnConsumer)
    child.stderr.write('[event] ready event_count=1 bus_pid=1\n')
    await vi.waitFor(() => expect(h.health.dingtalk).toMatchObject({ state: 'ready' }), until)
    h.store.saveSettings(SettingsSchema.parse({ policy: h.store.settings().policy, eval: { mode: 'auto' },
      sources: { dingtalk: { enabled: false, config: {} } } }))
    child.stdout.write(`${event('om_9')}\n`)
    await vi.waitFor(() => expect(h.health.dingtalk).toMatchObject({ state: 'paused', code: 'sourceOff' }), until)
    expect(h.store.triggers.get(dingtalkTriggerId('om_9'))).toBeUndefined()
    controller.abort(); await running; h.store.close()
  }, 20_000)
  it('reports an error when the consumer is not ready within 45 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const child = new FakeChild()
    const h = consumerSource()
    const spawn = vi.fn(() => child)
    running = runDingtalk(h.ctx, controller.signal, spawn as SpawnConsumer)
    // One turn of the loop runs before its ready timeout is armed.
    await new Promise(resolve => setImmediate(resolve))
    expect(spawn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(45_000)
    // The stop it triggers closes the child on a real turn of the event loop, which rejects the consumer.
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(child.killed).toBe('SIGTERM')
    expect(h.health.dingtalk).toMatchObject({ state: 'error',
      detail: expect.stringContaining('did not become ready within 45 seconds') })
    controller.abort(); await running; h.store.close()
  }, 20_000)
  it('starts the consumer again after it exits, and is ready once the next run listens', async () => {
    const first = new FakeChild(), second = new FakeChild()
    let made = 0
    const spawn = vi.fn(() => (++made === 1 ? first : second))
    const h = consumerSource()
    running = runDingtalk(h.ctx, controller.signal, spawn as SpawnConsumer)
    first.stderr.write('[event] ready event_key=user_im_message_receive_at bus_pid=1 subscribe_id=s1\n')
    await vi.waitFor(() => expect(h.health.dingtalk).toMatchObject({ state: 'ready' }), until)
    first.emit('close', 1, null)
    await vi.waitFor(() => expect(h.health.dingtalk).toMatchObject({ state: 'error',
      detail: expect.stringContaining('exited (1, ready=true)') }), until)
    // The first restart waits a second.
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2), { timeout: 10_000 })
    second.stderr.write('[event] ready event_count=2 bus_pid=2\n')
    await vi.waitFor(() => expect(h.health.dingtalk).toMatchObject({ state: 'ready' }), until)
    controller.abort(); await running; h.store.close()
  }, 20_000)
  it('opens no connection while the Source polls or runs as a robot', async () => {
    const spawn = vi.fn()
    const polling = consumerSource({ listenMode: 'poll' })
    running = runDingtalk(polling.ctx, controller.signal, spawn as SpawnConsumer)
    await vi.waitFor(() => expect(polling.health.dingtalk).toMatchObject({ state: 'paused',
      detail: 'Event stream off; messages arrive with the polling loops' }), until)
    controller.abort(); await running
    polling.store.close()
    const robot = consumerSource({ identity: 'robot', robotCode: 'rc_1' })
    const robotRun = new AbortController()
    running = runDingtalk(robot.ctx, robotRun.signal, spawn as SpawnConsumer)
    await vi.waitFor(() => expect(robot.health.dingtalk).toMatchObject({ state: 'paused' }), until)
    expect(spawn).not.toHaveBeenCalled()
    robotRun.abort(); await running
    robot.store.close()
  }, 20_000)
  it('ingests one event line through the Engine without a process', async () => {
    const h = consumerSource()
    await ingest(h.ctx, event('om_1'))
    expect(h.receive.mock.calls[0]![0]).toMatchObject({ id: key('dingtalk', 'om_1'), addressed: 'mention' })
    // A line the Source cannot read fails that line alone and reports it.
    await expect(ingest(h.ctx, 'not json')).rejects.toThrow()
    h.store.close()
  })
})
