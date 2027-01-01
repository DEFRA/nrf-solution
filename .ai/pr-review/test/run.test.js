import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { childEnv, createGitHubGate, run } from '../src/run.js'

describe('run', () => {
  it('passes stdout on as it arrives, and resolves with all of it', async () => {
    const chunks = []

    const stdout = await run({
      command: process.execPath,
      args: [
        '-e',
        'process.stdout.write("one\\n"); setTimeout(() => process.stdout.write("two\\n"), 20)'
      ],
      onStdout: (chunk) => chunks.push(chunk)
    })

    assert.equal(stdout, 'one\ntwo\n')
    assert.equal(chunks.join(''), stdout)
  })

  it('has really ended by the time it fails, when stopped early', async () => {
    const stop = new AbortController()
    let pid

    await assert.rejects(
      run({
        command: process.execPath,
        args: [
          '-e',
          // Takes a moment to end, as one holding a port might.
          'process.on("SIGTERM", () => setTimeout(() => process.exit(), 200)); setInterval(() => {}, 1000); console.log(process.pid)'
        ],
        onStdout: (chunk) => {
          pid = Number(chunk)
          stop.abort()
        },
        signal: stop.signal
      }),
      { name: 'AbortError' }
    )

    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  })

  it('says why it failed, with its output so far, when the command exits non-zero', async () => {
    await assert.rejects(
      run({
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write("partial"); process.stderr.write("why"); process.exit(3)'
        ]
      }),
      { reason: 'exited 3', stdout: 'partial', stderr: 'why' }
    )
  })
})

describe('createGitHubGate', () => {
  // GitHub's hourly allowance isn't used up, so pauses are the short ones.
  const noReset = async () => undefined
  const rateLimited = () =>
    Promise.reject(
      new Error(
        'gh api exited 1: API rate limit already exceeded for user ID 1.'
      )
    )

  it('runs at most so many calls at once, the rest waiting their turn', async () => {
    const gate = createGitHubGate({ atOnce: 2, readReset: noReset })
    let running = 0
    let most = 0
    const call = async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
      return 'done'
    }

    const results = await Promise.all(
      Array.from({ length: 6 }, () => gate.through(call))
    )

    assert.equal(most, 2)
    assert.deepEqual(results, Array(6).fill('done'))
  })

  it('fails calls without making them for a minute after GitHub says a rate limit is exceeded', async () => {
    let time = 0
    const gate = createGitHubGate({ now: () => time, readReset: noReset })
    let made = 0
    const call = async () => {
      made += 1
      return 'done'
    }

    await assert.rejects(gate.through(rateLimited), /rate limit already/)
    await assert.rejects(gate.through(call), { reason: 'rate limited' })
    assert.equal(made, 0)
    assert.equal(gate.pausedUntil(), 60_000)

    time = 60_000
    assert.equal(await gate.through(call), 'done')
  })

  it('pauses twice as long each time GitHub says so again, up to 10 minutes', async () => {
    let time = 0
    const gate = createGitHubGate({ now: () => time, readReset: noReset })
    const pauses = []
    for (let refusal = 0; refusal < 6; refusal += 1) {
      await assert.rejects(gate.through(rateLimited))
      pauses.push(gate.pausedUntil() - time)
      time = gate.pausedUntil()
    }

    assert.deepEqual(
      pauses,
      [60_000, 120_000, 240_000, 480_000, 600_000, 600_000]
    )
  })

  it('starts again from a minute once a call gets through', async () => {
    let time = 0
    const gate = createGitHubGate({ now: () => time, readReset: noReset })
    await assert.rejects(gate.through(rateLimited))
    time = gate.pausedUntil()
    await gate.through(async () => 'done')

    await assert.rejects(gate.through(rateLimited))

    assert.equal(gate.pausedUntil() - time, 60_000)
  })

  it('keeps doubling the pause when a call already under way gets through after a refusal', async () => {
    let time = 0
    const gate = createGitHubGate({ now: () => time, readReset: noReset })
    let finish
    const underWay = gate.through(
      () => new Promise((resolve) => (finish = resolve))
    )
    await assert.rejects(gate.through(rateLimited))
    finish('done')
    await underWay
    time = gate.pausedUntil()

    await assert.rejects(gate.through(rateLimited))

    assert.equal(gate.pausedUntil() - time, 120_000)
  })

  it("pauses until GitHub's hourly allowance resets when it's used up, reading it once", async () => {
    const time = 0
    const readReset = mock.fn(async () => 20 * 60 * 1000)
    const gate = createGitHubGate({ now: () => time, readReset })

    await Promise.all([
      assert.rejects(gate.through(rateLimited)),
      assert.rejects(gate.through(rateLimited))
    ])

    assert.equal(gate.pausedUntil(), 20 * 60 * 1000)
    assert.equal(readReset.mock.callCount(), 1)
  })

  it('pauses for a minute, not longer, when several calls are refused together', async () => {
    const gate = createGitHubGate({ now: () => 0, readReset: noReset })

    await Promise.all(
      Array.from({ length: 3 }, () => assert.rejects(gate.through(rateLimited)))
    )

    assert.equal(gate.pausedUntil(), 60_000)
  })

  it("doesn't pause for other failures", async () => {
    const gate = createGitHubGate({ readReset: noReset })

    await assert.rejects(
      gate.through(() =>
        Promise.reject(new Error('gh pr view exited 1: not found'))
      )
    )

    assert.equal(gate.pausedUntil(), undefined)
  })
})

describe('childEnv', () => {
  it("leaves out Slack tokens and npm start's script variables, and keeps the rest", () => {
    assert.deepEqual(
      childEnv({
        SLACK_BOT_TOKEN: 'slack',
        npm_config_prefix: '/usr/local',
        npm_lifecycle_event: 'start',
        INIT_CWD: '/bridge',
        NVM_DIR: '/nvm',
        PATH: '/bin'
      }),
      { NVM_DIR: '/nvm', PATH: '/bin' }
    )
  })
})
