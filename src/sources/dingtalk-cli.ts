/**
 * Transport for the DingTalk Source's `dws` CLI: the dedicated configuration directory the account logs in under, the
 * configuration the Channel sends with, and the JSON parsing every read and write shares.
 */
import { Commands } from '../infra/commands.ts'
import type { SourceContext } from './host.ts'
import type { DingtalkConfig } from './dingtalk.ts'

/**
 * The configuration the Channel sends under. `channel.allowed` records it immediately before every send, because the Outbox
 * asks `allowed` first, and every loop round refreshes it, so a send always runs the CLI with the configuration in force.
 * The Channel interface carries only `commands`, which is why the configuration reaches it this way.
 */
let current: DingtalkConfig | undefined
/** Records the Source configuration the loops and the Channel check run under. */
export const useDingtalkConfig = (config: DingtalkConfig): void => { current = config }
/** The recorded configuration; throws before the first round or check has run, which the Outbox's `allowed` check prevents. */
export function currentDingtalkConfig(): DingtalkConfig {
  if (!current) throw new Error('The DingTalk Source has no configuration to send under')
  return current
}
/**
 * `dws` under the Source's dedicated configuration directory. `Commands` takes its environment when it is constructed, so a
 * non-empty `configDir` needs its own instance; without one the caller's commands, and their abort signal, are reused. The
 * new instance has no signal of its own, so its calls end with the command timeout instead of with the application's stop.
 */
export function dwsCommands(host: Pick<SourceContext, 'commands'>, config: DingtalkConfig, signal?: AbortSignal): Commands {
  const base = config.configDir
    ? new Commands(() => host.commands.deployment, { DWS_CONFIG_DIR: config.configDir }, new AbortController().signal)
    : host.commands
  return signal ? base.withSignal(signal) : base
}
/**
 * Runs the Source's `dws` CLI with its configuration and parses the JSON answer.
 * @throws CliError carrying the code the CLI's stderr reported, which `gone` judgements and retries read.
 */
export async function dws<T>(host: Pick<SourceContext, 'commands'>, config: DingtalkConfig, args: readonly string[],
  signal?: AbortSignal): Promise<T> {
  return JSON.parse(await dwsCommands(host, config, signal).run(config.cli, [...args])) as T
}
