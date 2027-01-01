import { mkdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

import {
  applyRepos,
  changedRepos,
  changesIn,
  repoTools
} from './apply-repos.js'
import { config } from './config.js'
import { askModel, chosenHarness } from './harness.js'
import { appendRecords, localDateOf } from './insights.js'
import { categoriesOf, currentPatterns } from './patterns.js'
import { loadPrompt } from './prompt.js'
import { RULES_PATH } from './rules-analysis.js'
import { openRepoPullRequests, openSolutionPullRequest } from './rules-prs.js'
import { run } from './run.js'

/** Why an analysis can't be applied now: something the person can act on, not a fault. A class so callers can tell it apart with instanceof. */
export class AnalysisRefused extends Error {}

/** The insights logs, which the bridge writes to while reviews run. */
const INSIGHTS_PATH = join('.ai', 'pr-review', 'insights')

/** What the model answers in once it's applied the proposals. */
const APPLY_SCHEMA = {
  type: 'object',
  required: ['made', 'notDone', 'targets', 'why'],
  properties: {
    made: { type: 'string' },
    notDone: { type: 'string' },
    why: {
      type: 'array',
      items: {
        type: 'object',
        required: ['repo', 'summary', 'section', 'notes', 'blastRadius'],
        properties: {
          repo: { type: 'string' },
          summary: { type: 'string' },
          section: { type: 'string' },
          notes: { type: 'string' },
          blastRadius: { type: 'string' }
        }
      }
    },
    targets: {
      type: 'object',
      required: ['rules', 'categories'],
      properties: {
        rules: { type: 'array', items: { type: 'string' } },
        categories: { type: 'array', items: { type: 'string' } }
      }
    }
  }
}

/** Folders applying edits in this checkout: the rules, skills (with their check scripts), agents and docs. */
const EDITED_FOLDERS = [RULES_PATH, '.ai/skills', '.ai/agents', 'docs']
/** Files applying edits in this checkout: what loads into every agent's context, and the README. */
const EDITED_FILES = ['AGENTS.md', '.claude/CLAUDE.md', 'README.md']
const EDITED_PATHS = [...EDITED_FOLDERS, ...EDITED_FILES]
/** What the analysis proposes exact wording for, so must be as it read them. */
const READ_PATHS = [RULES_PATH, 'AGENTS.md']

/** As a person reads them, e.g. in what to restore. */
const EDITED = `${EDITED_PATHS.slice(0, -1).join(', ')} and ${EDITED_PATHS.at(-1)}`

/** The Claude Code tools applying may use anywhere: reading anything, and editing what it edits in this checkout. Repos add their own. */
const APPLY_TOOLS = [
  'Read(./**)',
  'Grep(./**)',
  'Glob(./**)',
  ...EDITED_FOLDERS.flatMap((folder) => [
    `Edit(./${folder}/**)`,
    `Write(./${folder}/**)`
  ]),
  ...EDITED_FILES.map((file) => `Edit(./${file})`)
]

/**
 * The latest analysis, if it's the one the person read and it hasn't been
 * applied.
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis | null, id: string }} read - The latest analysis, and the one the person read
 * @returns {import('./rules-analysis.js').RulesAnalysis} It
 */
function applicableAnalysis({ analysis, id }) {
  if (!analysis) throw new AnalysisRefused('There is no analysis to apply.')
  if (analysis.id !== id) {
    throw new AnalysisRefused(
      'A newer analysis has finished: read that one first.'
    )
  }
  if (analysis.appliedOn) {
    throw new AnalysisRefused(
      `That analysis was applied on ${analysis.appliedOn}.`
    )
  }
  return analysis
}

/**
 * Checks what applying edits in this checkout can take the proposals: nothing in them
 * is uncommitted, so the edits can be reviewed on their own, and the rules and
 * AGENTS.md are as the analysis read them. Skills, docs and the like may
 * differ from main, as a branch can carry its own.
 * @param {{ readSha?: string, cwd?: string, git?: typeof run }} [checkout] - The commit of main the analysis read (latest main if not known), the checkout, and how to run git
 */
export async function checkRulesCheckout({
  readSha,
  cwd = config.solutionDir,
  git = run
} = {}) {
  const uncommitted = await git({
    command: 'git',
    args: ['status', '--porcelain', '--', ...EDITED_PATHS],
    cwd
  })
  if (uncommitted.trim()) {
    throw new AnalysisRefused(
      `${EDITED} in your checkout have uncommitted changes: commit or stash them first, or if a failed apply left them, discard them with git restore ${EDITED_PATHS.join(' ')}.`
    )
  }
  // Fetched so the commit the analysis read is here to compare with.
  await git({ command: 'git', args: ['fetch', 'origin', 'main'], cwd }).catch(
    (failure) => {
      throw new AnalysisRefused(
        `Couldn't fetch main to compare the rules with: ${failure.message.slice(0, 200)}`
      )
    }
  )
  // Exits 1 when they differ.
  const matchesRead = await git({
    command: 'git',
    args: ['diff', '--quiet', readSha ?? 'origin/main', '--', ...READ_PATHS],
    cwd
  }).then(
    () => true,
    () => false
  )
  if (!matchesRead) {
    throw new AnalysisRefused(
      `${READ_PATHS.join(' and ')} in your checkout differ from what the analysis read: bring your branch up to date with main, and analyse again if main's have changed since.`
    )
  }
}

/**
 * Checks an analysis can be applied now, before the model starts.
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis | null, id: string, check?: typeof checkRulesCheckout }} read - The latest analysis, the one the person read, and how to check the checkout's rules
 * @returns {Promise<import('./rules-analysis.js').RulesAnalysis>} The analysis
 */
export async function prepareToApply({
  analysis,
  id,
  check = checkRulesCheckout
}) {
  const applicable = applicableAnalysis({ analysis, id })
  await check({ readSha: applicable.mainSha })
  return applicable
}

/**
 * Everything uncommitted in the checkout but what applying edits and the
 * insights logs, to see whether the model changed anything else.
 * @param {{ cwd?: string, git?: typeof run }} [checkout] - The checkout, and how to run git
 * @returns {Promise<string>} The changes, as git shows them
 */
export async function changesOutsideRules({
  cwd = config.solutionDir,
  git = run
} = {}) {
  const outside = [
    '--',
    '.',
    ...EDITED_PATHS.map((path) => `:(exclude)${path}`),
    `:(exclude)${INSIGHTS_PATH}`
  ]
  const [changed, untracked] = await Promise.all([
    // Submodules are left out: their own work goes on while it runs.
    git({
      command: 'git',
      args: ['diff', 'HEAD', '--ignore-submodules', ...outside],
      cwd
    }),
    git({
      command: 'git',
      args: ['ls-files', '--others', '--exclude-standard', ...outside],
      cwd
    })
  ])
  return `${changed}${untracked}`
}

/**
 * The repos applying may change, as the prompt lists them.
 * @param {import('./apply-repos.js').ApplyRepo[]} repos - The repos
 * @returns {string} One line each, with the checks it may run there
 */
const describeRepos = (repos) =>
  repos
    .map(({ path, lint }) =>
      lint.length
        ? `- \`${path}\`: you may run ${lint.map((tool) => `\`${tool.slice('Bash('.length, -1)}\``).join(', ')}`
        : `- \`${path}\`: no checks to run`
    )
    .join('\n') || 'none'

