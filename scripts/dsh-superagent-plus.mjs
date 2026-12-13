#!/usr/bin/env node
/**
 * Manage a local dsh-superagent-plus service (one DSH profile, default `superagent`) without affecting other sessions:
 * tmux on POSIX, a detached background process on Windows.
 *
 * `status`, `start`, and `restart` exit 0 while the service runs normally; 1 when it is stopped, duplicated, unreachable, or
 * reporting a runtime error, which `restart` may fix; 2 when it runs while a component such as a Source reports an error;
 * and 3 when it runs and waits for setup. A restart fixes neither 2 nor 3: they need a person.
 *
 * Zero dependencies, Node >= 22, same CLI and JSON output as the Python original it replaces (PORTING-Windows §2).
 */
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ARTIFACTS = join(ROOT, '.artifacts')
const CONTROL = join(ARTIFACTS, 'control')
const KEEP_LOGS = 20
const WINDOWS = process.platform === 'win32'
const COMSPEC = process.env.ComSpec || 'cmd.exe'

const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
const control = profile => { const directory = join(CONTROL, 'profiles', profile); mkdirSync(directory, { recursive: true }); return directory }
const stopped = profile => existsSync(join(control(profile), 'manually-stopped'))
/** Local time as `YYYY-MM-DDTHH:MM:SS+hhmm`, the stop marker's stamp. */
function timestamp() {
  const now = new Date(), pad = value => String(value).padStart(2, '0')
  const offset = -now.getTimezoneOffset(), sign = offset < 0 ? '-' : '+', absolute = Math.abs(offset)
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
    + `${sign}${pad(Math.floor(absolute / 60))}${pad(absolute % 60)}`
}

