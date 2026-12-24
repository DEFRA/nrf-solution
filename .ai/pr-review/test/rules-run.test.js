import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { summariseInsights } from '../src/insights.js'
import { collatePatterns } from '../src/patterns.js'
import {
  prsReviewedSince,
  readLastRulesRun,
  rulesRunSnapshot,
  rulesRunStatus
} from '../src/rules-run.js'
import {
  analysisId,
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  otherPrRef,
  reviewDate,
  rulesUpdate,
  staleAnalysisId
} from './fixtures.js'
import { useTempDir } from './helpers.js'

const date = reviewDate

describe('rulesRunStatus', () => {
  const updates = { latest: rulesUpdate, unmerged: 0 }
  const prsPerRun = 30

  it('is due once enough different PRs have been reviewed since the last rules update', () => {
    const status = rulesRunStatus({ updates, prsSince: 30, prsPerRun })

    assert.equal(status.due, true)
    assert.equal(status.prsSince, 30)
    assert.match(
      status.message,
      /time to analyse them for rule changes, on the Improve rules & skills page\./
    )
  })

  it('says how many more PRs to wait for', () => {
    const status = rulesRunStatus({ updates, prsSince: 21, prsPerRun })

    assert.equal(status.due, false)
    assert.equal(status.prsPerRun, prsPerRun)
    assert.match(status.message, /analyse after 9 more PRs, /)
  })

  it('counts every PR reviewed before the first update', () => {
    const status = rulesRunStatus({
      updates: { latest: null, unmerged: 0 },
      prsSince: 30,
      prsPerRun
    })

    assert.equal(status.due, true)
    assert.equal(status.lastUpdate, null)
  })

  it("says when an applied analysis's changes haven't merged to main yet", () => {
    const status = rulesRunStatus({
      updates: { ...updates, unmerged: 1 },
      prsSince: 3,
      prsPerRun
    })

    assert.equal(status.unmerged, 1)
    assert.match(status.message, /haven't merged to main yet/)
  })
})

describe('prsReviewedSince', () => {
  const { reviews } = logsOf([
    loggedReview({ findings: [] }),
    loggedReview({ findings: [], at: rulesUpdate.at }),
    loggedReview({ findings: [], date: nextDay }),
    loggedReview({ findings: [], date: nextDay, ref: otherPrRef }),
    loggedReview({ findings: [], date: nextDay, source: 'recheck' }),
    loggedReview({
      findings: [],
      date: nextDay,
      ref: branchRef,
      stage: 'coding',
      source: 'skill'
    })
  ])

  it('counts the PRs reviewed after the last rules update, but not follow-up checks or reviews while coding', () => {
    assert.equal(prsReviewedSince({ reviews, update: rulesUpdate }), 2)
    assert.equal(
      prsReviewedSince({
        reviews,
        update: { ...rulesUpdate, at: `${nextDay}T23:00:00.000Z`, day: nextDay }
      }),
      0
    )
  })

  it('counts each PR once, however often it was reviewed, before the first update too', () => {
    assert.equal(prsReviewedSince({ reviews, update: null }), 2)
  })
})

describe('rulesRunSnapshot', () => {
  it("keeps the totals, outcomes and each pattern's size, for the next run to compare with", async () => {
    const patterns = collatePatterns(
      loggedReview({ findings: [blockerFinding] })
    )
    const outcomes = summariseInsights({ findings: [], outcomes: [] })

    const snapshot = rulesRunSnapshot({ patterns, outcomes, date })

    assert.deepEqual(snapshot, {
      date,
      reviews: 1,
      totals: patterns.totals,
      patterns: [
        {
          category: blockerFinding.category,
          rule: blockerFinding.rule,
          ruleStatus: blockerFinding.ruleStatus,
          count: 1,
          prs: 1
        }
      ],
      outcomes
    })
  })
})

describe('readLastRulesRun', () => {
  const tempDir = useTempDir({ prefix: 'rules-run-' })

  it('reads the snapshot beside the newest applied analysis, or none before any', async () => {
    const dir = join(tempDir(), 'applied-analyses')
    assert.equal(await readLastRulesRun(dir), null)

    await mkdir(dir)
    for (const [id, reviews] of [
      [staleAnalysisId, 15],
      [analysisId, 33]
    ]) {
      await writeFile(join(dir, `${id}.json`), JSON.stringify({ reviews }))
      await writeFile(join(dir, `${id}.md`), '# Report')
    }

    assert.deepEqual(await readLastRulesRun(dir), { reviews: 33 })
  })
})
