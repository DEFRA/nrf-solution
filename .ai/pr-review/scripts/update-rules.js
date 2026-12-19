// Analyses the review findings for rule changes: themes, lint settings, rules
// to add, reword, merge, trim or drop, and the renames those make. Runs a
// headless Claude Code session in the workspace's checkout of main (latest
// rules), over the findings on main and in this checkout. Prints the report,
// then asks whether to apply it. Nothing is saved unless it's applied: an
// analysis is easy to run again.
//
// Applying (or pressing "Apply recommended changes" on the Improve rules page)
// has the model make the proposals: the rules in this checkout's .ai/rules,
// and lint settings (fixing the code they flag) in each submodule with
// nothing uncommitted. It then records the analysis as applied: saves its
// report and the snapshot the next analysis compares with, restarts the
// reminder, and saves the renames, so findings citing an old rule count under
// the new one. Review the edits with git diff, commit the rules with
// .ai/pr-review/insights, and raise a PR for each submodule it changed.
//
// Run it once 30 different PRs have been reviewed since the rules were last
// updated from an analysis; npm run insights and the Improve rules page say
// when it's due. Don't run it while the bridge is reviewing: both use the workspace.
//
// Usage: npm run update-rules (in .ai/pr-review)

import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'

import { analyseRules } from '../src/rules-analysis.js'
import {
  AnalysisRefused,
  applyRuleChanges,
  prepareToApply
} from '../src/rules-apply.js'
import { currentRulesRunStatus } from '../src/rules-run.js'

const status = await currentRulesRunStatus()
if (!status.due) {
  console.warn(`${status.message} Running anyway; themes may not show yet.`)
}
const analysis = await analyseRules({ onStep: (step) => console.log(step) })
console.log(analysis.report)
if (await confirmApply()) await apply(analysis)

/**
 * @returns {Promise<boolean>} Whether the person wants the model to make the report's changes; false when no one can answer
 */
async function confirmApply() {
  if (!stdin.isTTY) return false
  const prompt = createInterface({ input: stdin, output: stdout })
  const answer = await prompt.question(
    '\nHave the model make these changes? It edits .ai/rules and turns on lint settings in clean submodules. [y/N] '
  )
  prompt.close()
  return /^y(es)?$/i.test(answer.trim())
}

/**
 * Makes an analysis's rule changes, saying what it changed. Unlike the page,
 * it doesn't wait for the bridge: don't run it while the bridge is analysing
 * or applying.
 * @param {import('../src/rules-analysis.js').RulesAnalysis} latest - The analysis just made
 */
async function apply(latest) {
  let prepared
  try {
    prepared = await prepareToApply({ analysis: latest, id: latest.id })
  } catch (error) {
    if (!(error instanceof AnalysisRefused)) throw error
    console.error(error.message)
    process.exitCode = 1
    return
  }
  const applied = await applyRuleChanges({
    analysis: prepared,
    onStep: (step) => console.log(step)
  })
  console.log(`\nChanged:\n${applied.changes?.made}`)
  if (applied.changes?.notDone) {
    console.log(`\nNot done:\n${applied.changes.notDone}`)
  }
  console.log(
    `\nReview the changes with git diff, then commit .ai/rules with .ai/pr-review/insights.`
  )
  for (const { path, reason } of applied.changes?.skipped ?? []) {
    console.log(
      `Couldn't switch ${path} to the latest main, so left it alone: ${reason}.`
    )
  }
  if (applied.changes?.repos?.length) {
    console.log(
      `Lint changes are in ${applied.changes.repos.join(', ')}: run each repo's tests, then raise a PR for each.`
    )
  }
}
