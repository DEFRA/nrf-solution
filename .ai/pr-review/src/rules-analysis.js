import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { askModel } from './ask-model.js'
import { config } from './config.js'
import { localDateOf, readRecords, summariseInsights } from './insights.js'
import { collatePatterns } from './patterns.js'
import { loadPrompt } from './prompt.js'
import { currentFindings } from './rule-renames.js'
import { rulesEffect } from './rules-effect.js'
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
 * @property {import('./rules-effect.js').RuleTargets} [targets] - What its changes were meant to reduce, to measure them against; missing from analyses applied before it was saved
 */

/**
 * A heading in a rules file, with the lines its section covers.
 * @typedef {object} RuleSection
 * @property {string} file - The rules file, e.g. tests.md
 * @property {number} start - The heading's line, from 1
 * @property {number} end - The section's last line, before the next heading at the same level or higher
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
 * Finds every heading in some rules files, skipping lines in code blocks.
 * @param {Array<{ file: string, text: string }>} files - Each rules file's name and contents
 * @returns {Map<string, RuleSection>} Each heading's section, by file and heading, e.g. "tests.md > Fixtures"
 */
export function ruleSections(files) {
  const sections = new Map()
  for (const { file, text } of files) {
    const lines = text.split('\n')
    const headings = []
    let inCode = false
    lines.forEach((line, index) => {
      if (line.startsWith('```')) inCode = !inCode
      const heading = !inCode && /^(#+)\s+(.+?)\s*$/.exec(line)
      if (heading) {
        headings.push({
          level: heading[1].length,
          text: heading[2],
          line: index + 1
        })
      }
    })
    headings.forEach((heading, index) => {
      const next = headings
        .slice(index + 1)
        .find(({ level }) => level <= heading.level)
      sections.set(`${file} > ${heading.text}`, {
        file,
        start: heading.line,
        end: next ? next.line - 1 : lines.length
      })
    })
  }
  return sections
}

/**
 * @param {string} rulesDir - The rules folder
 * @returns {Promise<Map<string, RuleSection>>} Every heading's section in its markdown files
 */
export async function readRuleSections(rulesDir) {
  const names = (await readdir(rulesDir)).filter((name) => name.endsWith('.md'))
  return ruleSections(
    await Promise.all(
      names.map(async (file) => ({
        file,
        text: await readFile(join(rulesDir, file), 'utf8')
      }))
    )
  )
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
 * @param {{ findings: import('./insights.js').LoggedFinding[], sections: Map<string, RuleSection> }} check - The findings, each citing its rule where it is now, and the rules' headings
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
 * Splits each rule's findings into those found before its section last
 * changed and those found after. Findings from before may already be fixed
 * by the change; findings after show the change didn't work, or the rule has
 * drifted from how the code is written. A finding from the same day as the
 * change counts as before: it may be what prompted it.
 * @param {{ findings: import('./insights.js').LoggedFinding[], lastChanged: Map<string, string | null> }} history - The findings, each citing its rule where it is now, and when each rule's section last changed (YYYY-MM-DD), or null if it can't be found
 * @returns {Array<{ rule: string, lastChanged: string | null, before: FindingsAndPrs, after: FindingsAndPrs }>} Each rule cited, most findings since its last change first
 */
export function ruleHistory({ findings, lastChanged }) {
  return citedRules(findings)
    .map((rule) => {
      const changed = lastChanged.get(rule) ?? null
      const cited = findings.filter((finding) => finding.rule === rule)
      const isAfter = ({ date }) => changed !== null && date > changed
      return {
        rule,
        lastChanged: changed,
        before: countOf(cited.filter((finding) => !isAfter(finding))),
        after: countOf(cited.filter(isAfter))
      }
    })
    .sort((a, b) => b.after.findings - a.after.findings)
}

/**
 * Adds to each pattern how many of its findings (and PRs or branches) came
 * after the rules last changed, so the analysis judges the rules as they are
 * now. For a pattern citing a rule, that's after its section last changed;
 * for one citing none, after any rule last changed, since a rule added then
 * may cover it. With no date known, every finding counts. A finding from the
 * same day as the change counts as before, as in ruleHistory.
 * @param {{ patterns: import('./patterns.js').Pattern[], findings: import('./insights.js').LoggedFinding[], lastChanged: Map<string, string | null>, rulesLastChanged: string | null }} history - The patterns, their findings (each citing its rule where it is now), when each rule cited last changed, and when any rule last changed (YYYY-MM-DD)
 * @returns {Array<import('./patterns.js').Pattern & { sinceRulesChanged: { since: string | null } & FindingsAndPrs }>} The patterns, each with its findings since then
 */
export function sinceRulesChanged({
  patterns,
  findings,
  lastChanged,
  rulesLastChanged
}) {
  return patterns.map((pattern) => {
    const since = pattern.rule
      ? (lastChanged.get(pattern.rule) ?? null)
      : rulesLastChanged
    const recent = findings.filter(
      (finding) =>
        finding.category === pattern.category &&
        finding.rule === pattern.rule &&
        finding.ruleStatus === pattern.ruleStatus &&
        (since === null || finding.date > since)
    )
    return { ...pattern, sinceRulesChanged: { since, ...countOf(recent) } }
  })
}

/**
 * @param {{ cwd: string }} checkout - The checkout of main
 * @returns {Promise<string | null>} When any rule last changed (YYYY-MM-DD), or null if git can't tell
 */
const rulesLastChangedIn = async ({ cwd }) =>
  (
    await run({
      command: 'git',
      args: [
        'log',
        '--max-count=1',
        '--format=%ad',
        '--date=short',
        '--',
        RULES_PATH
      ],
      cwd
    })
  ).trim() || null

/**
 * @param {{ section: RuleSection, cwd: string, logger: Pick<import('./types.js').Logger, 'warn'> }} lookup - The rule's section, the nrf-solution checkout to look in, and where to say if git can't tell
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
 * @property {import('./insights.js').LoggedFinding[]} findings - Every finding
 * @property {import('./insights.js').ReviewRecord[]} reviews - Every review
 * @property {import('./patterns.js').Patterns} patterns - The findings collated into patterns
 * @property {import('./insights.js').InsightsSummary} outcomes - What authors did about the findings
 */

/**
 * The insights in this checkout, each finding citing its rule where it is
 * now: what the Insights page shows, and what's committed with any changes
 * applied. Teammates' reviews are included once main is pulled.
 * @returns {Promise<Insights>} The findings, reviews, patterns and outcomes
 */
async function readInsights() {
  const findings = await currentFindings()
  const reviews = await readRecords(config.reviewsFile)
  return {
    findings,
    reviews,
    patterns: collatePatterns({ findings, reviews }),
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
 * @param {{ findings: import('./insights.js').LoggedFinding[], sections: Map<string, RuleSection>, cwd: string, logger: Pick<import('./types.js').Logger, 'warn'> }} lookup - The findings, the rules' headings, the checkout of main, and where to say if git can't tell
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
 * Analyses every finding in this checkout for rule changes, in the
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
  const insights = await readInsights()
  const { patterns, outcomes } = insights
  if (patterns.reviews === 0) throw new Error('No reviews collated yet.')
  const prompt = await analysisPrompt({ insights, cwd, logger, onStep })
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
 * The analysis prompt: the collated patterns, each counted since its rule
 * last changed, with the rules' history and the last applied changes' effect.
 * @param {{ insights: Insights, cwd: string, logger: Pick<import('./types.js').Logger, 'warn'>, onStep: import('./analysis-progress.js').OnStep }} analysis - The findings, reviews, patterns and outcomes, the workspace's checkout, where to report problems it works around, and what to call with each step
 * @returns {Promise<string>} The prompt
 */
async function analysisPrompt({ insights, cwd, logger, onStep }) {
  const { findings, reviews, patterns, outcomes } = insights
  const lastRun = await readLastRulesRun(config.lastRulesRunFile)
  const sections = await readRuleSections(join(cwd, RULES_PATH))
  onStep('Finding when each rule cited last changed')
  const lastChanged = await ruleChangeDates({ findings, sections, cwd, logger })
  const toJson = (value) => JSON.stringify(value, null, 2)
  return loadPrompt({
    name: 'update-rules',
    values: {
      patterns: toJson({
        ...patterns,
        patterns: sinceRulesChanged({
          patterns: patterns.patterns,
          findings,
          lastChanged,
          rulesLastChanged: await rulesLastChangedIn({ cwd })
        })
      }),
      outcomes: toJson(outcomes),
      lastRun: lastRun ? toJson(lastRun) : 'null (this is the first run)',
      rulesChanges: (await rulesChangesSince({ lastRun, cwd })) || 'none',
      ruleHistory: toJson(ruleHistory({ findings, lastChanged })),
      missingRules: toJson(missingRules({ findings, sections })),
      effect: lastRun
        ? toJson(rulesEffect({ findings, reviews, lastRun }))
        : 'null (no changes applied yet)'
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