/**
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis, clean: import('./apply-repos.js').ApplyRepo[], skipped: import('./apply-repos.js').SkippedRepo[], categories: string[] }} apply - The analysis, the submodules on the latest main and those left alone, and the findings' categories
 * @returns {Promise<string>} The prompt to make the analysis's proposals
 */
const applyPrompt = ({ analysis, clean, skipped, categories }) =>
  loadPrompt({
    name: 'apply-rules',
    values: {
      report: analysis.report,
      renames: JSON.stringify(analysis.renames, null, 2),
      repos: describeRepos(clean),
      skippedRepos:
        skipped
          .map(({ path, reason }) => `\`${path}\` (${reason})`)
          .join(', ') || 'none',
      categories: categories.map((name) => `\`${name}\``).join(', ')
    }
  })

/**
 * What to ask for the changes to be made, and what making them may change, in
 * either coding agent.
 * @param {{ clean: import('./apply-repos.js').ApplyRepo[], prompt: string }} apply - The repos it may change, and the prompt
 * @returns {import('./types.js').ModelRequest} The request
 */
const applyRequest = ({ clean, prompt }) => ({
  task: 'review',
  cwd: config.solutionDir,
  prompt,
  schema: APPLY_SCHEMA,
  tools: { allowed: [...APPLY_TOOLS, ...repoTools({ repos: clean })] },
  access: { write: [...EDITED_PATHS, ...clean.map(({ path }) => path)] },
  timeoutMs: config.reviewTimeoutMs,
  logger: console
})

