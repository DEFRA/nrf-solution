import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { askModel, chosenHarness } from './harness.js'
import { config } from './config.js'
import { localDateOf, readRecords, summariseInsights } from './insights.js'
import { isAfter } from './insights-filters.js'
import { collatePatterns, isPrReview } from './patterns.js'
import { loadPrompt } from './prompt.js'
import { currentFindings } from './rule-renames.js'
import { readAllRuleSections } from './rule-sections.js'
import { readLastRulesRun, rulesRunSnapshot } from './rules-run.js'
import { rulesUpdates } from './rules-updates.js'
import { run } from './run.js'
import { checkOutOtherMain, parseSubmodules } from './workspace.js'

export const RULES_PATH = join('.ai', 'rules')

/** What the analysis answers in: its report, the renames its proposals make, and what got in its way. */
const ANALYSIS_SCHEMA = {
  type: 'object',
  required: ['report', 'renames', 'notes'],
  properties: {
    report: { type: 'string' },
    notes: { type: 'string' },
    renames: {
      type: 'array',
      items: {
        type: 'object',
        required: ['from', 'to'],
        properties: {
          from: { type: 'string' },
          to: { type: ['string', 'null'] },
          // The submodule whose rules it's in, if not nrf-solution's.
          repo: { type: ['string', 'null'] }
        }
      }
    }
  }
}

/**
 * A rename an analysis proposes, and the submodule whose rules it's in, if
 * they aren't nrf-solution's.
 * @typedef {Omit<import('./rule-renames.js').RuleRename, 'date'> & { repo?: string | null }} ProposedRename
 */

/**
 * One analysis of the findings for rule changes.
 * @typedef {object} RulesAnalysis
 * @property {string} id - When it was made, sortable, e.g. 2026-12-16T10-30-00.000Z
 * @property {string} generatedAt - When it was made (ISO)
 * @property {number} reviews - PR reviews it was made from
 * @property {string} [mainSha] - The commit of main whose rules it read; missing from analyses made before it was saved
 * @property {string} report - The proposals, in markdown
 * @property {ProposedRename[]} renames - The rules its proposals move, rename, merge or drop
 * @property {import('./rules-run.js').RulesRunSnapshot} snapshot - The insights it was made from, saved beside its report once it's applied, for the next analysis to compare with
 * @property {string | null} appliedOn - When its proposals were applied (YYYY-MM-DD), or null if not yet
 * @property {RuleChanges | null} [changes] - What applying it changed, and what it left; null or missing until it's applied
 * @property {string[]} [issues] - What went wrong while it ran, such as tool calls refused or failed, to improve the analysis by; missing from analyses made before it was noted
 * @property {string} [notes] - What the model said got in its way or could be better about the analysis itself, in markdown; empty if nothing
 * @property {number} [durationMs] - How long it took to run, once it started (not counting the wait in the queue)
 */

/**
 * What the model changed when it applied an analysis's proposals: the rules, skills, agents and docs here, and lint settings, rules and docs in the team's repos.
 * @typedef {object} RuleChanges
 * @property {string} made - The changes it made, in markdown
 * @property {import('./types.js').HarnessName} harness - The coding agent that made them, to credit
 * @property {string} notDone - The proposals it didn't make, and why (a lint setting in a submodule with work in progress, for example), in markdown
 * @property {string[]} [repos] - The repos it changed, submodules or beside the checkout, each needing its own PR; missing from analyses applied before it could change them
 * @property {string[]} [onMain] - The repos it switched to the latest main, so could change; missing from analyses applied before PRs were opened for you
 * @property {import('./rules-prs.js').RulesPullRequest[]} [prs] - The draft PRs opened for its changes; missing from analyses applied before they were
 * @property {import('./apply-repos.js').SkippedRepo[]} [skipped] - The repos it couldn't switch to the latest main, so left alone
 * @property {import('./rules-run.js').RuleTargets} [targets] - What its changes were meant to reduce, to measure them against; missing from analyses applied before it was saved
 * @property {PrWhy[]} [why] - A Why section for each PR to raise, giving the analysis's reasons for the changes in it; missing from analyses applied before it was drafted
 */

