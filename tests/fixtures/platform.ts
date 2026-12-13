/**
 * Platform and sandbox gates for tests that cannot run where they are executed (PORTING-Windows §5).
 * Every skipped name carries its reason, so a run reports why a test did not run instead of silently omitting it.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'vitest'

/** True on Windows, where shims are `.cmd` files, `ps`/`tmux` do not exist, and signals terminate instead of interrupting. */
export const WINDOWS = process.platform === 'win32'
/**
 * True when this environment denies named pipes, so no child process may have its output captured: some sandboxes block
 * them. Detection is one `spawnSync` whose failure is the answer; it never throws.
 */
export const PIPES_BLOCKED: boolean = (() => {
  try { return !!spawnSync(process.execPath, ['-e', ''], { stdio: ['ignore', 'pipe', 'ignore'] }).error }
  catch { return true }
})()
/** True when symbolic links cannot be created here (sandbox denial, or Windows without Developer Mode / elevation). */
export const SYMLINKS_BLOCKED: boolean = (() => {
  try {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-symlink-probe-'))
    try { symlinkSync(join(directory, 'target'), join(directory, 'link')) } finally { rmSync(directory, { recursive: true, force: true }) }
    return false
  } catch { return true }
})()

type TestBody = () => Promise<void> | void
/** Register a test only while `gate` is false; the skipped test's name carries `reason`. */
export const unless = (gate: boolean, reason: string) => (name: string, fn: TestBody, timeout?: number) =>
  gate ? it.skip(`${name} [skipped: ${reason}]`, fn, timeout) : it(name, fn, timeout)
