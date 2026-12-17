import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { run } from '../src/run.js'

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
