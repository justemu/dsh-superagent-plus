/** DingTalk background loops: the live event stream consumer, chat history backfill and polling of subscribed topics. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { threadKey, type Thread, type Trigger } from '../core/index.ts'
import { validItems, type Tally } from '../infra/commands.ts'
import { KV } from '../kv.ts'
import { dws, useDingtalkConfig } from './dingtalk-cli.ts'
import { DIRECT_EVENT, MENTION_EVENT, DingtalkEventSchema, DingtalkMessageSchema, DingtalkPageSchema, dingtalkHuman,
  dingtalkRef, dingtalkTrigger, historyEvent, pageMessages, pageToken, SOURCE, type DingtalkEvent,
  type DingtalkEnrichment, type DingtalkPage, type DingtalkRef } from './dingtalk-trigger.ts'
import { health, type SourceContext } from './host.ts'
import { cursorAt, polled, pollThreads as pollEach } from './poll.ts'
import type { DingtalkConfig } from './dingtalk.ts'

/** The consumer process the event stream drives; tests substitute a scripted child for `node:child_process.spawn`. */
export interface EventChild {
  stdin: { end(): void } | null
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  kill(signal: NodeJS.Signals): void
  once(event: 'error' | 'close', listener: (...args: any[]) => void): unknown
}
/** Starts one `dws event consume` process with the environment its configuration directory needs. */
export type SpawnConsumer = (command: string, args: string[], env: NodeJS.ProcessEnv) => EventChild
const spawnConsumer: SpawnConsumer = (command, args, env) => spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env })

/** Runs every loop of the Source; a failure that escapes one becomes its health entry instead of an unhandled rejection. */
export const runDingtalk = (ctx: SourceContext, signal: AbortSignal, spawnImpl: SpawnConsumer = spawnConsumer): Promise<unknown> =>
  Promise.allSettled([watch(ctx, signal, spawnImpl), backfillLoop(ctx, signal), chatNamesLoop(ctx, signal)]).then(results => {
    const failed = results.find(result => result.status === 'rejected')
    if (failed && failed.status === 'rejected' && !signal.aborted) {
      ctx.report('dingtalk', { state: 'error', detail: String(failed.reason) })
    }
    return results
  })
const enabled = (ctx: SourceContext): DingtalkConfig | undefined => ctx.config<DingtalkConfig>(SOURCE)
/** Whether the event stream should run for this configuration: a degraded deployment and a polling deployment both wait. */
const streaming = (config: DingtalkConfig): boolean => config.listenMode === 'events' && config.identity === 'user'
function available(ctx: SourceContext): boolean {
  if (ctx.configured()) return true
  ctx.report('dingtalk', ctx.problem ? { state: 'paused', detail: ctx.problem.detail } : health('paused', 'setupPending'))
  return false
}
/** Waits before restarting the event consumer: 1s after a run that stayed up for a minute, otherwise doubling to 60s. */
export const consumerRetry = (previous: number | undefined, ranMs: number): number =>
  previous === undefined || ranMs >= 60_000 ? 1000 : Math.min(previous * 2, 60_000)

async function receive(ctx: SourceContext, trigger: Trigger): Promise<void> {
  await ctx.receive(trigger)
  const conversationId = String(trigger.meta.conversationId ?? '')
  if (!conversationId) return
  const name = ctx.state.get(KV.sources.labels(SOURCE))?.[conversationId] ?? conversationId
  const chat = trigger.meta.direct === true ? { value: { zh: '私聊', en: 'Direct message' } } : { value: name }
  for (const ref of trigger.threads) ctx.threads.describe(threadKey(ref), { facts: { chat } })
}

/** One joined chat as `+my-groups` projects it; which names the projection gives the id and the title is a verification item. */
const GroupSchema = z.looseObject({
  openConversationId: z.string().nullish(), conversationId: z.string().nullish(), id: z.string().nullish(),
  name: z.string().nullish(), title: z.string().nullish(), groupName: z.string().nullish(),
})
/** Refreshes the map of joined chats (`openConversationId -> name`); throws on failure so the stored list stays intact. */
export async function refreshChatNames(ctx: SourceContext, signal?: AbortSignal): Promise<Record<string, string>> {
  const config = ctx.config<DingtalkConfig>(SOURCE)
  if (!config) throw new Error('The DingTalk Source is off')
  const page = z.looseObject({ groups: z.array(z.unknown()).nullish() })
    .parse(await dws(ctx, config, ['chat', '+my-groups', '--page-all', '--page-limit', '500'], signal))
  const names: Record<string, string> = {}
  for (const group of validItems(GroupSchema, page.groups ?? [])) {
    const id = group.openConversationId ?? group.conversationId ?? group.id
    const name = group.name ?? group.title ?? group.groupName
    if (id && name) names[id] = name
  }
  ctx.state.set(KV.sources.labels(SOURCE), names)
  return names
}
/** Rereads the chat list every minute independently of history recovery, whose rounds can take much longer. */
async function chatNamesLoop(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  await ctx.ready
  if (!available(ctx)) return
  while (!signal.aborted) {
    if (enabled(ctx)) {
      try { await refreshChatNames(ctx, signal) }
      catch { /* Names are a display aid; the stored list stays until a later read succeeds. */ }
    }
    await delay(60_000, undefined, { signal }).catch(() => {})
  }
}

