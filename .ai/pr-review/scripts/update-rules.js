// Analyses the review findings for rule changes: themes, lint settings, rules
// to add, reword, merge, trim or drop, and the renames those make. Runs a
// headless Claude Code session in the workspace's checkout of main (latest
// rules), over the findings on main and in this checkout. Prints the report
// and saves it in the cache for the Improve rules page.
//
// Run it with --apply (or press "Apply recommended changes" on the Improve
// rules page) to have the model make the latest analysis's proposals: the rules in
// this checkout's .ai/rules, and lint settings (fixing the code they flag) in
// each submodule with nothing uncommitted. It then records the analysis as
// applied: saves the snapshot the next analysis compares with, restarts the
// reminder, and saves the renames, so findings citing an old rule count under
// the new one. Review the edits with git diff, commit the rules with
// .ai/pr-review/insights, and raise a PR for each submodule it changed.
//
// Run it once 30 different PRs have been reviewed since the rules were last
// updated from an analysis; npm run insights and the Improve rules page say
// when it's due. Don't run it while the bridge is reviewing: both use the workspace.
//
// Usage: npm run update-rules [-- --apply] (in .ai/pr-review)

import { analyseRules, latestRulesAnalysis } from '../src/rules-analysis.js'
import {
  AnalysisRefused,
  applyRuleChanges,
  prepareToApply
} from '../src/rules-apply.js'
import { currentRulesRunStatus } from '../src/rules-run.js'

if (process.argv.includes('--apply')) {
  await applyLatest()
} else {
  const status = await currentRulesRunStatus()
  if (!status.due) {
    console.warn(`${status.message} Running anyway; themes may not show yet.`)
  }
  const analysis = await analyseRules({ onStep: (step) => console.log(step) })
  console.log(analysis.report)
  console.log(
    `\nTo have the model make these changes, run npm run update-rules -- --apply.`
  )
}

/**
 * Makes the latest analysis's rule changes, saying what it changed. Unlike
 * the page, it doesn't wait for the bridge: don't run it while the bridge is
 * analysing or applying.
 */
async function applyLatest() {
  const latest = await latestRulesAnalysis()
  let prepared
  try {
    // An empty ID, if there's no analysis, is refused as no analysis.
    prepared = await prepareToApply({ id: latest?.id ?? '' })
  } catch (error) {
    if (!(error instanceof AnalysisRefused)) throw error
    console.error(error.message)
    process.exitCode = 1
    return
  }
  const analysis = await applyRuleChanges({
    analysis: prepared,
    onStep: (step) => console.log(step)
  })
  console.log(`\nChanged:\n${analysis.changes?.made}`)
  if (analysis.changes?.notDone) {
    console.log(`\nNot done:\n${analysis.changes.notDone}`)
  }
  console.log(
    `\nReview the changes with git diff, then commit .ai/rules with .ai/pr-review/insights.`
  )
  for (const { path, reason } of analysis.changes?.skipped ?? []) {
    console.log(
      `Couldn't switch ${path} to the latest main, so left it alone: ${reason}.`
    )
  }
  if (analysis.changes?.repos?.length) {
    console.log(
      `Lint changes are in ${analysis.changes.repos.join(', ')}: run each repo's tests, then raise a PR for each.`
    )
  }
}