/**
 * @param {string[]} busy - The repos it couldn't switch to main, so mustn't change
 * @returns {Error} That files it may not change did, and what to do about it
 */
const strayChanges = (busy) =>
  new Error(
    `Files it may not change changed while the model ran, so the analysis isn't recorded as applied. Check git status in the checkout and in ${busy.length ? busy.join(', ') : 'the submodules'}: discard anything the model shouldn't have changed, then apply again. If you changed them yourself, discard its edits with git restore ${EDITED_PATHS.join(' ')} (and in each submodule it changed) and apply again.`
  )

/**
 * Has the model make an analysis's proposals: the rules, skills, agents and
 * docs in the checkout, and lint settings, with the code they flag fixed, and
 * its own rules and docs in each repo once it's on the latest main. Makes sure
 * it changed nothing else, including repos it couldn't switch to main.
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis, onStep: import('./analysis-progress.js').OnStep, ask?: typeof askModel, repos?: typeof applyRepos, outside?: typeof changesOutsideRules, inRepos?: typeof changesIn, changed?: typeof changedRepos, categories?: () => Promise<string[]> }} edit - The analysis, what to call with each step the model takes, how to ask the model, switch the repos to the latest main, see changes outside them and what it edits here, see changes in repos, see which repos changed, and list the findings' categories
 * @returns {Promise<import('./rules-analysis.js').RuleChanges>} What it changed, where, and what it left
 */
export async function editRules({
  analysis,
  onStep,
  ask = askModel,
  repos = applyRepos,
  outside = changesOutsideRules,
  inRepos = changesIn,
  changed = changedRepos,
  categories = async () => categoriesOf(await currentPatterns())
}) {
  onStep('Switching the repos to the latest main')
  const { clean, skipped } = await repos()
  const busy = skipped.map(({ path }) => path)
  const untouchable = async () =>
    `${await outside()}${await inRepos({ paths: busy })}`
  const before = await untouchable()
  const prompt = await applyPrompt({
    analysis,
    clean,
    skipped,
    categories: await categories()
  })
  onStep('Starting the model')
  // Noted as it starts: another may be chosen before the PRs are opened.
  const { name: harness } = chosenHarness()
  /** @type {Pick<import('./rules-analysis.js').RuleChanges, 'made' | 'notDone' | 'targets' | 'why'>} */
  const answer = await ask({ ...applyRequest({ clean, prompt }), onStep })
  // Tools allowed in Claude Code's own settings could let it edit more.
  if ((await untouchable()) !== before) {
    throw strayChanges(busy)
  }
  const onMain = clean.map(({ path }) => path)
  return {
    ...answer,
    harness,
    repos: await changed({ paths: onMain }),
    onMain,
    skipped
  }
}

