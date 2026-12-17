import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { readReports, saveReport, setReportFields } from '../src/reports.js'
import {
  headSha,
  messageTs,
  prDetails,
  pullRequest,
  pushedSha,
  review,
  reviewTimes
} from './fixtures.js'
import { useTempDir } from './helpers.js'

const details = {
  ...prDetails,
  headSha,
  outcome: 'speech_balloon',
  blockers: 1,
  suggestions: 1,
  ...reviewTimes
}

describe('reports', () => {
  const tempDir = useTempDir({ prefix: 'reports-', each: true })

  it('saves a report named by date, repo, PR and short SHA', async () => {
    const saved = await saveReport({
      reportsDir: tempDir(),
      ...details,
      review
    })

    assert.equal(
      saved.id,
      `2026-12-16-${pullRequest.repo}-${pullRequest.number}-3f9c2a1`
    )
    assert.ok(
      (await readFile(saved.reportPath, 'utf8')).includes(review.report)
    )
  })

  it('reads back what was saved, newest first', async () => {
    const older = await saveReport({
      reportsDir: tempDir(),
      ...details,
      review
    })
    const newer = await saveReport({
      reportsDir: tempDir(),
      ...details,
      headSha: pushedSha,
      finishedAt: '2026-12-16T11:00:00.000Z',
      review
    })

    assert.deepEqual(await readReports(tempDir()), [newer, older])
  })

  it('records that a saved review has been posted', async () => {
    const findings = [
      { ...review.findings[0], comment: 'Use $& or $1 here, not a string' }
    ]
    const saved = await saveReport({
      reportsDir: tempDir(),
      ...details,
      findings,
      posted: false,
      review
    })

    await setReportFields({
      reportPath: saved.reportPath,
      fields: { posted: true }
    })

    const [read] = await readReports(tempDir())
    assert.equal(read.posted, true)
    assert.deepEqual(read.findings, findings)
    assert.ok(
      (await readFile(saved.reportPath, 'utf8')).includes(review.report)
    )
  })

  it('keeps every field when changes to one report overlap', async () => {
    const saved = await saveReport({
      reportsDir: tempDir(),
      ...details,
      posted: false,
      review
    })

    await Promise.all([
      setReportFields({
        reportPath: saved.reportPath,
        fields: { posted: true }
      }),
      setReportFields({
        reportPath: saved.reportPath,
        fields: { messageTs }
      })
    ])

    const [read] = await readReports(tempDir())
    assert.equal(read.posted, true)
    assert.equal(read.messageTs, messageTs)
  })

  it("refuses to mark a file that isn't a saved report", async () => {
    const reportPath = join(tempDir(), 'notes.md')
    await writeFile(reportPath, '# Notes')

    await assert.rejects(
      setReportFields({ reportPath, fields: { posted: true } }),
      /no pr-review header/
    )
  })

  it('skips files without a header', async () => {
    await writeFile(join(tempDir(), 'notes.md'), '# Notes')

    assert.deepEqual(await readReports(tempDir()), [])
  })

  it('reads nothing when there are no reports yet', async () => {
    assert.deepEqual(await readReports(join(tempDir(), 'missing')), [])
  })
})
