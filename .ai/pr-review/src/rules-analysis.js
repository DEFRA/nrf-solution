import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { askModel } from './ask-model.js'
import { config } from './config.js'
import { localDateOf, readRecords, summariseInsights } from './insights.js'
import { collatePatterns } from './patterns.js'
import { loadPrompt } from './prompt.js'
import { currentFindings } from './rule-renames.js'
import { readRuleSections } from './rule-sections.js'
import { readLastRulesRun, rulesRunSnapshot } from './rules-run.js'
import { run } from './run.js'

export const RULES_PATH = join('.ai', 'rules')

/** What the analysis answers in: its report, and the renames its proposals make. */
const ANALYSIS_SCHEMA = {
  type: 'object',
  required: ['report', 'renames'],
  properties: {
    report: { type: 'string' },
    renames: {
      type: 'array',
      items: {
        type: 'object',
        required: ['from', 'to'],
        properties: {
          from: { type: 'string' },
          to: { type: ['string', 'null'] }
        }
      }
    }
  }
}

/**
 * One analysis of the findings for rule changes.
 * @typedef {object} RulesAnalysis
 * @property {string} id - When it was made, sortable, e.g. 2026-12-16T10-30-00.000Z
 * @property {string} generatedAt - When it was made (ISO)
 * @property {number} reviews - PR reviews it was made from
 * @property {string} [mainSha] - The commit of main whose rules it read; missing from analyses made before it was saved
 * @property {string} report - The proposals, in markdown
 * @property {Array<Omit<import('./rule-renames.js').RuleRename, 'date'>>} renames - The rules its proposals move, rename, merge or drop
 * @property {import('./rules-run.js').RulesRunSnapshot} snapshot - The insights it was made from, saved as the last rules run once it's applied
 * @property {string | null} appliedOn - When its proposals were applied (YYYY-MM-DD), or null if not yet
 * @property {RuleChanges | null} [changes] - What applying it changed, and what it left; null or missing until it's applied
 */

/**
 * What the model changed when it applied an analysis's proposals: the rules, and lint settings in submodules.
 * @typedef {object} RuleChanges
 * @property {string} made - The changes it made, in markdown
 * @property {string} notDone - The proposals it didn't make, and why (a lint setting in a submodule with work in progress, for example), in markdown
 * @property {string[]} [repos] - The submodules it changed, each needing its own PR; missing from analyses applied before it could change them
 * @property {import('./apply-repos.js').SkippedRepo[]} [skipped] - The submodules it couldn't switch to the latest main, so left alone
 * @property {import('./rules-run.js').RuleTargets} [targets] - What its changes were meant to reduce, to measure them against; missing from analyses applied before it was saved
 */

/**
 * @param {string} rule - A rule as findings cite it, e.g. "tests.md > Fixtures"
 * @returns {string} The key its section is found by: the file and the last heading
 */
const sectionKeyOf = (rule) => {
  const [file, ...headings] = rule.split('>').map((part) => part.trim())
  return `${file} > ${headings.at(-1) ?? ''}`
}

/**
 * @param {import('./insights.js').LoggedFinding[]} findings - The findings
 * @returns {string[]} Each rule they cite, once
 */
const citedRules = (findings) => [
  ...new Set(findings.map(({ rule }) => rule).filter((rule) => rule !== null))
]

/**
 * Rules findings cite that no heading matches any more: renamed or moved by
 * hand, without a rename saved.
 * @param {{ findings: import('./insights.js').LoggedFinding[], sections: Map<string, import('./rule-sections.js').RuleSection> }} check - The findings, each citing its rule where it is now, and the rules' headings
 * @returns {Array<{ rule: string, findings: number }>} Each missing rule, with how many findings cite it
 */
export function missingRules({ findings, sections }) {
  const counts = new Map()
  for (const { rule } of findings) {
    if (rule !== null && !sections.has(sectionKeyOf(rule))) {
      counts.set(rule, (counts.get(rule) ?? 0) + 1)
    }
  }
  return [...counts].map(([rule, count]) => ({ rule, findings: count }))
}