/**
 * The renames applying an analysis made: not those in a submodule it left
 * alone, whose rules still have their old names.
 * @param {{ renames: import('./rules-analysis.js').ProposedRename[], changes?: import('./rules-analysis.js').RuleChanges | null }} applied - The renames proposed, and what applying changed
 * @returns {import('./rules-analysis.js').ProposedRename[]} Those made
 */
const renamesMade = ({ renames, changes }) => {
  const skipped = new Set((changes?.skipped ?? []).map(({ path }) => path))
  return renames.filter(({ repo }) => !repo || !skipped.has(repo))
}

/**
 * Records an analysis as applied: saves its report and snapshot beside each
 * other, to commit with the changes, and its renames, so findings citing an
 * old rule count under the new one. The report is the only copy of an
 * analysis kept (one not applied is easy to run again). The snapshot is the
 * baseline its changes are measured against, and the newest is what the next
 * analysis compares with.
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis, changes: import('./rules-analysis.js').RuleChanges, now?: Date }} applied - The analysis, what applying it changed, and the time now
 * @returns {Promise<import('./rules-analysis.js').RulesAnalysis>} The analysis, marked applied
 */
export async function recordApplied({ analysis, changes, now = new Date() }) {
  const date = localDateOf(now)
  // Its targets, for the Insights page to measure the changes against.
  const snapshot = `${JSON.stringify({ ...analysis.snapshot, date, targets: changes.targets }, null, 2)}\n`
  await appendRecords({
    file: config.ruleRenamesFile,
    records: renamesMade({ renames: analysis.renames, changes }).map(
      ({ from, to }) => ({ date, from, to })
    )
  })
  const applied = { ...analysis, appliedOn: date, changes }
  await mkdir(config.appliedAnalysesDir, { recursive: true })
  await writeFile(
    join(config.appliedAnalysesDir, `${applied.id}.md`),
    appliedReport(applied)
  )
  await writeFile(
    join(config.appliedAnalysesDir, `${applied.id}.json`),
    snapshot
  )
  return applied
}

/**
 * A report's headings moved down to sit under a second-level heading: its
 * top level becomes the third.
 * @param {string} report - The report, in markdown
 * @returns {string} It, with its headings moved down
 */