/** Runs the live event consumer only while the Source listens to events; turning it off stops the consumer within five seconds. */
export async function watch(ctx: SourceContext, signal: AbortSignal, spawnImpl: SpawnConsumer = spawnConsumer): Promise<void> {
  await ctx.ready
  if (!available(ctx)) return
  let retry: number | undefined
  while (!signal.aborted) {
    const config = enabled(ctx)
    if (!config || !streaming(config)) {
      ctx.report('dingtalk', config
        ? { state: 'paused', detail: 'Event stream off; messages arrive with the polling loops' }
        : health('paused', 'sourceOff'))
      await delay(5000, undefined, { signal }).catch(() => {})
      continue
    }
    useDingtalkConfig(config)
    const running = new AbortController()
    const check = setInterval(() => { const now = enabled(ctx); if (!now || !streaming(now)) running.abort() }, 5000)
    const stop = () => running.abort()
    signal.addEventListener('abort', stop, { once: true })
    const began = Date.now()
    try { await consume(ctx, running.signal, spawnImpl) }
    catch (error) { if (!running.signal.aborted) ctx.report('dingtalk', { state: 'error', detail: String(error) }) }
    finally { clearInterval(check); signal.removeEventListener('abort', stop) }
    if (running.signal.aborted) continue
    retry = consumerRetry(retry, Date.now() - began)
    await delay(retry, undefined, { signal }).catch(() => {})
  }
}

/**
 * Consumes `dws event consume` until the Source stops: the account's mentions and, for a Source that receives them, its
 * direct messages. The two subscriptions need no target flags, so one process holds them; every line names its own
 * subscription in `type`.
 */
async function consume(ctx: SourceContext, signal: AbortSignal, spawnImpl: SpawnConsumer): Promise<void> {
  const config = enabled(ctx)
  if (!config) return
  const args = ['event', 'consume', MENTION_EVENT, ...(config.directMessages ? [DIRECT_EVENT] : []),
    '--flatten', '-f', 'ndjson', ...(config.profile ? ['--profile', config.profile] : [])]
  const env: NodeJS.ProcessEnv = { ...process.env, ...config.configDir ? { DWS_CONFIG_DIR: config.configDir } : {} }
  const child = spawnImpl(config.cli, args, env)
  if (!child.stdout || !child.stderr) throw new Error('The DingTalk event consumer did not open its output streams')
  const stdout = createInterface({ input: child.stdout }); const stderr = createInterface({ input: child.stderr })
  let chain = Promise.resolve(); let diagnostic = ''; let ready = false
  const stop = (): void => { child.stdin?.end(); child.kill('SIGTERM') }
  signal.addEventListener('abort', stop, { once: true })
  const timeout = setTimeout(() => { diagnostic = 'DingTalk event consumer did not become ready within 45 seconds'; stop() }, 45_000)
  stderr.on('line', (line: string) => {
    diagnostic = line.slice(0, 4000)
    if (line.startsWith('[event] ready')) {
      ready = true; clearTimeout(timeout)
      ctx.report('dingtalk', { state: 'ready', detail: 'Listening for DingTalk events', at: new Date().toISOString() })
    } else if (/WARN|drop|error/i.test(line)) ctx.report('dingtalk', { state: 'error', detail: diagnostic })
  })
  stdout.on('line', (line: string) => {
    chain = chain.then(async () => {
      if (line.length > 1_048_576) throw new Error('DingTalk event exceeds 1 MiB')
      await ingest(ctx, line)
    }).catch(error => { ctx.report('dingtalk', { state: 'error', detail: String(error) }) })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('error', (error: Error) => reject(error))
      const exited = (code: number | null) => new Error(`DingTalk event consumer exited (${code}, ready=${ready}): ${diagnostic}`)
      child.once('close', (code: number | null) => signal.aborted ? resolve() : reject(exited(code)))
    })
  } finally { clearTimeout(timeout); signal.removeEventListener('abort', stop); stdout.close(); stderr.close(); await chain }
}