/**
 * @typedef {object} FindingsAndPrs
 * @property {number} findings - How many findings
 * @property {number} prs - How many PRs or branches they were on
 */

/**
 * @param {import('./insights.js').LoggedFinding[]} findings - The findings
 * @returns {FindingsAndPrs} How many there are, and on how many PRs or branches
 */
const countOf = (findings) => ({
  findings: findings.length,
  prs: new Set(findings.map(({ ref }) => ref).filter(Boolean)).size
})

/**
 * The findings an analysis weighs: those since the last applied analysis
 * (every one, before the first), less any from before a later edit to the
 * rule they cite, as they were found against its old wording. A finding from
 * the same day as either counts as before: it may be what prompted it.
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], since: string | null, lastChanged: Map<string, string | null> }} history - Every finding (each citing its rule where it is now) and review, when an analysis was last applied (YYYY-MM-DD; null if never), and when each rule cited last changed
 * @returns {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], earlier: import('./insights.js').LoggedFinding[] }} The findings and reviews in the window, and the findings before it
 */
export function analysisWindow({ findings, reviews, since, lastChanged }) {
  const inWindow = ({ date }) => since === null || date > since
  const isCurrent = (finding) => {
    const edited = finding.rule && (lastChanged.get(finding.rule) ?? null)
    return inWindow(finding) && (!edited || finding.date > edited)
  }
  return {
    findings: findings.filter(isCurrent),
    reviews: reviews.filter(inWindow),
    earlier: findings.filter((finding) => !isCurrent(finding))
  }
}

/**
 * How many findings, and on how many PRs or branches, each pattern had
 * before the window or against an older wording of its rule: enough to spot one that keeps coming back, without
 * weighing old findings again. One-offs aren't counted.
 * @param {import('./insights.js').LoggedFinding[]} earlier - The findings left out of the window
 * @returns {Array<Pick<import('./patterns.js').Pattern, 'category' | 'rule' | 'ruleStatus'> & FindingsAndPrs>} Each pattern's counts, most findings first
 */
export function earlierCounts(earlier) {
  const groups = Map.groupBy(
    earlier.filter(({ ruleStatus }) => ruleStatus !== 'one-off'),
    ({ category, rule, ruleStatus }) =>
      JSON.stringify([category, rule, ruleStatus])
  )
  return [...groups.values()]
    .map((found) => {
      const [{ category, rule, ruleStatus }] = found
      return { category, rule, ruleStatus, ...countOf(found) }
    })
    .sort((a, b) => b.findings - a.findings)
}

/**
 * @param {{ section: import('./rule-sections.js').RuleSection, cwd: string, logger: Pick<import('./types.js').Logger, 'warn'> }} lookup - The rule's section, the nrf-solution checkout to look in, and where to say if git can't tell
 * @returns {Promise<string | null>} When the section's lines last changed (YYYY-MM-DD), or null if git can't tell
 */
async function sectionLastChanged({ section, cwd, logger }) {
  try {
    const date = await run({
      command: 'git',
      args: [
        'log',
        '--max-count=1',
        `-L${section.start},${section.end}:${join(RULES_PATH, section.file)}`,
        '--format=%ad',
        '--date=short',
        '--no-patch'
      ],
      cwd
    })
    return date.trim() || null
  } catch (error) {
    logger.warn(
      `Couldn't find when ${section.file} lines ${section.start}-${section.end} last changed: ${error.message}`
    )
    return null
  }
}

