import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { canSignIn, createSignIn } from '../src/sign-in.js'

describe('canSignIn', () => {
  it('is only for the coding agents that use a plan', () => {
    assert.ok(canSignIn('claude'))
    assert.ok(canSignIn('codex'))
    assert.ok(!canSignIn('ollama'))
    assert.ok(!canSignIn('constructor'))
  })
})

describe('createSignIn', () => {
  it('signs in to your plan with each one, never with an API key', async () => {
    const keys = { OPENAI_API_KEY: 'key', ANTHROPIC_API_KEY: 'key' }
    const before = { ...process.env }
    Object.assign(process.env, keys)
    const run = mock.fn(async () => '')
    const signIn = createSignIn({ run })

    try {
      await signIn('claude')
      await signIn('codex')
    } finally {
      for (const name of Object.keys(keys)) {
        if (name in before) process.env[name] = before[name]
        else delete process.env[name]
      }
    }

    const [claude, codex] = run.mock.calls.map(
      ({ arguments: [command] }) => command
    )
    assert.deepEqual(
      [claude, codex].map(({ command, args }) => [command, ...args].join(' ')),
      ['claude auth login --claudeai', 'codex login']
    )
    assert.ok(!('ANTHROPIC_API_KEY' in claude.env))
    assert.ok(!('OPENAI_API_KEY' in codex.env))
  })

  it('runs only the last try, stopping any before it', async () => {
    const order = []
    const first = Promise.withResolvers()
    const run = mock.fn(({ signal }) => {
      order.push('start')
      if (order.length > 1) return Promise.resolve('')
      first.resolve()
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          order.push('stop')
          reject(new Error('aborted'))
        })
      })
    })
    const signIn = createSignIn({ run })

    const stopped = [assert.rejects(signIn('codex'), /aborted/)]
    await first.promise
    // Two clicks at once: only the second of these gets to start.
    stopped.push(assert.rejects(signIn('codex'), /aborted/))
    await signIn('codex')
    await Promise.all(stopped)

    assert.deepEqual(order, ['start', 'stop', 'start'])
  })

  it("fails when it isn't finished, and can be tried again", async () => {
    const run = mock.fn(async () => '')
    run.mock.mockImplementationOnce(async () => {
      throw new Error('timed out')
    })
    const signIn = createSignIn({ run })

    await assert.rejects(signIn('claude'), /timed out/)
    await signIn('claude')
  })
})