const underHeading = (report) => {
  const levels = [...report.matchAll(/^(#+) /gm)].map(
    ([, marks]) => marks.length
  )
  const shift = Math.max(0, 3 - Math.min(...levels))
  return report.replaceAll(
    /^(#+) /gm,
    (_, marks) => `${marks}${'#'.repeat(shift)} `
  )
}

/**
 * @param {number} durationMs - How long something took
 * @returns {string} It in whole minutes, at least one, e.g. "13 minutes"
 */
const minutesOf = (durationMs) => {
  const minutes = Math.max(1, Math.round(durationMs / 60_000))
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
}

/**
 * What got in the analysis's way, as it said and as the bridge saw it, for
 * whoever reads the report later to judge what it couldn't check.
 * @param {Pick<import('./rules-analysis.js').RulesAnalysis, 'notes' | 'issues'>} analysis - The analysis
 * @returns {string[]} Its notes and issues as sections, or none if it has neither
 */
const notesAndIssues = ({ notes, issues = [] }) => [
  ...(notes?.trim()
    ? ['## Notes from the analysis', '', underHeading(notes.trim()), '']
    : []),
  ...(issues.length
    ? ['## Issues while it ran', '', ...issues.map((issue) => `- ${issue}`), '']
    : [])
]

/**
 * The Why section drafted for each PR, kept in the report as well as shown
 * on the page, which forgets it when the bridge restarts.
 * @param {import('./rules-analysis.js').PrWhy[]} [why] - The Why sections
 * @returns {string[]} Them as one section with a part per repo, or none if there are none
 */
const whySections = (why = []) =>
  why.length
    ? [
        '## Why sections for the PRs',
        '',
        ...why.flatMap(({ repo, section }) => [
          `### ${repo}`,
          '',
          section.replace(/^## Why\s*\n/, '').trim(),
          ''
        ])
      ]
    : []

/**
 * An applied analysis as markdown, to commit with the changes it made. The
 * Insights trend reads the review count from the "Made" line, so it ends
 * there.
 * @param {import('./rules-analysis.js').RulesAnalysis} analysis - The analysis, applied
 * @returns {string} Its report, with what applying it changed first, and what got in its way last
 */
export function appliedReport(analysis) {
  const { changes } = analysis
  const repos = changes?.repos ?? []
  const prs = changes?.prs ?? []
  const renames = renamesMade(analysis).map(
    ({ from, to }) => `- \`${from}\` → ${to ? `\`${to}\`` : 'dropped'}`
  )
  return [
    `# Reviews analysis of ${analysis.generatedAt.slice(0, 10)}`,
    '',
    [
      `- Made ${analysis.generatedAt}, from ${analysis.reviews} PR reviews`,
      analysis.durationMs && `- Took ${minutesOf(analysis.durationMs)}`,
      analysis.mainSha && `- Read the rules at main ${analysis.mainSha}`,
      `- Applied on ${analysis.appliedOn}`,
      repos.length &&
        `- Lint or rule changes in ${repos.join(', ')}, each in its own PR`,
      ...prs.map(({ repo, url, problem }) =>
        url
          ? `- Draft PR for ${repo}: ${url}`
          : `- No PR opened for ${repo}: ${problem?.split('\n')[0]}`
      ),
      ...(changes?.skipped ?? []).map(
        ({ path, reason }) => `- Left ${path} alone: ${reason}`
      )
    ]
      .filter(Boolean)
      .join('\n'),
    '',
    '## Changes made',
    '',
    changes?.made || 'None.',
    '',
    ...(changes?.notDone ? ['## Not done', '', changes.notDone, ''] : []),
    ...(renames.length ? ['## Rule renames', '', ...renames, ''] : []),
    ...whySections(changes?.why),
    '## Analysis recommendations',
    '',
    underHeading(analysis.report),
    '',
    ...notesAndIssues(analysis)
  ].join('\n')
}

/**
 * Makes an analysis's proposals, opens a draft PR in each repo they changed,
 * records it as applied, then opens nrf-solution's, which carries the record.
 * A PR that can't be opened is said, not thrown: the changes are made by then.
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis, onStep: import('./analysis-progress.js').OnStep, edit?: typeof editRules, openInRepos?: typeof openRepoPullRequests, openInSolution?: typeof openSolutionPullRequest, now?: Date }} apply - The analysis, what to call with each step, how to edit the rules, how to open the PRs in the repos and in nrf-solution, and the time now
 * @returns {Promise<import('./rules-analysis.js').RulesAnalysis>} The analysis, marked applied
 */
export async function applyRuleChanges({
  analysis,
  onStep,
  edit = editRules,
  openInRepos = openRepoPullRequests,
  openInSolution = openSolutionPullRequest,
  now = new Date()
}) {
  const changes = await edit({ analysis, onStep })
  const date = localDateOf(now)
  const { prs, release } = await openInRepos({
    analysis,
    changes,
    date,
    onStep
  })
  const applied = await recordApplied({
    analysis,
    changes: { ...changes, prs },
    now
  })
  const solutionPr = await openInSolution({
    analysis,
    changes,
    release,
    prs,
    date,
    paths: EDITED_PATHS,
    files: ['md', 'json'].map((type) =>
      relative(
        config.solutionDir,
        join(config.appliedAnalysesDir, `${analysis.id}.${type}`)
      )
    ),
    onStep
  })
  return { ...applied, changes: { ...changes, prs: [...prs, solutionPr] } }
}