/** Reads the account's own id once per configuration, so the Source drops the messages it sent itself. */
let own: { key: string; id: string } | undefined
async function ownId(ctx: SourceContext, config: DingtalkConfig): Promise<string> {
  const key = `${config.cli}|${config.configDir}|${config.profile}`
  if (own?.key === key) return own.id
  try {
    const me = z.looseObject({ userId: z.string().nullish(), openDingTalkId: z.string().nullish() })
      .parse(await dws(ctx, config, ['contact', '+me']))
    const id = me.openDingTalkId ?? me.userId ?? ''
    own = { key, id }
    return id
  } catch { return '' /* The account may not be reachable; its own messages then pass the gate as any sender would. */ }
}
/**
 * Reads the message an event names to learn its sender kind, topic and text, which the event payload omits. A failure
 * leaves the event as it arrived, because a message that arrived must not be lost to a lookup.
 */
async function enrich(ctx: SourceContext, config: DingtalkConfig, event: DingtalkEvent): Promise<DingtalkEnrichment> {
  try {
    const page = DingtalkPageSchema.parse(await dws(ctx, config, ['chat', '+messages-mget', '--msg-ids', event.message_id,
      '--no-reactions', '--no-threads']))
    const message = validItems(DingtalkMessageSchema, pageMessages(page)).find(item => item.messageId === event.message_id)
    if (!message) return {}
    return { human: dingtalkHuman(message.senderType), senderId: message.senderId ?? '', text: message.text ?? '',
      threadId: message.threadId ?? undefined, parentId: message.quotedMessage?.messageId }
  } catch { return {} }
}

/** Translates one flattened event line into a Trigger and hands it to the Engine; a malformed line fails that line alone. */
export async function ingest(ctx: SourceContext, line: string): Promise<void> {
  const config = enabled(ctx)
  // Events already read while the Source is off are dropped; the consumer stops shortly after.
  if (!config) return
  const event = DingtalkEventSchema.parse(JSON.parse(line))
  const enrichment = await enrich(ctx, config, event)
  const trigger = dingtalkTrigger(event, enrichment, await ownId(ctx, config))
  if (!trigger) return
  await receive(ctx, trigger)
  const chats = ctx.state.get(KV.dingtalk.chats) ?? {}
  chats[String(trigger.meta.conversationId)] = trigger.meta.direct === true
  ctx.state.set(KV.dingtalk.chats, chats)
}

/** Reads one chat's messages between two times before the caller advances its cursor; unreadable items are counted and skipped. */
export async function backfillChat(ctx: SourceContext, config: DingtalkConfig, conversationId: string, direct: boolean,
  since: string, until: string, signal: AbortSignal, tally: Tally = { skipped: 0 }): Promise<void> {
  const page = DingtalkPageSchema.parse(await dws(ctx, config, ['chat', '+chat-messages', '--group', conversationId,
    '--start', since, '--end', until, '--order', 'asc', '--page-all', '--page-limit', '500', '--no-reactions'], signal))
  // The cursor moves only when the whole window arrived; a bounded read leaves it where it was and is read again.
  if (page.complete === false || page.hasMore === true) throw new Error('DingTalk returned an incomplete chat history')
  const self = await ownId(ctx, config)
  for (const message of validItems(DingtalkMessageSchema, pageMessages(page), tally)) {
    if (signal.aborted) throw signal.reason
    if (message.conversationId && message.conversationId !== conversationId) {
      throw new Error('DingTalk history returned a message outside the requested chat')
    }
    if (self && message.senderId === self) continue
    let trigger: Trigger | undefined
    try {
      trigger = dingtalkTrigger(historyEvent(message, direct, conversationId), { human: dingtalkHuman(message.senderType),
        senderId: message.senderId ?? '', threadId: message.threadId ?? undefined,
        parentId: message.quotedMessage?.messageId, direct })
    } catch { tally.skipped += 1; continue /* One unreadable message must not hold the cursor back. */ }
    if (trigger) await receive(ctx, trigger)
  }
}
async function backfillLoop(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  await ctx.ready
  if (!available(ctx)) { ctx.report('dingtalk-history', health('paused', 'setupPending')); return }
  while (!signal.aborted) {
    const config = enabled(ctx)
    if (!config) {
      ctx.report('dingtalk-history', health('paused', 'sourceOff'))
      await delay(60_000, undefined, { signal }).catch(() => {})
      continue
    }
    useDingtalkConfig(config)
    const seen = ctx.state.get(KV.dingtalk.chats) ?? {}
    const known = Object.entries(seen).filter(([, direct]) => direct && config.directMessages)
    const chats = { ...Object.fromEntries(config.chats.map(chat => [chat.conversationId, false])), ...Object.fromEntries(known) }
    const errors: string[] = []
    const tally = { skipped: 0 }
    for (const [conversationId, direct] of Object.entries(chats)) {
      if (signal.aborted) break
      const started = new Date().toISOString()
      const cursorKey = KV.dingtalk.history(conversationId)
      const since = ctx.state.get(cursorKey)
      if (since === undefined) { ctx.state.set(cursorKey, started); continue }
      try {
        await backfillChat(ctx, config, conversationId, direct, since, started, signal, tally)
        if (!signal.aborted) ctx.state.set(cursorKey, cursorAt(started))
      } catch (error) { if (!signal.aborted) errors.push(`${conversationId}: ${String(error)}`) }
    }
    await pollThreads(ctx, signal, tally)
    const skipped = tally.skipped ? `; ${tally.skipped} unreadable messages skipped` : ''
    if (!signal.aborted) ctx.report('dingtalk-history', errors.length
      ? { state: 'error', detail: errors.join('\n') }
      : { state: 'ready', detail: `Configured chats and known direct chats recovered${skipped}`, at: new Date().toISOString() })
    // A polling deployment, and the robot route without an event stream, read at their own interval; an event stream only
    // needs the slower recovery of what it missed.
    const wait = config.listenMode === 'poll' || config.identity === 'robot' ? config.pollSeconds * 1000 : 60_000
    await delay(wait, undefined, { signal }).catch(() => {})
  }
}

