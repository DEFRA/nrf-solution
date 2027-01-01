import { claudeEnv } from './claude.js'
import { codexEnv } from './codex.js'
import { run as runCommand } from './run.js'

/** How long someone has to finish in their browser. */
const SIGN_IN_TIMEOUT_MS = 4 * 60 * 1000

/**
 * How to sign in to each coding agent that uses a plan: each opens your
 * browser, and ends once you've finished there. Claude Code is told to use
 * your plan, not an account billed for the API.
 */
const SIGN_INS = new Map([
  [
    'claude',
    { command: 'claude', args: ['auth', 'login', '--claudeai'], env: claudeEnv }
  ],
  ['codex', { command: 'codex', args: ['login'], env: codexEnv }]
])

/**
 * @param {string} name - A coding agent's name
 * @returns {boolean} Whether it has a plan to sign in to
 */
export const canSignIn = (name) => SIGN_INS.has(name)

/**
 * Signs in to coding agents, one try at a time for each: starting again, such
 * as after closing the browser tab, stops the last try, which may hold the
 * port it waits on.
 * @param {{ run?: typeof runCommand }} [options] - How to run commands
 * @returns {(name: string) => Promise<void>} Signs in to one, by its name; resolves once it's done, and fails if it isn't finished in time
 */
export function createSignIn({ run = runCommand } = {}) {
  /** @type {Map<string, { stop: AbortController, ended: Promise<unknown> }>} */
  const underWay = new Map()
  return async (name) => {
    const { command, args, env } = SIGN_INS.get(name)
    const last = underWay.get(name)
    last?.stop.abort()
    const stop = new AbortController()
    const attempt = async () => {
      await last?.ended
      // Stopped by a later try while it waited for the last.
      stop.signal.throwIfAborted()
      await run({
        command,
        args,
        env: env(process.env),
        timeoutMs: SIGN_IN_TIMEOUT_MS,
        signal: stop.signal
      })
    }
    const trying = attempt()
    // Set before anything is awaited, so two tries at once can't both start.
    underWay.set(name, { stop, ended: trying.catch(() => {}) })
    await trying
  }
}
