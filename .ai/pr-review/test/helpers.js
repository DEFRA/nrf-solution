import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, beforeEach, mock } from 'node:test'

import { onClaudePlan } from './fixtures.js'

/**
 * Makes a temporary folder for the tests in the describe block it's called
 * in, and removes it after them. Call it before the block's own hooks that
 * use the folder.
 * @param {{ prefix: string, each?: boolean }} options - How the folder's name starts, and whether each test gets a fresh one
 * @returns {() => string} The folder's path, once the tests start
 */
export function useTempDir({ prefix, each = false }) {
  let dir
  const setUp = each ? beforeEach : before
  const tearDown = each ? afterEach : after
  setUp(async () => {
    dir = await mkdtemp(join(tmpdir(), prefix))
  })
  tearDown(async () => {
    await rm(dir, { recursive: true, force: true })
  })
  return () => dir
}

/**
 * A logger whose calls can be checked.
 * @returns {{ info: import('node:test').Mock<(...args: unknown[]) => void>, warn: import('node:test').Mock<(...args: unknown[]) => void>, error: import('node:test').Mock<(...args: unknown[]) => void> }} The logger
 */
export const fakeLogger = () => ({
  info: mock.fn(),
  warn: mock.fn(),
  error: mock.fn()
})

/**
 * Lets promises already under way settle.
 * @returns {Promise<void>} Resolves once they have
 */
export const settle = () => new Promise((resolve) => setImmediate(resolve))

/**
 * The error `run` fails with when a coding agent exits 1.
 * @param {{ stdout?: string, stderr?: string, reason?: string }} [output] - What it printed, and why it stopped if not that
 * @returns {Error & { stdout: string, stderr: string, reason: string }} The error
 */
export const failedRun = (output) =>
  Object.assign(new Error('The agent exited 1: {"type":"assistant"}'), {
    reason: 'exited 1',
    stdout: '',
    stderr: '',
    ...output
  })

/**
 * Runs commands as a fake does, but with Claude Code signed in to your plan,
 * as the bridge checks before each run.
 * @param {(command: any) => Promise<string>} run - The fake
 * @returns {(command: any) => Promise<string>} How to run commands
 */
export const signedIn = (run) => async (command) =>
  command.command === 'claude' && command.args?.[0] === 'auth'
    ? onClaudePlan
    : run(command)

/**
 * @param {{ args: string[], name: string }} lookup - A command's arguments, and an option's name
 * @returns {string} The option's value
 */
export const option = ({ args, name }) => args[args.indexOf(name) + 1]