/**
 * What the model wrote for one PR raising an applied analysis's changes, with
 * a Why section for the reviewer to judge them on the problems they fix.
 * @typedef {object} PrWhy
 * @property {string} repo - The repo the PR is in: nrf-solution for the changes here, or a submodule or nrf-library
 * @property {string} section - The section, in markdown, starting with its "## Why" heading
 * @property {string} [summary] - What the PR changes, as a markdown list; missing from analyses applied before PRs were opened for you, as are the next two
 * @property {string} [notes] - What a reviewer must know, such as what's untested, as a markdown list; empty if nothing
 * @property {string} [blastRadius] - How much a fault could break, and why, e.g. "Low - rules for coding agents only"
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
 * The findings an analysis weighs: those since the last applied analysis's
 * rule changes merged to main (every one, before the first), less any from
 * before a later edit to the rule they cite, as they were found against its
 * old wording. A finding from the same day as an edit, or as an update when
 * it was saved before findings had a time, counts as before.
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], update: import('./rules-updates.js').RulesUpdate | null, lastChanged: Map<string, string | null> }} history - Every finding (each citing its rule where it is now) and review, the last rules update (null if none), and when each rule cited last changed (YYYY-MM-DD)
 * @returns {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], earlier: import('./insights.js').LoggedFinding[] }} The findings and reviews in the window, and the findings before it
 */