/** Resolves the retained source message of a subscribed thread, which the poll reads replies under. */
export function threadRef(ctx: SourceContext, thread: Thread): DingtalkRef | undefined {
  const meta = thread.meta as { sourceTriggerId?: string; conversationId?: string; messageId?: string }
  if (meta.conversationId && meta.messageId && meta.sourceTriggerId) {
    return { triggerId: meta.sourceTriggerId, conversationId: meta.conversationId, messageId: meta.messageId }
  }
  const trigger = ctx.triggers.latest(thread.key)
  return trigger ? dingtalkRef(trigger) : undefined
}
/** Polls the subscribed Threads of the Source within the polling horizon, so replies the events missed still arrive. */
export async function pollThreads(ctx: SourceContext, signal?: AbortSignal, tally?: Tally): Promise<void> {
  await pollEach(ctx, SOURCE, () => !!signal?.aborted, thread => pollThread(ctx, thread, signal, tally))
}
async function pollThread(ctx: SourceContext, thread: Thread, signal?: AbortSignal, tally?: Tally): Promise<void> {
  const config = enabled(ctx)
  // The Source was turned off; the next round polls again.
  if (!config) return
  const ref = threadRef(ctx, thread)
  if (!ref) throw new Error('Subscribed thread has no retained source message')
  const checkpoint = KV.dingtalk.seen(thread.key)
  const known = new Set(ctx.state.get(checkpoint) ?? [])
  const initialized = ctx.state.get(KV.dingtalk.initialized(thread.key))
  const threadId = typeof thread.meta.threadId === 'string' ? thread.meta.threadId : undefined
  const since = Date.parse(thread.createdAt)
  if (!initialized) {
    // Mark what the thread already answered on its first poll so its history is not ingested as new triggers.
    known.add(ref.messageId)
    if (typeof thread.meta.parentId === 'string') known.add(thread.meta.parentId)
    known.add(thread.ref.id.slice(thread.ref.id.indexOf(':') + 1))
    ctx.state.set(checkpoint, [...known])
  }
  const direct = ctx.state.get(KV.dingtalk.chats)?.[ref.conversationId] === true
  let token: string | undefined
  const pages = new Set<string>()
  for (let round = 0; round < 10 && !signal?.aborted; round++) {
    const args = ['chat', '+thread-replies', ...(threadId ? ['--group', ref.conversationId, '--thread-id', threadId]
      : ['--message-id', ref.messageId]), '--order', 'desc', '--page-size', String(config.readPageSize),
      '--no-reactions', ...token ? ['--page-token', token] : []]
    const page = DingtalkPageSchema.parse(await dws(ctx, config, args, signal))
    const messages = validItems(DingtalkMessageSchema, pageMessages(page), tally)
    const encounteredKnown = messages.some(message => known.has(message.messageId))
    for (const message of messages.filter(item => !known.has(item.messageId)).reverse()) {
      if (signal?.aborted) return
      let trigger: Trigger | undefined
      try {
        trigger = dingtalkTrigger(historyEvent(message, direct, ref.conversationId), { human: dingtalkHuman(message.senderType),
          senderId: message.senderId ?? '', threadId: message.threadId ?? undefined,
          parentId: message.quotedMessage?.messageId, direct })
      } catch { if (tally) tally.skipped += 1; continue }
      // Ignore messages older than the thread's subscription on the initial poll.
      if (!trigger || (!initialized && Date.parse(trigger.at) < since)) continue
      await receive(ctx, trigger)
    }
    for (const message of messages) known.add(message.messageId)
    ctx.state.set(checkpoint, [...known])
    const next = pageToken(page)
    if ((initialized && encounteredKnown) || !next || pages.has(next)) break
    pages.add(next)
    token = next
  }
  ctx.state.set(KV.dingtalk.initialized(thread.key), true)
}