/**
 * What the analysis reads from the insights logs.
 * @typedef {object} Insights
 * @property {import('./insights.js').LoggedFinding[]} findings - Every finding, to find rules they cite that have moved
 * @property {import('./rules-run.js').RulesRunSnapshot | null} lastRun - The last applied analysis's snapshot, or null if none has been applied
 * @property {Map<string, import('./rule-sections.js').RuleSection>} sections - The rules' headings
 * @property {import('./patterns.js').Patterns} patterns - The findings in the window, collated into patterns
 * @property {ReturnType<typeof earlierCounts>} earlier - Each pattern's counts before the window
 * @property {import('./insights.js').InsightsSummary} outcomes - What authors did about every finding
 */

/**
 * The insights in this checkout, each finding citing its rule where it is
 * now: what the Insights page shows, and what's committed with any changes
 * applied. Teammates' reviews are included once main is pulled. Patterns are
 * collated from the findings since the last applied analysis (see
 * analysisWindow).
 * @param {{ cwd: string, logger: Pick<import('./types.js').Logger, 'warn'>, onStep: import('./analysis-progress.js').OnStep }} read - The workspace's checkout of main, where to report problems it works around, and what to call with each step
 * @returns {Promise<Insights>} The insights
 */
async function readInsights({ cwd, logger, onStep }) {
  const findings = await currentFindings()
  const lastRun = await readLastRulesRun(config.lastRulesRunFile)
  const sections = await readRuleSections(join(cwd, RULES_PATH))
  onStep('Finding when each rule cited last changed')
  const window = analysisWindow({
    findings,
    reviews: await readRecords(config.reviewsFile),
    since: lastRun?.date ?? null,
    lastChanged: await ruleChangeDates({ findings, sections, cwd, logger })
  })
  return {
    findings,
    lastRun,
    sections,
    patterns: collatePatterns(window),
    earlier: earlierCounts(window.earlier),
    outcomes: summariseInsights({
      findings,
      outcomes: await readRecords(config.outcomesFile)
    })
  }
}

/**
 * @param {{ lastRun: import('./rules-run.js').RulesRunSnapshot | null, cwd: string }} since - The last run, and the checkout of main
 * @returns {Promise<string>} The commits to the rules since the last run, one a line, or none if there's been no run
 */
const rulesChangesSince = async ({ lastRun, cwd }) =>
  lastRun
    ? (
        await run({
          command: 'git',
          args: [
            'log',
            `--since=${lastRun.date}`,
            '--date=short',
            '--format=%h %ad %s',
            '--',
            RULES_PATH
          ],
          cwd
        })
      ).trim()
    : ''

/**
 * @param {{ findings: import('./insights.js').LoggedFinding[], sections: Map<string, import('./rule-sections.js').RuleSection>, cwd: string, logger: Pick<import('./types.js').Logger, 'warn'> }} lookup - The findings, the rules' headings, the checkout of main, and where to say if git can't tell
 * @returns {Promise<Map<string, string | null>>} When each rule the findings cite last changed (YYYY-MM-DD), or null if its heading or history can't be found
 */
async function ruleChangeDates({ findings, sections, cwd, logger }) {
  return new Map(
    await Promise.all(
      citedRules(findings).map(async (rule) => {
        const section = sections.get(sectionKeyOf(rule))
        return /** @type {[string, string | null]} */ ([
          rule,
          section ? await sectionLastChanged({ section, cwd, logger }) : null
        ])
      })
    )
  )
}

/** The tools the analysis may use: reading, and seeing rules' history. */
const ANALYSIS_TOOLS = [
  'Read(./**)',
  'Grep(./**)',
  'Glob(./**)',
  // Read-only, to see what a rule commit changed or what a rule said when a
  // finding cited it.
  'Bash(git show:*)',
  'Bash(git log:*)'
]

/**
 * Analyses the findings in this checkout since the last applied analysis
 * for rule changes, in the
 * workspace's checkout of main (latest rules), and saves the analysis
 * for someone to apply. Uses the workspace, so the bridge queues it with
 * reviews.
 * @param {{ now?: Date, logger?: Pick<import('./types.js').Logger, 'warn'>, onStep?: import('./analysis-progress.js').OnStep }} [options] - The time now, where to report problems it works around, and what to call with each step it takes
 * @returns {Promise<RulesAnalysis>} The analysis
 */
