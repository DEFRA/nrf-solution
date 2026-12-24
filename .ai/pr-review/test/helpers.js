import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, beforeEach, mock } from 'node:test'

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
