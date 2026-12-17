// Records the review-nrf-code skill's findings in the team's review insights,
// whether it ran while code was being written or on a PR, so problems the
// coding agent missed count wherever they were caught. The PR review bridge
// records its own findings; this is for the skill run by hand or by a coding
// agent.
//
// Usage, from the nrf-solution root:
//   node .ai/pr-review/scripts/record-findings.js < review.json
//   node .ai/pr-review/scripts/record-findings.js --categories
//
// review.json: { "repo": "nrf-frontend", "branch": "NRF2-123-quote-email",
//   "pr": "<PR URL, or null>", "headSha": "<commit reviewed>",
//   "findings": [<classified as prompts/classify.md describes>] }
//
// It prints how many findings it recorded, and whether it's time to update
// the rules from the insights.

import { text } from 'node:stream/consumers'

import { config } from '../src/config.js'
import {
  appendRecords,
  findingRecords,
  localDateOf,
  readRecords,
  reviewRecord,
  rulesVersionOf,
  unrecordedFindings,
  withIds
} from '../src/insights.js'
import { categoriesOf, currentPatterns } from '../src/patterns.js'
import { currentRulesRunStatus } from '../src/rules-run.js'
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
const date = localDateOf(new Date())
const findings = withIds(review.findings)
const records = unrecordedFindings({
  records: findingRecords({
    findings,
    ref,
    stage,
    headSha,
    rulesVersion: await rulesVersionOf(config.rulesDir),
    source: 'skill',
    date
  }),
  existing: await readRecords(config.findingsFile)
})

// Both logs only grow, so nothing the bridge recorded meanwhile is lost. A
// finding already recorded on this PR or branch isn't counted again, but a
// rerun is still a review.
await appendRecords({ file: config.findingsFile, records })
await appendRecords({
  file: config.reviewsFile,
  records: [
    reviewRecord({ date, ref, stage, source: 'skill', findings: records })
  ]
})

const skipped = findings.length - records.length
console.log(
  `Recorded ${records.length} findings on ${ref}${skipped > 0 ? ` (${skipped} already recorded)` : ''}.`
)
const status = await currentRulesRunStatus()
if (status.due) {
  console.log(status.message)
}