export function analysisWindow({ findings, reviews, update, lastChanged }) {
  const inWindow = (record) => isAfter({ record, update })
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

/** What the analysis reads of each problem a person raised. */
const RAISED_FIELDS = [
  'ref',
  'file',
  'severity',
  'concern',
  'category',
  'preventableBy',
  'rule',
  'ruleStatus',
  'summary'
]

/**
 * A problem a person raised on a merged PR that no agent's review had: those
 * RAISED_FIELDS of the finding, and whether an agent reviewed the PR too, so
 * missed it.
 * @typedef {Pick<import('./insights.js').LoggedFinding, 'ref' | 'file' | 'severity' | 'concern' | 'category' | 'preventableBy' | 'rule' | 'ruleStatus' | 'summary'> & { agentReviewed: boolean }} RaisedByPerson
 */

/**
 * What people raised, one by one: patterns split alike problems by how each
 * was classified, leave out one-offs, and show only a few examples.
 * @param {import('./insights.js').InsightLogs} logs - The findings in the window, and every review
 * @returns {RaisedByPerson[]} Each problem a person raised
 */
export function raisedByPeople({ findings, reviews }) {
  const logged = new Set(reviews.filter(isPrReview).map(({ ref }) => ref))
  return findings
    .filter(({ source }) => source === 'human')
    .map((finding) => ({
      ...Object.fromEntries(RAISED_FIELDS.map((name) => [name, finding[name]])),
      agentReviewed: Boolean(finding.agentReviewed) || logged.has(finding.ref)
    }))
}

/**
 * A finding caused by a wrong assumption about what the service needs.
 * @typedef {Pick<import('./insights.js').LoggedFinding, 'ref' | 'file' | 'source' | 'severity' | 'summary'>} WrongAssumption
 */

/**
 * Wrong assumptions one by one: they're all classified alike, so are one
 * pattern, which shows only a few examples.
 * @param {import('./insights.js').LoggedFinding[]} findings - The findings in the window
 * @returns {WrongAssumption[]} Each finding a clearer spec would have prevented
 */
export const wrongAssumptions = (findings) =>
  findings
    .filter(({ preventableBy }) => preventableBy === 'spec')
    .map(({ ref, file, source, severity, summary }) => ({
      ref,
      file,
      source,
      severity,
      summary
    }))

/**
 * A nit an agent found that no rule covers.
 * @typedef {Pick<import('./insights.js').LoggedFinding, 'ref' | 'file' | 'area' | 'category' | 'preventableBy' | 'summary'>} UncoveredNit
 */

/**
 * Nits no rule covers, one by one, to find lint settings for: patterns only
 * count one-offs and show a few examples of the rest, and most nits aren't
 * posted. Those people raised are listed with everything else people raised.
 * @param {import('./insights.js').LoggedFinding[]} findings - The findings in the window
 * @returns {UncoveredNit[]} Each nit an agent found that no rule covers
 */
export const uncoveredNits = (findings) =>
  findings
    .filter(
      ({ severity, ruleStatus, source }) =>
        severity === 'nit' && ruleStatus !== 'covered' && source !== 'human'
    )
    .map(({ ref, file, area, category, preventableBy, summary }) => ({
      ref,
      file,
      area,
      category,
      preventableBy,
      summary
    }))

/**
 * @param {{ owner: string, repo: string, branch: string, gh: typeof run }} lookup - The repo's owner and name, the branch, and how to run gh
 * @returns {Promise<number | null>} The number of the latest PR from the branch, open or not, or null if it has none
 */
async function latestPullRequestFrom({ owner, repo, branch, gh }) {
  const output = await gh({
    command: 'gh',
    args: [
      'pr',
      'list',
      '--repo',
      `${owner}/${repo}`,
      '--head',
      branch,
      '--state',
      'all',
      '--json',
      'number',
      '--jq',
      '.[0].number'
    ]
  })
  return Number(output.trim()) || null
}

/**
 * Finds the PR a branch was merged or proposed from, so a branch reviewed
 * while coding and its PR count as one piece of work. Each branch is looked up
 * once per analysis; one GitHub can't find keeps its branch, with a warning.
 * @param {{ owner: string, logger: Pick<import('./types.js').Logger, 'warn'>, gh?: typeof run }} lookup - The repos' owner, where to warn, and how to run gh
 * @returns {(branch: { repo: string, branch: string }) => Promise<number | null>} The PR's number, or null
 */
export function createPullRequestFinder({ owner, logger, gh = run }) {
  const found = new Map()
  return function pullRequestOf({ repo, branch }) {
    const key = `${repo}@${branch}`
    if (!found.has(key)) {
      found.set(
        key,
        latestPullRequestFrom({ owner, repo, branch, gh }).catch((error) => {
          logger.warn(
            `Couldn't find a PR for ${key}, so it counts apart from its PR: ${error.message}`
          )
          return null
        })
      )
    }
    return found.get(key)
  }
}

/**
 * Names each record's branch (nrf-frontend@NRF2-123) by its PR
 * (nrf-frontend#665) where it has one, for counting how many PRs a pattern is
 * seen on. The logs aren't changed.
 * @template {{ ref: string | null }} T
 * @param {{ records: T[], pullRequestOf: ReturnType<typeof createPullRequestFinder> }} lookup - Findings or reviews, and how to find a branch's PR
 * @returns {Promise<T[]>} The records, each branch with a PR named by it
 */
export async function withPullRequestRefs({ records, pullRequestOf }) {
  const branches = [
    ...new Set(
      records.map(({ ref }) => ref).filter((ref) => ref?.includes('@'))
    )
  ]
  // One at a time, so a long history can't hit GitHub's limit on bursts.
  const prRefs = new Map()
  for (const ref of branches) {
    const [repo, branch] = ref.split(/@(.*)/s)
    const number = await pullRequestOf({ repo, branch })
    prRefs.set(ref, number ? `${repo}#${number}` : ref)
  }
  return records.map((record) =>
    prRefs.has(record.ref) && prRefs.get(record.ref) !== record.ref
      ? { ...record, ref: prRefs.get(record.ref) }
      : record
  )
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
      cwd: join(cwd, section.repo ?? '')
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
 * @property {import('./rules-updates.js').RulesUpdate | null} update - When the last applied analysis's rule changes merged to main, or null if none has
 * @property {Map<string, import('./rule-sections.js').RuleSection>} sections - The rules' headings
 * @property {import('./patterns.js').Patterns} patterns - The findings in the window, collated into patterns
 * @property {RaisedByPerson[]} fromPeople - What people raised in the window
 * @property {WrongAssumption[]} assumptions - The wrong assumptions found in the window
 * @property {UncoveredNit[]} nits - The nits agents found in the window that no rule covers
 * @property {ReturnType<typeof earlierCounts>} earlier - Each pattern's counts before the window
 * @property {import('./insights.js').InsightsSummary} outcomes - What authors did about the findings in the window
 */

/**
 * Every finding (each citing its rule where it is now) and review, with each
 * branch named by its PR where it has one.
 * @param {Pick<import('./types.js').Logger, 'warn'>} logger - Where to warn of a branch GitHub can't look up
 * @returns {Promise<import('./insights.js').InsightLogs>} The logs
 */
async function logsByPullRequest(logger) {
  const pullRequestOf = createPullRequestFinder({
    owner: config.githubOwner,
    logger
  })
  return {
    findings: await withPullRequestRefs({
      records: await currentFindings(),
      pullRequestOf
    }),
    reviews: await withPullRequestRefs({
      records: await readRecords(config.reviewsFile),
      pullRequestOf
    })
  }
}

/**
 * The insights in this checkout, each finding citing its rule where it is
 * now: what the Insights page shows, and what's committed with any changes
 * applied. Teammates' reviews are included once main is pulled. Patterns are
 * collated from the findings since the last rules update (see
 * analysisWindow).
 * @param {{ cwd: string, submodules: string[], logger: Pick<import('./types.js').Logger, 'warn'>, onStep: import('./analysis-progress.js').OnStep }} read - The workspace's checkout of main, its submodules' paths, where to report problems it works around, and what to call with each step
 * @returns {Promise<Insights>} The insights
 */
async function readInsights({ cwd, submodules, logger, onStep }) {
  const lastRun = await readLastRulesRun()
  const { latest: update } = await rulesUpdates()
  const sections = await readAllRuleSections({
    cwd,
    rulesPath: RULES_PATH,
    submodules
  })
  onStep('Matching branches reviewed while coding to their PRs')
  const { findings, reviews } = await logsByPullRequest(logger)
  onStep('Finding when each rule cited last changed')
  const window = analysisWindow({
    findings,
    reviews,
    update,
    lastChanged: await ruleChangeDates({ findings, sections, cwd, logger })
  })
  return {
    findings,
    lastRun,
    update,
    sections,
    patterns: collatePatterns(window),
    fromPeople: raisedByPeople({ findings: window.findings, reviews }),
    assumptions: wrongAssumptions(window.findings),
    nits: uncoveredNits(window.findings),
    earlier: earlierCounts(window.earlier),
    outcomes: summariseInsights({
      findings: window.findings,
      outcomes: await readRecords(config.outcomesFile)
    })
  }
}

/**
 * @param {{ since: string, cwd: string, repo?: string }} changes - The day to start from (YYYY-MM-DD), the checkout of main, and the submodule to look in (nrf-solution itself if not given)
 * @returns {Promise<string[]>} The commits to the repo's rules since then, a submodule's starting with its path
 */
async function rulesCommits({ since, cwd, repo = '' }) {
  const log = await run({
    command: 'git',
    args: [
      'log',
      `--since=${since}`,
      '--date=short',
      `--format=${repo && `${repo}: `}%h %ad %s`,
      '--',
      RULES_PATH
    ],
    cwd: join(cwd, repo)
  })
  return log.split('\n').filter(Boolean)
}

/**
 * @param {{ lastRun: import('./rules-run.js').RulesRunSnapshot | null, cwd: string, submodules: string[] }} since - The last run, the checkout of main, and its submodules' paths
 * @returns {Promise<string>} The commits to the rules since the last run, one a line, or none if there's been no run
 */
async function rulesChangesSince({ lastRun, cwd, submodules }) {
  if (!lastRun) return ''
  const commits = await Promise.all(
    [undefined, ...submodules].map((repo) =>
      rulesCommits({ since: lastRun.date, cwd, repo })
    )
  )
  return commits.flat().join('\n')
}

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

/**
 * The tools the analysis may use: reading, and seeing the history of
 * nrf-solution and the team's other repos.
 * @param {string[]} repos - The other repos' paths in the workspace: submodules, and any cloned there
 * @returns {string[]} Allowed tool patterns
 */
export const analysisTools = (repos) => [
  'Read(./**)',
  'Grep(./**)',
  'Glob(./**)',
  // Read-only, to see what a rule commit changed, what a rule said when a
  // finding cited it, and when each line of it last changed.
  ...['git', ...repos.map((path) => `git -C ${path}`)].flatMap((git) =>
    ['show', 'log', 'diff', 'blame', 'ls-files'].map(
      (command) => `Bash(${git} ${command}:*)`
    )
  )
]

/**
 * Asks for Claude Code's prompt audit of the team's instructions only: left
 * to itself it also looks for yours, outside the workspace, and lists files
 * with shell commands, all of which are refused.
 */
const CLAUDE_AUDIT_PROMPT =
  "/doctor prompt-audit Audit only the instruction files in this checkout, which the team shares. Don't look for user-level ones in ~/.claude, managed ones, or any in parent folders. Find and read files with the Glob, Grep and Read tools, giving Glob one simple pattern at a time (no braces inside braces, which it rejects); the only shell commands allowed are git show, log, diff, blame and ls-files, run one at a time."

/**
 * Refuses an analysis with no PR reviews to read.
 * @param {Pick<Insights, 'patterns' | 'update'>} window - The patterns in the window, and the update it starts from
 */
function refuseEmptyWindow({ patterns, update }) {
  if (patterns.reviews > 0) return
  throw new Error(
    update
      ? 'No PR reviews since the rules were last updated from the insights.'
      : 'No reviews collated yet.'
  )
}

/**
 * @param {string} cwd - An nrf-solution checkout
 * @returns {Promise<string[]>} Its submodules' paths, e.g. frontend
 */
const submodulePaths = async (cwd) => [
  ...parseSubmodules(await readFile(join(cwd, '.gitmodules'), 'utf8')).values()
]

/**
 * Checks out the latest main of the team's repos that aren't submodules, such
 * as nrf-library, which holds the lint config the services share. The
 * analysis goes ahead without one that fails.
 * @param {{ repos?: string[], logger: Pick<import('./types.js').Logger, 'warn'>, checkOut?: typeof checkOutOtherMain }} checkout - The repos' names, where to say if one fails, and how to check one out
 * @returns {Promise<string[]>} The paths in the workspace of those checked out
 */
export async function checkOutOtherRepos({
  repos = config.siblingRepos,
  logger,
  checkOut = checkOutOtherMain
}) {
  const paths = await Promise.all(
    repos.map(async (repo) => {
      try {
        return await checkOut({ owner: config.githubOwner, repo })
      } catch (failure) {
        logger.warn(
          `Couldn't check out ${repo}, so the analysis goes without it: ${failure.message}`
        )
        return null
      }
    })
  )
  return paths.filter((path) => path !== null)
}

/**
 * Checks out the team's other repos, audits the instructions, then asks the
 * model for its analysis.
 * @param {{ insights: Insights, cwd: string, submodules: string[], logger: Pick<import('./types.js').Logger, 'warn'>, onStep: import('./analysis-progress.js').OnStep }} ask - What it reads from the insights, the workspace's checkout of main, its submodules' paths, where to say what got in its way, and what to call with each step
 * @returns {Promise<Pick<RulesAnalysis, 'report' | 'renames' | 'notes'>>} Its answer
 */
async function askForAnalysis({ insights, cwd, submodules, logger, onStep }) {
  onStep("Checking out the team's other repos on main")
  const otherRepos = await checkOutOtherRepos({ logger })
  const tools = analysisTools([...submodules, ...otherRepos])
  const audit = await promptAudit({ cwd, tools, logger, onStep })
  const prompt = await analysisPrompt({
    insights,
    cwd,
    submodules,
    otherRepos,
    audit
  })
  onStep('Starting the analysis')
  return askModel({
    task: 'review',
    cwd,
    schema: ANALYSIS_SCHEMA,
    tools: { allowed: tools },
    access: {},
    timeoutMs: config.reviewTimeoutMs,
    onStep,
    effort: config.rulesAnalysisEffort,
    logger,
    prompt
  })
}

/**
 * Analyses the findings in this checkout since the last applied analysis
 * for rule changes, in the workspace's checkout of main (latest rules), for
 * someone to read and apply. Nothing is saved until it's applied. Uses the
 * workspace, so the bridge queues it with reviews.
 * @param {{ now?: Date, logger?: Pick<import('./types.js').Logger, 'warn'>, onStep?: import('./analysis-progress.js').OnStep }} [options] - The time now, where to report problems it works around, and what to call with each step it takes
 * @returns {Promise<RulesAnalysis>} The analysis
 */
export async function analyseRules({
  now = new Date(),
  logger = console,
  onStep = () => {}
} = {}) {
  const cwd = config.workspaceDir
  const { logger: noted, issues } = notingLogger(logger)
  onStep('Checking out the latest rules on main')
  const mainSha = await checkOutLatestMain({ cwd })
  const submodules = await submodulePaths(cwd)
  const insights = await readInsights({
    cwd,
    submodules,
    logger: noted,
    onStep
  })
  const { patterns, outcomes, update } = insights
  refuseEmptyWindow({ patterns, update })
  const { report, renames, notes } = await askForAnalysis({
    insights,
    cwd,
    submodules,
    logger: noted,
    onStep
  })
  const generatedAt = now.toISOString()
  return {
    id: generatedAt.replaceAll(':', '-'),
    generatedAt,
    reviews: patterns.reviews,
    mainSha,
    report,
    renames,
    snapshot: rulesRunSnapshot({ patterns, outcomes, date: localDateOf(now) }),
    appliedOn: null,
    changes: null,
    issues,
    notes: notes ?? ''
  }
}

/**
 * A logger that also keeps what it warns of, for the analysis to show what
 * got in its way.
 * @param {Pick<import('./types.js').Logger, 'warn'>} logger - Where warnings go as well
 * @returns {{ logger: Pick<import('./types.js').Logger, 'warn'>, issues: string[] }} The logger, and what it has warned of so far
 */
function notingLogger(logger) {
  /** @type {string[]} */
  const issues = []
  return {
    issues,
    logger: {
      warn: (message) => {
        issues.push(message)
        logger.warn(message)
      }
    }
  }
}

/**
 * Checks out the latest main in the workspace, for the latest rules, with
 * each submodule at its own latest main.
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
  // Each submodule's own latest main (the branch .gitmodules names), not the
  // commit nrf-solution points to, which lags: their lint config and docs
  // as they are now. Reviews check out what they need again.
  await run({
    command: 'git',
    args: ['submodule', 'update', '--init', '--force', '--remote'],
    cwd
  })
  return (
    await run({ command: 'git', args: ['rev-parse', 'HEAD'], cwd })
  ).trim()
}

/**
 * Claude Code has an audit of its own, kept up to date with its models. Codex
 * hasn't, so it's asked for the same thing in full.
 * @returns {Promise<string>} What to ask the coding agent chosen
 */
const auditPrompt = async () =>
  chosenHarness().name === 'claude'
    ? CLAUDE_AUDIT_PROMPT
    : loadPrompt({ name: 'prompt-audit', values: {} })

/**
 * An audit of the instructions in the workspace's checkout
 * (CLAUDE.md, AGENTS.md, skills and agents) for what current models no
 * longer need, run on the team's model, for the analysis to weigh. Read-only,
 * like the analysis. The analysis goes ahead without it if it fails.
 * @param {{ cwd: string, tools: string[], logger: Pick<import('./types.js').Logger, 'warn'>, onStep: import('./analysis-progress.js').OnStep, ask?: typeof askModel }} audit - The workspace's checkout of main, the tools it may use, where to say if it fails, what to call with each step, and how to ask the model
 * @returns {Promise<string | null>} What it found, or null if it couldn't run
 */
export async function promptAudit({
  cwd,
  tools,
  logger,
  onStep,
  ask = askModel
}) {
  onStep('Auditing the instructions')
  try {
    return await ask({
      task: 'review',
      prompt: await auditPrompt(),
      cwd,
      tools: { allowed: tools },
      access: {},
      timeoutMs: config.reviewTimeoutMs,
      onStep,
      logger
    })
  } catch (failure) {
    logger.warn(
      `Couldn't audit the instructions, so the analysis goes without it: ${failure.message}`
    )
    return null
  }
}

/**
 * @param {unknown} value - What to show the model
 * @returns {string} It as indented JSON
 */
const toJson = (value) => JSON.stringify(value, null, 2)

/**
 * @param {Insights} insights - What the analysis reads from the insights
 * @returns {Record<string, string>} The findings and their counts, each as the prompt shows them
 */
const listedInsights = ({
  patterns,
  fromPeople,
  assumptions,
  nits,
  earlier,
  outcomes
}) => ({
  patterns: toJson(patterns),
  fromPeople: toJson(fromPeople),
  wrongAssumptions: toJson(assumptions),
  uncoveredNits: toJson(nits),
  earlier: toJson(earlier),
  outcomes: toJson(outcomes)
})

/**
 * The analysis prompt: the patterns since the last applied analysis, with
 * their counts before it, what's changed since, and the prompt audit.
 * @param {{ insights: Insights, cwd: string, submodules: string[], otherRepos: string[], audit: string | null }} analysis - What it reads from the insights, the workspace's checkout of main, its submodules' paths, the paths of other repos checked out there, and what the prompt audit found
 * @returns {Promise<string>} The prompt
 */
async function analysisPrompt({
  insights,
  cwd,
  submodules,
  otherRepos,
  audit
}) {
  const { findings, lastRun, update, sections } = insights
  return loadPrompt({
    name: 'update-rules',
    values: {
      ...listedInsights(insights),
      window: update
        ? `since the last applied analysis's rule changes merged to main, at ${update.at}`
        : '(all of them, as no analysis has been applied yet)',
      otherRepos:
        otherRepos.map((path) => `\`${path}\``).join(', ') ||
        "none: they couldn't be checked out this time",
      lastRun: lastRun ? toJson(lastRun) : 'null (this is the first run)',
      rulesChanges:
        (await rulesChangesSince({ lastRun, cwd, submodules })) || 'none',
      missingRules: toJson(missingRules({ findings, sections })),
      promptAudit: audit || "none: it couldn't be run this time"
    }
  })
}
