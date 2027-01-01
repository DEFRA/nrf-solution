import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'

import { claudeEnv } from './claude.js'
import { config } from './config.js'
import { run as runCommand } from './run.js'

/** What a run calls it by, e.g. `outside npm --prefix <repo> test`. */
const NAME = 'outside'

/** The longest a command may take: a commit's hooks run a repo's whole suite. */
const TIMEOUT_MS = 20 * 60 * 1000

/** The npm scripts a run may use, with their variants, such as lint:fix. */
const SCRIPTS = /^(?:lint|test|format|build)[\w:-]*$/

/**
 * The options a commit may have. None skips the repo's hooks, or reads its
 * message from a file, which could be one of yours.
 */
const COMMIT_FLAGS = new Set(['-a', '--all', '--amend', '--no-edit'])
const COMMIT_MESSAGE = new Set(['-m', '-am', '--message'])

/**
 * @param {string[]} args - What follows `git commit`
 * @returns {boolean} Whether each is an option a commit may have, or a message
 */
function isPlainCommit(args) {
  const rest = [...args]
  while (rest.length) {
    const option = rest.shift()
    if (COMMIT_MESSAGE.has(option)) {
      if (rest.shift() === undefined) return false
    } else if (!COMMIT_FLAGS.has(option)) {
      return false
    }
  }
  return true
}

/**
 * @param {string[]} args - What follows a script's name
 * @returns {boolean} Whether it's all for the script, with no options for npm itself, such as another shell to run it in
 */
const isForScript = (args) => args.length === 0 || args[0] === '--'

/**
 * Whether a command is one Claude Code's tools allow on your PR's repo that a
 * sandbox stops: its npm scripts and packages, a commit, which runs its
 * hooks, giving up a merge, and installing its Node version.
 * @param {{ command: string[], repo: string }} asked - The command and its arguments, and the repo's folder
 * @returns {boolean} Whether it may run
 */
export function isAllowedOutside({ command, repo }) {
  const [program, ...args] = command
  const starts = (...expected) =>
    expected.every((word, at) => args[at] === word)
  if (program === 'node') {
    return args.length === 2 && starts(config.installNodeScript, repo)
  }
  if (program === 'git') {
    return (
      (starts('-C', repo, 'commit') && isPlainCommit(args.slice(3))) ||
      (starts('-C', repo, 'merge', '--abort') && args.length === 4)
    )
  }
  if (program !== 'npm' || !starts('--prefix', repo)) return false
  const [action, script = '', ...rest] = args.slice(2)
  if (action === 'ci') return args.length === 3
  if (action === 'test') return isForScript(args.slice(3))
  return action === 'run' && SCRIPTS.test(script) && isForScript(rest)
}

/**
 * Runs a command a sandboxed run asked for, if it may.
 * @param {{ command: unknown, repo: string, cwd: string, signal: AbortSignal, run: typeof runCommand }} asked - The command and its arguments, the repo's folder as the run names it, the folder the run is in, what stops it, and how to run it
 * @returns {Promise<{ code: number, output: string }>} How it exited, and what it printed
 */
async function runOutside({ command, repo, cwd, signal, run }) {
  const isCommand =
    Array.isArray(command) && command.every((word) => typeof word === 'string')
  if (!isCommand || !isAllowedOutside({ command, repo })) {
    return {
      code: 1,
      output: `${NAME} can't run that. It runs only: npm --prefix ${repo} ci, test, or run with a lint, test, format or build script (with any arguments after --); git -C ${repo} commit with -m, -a, --amend or --no-edit; git -C ${repo} merge --abort; and node ${config.installNodeScript} ${repo}.`
    }
  }
  try {
    const output = await run({
      // So stderr is in what it printed, in order.
      command: 'sh',
      args: ['-c', 'exec "$@" 2>&1', 'sh', ...command],
      cwd,
      // What Claude Code's own commands have.
      env: claudeEnv(process.env),
      timeoutMs: TIMEOUT_MS,
      signal
    })
    return { code: 0, output }
  } catch (failure) {
    return { code: 1, output: failure.stdout || failure.message }
  }
}

/**
 * Puts the command a run calls on its path.
 * @param {{ binDir: string, socket: string }} put - The folder on its path, and where the bridge listens
 */
async function putCommand({ binDir, socket }) {
  const client = join(binDir, 'outside-client.js')
  await mkdir(binDir, { recursive: true })
  await copyFile(config.outsideClientScript, client)
  const file = join(binDir, NAME)
  await writeFile(
    file,
    `#!/bin/sh\nexec "${process.execPath}" "${client}" "${socket}" "$@"\n`
  )
  await chmod(file, 0o755)
}

/**
 * Lets a sandboxed run ask the bridge to run a few commands on your PR's repo
 * outside the sandbox, as its tests and hooks need Docker, its packages set
 * up git hooks, and Node is installed in your home folder. They're the ones
 * Claude Code runs there, which has no sandbox.
 * @param {{ repo: string, cwd: string, runDir: string, binDir: string, run?: typeof runCommand }} open - The repo's folder as the run names it, the folder the run is in, a folder made for the run, the folder on its path to put the command in, and how to run commands
 * @returns {Promise<{ socket: string, close: () => Promise<void> }>} Where the bridge listens, and how to stop, with any command under way
 */
export async function openOutside({
  repo,
  cwd,
  runDir,
  binDir,
  run = runCommand
}) {
  const socket = join(runDir, 'outside')
  const stop = new AbortController()
  const running = new Set()
  const connections = new Set()
  const server = createServer({ allowHalfOpen: true }, (connection) => {
    connections.add(connection)
    connection.on('close', () => connections.delete(connection))
    // The run may be stopped while its command is under way.
    connection.on('error', () => {})
    let asked = ''
    connection.setEncoding('utf8')
    connection.on('data', (chunk) => {
      asked += chunk
    })
    connection.on('end', () => {
      const answer = answerTo({
        asked,
        repo,
        cwd,
        signal: stop.signal,
        run
      })
      running.add(answer)
      answer.then((reply) => {
        running.delete(answer)
        connection.end(JSON.stringify(reply))
      })
    })
  })
  await putCommand({ binDir, socket })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
  const close = async () => {
    stop.abort()
    await Promise.all(running)
    const closed = new Promise((resolve) => server.close(resolve))
    // Closing waits for each, and one may never finish asking.
    for (const connection of connections) connection.destroy()
    await closed
  }
  return { socket, close }
}

/**
 * @param {{ asked: string, repo: string, cwd: string, signal: AbortSignal, run: typeof runCommand }} request - What the run sent, the repo's folder, the folder the run is in, what stops it, and how to run commands
 * @returns {Promise<{ code: number, output: string }>} What to answer; never fails
 */
async function answerTo({ asked, ...rest }) {
  let command
  try {
    command = JSON.parse(asked)
  } catch {
    // Not a command: refused as one that isn't allowed.
  }
  return runOutside({ command, ...rest })
}
