// Records the review-nrf-code skill's findings in the team's review insights,
// whether it ran while code was being written or on a PR, so problems the
// coding agent missed count wherever they were caught.
//
// Usage, from the nrf-solution root:
//   node .ai/pr-review/scripts/record-findings.js < review.json
//   node .ai/pr-review/scripts/record-findings.js --categories
//
// review.json: { "repo": "nrf-frontend", "branch": "NRF2-123-quote-email",
//   "pr": "<PR URL, or null>", "headSha": "<commit reviewed>",
//   "model": "<exact model the review ran on, e.g. claude-opus-5-5>", "effort": "<if set>",
//   "linesChanged": <lines the branch or PR adds and removes>,
//   "findings": [<classified as prompts/classify.md describes>] }
//
// It prints how many findings it recorded, and each finding's ID in the order
// given (to end its PR comment with, as <!-- nrf-finding:ID -->, so what the
// author does about it can be tracked).

import { text } from 'node:stream/consumers'

import { config } from '../src/config.js'
import {
  appendRecords,
  findingRecords,
  isProductionRef,
  localDateOf,
  readRecords,
  recordedIds,
  reviewRecord,
  unrecordedFindings,
  withIds
} from '../src/insights.js'
import { categoriesOf, currentPatterns } from '../src/patterns.js'
import { parseSkillReview } from '../src/skill-findings.js'

if (process.argv.includes('--categories')) {
  console.log(categoriesOf(await currentPatterns()).join(', ') || 'none yet')
  process.exit(0)
}

const { review, problems } = parseSkillReview({
  json: await text(process.stdin),
  owner: config.githubOwner
})
if (!review) {
  console.error(
    `Nothing recorded. Fix these and run it again (see .ai/pr-review/prompts/classify.md):\n${problems.join('\n')}`
  )
  process.exit(1)
}

const { ref, stage, headSha } = review
if (!isProductionRef(ref)) {
  console.log(
    `Nothing recorded: ${ref} is tooling, not production code, so its reviews aren't counted in the insights.`
  )
  process.exit(0)
}
const now = new Date()
const date = localDateOf(now)
const at = now.toISOString()
const findings = withIds(review.findings)
const found = findingRecords({
  findings,
  ref,
  stage,
  headSha,
  source: 'skill',
  date,
  at,
  model: review.model
})
const existing = await readRecords(config.findingsFile)
const records = unrecordedFindings({ records: found, existing })

// Both logs only grow, so nothing the bridge recorded meanwhile is lost. A
// finding already recorded on this PR or branch isn't counted again, but a
// rerun is still a review.
await appendRecords({ file: config.findingsFile, records })
await appendRecords({
  file: config.reviewsFile,
  records: [
    reviewRecord({
      date,
      at,
      ref,
      stage,
      source: 'skill',
      findings: records,
      model: review.model,
      effort: review.effort,
      headSha,
      linesChanged: review.linesChanged
    })
  ]
})

const skipped = findings.length - records.length
console.log(
  `Recorded ${records.length} findings on ${ref}${skipped > 0 ? ` (${skipped} already recorded)` : ''}.`
)
if (found.length > 0) {
  const ids = recordedIds({ records: found, existing })
  console.log(`Finding IDs, in the order given: ${ids.join(', ')}`)
}
