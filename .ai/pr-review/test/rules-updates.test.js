import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it, mock } from 'node:test'

import { rulesUpdates } from '../src/rules-updates.js'
import { analysisId, rulesUpdate, staleAnalysisId } from './fixtures.js'
import { useTempDir } from './helpers.js'

/**
 * @param {{ time: string, id: string }} commit - When a commit on main was made, and the report it added
 * @returns {string} What git log prints for it
 */
const loggedCommit = ({ time, id }) =>
  `\x00${time}\n\n.ai/pr-review/insights/applied-analyses/${id}.md\n`

/** What git log prints for the commits on main that added each report. */
const gitLog = [
  loggedCommit({
    time: rulesUpdate.at.replace('.000Z', '+00:00'),
    id: analysisId
  }),
  loggedCommit({ time: '2026-12-15T10:00:00+01:00', id: staleAnalysisId })
].join('')

describe('rulesUpdates', () => {
  const tempDir = useTempDir({ prefix: 'rules-updates-' })

  it('gives when each applied analysis merged to main, oldest first, and how many applied here have not merged yet', async () => {
    const dir = tempDir()
    for (const id of [analysisId, staleAnalysisId, 'not-merged']) {
      await writeFile(join(dir, `${id}.md`), '# Reviews analysis\n')
    }
    const git = mock.fn(async () => gitLog)

    const updates = await rulesUpdates({ cwd: dir, dir, git })

    assert.deepEqual(
      updates.merged.map(({ id, at }) => [id, at]),
      [
        [staleAnalysisId, '2026-12-15T09:00:00.000Z'],
        [analysisId, rulesUpdate.at]
      ]
    )
    assert.equal(updates.latest.id, analysisId)
    assert.equal(updates.unmerged, 1)
    assert.ok(git.mock.calls[0].arguments[0].args.includes('--first-parent'))
  })

  it("has no update when none has merged, or git can't say", async () => {
    const git = async () => {
      throw new Error('unknown revision origin/main')
    }

    const updates = await rulesUpdates({
      cwd: tempDir(),
      dir: join(tempDir(), 'none'),
      git
    })

    assert.deepEqual(updates, { merged: [], latest: null, unmerged: 0 })
  })
})