/** Quote one argument for a `cmd /d /s /c` command line; the payload must not need nested quoting beyond `""`. */
const cmdQuote = value => /^[A-Za-z0-9_\-.,:=/\\@%+]*$/.test(value) ? value : `"${value.replaceAll('"', '""')}"`
/** POSIX shell quoting, the `shlex.join` of the Python original. */
const shlexQuote = value => /^[a-zA-Z0-9_@%+=:,./-]*$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`

let captures = 0
/**
 * Run a program synchronously with stdout and stderr captured into one temporary file: named pipes are unavailable in
 * some sandboxes, while file descriptors always are. Windows goes through `cmd` so a `.cmd` on `PATH` can stand in for
 * `powershell` (PATHEXT resolution) exactly as a shebang script stands in for `ps` on POSIX.
 */
function runCapture(program, args, options = {}) {
  const file = join(tmpdir(), `dsh-superagent-plus-${process.pid}-${String(captures++).padStart(4, '0')}.log`)
  const fd = openSync(file, 'w')
  const stdio = ['ignore', fd, fd]
  const env = { ...process.env, ...options.env }
  let result
  try {
    result = WINDOWS
      ? spawnSync(COMSPEC, ['/d', '/s', '/c', `"${[program, ...args.map(cmdQuote)].join(' ')}"`],
        { windowsVerbatimArguments: true, stdio, env, windowsHide: true, ...options.spawn })
      : spawnSync(program, args, { stdio, env, ...options.spawn })
  } finally { closeSync(fd) }
  let text = ''
  try { text = readFileSync(file, 'utf8') } finally { rmSync(file, { force: true }) }
  if (result.error) throw result.error
  return { status: result.status ?? -1, text }
}
/** Spawn a program without capturing it; Windows again resolves through `cmd` so `.cmd` programs run. */
function spawnProgram(program, args, options = {}) {
  const env = { ...process.env, ...options.env }
  return WINDOWS
    ? spawn(COMSPEC, ['/d', '/s', '/c', `"${[program, ...args.map(cmdQuote)].join(' ')}"`],
      { windowsVerbatimArguments: true, env, windowsHide: true, ...options })
    : spawn(program, args, { env, ...options })
}
/** The first `name` on `PATH` (with `PATHEXT` suffixes on Windows), or undefined. */
function which(name) {
  const suffixes = WINDOWS ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : ['']
  for (const directory of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    for (const suffix of suffixes) {
      try { const file = statSync(join(directory, name + suffix)); if (file.isFile() && (WINDOWS || (file.mode & 0o111))) return join(directory, name + suffix) }
      catch { /* Not here; try the next candidate. */ }
    }
  }
  return undefined
}

/**
 * Return whether command-line arguments belong to the main DSH service process for `profile` (PORTING-Windows §2 keeps
 * this string logic verbatim: `--profile <name>` or `--profile=<name>`, and no `plugin` subcommand).
 */
function serves(args, profile) {
  const words = []
  let matched = false, value = false
  for (const word of args.slice(1)) {
    if (value) { matched = matched || word === profile; value = false }
    else if (word === '--profile') value = true
    else if (word === `--profile=${profile}`) matched = true
    else if (!word.startsWith('-')) words.push(word)
  }
  return matched && !words.includes('plugin')
}
const dshName = name => ['node', 'dsh'].includes(name.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase())

/** List running processes as `{pid, name, args}`: `ps` on POSIX, PowerShell `Get-CimInstance` on Windows. */
function listProcesses() {
  if (WINDOWS) {
    // No double quotes anywhere: the payload is quoted once for `cmd` and once for PowerShell's `-Command`.
    const payload = '$p = Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine; ConvertTo-Json -InputObject @($p) -Compress -Depth 4 | Set-Content -Encoding UTF8 -LiteralPath $env:DSH_SUPERAGENT_PS_OUT'
    const output = join(tmpdir(), `dsh-superagent-plus-${process.pid}-${String(captures++).padStart(4, '0')}.json`)
    const { status } = runCapture('powershell', ['-NoProfile', '-NonInteractive', '-Command', payload], { env: { DSH_SUPERAGENT_PS_OUT: output } })
    if (status !== 0) return []
    let rows = []
    // `Set-Content -Encoding UTF8` writes a BOM under Windows PowerShell 5.1; PowerShell 7 does not.
    try { rows = JSON.parse(readFileSync(output, 'utf8').replace(/^\uFEFF/, '').trim() || '[]') } catch { return [] }
    finally { rmSync(output, { force: true }) }
    return (Array.isArray(rows) ? rows : [rows]).filter(row => row && row.ProcessId != null)
      .map(row => ({ pid: Number(row.ProcessId), name: String(row.Name ?? ''), args: String(row.CommandLine ?? '').trim().split(/\s+/).filter(Boolean) }))
  }
  const { text } = runCapture('ps', ['-ww', '-ax', '-o', 'pid=,ucomm=,args='])
  const rows = []
  for (const line of text.split('\n')) {
    const parts = /^\s*(\S+)\s+(\S+)\s+(.*)$/.exec(line)
    if (parts && /^\d+$/.test(parts[1])) rows.push({ pid: Number(parts[1]), name: parts[2], args: parts[3].split(/\s+/).filter(Boolean) })
  }
  return rows
}
/** Return whether `pid` is currently running the DSH service for `profile` (enumeration returns nothing once exited). */
function running(pid, profile) {
  return listProcesses().some(found => found.pid === pid && dshName(found.name) && serves(found.args, profile))
}
/** PIDs of all running DSH service processes for `profile`, including the recorded `service.pid` while still running. */
function processes(profile) {
  const found = listProcesses().filter(found => dshName(found.name) && serves(found.args, profile)).map(found => found.pid)
  let pid
  try { pid = Number.parseInt(readFileSync(join(control(profile), 'service.pid'), 'utf8').trim(), 10) } catch { return found }
  if (!Number.isInteger(pid) || found.includes(pid)) return found
  return running(pid, profile) ? [...found, pid] : found
}

/**
 * Fetch health and setup status from the management API, or return null if unreachable. The management route admits
 * loopback requests anonymously (src/app/http.ts), so no session token is needed; any non-2xx answer counts as
 * unreachable, as the Python original's `urllib` did.
 */
function state(url) {
  return new Promise(resolvePromise => {
    let target
    try { target = new URL(`${url.replace(/\/+$/, '')}/orchestrator/api/state`) } catch { resolvePromise(null); return }
    const request = http.get({ hostname: target.hostname, port: target.port || 80, path: target.pathname, headers: { 'x-orchestrator-request': '1' } }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { body += chunk })
      response.on('end', () => {
        if (response.statusCode !== 200) { resolvePromise(null); return }
        let value
        try { value = JSON.parse(body) } catch { resolvePromise(null); return }
        if (!value || typeof value !== 'object') { resolvePromise(null); return }
        // Keys omitted by another version read as empty so the service is not mistaken for unreachable.
        const health = value.health ?? {}, setup = value.setup ?? {}
        const entries = Object.fromEntries(Object.entries(health).map(([name, entry]) => [name, entry && typeof entry === 'object' ? entry : {}]))
        resolvePromise({
          health: Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, entry.state])),
          errors: Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry.state === 'error').map(([name, entry]) => [name, String(entry.detail ?? '')])),
          setup: setup.problem ?? null, feishu: setup.feishuProblem ?? null,
        })
      })
    })
    request.setTimeout(2000, () => request.destroy())
    request.on('error', () => resolvePromise(null))
  })
}

const PART_ERROR = 2, SETUP_WAITS = 3
/** Whether the runtime is ready or paused awaiting operator action; a component still starting does not hold this up. */
const runtimeUp = current => current !== null && ['ready', 'paused'].includes(current.health.runtime)
/** Non-runtime components that are in an error state. */
const partErrors = current => Object.fromEntries(Object.entries(current.errors).sort(([a], [b]) => a.localeCompare(b)).filter(([name]) => name !== 'runtime'))
/** Compute the CLI exit code from running PIDs and management API state. */
function outcome(pids, current) {
  if (pids.length !== 1 || !runtimeUp(current)) return 1
  if (current.setup) return SETUP_WAITS
  // A component's lasting error, unlike a Feishu bot check that failed during setup, requires operator action.
  return Object.keys(partErrors(current)).length ? PART_ERROR : 0
}

async function status(args) {
  const pids = processes(args.profile)
  const current = pids.length ? await state(args.url) : null
  console.log(JSON.stringify({ pids, cwd: ROOT, url: args.url, manually_stopped: stopped(args.profile),
    health: current ? current.health : null, errors: current ? current.errors : null,
    setup: current ? current.setup : null, feishu: current ? current.feishu : null }, null, 2))
  return outcome(pids, current)
}

/** Stop the service gracefully, recording a manual stop marker when `intentional` is true. Never force-kills. */
async function stop(args, intentional = true) {
  const pids = processes(args.profile)
  if (pids.length > 1) throw new Error('Multiple dsh-superagent-plus processes found; refusing to choose one.')
  // Write the stop marker before waiting so monitors respect the intentional stop even if graceful shutdown times out.
  if (intentional) writeFileSync(join(control(args.profile), 'manually-stopped'), `${timestamp()}\n`)
  for (const pid of pids) { try { process.kill(pid, 'SIGINT') } catch (error) { if (error.code !== 'ESRCH') throw error } }
  const deadline = Date.now() + args.stopTimeout * 1000
  while (pids.some(pid => running(pid, args.profile))) {
    if (Date.now() >= deadline) throw new Error('Graceful stop timed out; no forced kill was sent. Check status.')
    await sleep(500)
  }
  rmSync(join(control(args.profile), 'service.pid'), { force: true })
  console.log(intentional
    ? 'dsh-superagent-plus stopped. Automatic recovery is paused until start/restart.'
    : 'dsh-superagent-plus stopped.')
}

/** Retain only the newest `KEEP_LOGS` log files for `profile`. */
function pruneLogs(profile) {
  const name = new RegExp(`^dsh-superagent-plus-${profile}-\\d{8}-\\d{6}-\\d+\\.log$`)
  let logs = []
  try { logs = readdirSync(ARTIFACTS).filter(file => name.test(file)) } catch { return }
  const newest = logs.map(file => ({ file, mtime: statSync(join(ARTIFACTS, file)).mtimeMs })).sort((a, b) => a.mtime - b.mtime)
  for (const entry of newest.slice(0, Math.max(0, newest.length - KEEP_LOGS))) rmSync(join(ARTIFACTS, entry.file), { force: true })
}

/**
 * Acquire the profile's control-operation lock by exclusive file creation, the portable stand-in for `flock LOCK_EX|
 * LOCK_NB`: a live holder refuses a second operation, a holder that crashed leaves a stale lock the next run removes.
 */
function acquireLock(profile) {
  const file = join(control(profile), 'operation.lock')
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx')
      try { writeFileSync(fd, `${process.pid} ${Date.now()}\n`) } finally { closeSync(fd) }
      return file
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      let holder = 0
      try { holder = Number.parseInt(readFileSync(file, 'utf8').trim().split(/\s+/)[0], 10) } catch { holder = NaN }
      let alive = false
      if (Number.isInteger(holder) && holder > 0) { try { process.kill(holder, 0); alive = true } catch { alive = false } }
      if (alive) throw new Error('Another dsh-superagent-plus control operation is in progress.')
      rmSync(file, { force: true })
    }
  }
  throw new Error('Another dsh-superagent-plus control operation is in progress.')
}

async function start(args) {
  const pids = processes(args.profile)
  if (pids.length > 1) throw new Error('Multiple dsh-superagent-plus processes found; refusing to start another.')
  if (!pids.length) {
    const dsh = which('dsh')
    if (!dsh || (!WINDOWS && !which('tmux'))) throw new Error(WINDOWS ? 'dsh must be on PATH.' : 'Both dsh and tmux must be on PATH.')
    // POSIX asks tmux first, as the Python original did: the duplicate-startup refusal below must still log `has-session`.
    const session = `dsh-${args.profile}`
    const has = !WINDOWS && runCapture('tmux', ['has-session', '-t', `=${session}`]).status === 0
    if (await state(args.url) !== null) throw new Error('An existing orchestrator answers at this URL; refusing duplicate startup.')
    const stamp = new Date(), pad = value => String(value).padStart(2, '0')
    const when = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
    const log = join(ARTIFACTS, `dsh-superagent-plus-${args.profile}-${when}-${process.pid}.log`)
    const fd = openSync(log, 'a')
    pruneLogs(args.profile)
    let pid
    try {
      if (WINDOWS) {
        // Detached so the service outlives this script; the log file replaces the shell redirection tmux runs on POSIX.
        const child = spawnProgram('dsh', ['--profile', args.profile, '--no-open'], { detached: true, stdio: ['ignore', fd, fd], cwd: ROOT })
        child.unref()
        pid = child.pid
      } else {
        // `exec` replaces the shell so the pane PID printed by tmux is the DSH service process itself.
        const command = `umask 077; exec ${[dsh, '--profile', args.profile, '--no-open'].map(shlexQuote).join(' ')} >> ${shlexQuote(log)} 2>&1`
        const launch = runCapture('tmux', [has ? 'new-window' : 'new-session', ...(has ? ['-t', `=${session}:`] : ['-s', session]),
          '-d', '-P', '-F', '#{pane_pid}', '-n', 'server', '-c', ROOT, command])
        if (launch.status !== 0) throw new Error(`tmux ${has ? 'new-window' : 'new-session'} exited with ${launch.status}`)
        const pane = launch.text.trim()
        if (/^\d+$/.test(pane)) pid = Number(pane)
      }
    } finally { closeSync(fd) }
    if (pid) writeFileSync(join(control(args.profile), 'service.pid'), `${pid}\n`)
    console.log(`Log: ${log}`)
  } else {
    writeFileSync(join(control(args.profile), 'service.pid'), `${pids[0]}\n`)
    console.log(`dsh-superagent-plus already running (PID ${pids[0]}); no duplicate started.`)
  }
  rmSync(join(control(args.profile), 'manually-stopped'), { force: true })
  const deadline = Date.now() + args.timeout * 1000
  while (Date.now() < deadline) {
    const current = await state(args.url)
    if (processes(args.profile).length && runtimeUp(current)) {
      const code = await status(args)
      if (current.setup) {
        console.log(`dsh-superagent-plus is waiting for setup: ${current.setup.detail ?? ''}`)
        console.log('Open the URL DSH printed in the log, then the dsh-superagent-plus overview.')
      }
      if (current.feishu) {
        console.log(`dsh-superagent-plus runs without Feishu: ${current.feishu.detail ?? ''}`)
        console.log('Fix it on the Feishu card of the Source settings.')
      }
      for (const [name, detail] of Object.entries(partErrors(current))) console.log(`${name} reports an error, which a restart does not fix: ${detail}`)
      return code
    }
    await sleep(1000)
  }
  await status(args)
  throw new Error('Startup health check timed out; inspect the log. Any running process was left intact.')
}

function parseArgs(argv) {
  const args = { action: '', profile: process.env.DSH_SUPERAGENT_PROFILE || 'superagent', url: process.env.DSH_SUPERAGENT_URL || 'http://127.0.0.1:3082',
    timeout: 60, stopTimeout: 300, respectStop: false }
  const fail = message => { const error = new Error(message); error.usage = true; throw error }
  const value = (flag, index) => index + 1 < argv.length ? argv[index + 1] : fail(`argument ${flag}: expected one argument`)
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (token === '-h' || token === '--help') {
      console.log('usage: dsh-superagent-plus [-h] {start,stop,restart,status} [--profile PROFILE] [--url URL] [--timeout N] [--stop-timeout N] [--respect-stop]')
      process.exit(0)
    }
    if (token === '--respect-stop') args.respectStop = true
    else if (token === '--profile') args.profile = value(token, index), index++
    else if (token.startsWith('--profile=')) args.profile = token.slice('--profile='.length)
    else if (token === '--url') args.url = value(token, index), index++
    else if (token.startsWith('--url=')) args.url = token.slice('--url='.length)
    else if (token === '--timeout') args.timeout = Number(value(token, index)), index++
    else if (token.startsWith('--timeout=')) args.timeout = Number(token.slice('--timeout='.length))
    else if (token === '--stop-timeout') args.stopTimeout = Number(value(token, index)), index++
    else if (token.startsWith('--stop-timeout=')) args.stopTimeout = Number(token.slice('--stop-timeout='.length))
    else if (token.startsWith('-')) fail(`unrecognized argument: ${token}`)
    else if (!args.action) args.action = token
    else fail(`unrecognized arguments: ${token}`)
  }
  if (!['start', 'stop', 'restart', 'status'].includes(args.action)) fail(`argument action: invalid choice: '${args.action}' (choose from 'start', 'stop', 'restart', 'status')`)
  if (!(args.timeout > 0) || !(args.stopTimeout > 0)) fail('--timeout and --stop-timeout must be positive')
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(args.profile)) fail('--profile must be a DSH profile name')
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!WINDOWS) process.umask(0o077)
  const lock = acquireLock(args.profile)
  try {
    if (args.respectStop && ['start', 'restart'].includes(args.action) && stopped(args.profile)) {
      console.log('Intentional stop is active; automatic recovery skipped.')
      return 0
    }
    if (args.action === 'status') return await status(args)
    if (['stop', 'restart'].includes(args.action)) {
      // Only a stop keeps automatic recovery off; a restart whose stop timed out leaves it on.
      await stop(args, args.action === 'stop')
    }
    if (['start', 'restart'].includes(args.action)) return await start(args)
    return 0
  } finally { rmSync(lock, { force: true }) }
}

try {
  process.exitCode = await main()
} catch (error) {
  if (error && error.usage) {
    console.error(`dsh-superagent-plus: error: ${error.message}`)
    process.exitCode = 2
  } else {
    console.error(error && error.message ? error.message : String(error))
    process.exitCode = 1
  }
}
