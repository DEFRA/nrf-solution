import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { pruneTokens, recordTokens, tokensInWindow } from '../src/token-log.js'
import { useTempDir } from './helpers.js'

const HOUR = 60 * 60 * 1000
const fiveHours = 5 * HOUR
const now = Date.parse('2026-12-16T18:00:00Z')
const harness = 'codex'

describe('the token log', () => {
  const tempDir = useTempDir({ prefix: 'tokens-' })

  it('totals only the runs in the window', async () => {
    const file = join(tempDir(), 'window.jsonl')
    await recordTokens({ file, harness, tokens: 100, now: now - 6 * HOUR })
    await recordTokens({ file, harness, tokens: 20, now: now - 4 * HOUR })
    await recordTokens({ file, harness, tokens: 3, now: now - HOUR })

    assert.equal(
      await tokensInWindow({ file, windowMs: fiveHours, harness, now }),
      23
    )
  })

  it('is nothing before any run, and skips broken lines', async () => {
    const file = join(tempDir(), 'broken.jsonl')
    assert.equal(
      await tokensInWindow({ file, windowMs: fiveHours, harness, now }),
      0
    )

    await writeFile(
      file,
      `{\n${JSON.stringify({ at: now, tokens: 5, harness })}\n`
    )

    assert.equal(
      await tokensInWindow({ file, windowMs: fiveHours, harness, now }),
      5
    )
  })

  it('drops runs older than a day when pruned', async () => {
    const file = join(tempDir(), 'prune.jsonl')
    await recordTokens({ file, harness, tokens: 1, now: now - 25 * HOUR })
    await recordTokens({ file, harness, tokens: 2, now: now - HOUR })

    await pruneTokens({ file, now })

    assert.equal(
      await readFile(file, 'utf8'),
      `${JSON.stringify({ at: now - HOUR, tokens: 2, harness })}\n`
    )
  })

  it("leaves out another coding agent's runs, which count against another plan", async () => {
    const file = join(tempDir(), 'agents.jsonl')
    await recordTokens({ file, tokens: 7, harness, now })
    await recordTokens({ file, tokens: 900, harness: 'claude', now })

    assert.equal(
      await tokensInWindow({ file, windowMs: fiveHours, harness, now }),
      7
    )
  })
})
