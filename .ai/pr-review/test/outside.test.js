import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { realpath } from 'node:fs/promises'
import { connect } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, it, mock } from 'node:test'
import { promisify } from 'node:util'

import { config } from '../src/config.js'
import { isAllowedOutside, openOutside } from '../src/outside.js'
import { run as runCommand } from '../src/run.js'
import { failedRun, settle, useTempDir } from './helpers.js'

const cwd = '/workspace'
const repo = '/solution/.worktrees/backend-1'
const inRepo = ['npm', '--prefix', repo]
const message = 'Fix it'
const commit = ['git', '-C', repo, 'commit']

describe('isAllowedOutside', () => {
  const allowed = (command) => isAllowedOutside({ command, repo })

  it("allows the repo's packages, checks, commits and Node version", () => {
    for (const command of [
      [...inRepo, 'ci'],
      [...inRepo, 'test'],
      [...inRepo, 'test', '--', '--coverage.enabled=false', 'src/a'],
      [...inRepo, 'run', 'lint:js:fix'],
      [...inRepo, 'run', 'build:frontend'],
      [...commit, '-m', 'Fix it --no-verify'],
      [...commit, '-am', message, '-m', 'Why'],
      [...commit, '--amend', '--no-edit'],
      ['git', '-C', repo, 'merge', '--abort'],
      ['node', config.installNodeScript, repo]
    ]) {
      assert.ok(allowed(command), command.join(' '))
    }
  })

  it('refuses anything else, skipping hooks, and options that run or read something else', () => {
    for (const command of [
      [],
      ['sh', '-c', 'ls'],
      ['npm', 'test'],
      ['npm', '--prefix', '/elsewhere', 'test'],
      [...inRepo, 'install', 'left-pad'],
      [...inRepo, 'ci', '--script-shell=/tmp/sh'],
      [...inRepo, 'test', '--script-shell=/tmp/sh'],
      [...inRepo, 'run', 'docker:dev'],
      [...inRepo, 'run', 'lint', '--prefix', '/elsewhere'],
      [...commit, '--no-verify', '-m', message],
      [...commit, '-nm', message],
      [...commit, '-F', '/secret'],
      [...commit, '-m'],
      ['git', '-C', repo, 'push'],
      ['git', '-C', repo, 'merge', 'main'],
      ['git', '-c', 'core.hooksPath=/tmp', '-C', repo, 'commit'],
      ['node', '/tmp/other.js', repo],
      ['node', config.installNodeScript, repo, 'more']
    ]) {
      assert.ok(!allowed(command), command.join(' '))
    }
  })
})

describe('openOutside', () => {
  const tempDir = useTempDir({ prefix: 'out-', each: true })
  let outside
  afterEach(() => outside?.close())

  /**
   * Opens it with a fake way to run commands, and calls it as a run would.
   * @param {{ run: import('node:test').Mock<(command: import('../src/run.js').RunOptions) => Promise<string>>, command: string[] }} asked - How to run commands, and what to ask for
   * @returns {Promise<{ code: number, stdout: string }>} How the command exited, and what it printed
   */
  const ask = async ({ run, command }) => {
    const runDir = await realpath(tempDir())
    const binDir = join(runDir, 'bin')
    outside = await openOutside({ repo, cwd, runDir, binDir, run })
    return promisify(execFile)(join(binDir, 'outside'), command).then(
      ({ stdout }) => ({ code: 0, stdout }),
      ({ code, stdout }) => ({ code, stdout })
    )
  }

  it('runs the command from where the run is, as Claude Code does, and prints what it printed', async () => {
    const run = mock.fn(async () => 'All passed\n')

    const answer = await ask({ run, command: [...commit, '-m', 'Two  words'] })

    assert.deepEqual(answer, { code: 0, stdout: 'All passed\n' })
    const [ran] = run.mock.calls[0].arguments
    assert.deepEqual(ran.args.slice(3), [...commit, '-m', 'Two  words'])
    assert.equal(ran.cwd, cwd)
  })

  it('fails as the command does, with all it printed', async () => {
    const run = mock.fn(async () => {
      throw failedRun({ stdout: '2 failed\n' })
    })

    assert.deepEqual(await ask({ run, command: [...inRepo, 'test'] }), {
      code: 1,
      stdout: '2 failed\n'
    })
  })

  it("refuses a command that isn't allowed, saying what is", async () => {
    const run = mock.fn()

    const { code, stdout } = await ask({ run, command: ['cat', '/secret'] })

    assert.equal(code, 1)
    assert.match(stdout, /^outside can't run that/)
    assert.equal(run.mock.callCount(), 0)
  })

  it('stops a command under way when closed', async () => {
    let stopped = false
    const started = Promise.withResolvers()
    const run = mock.fn(
      ({ signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            stopped = true
            reject(new Error('stopped'))
          })
          started.resolve()
        })
    )
    const answer = ask({ run, command: [...inRepo, 'test'] })
    await started.promise
    await settle()

    await outside.close()

    assert.ok(stopped)
    await answer
  })

  it('closes even if something connects and never asks', async () => {
    const runDir = await realpath(tempDir())
    const opened = await openOutside({
      repo,
      cwd,
      runDir,
      binDir: join(runDir, 'bin'),
      run: mock.fn()
    })
    const connection = connect(opened.socket)
    await once(connection, 'connect')
    connection.on('error', () => {})
    const cutOff = once(connection, 'close')

    await opened.close()
    await cutOff

    assert.ok(connection.destroyed)
  })

  it('gives stderr too, when the command succeeds', async () => {
    const { stdout } = await ask({
      run: ({ args, command }) =>
        runCommand({
          command,
          args: [...args.slice(0, 3), 'sh', '-c', 'echo out; echo err >&2']
        }),
      command: [...inRepo, 'ci']
    })

    assert.equal(stdout, 'out\nerr\n')
  })
})
