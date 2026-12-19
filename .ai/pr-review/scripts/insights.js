// Prints what the reviews are finding: findings by severity, concern, area,
// what would prevent them, how and where they were caught, category and the
// rule file that covers them, with what authors did about them.
//
// With --patterns, prints the findings grouped into patterns instead, as
// the rules analysis sees them.
//
// Usage: npm run insights [-- --patterns] (in .ai/pr-review)

import { config } from '../src/config.js'
import { readRecords, summariseInsights } from '../src/insights.js'
import { currentPatterns } from '../src/patterns.js'
import { currentFindings } from '../src/rule-renames.js'
import { currentRulesRunStatus } from '../src/rules-run.js'

if (process.argv.includes('--patterns')) {
  console.log(JSON.stringify(await currentPatterns(), null, 2))
} else {
  await printSummary()
}

/** Prints the findings by each classification, and when the rules are next due an update. */
async function printSummary() {
  const summary = summariseInsights({
    findings: await currentFindings(),
    outcomes: await readRecords(config.outcomesFile)
  })

  const status = await currentRulesRunStatus()
  console.log(`${status.message}\n`)

  if (summary.findings === 0) {
    console.log('No findings recorded yet.')
    return
  }

  console.log(
    `${summary.findings} findings, ${summary.withOutcome} with an outcome so far.\n`
  )

  for (const [name, values] of Object.entries(summary.by)) {
    console.log(name)
    console.table(
      Object.fromEntries(
        Object.entries(values).sort(([, a], [, b]) => b.count - a.count)
      )
    )
  }
  console.log('rule not followed')
  console.table({ all: summary.ruleNotFollowed })
}
