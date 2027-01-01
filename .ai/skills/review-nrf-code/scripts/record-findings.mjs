#!/usr/bin/env node
// Logs a review and its findings as JSON Lines in .ai/pr-review/insights/,
// for the PR review dashboard to read.
//
// Usage: node .ai/skills/review-nrf-code/scripts/record-findings.mjs < review.json
//        node .ai/skills/review-nrf-code/scripts/record-findings.mjs --categories
//
// The review skill describes the input. Prints each finding's ID, in the order
// given. Exits 1, logging nothing, if the input is invalid.

import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const insightsDir = join(import.meta.dirname, '../../../pr-review/insights')
const findingsFile = join(insightsDir, 'findings.jsonl')
const reviewsFile = join(insightsDir, 'reviews.jsonl')

const isText = (value) => typeof value === 'string' && value.trim() !== ''
const isTextOrNull = (value) => value === null || isText(value)
const oneOf =
  (...values) =>
  (value) =>
    values.includes(value)

// The fields of a classified finding, and what each accepts.
const FIELDS = {
  file: isText,
  line: (value) => value === null || Number.isInteger(value),
  severity: oneOf('blocker', 'suggestion', 'nit'),
  concern: oneOf(
    'readability',
    'maintainability',
    'correctness',
    'security',
    'accessibility',
    'performance'
  ),
  ruleNotFollowed: (value) => typeof value === 'boolean',
  area: oneOf(
    'javascript',
    'html',
    'styling',
    'tests',
    'python',
    'sql-migrations',
    'config-infra',
    'docs'
  ),
  preventableBy: oneOf('lint', 'rule', 'spec', 'none'),
  category: isText,
  rule: isTextOrNull,
  ruleStatus: oneOf('covered', 'unclear', 'missing', 'one-off'),
  summary: isText
}

const fail = (problem) => {
  console.error(`Nothing recorded. ${problem}`)
  process.exit(1)
}

const readLog = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

/**
 * @param {{ file: string, records: Record<string, unknown>[] }} addition - The log, and what to add to it
 */
const append = ({ file, records }) =>
  appendFileSync(
    file,
    records.map((record) => `${JSON.stringify(record)}\n`).join('')
  )

const readInput = () => {
  try {
    return JSON.parse(readFileSync(0, 'utf8')) ?? {}
  } catch (error) {
    return fail(`The input isn't valid JSON: ${error.message}`)
  }
}

// e.g. "tests.md > Fixtures" gives tests.md; a lint setting gives null.
const ruleFileOf = (rule) => {
  const file = rule?.split('>')[0].trim().split(/[\s/]/).at(-1)
  return file?.endsWith('.md') ? file : null
}

/**
 * @param {{ ref: string, file: string, category: string, rule: string | null }} finding - A finding, as logged
 * @returns {string} A key that findings of the same problem share
 */
const sameProblemKey = ({ ref, file, category, rule }) =>
  JSON.stringify([ref, file, category, rule])

const logged = readLog(findingsFile)
if (process.argv.includes('--categories')) {
  const categories = new Set(logged.map(({ category }) => category))
  console.log([...categories].sort().join(', ') || 'none yet')
  process.exit(0)
}

const { repo, branch, pr, headSha, model, effort, linesChanged, findings } =
  readInput()
const [, prRepo, prNumber] =
  pr?.match(/^https:\/\/github\.com\/DEFRA\/([\w.-]+)\/pull\/(\d+)/i) ?? []
if (pr && !prNumber) {
  fail(`"pr" should be the URL of a DEFRA GitHub PR, not ${pr}.`)
}
if (!headSha || !(pr || (repo && branch)) || !Array.isArray(findings)) {
  fail(
    'Give "headSha", "findings" (an array), and "pr" or "repo" and "branch".'
  )
}
const invalid = findings.flatMap((finding, index) => {
  const names = Object.keys(FIELDS).filter(
    (name) => !FIELDS[name](finding?.[name])
  )
  return names.length > 0 ? [`findings[${index}]: ${names.join(', ')}`] : []
})
if (invalid.length > 0) {
  fail(`Fix these fields and run it again:\n${invalid.join('\n')}`)
}

const reviewedRepo = (prRepo ?? repo).toLowerCase()
if (reviewedRepo === 'nrf-solution') {
  console.log("Nothing recorded: nrf-solution is tooling, so it isn't logged.")
  process.exit(0)
}

const now = new Date()
const context = {
  // The local date, as YYYY-MM-DD.
  date: now.toLocaleDateString('sv-SE'),
  at: now.toISOString(),
  ref: pr ? `${reviewedRepo}#${prNumber}` : `${reviewedRepo}@${branch}`,
  stage: pr ? 'pr' : 'coding',
  source: 'skill',
  headSha,
  ...(model && { model })
}

// The skill runs again after fixes, so a problem already logged on this PR or
// branch keeps its ID and isn't logged twice. The review lists those, so it
// can still be compared with another reviewer's.
const earlierIds = Map.groupBy(logged, sameProblemKey)
const added = []
const repeatedFindings = []
const ids = findings.map((finding) => {
  const fields = Object.fromEntries(
    Object.keys(FIELDS).map((name) => [name, finding[name]])
  )
  const record = {
    id: randomBytes(6).toString('hex'),
    ...context,
    ...fields,
    ruleFile: ruleFileOf(finding.rule)
  }
  const earlier = earlierIds.get(sameProblemKey(record))?.shift()
  if (earlier) {
    repeatedFindings.push(earlier.id)
  } else {
    added.push(record)
  }
  return (earlier ?? record).id
})

mkdirSync(insightsDir, { recursive: true })
append({ file: findingsFile, records: added })
append({
  file: reviewsFile,
  records: [
    {
      ...context,
      findings: added.length,
      ...(repeatedFindings.length > 0 && { repeatedFindings }),
      ...(effort && { effort }),
      ...(Number.isInteger(linesChanged) && { linesChanged })
    }
  ]
})
console.log(`Recorded ${added.length} new findings on ${context.ref}.`)
if (ids.length > 0) {
  console.log(`Finding IDs, in the order given: ${ids.join(', ')}`)
}