export async function analyseRules({
  now = new Date(),
  logger = console,
  onStep = () => {}
} = {}) {
  const cwd = config.workspaceDir
  onStep('Checking out the latest rules on main')
  const mainSha = await checkOutLatestMain({ cwd })
  const insights = await readInsights({ cwd, logger, onStep })
  const { patterns, outcomes, lastRun } = insights
  if (patterns.reviews === 0) {
    throw new Error(
      lastRun
        ? 'No PR reviews since the rules were last updated from the insights.'
        : 'No reviews collated yet.'
    )
  }
  const prompt = await analysisPrompt({ insights, cwd })
  onStep('Starting the model')
  /** @type {Pick<RulesAnalysis, 'report' | 'renames'>} */
  const { report, renames } = await askModel({
    cwd,
    schema: ANALYSIS_SCHEMA,
    tools: ANALYSIS_TOOLS,
    onStep,
    prompt
  })
  const generatedAt = now.toISOString()
  /** @type {RulesAnalysis} */
  const analysis = {
    id: generatedAt.replaceAll(':', '-'),
    generatedAt,
    reviews: patterns.reviews,
    mainSha,
    report,
    renames,
    snapshot: rulesRunSnapshot({ patterns, outcomes, date: localDateOf(now) }),
    appliedOn: null,
    changes: null
  }
  await saveAnalysis(analysis)
  return analysis
}

/**
 * Checks out the latest main in the workspace, for the latest rules.
 * @param {{ cwd: string }} workspace - The workspace's checkout
 * @returns {Promise<string>} The commit checked out
 */
async function checkOutLatestMain({ cwd }) {
  await run({ command: 'git', args: ['fetch', 'origin', 'main'], cwd })
  await run({
    command: 'git',
    args: ['checkout', '--force', '--detach', 'origin/main'],
    cwd
  })
  return (
    await run({ command: 'git', args: ['rev-parse', 'HEAD'], cwd })
  ).trim()
}

/**
 * The analysis prompt: the patterns since the last applied analysis, with
 * their counts before it, and what's changed since.
 * @param {{ insights: Insights, cwd: string }} analysis - What it reads from the insights, and the workspace's checkout of main
 * @returns {Promise<string>} The prompt
 */
async function analysisPrompt({ insights, cwd }) {
  const { findings, lastRun, sections, patterns, earlier, outcomes } = insights
  const toJson = (value) => JSON.stringify(value, null, 2)
  return loadPrompt({
    name: 'update-rules',
    values: {
      window: lastRun
        ? `since the last applied analysis, on ${lastRun.date}`
        : '(all of them, as no analysis has been applied yet)',
      patterns: toJson(patterns),
      earlier: toJson(earlier),
      outcomes: toJson(outcomes),
      lastRun: lastRun ? toJson(lastRun) : 'null (this is the first run)',
      rulesChanges: (await rulesChangesSince({ lastRun, cwd })) || 'none',
      missingRules: toJson(missingRules({ findings, sections }))
    }
  })
}

/**
 * @param {RulesAnalysis} analysis - The analysis to save
 */
export async function saveAnalysis(analysis) {
  await mkdir(config.rulesAnalysesDir, { recursive: true })
  await writeFile(
    join(config.rulesAnalysesDir, `${analysis.id}.json`),
    `${JSON.stringify(analysis, null, 2)}\n`
  )
}

/**
 * @returns {Promise<RulesAnalysis | null>} The latest analysis, or null if there's been none
 */
export async function latestRulesAnalysis() {
  if (!existsSync(config.rulesAnalysesDir)) return null
  const [latest] = (await readdir(config.rulesAnalysesDir))
    .filter((name) => name.endsWith('.json'))
    .sort()
    .reverse()
  return latest
    ? JSON.parse(await readFile(join(config.rulesAnalysesDir, latest), 'utf8'))
    : null
}
