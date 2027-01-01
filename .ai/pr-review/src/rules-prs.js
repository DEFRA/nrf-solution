import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { config } from './config.js'
import { harnessNamed } from './harness.js'
import { installNode, nodeEnv } from './node-version.js'
import { run as runCommand } from './run.js'
import { SOLUTION_REPO, installAndBuild, outputTail } from './workspace.js'

/** How long a commit or push may take: the repos' hooks run their tests. */
const HOOKS_TIMEOUT_MS = 20 * 60 * 1000

const LIBRARY = 'nrf-library'
/** Where a service pins nrf-library in its package.json, by release tag. */
const LIBRARY_PIN = /(nrf-library#v)\d+\.\d+\.\d+/

/** What nrf-library's package exports, less its tests: changes to it need a release. */
const RELEASED =
  /^(?:package\.json|index\.js|prettier\.js|stylelint\.js|(?:eslint|src)\/(?!.*\.test\.js$).*\.js)$/

/** The worktree nrf-solution's changes are committed in, off main. */
const SOLUTION_WORKTREE = join('.worktrees', 'rules-from-analysis')

/**
 * A draft PR applying an analysis opened, or why it couldn't.
 * @typedef {object} RulesPullRequest
 * @property {string} repo - The repo's folder from the checkout, or nrf-solution
 * @property {string} [url] - The PR, if it was opened
 * @property {string} [problem] - What stopped it, if it wasn't, and where its changes are; or what went wrong once it was open
 */

/**
 * A repo, and how to run commands in it.
 * @typedef {object} RepoCommands
 * @property {string} dir - Where the repo is
 * @property {typeof runCommand} git - How to run commands
 */

/**
 * @typedef {object} PullRequestText
 * @property {string} title - A PR's title
 * @property {string} body - Its description, in markdown
 * @property {string} credit - The line that ends its commit's message, saying what wrote it
 */

/**
 * The nrf-library release an analysis's changes need, and the services moved to it.
 * @typedef {object} LibraryRelease
 * @property {string} version - The version, e.g. 5.4.0
 * @property {string[]} services - The folders of the repos whose package.json now pins it
 */

/**
 * @param {import('./rules-analysis.js').RulesAnalysis} analysis - The analysis
 * @returns {string} The branch its changes go on in every repo, e.g. rules-from-analysis-2026-12-31T14-37-31
 */
const branchOf = ({ id }) => `rules-from-analysis-${id.slice(0, 19)}`

/**
 * @param {string} path - A repo's folder, e.g. ../nrf-library
 * @returns {boolean} Whether it's nrf-library
 */
const isLibrary = (path) => basename(path) === LIBRARY

/**
 * @param {RepoCommands} repo - Where a repo is, and how to run git
 * @returns {Promise<string[]>} The files changed in it since its last commit, new ones included
 */
async function changedFiles({ dir, git }) {
  const [changed, untracked] = await Promise.all([
    git({ command: 'git', args: ['diff', 'HEAD', '--name-only'], cwd: dir }),
    git({
      command: 'git',
      args: ['ls-files', '--others', '--exclude-standard'],
      cwd: dir
    })
  ])
  return `${changed}\n${untracked}`.split('\n').filter(Boolean)
}

/**
 * Gives nrf-library a new minor version, whether or not main's is tagged yet:
 * merging a change to its version is what tags a release.
 * @param {RepoCommands} library - Where nrf-library is, and how to run commands
 * @returns {Promise<string>} The version its changes will be released as
 */
async function versionLibrary({ dir, git }) {
  await git({
    command: 'npm',
    args: ['version', 'minor', '--no-git-tag-version'],
    cwd: dir,
    env: nodeEnv()
  })
  const { version } = JSON.parse(
    await readFile(join(dir, 'package.json'), 'utf8')
  )
  return version
}

/**
 * Pins a service to an nrf-library version in its package.json only: its
 * lockfile can't be updated until the version is released.
 * @param {{ dir: string, version: string }} pin - Where the service is, and the version
 * @returns {Promise<boolean>} Whether it uses nrf-library, so was moved
 */
async function pinLibrary({ dir, version }) {
  const file = join(dir, 'package.json')
  if (!existsSync(file)) return false
  const text = await readFile(file, 'utf8')
  if (!LIBRARY_PIN.test(text)) return false
  await writeFile(
    file,
    text.replace(LIBRARY_PIN, (_, pin) => `${pin}${version}`)
  )
  return true
}

/**
 * Pins every service on the latest main to an nrf-library version.
 * @param {{ onMain: string[], version: string, cwd: string }} pins - The repos on the latest main, the version, and the checkout
 * @returns {Promise<string[]>} The folders of those that use nrf-library
 */
async function pinServices({ onMain, version, cwd }) {
  const services = []
  for (const repo of onMain.filter((path) => !isLibrary(path))) {
    if (await pinLibrary({ dir: join(cwd, repo), version })) services.push(repo)
  }
  return services
}

/**
 * What the model wrote for a repo's PR, however it named the repo.
 * @param {{ changes: import('./rules-analysis.js').RuleChanges, repo: string }} pr - What applying changed, and the repo
 * @returns {import('./rules-analysis.js').PrWhy | undefined} It, if the model changed the repo
 */
const writtenFor = ({ changes, repo }) =>
  changes.why?.find((why) => basename(why.repo) === basename(repo))

/**
 * What a reviewer needs to know about the nrf-library release a PR waits for.
 * @param {{ repo: string, release: LibraryRelease | null }} pr - The PR's repo, and the release, if one is needed
 * @returns {string[]} The notes, as list items
 */
function releaseNotes({ repo, release }) {
  if (!release) return []
  const version = `nrf-library v${release.version}`
  if (isLibrary(repo)) {
    return [`- Merging this releases ${version}, which the services then use.`]
  }
  if (release.services.includes(repo)) {
    return [
      `- **Not ready to merge until ${version} is released.** Its CI fails until then, as \`package-lock.json\` can't be updated. Once it's released, run \`npm install\`, fix any code the new version's lint rules flag, and commit both.`
    ]
  }
  return repo === SOLUTION_REPO
    ? [
        `- Merge this after the services move to ${version}: until then, lint doesn't enforce the rules marked "(lint)" that it adds.`
      ]
    : []
}

/**
 * A PR's title and description, in the format the team's PRs use.
 * @param {{ changes: import('./rules-analysis.js').RuleChanges, repo: string, release: LibraryRelease | null, date: string, problems?: string[] }} pr - What applying changed, the PR's repo, the nrf-library release if one is needed, the analysis's date, and anything its checks found
 * @returns {PullRequestText} Them, with what to credit
 */
function describePullRequest({ changes, repo, release, date, problems = [] }) {
  const written = writtenFor({ changes, repo })
  const { credit } = harnessNamed(changes.harness)
  const bump = release?.services.includes(repo)
    ? `Bump nrf-library to v${release.version}`
    : null
  const notes = [
    ...releaseNotes({ repo, release }),
    ...problems.map((problem) => `- ${problem}`),
    ...(written?.notes?.trim() ? [written.notes.trim()] : [])
  ]
  const changed = repo === SOLUTION_REPO || changes.repos?.includes(repo)
  const summary = [
    ...(bump ? [`- ${bump}, for its new lint rules.`] : []),
    ...(written?.summary ? [written.summary.trim()] : []),
    ...(changed && !written
      ? ['- Changes the analysis made without describing them: see the diff.']
      : [])
  ]
  const body = [
    `Applies the ${date} analysis of the PR review findings.`,
    `## Summary\n${summary.join('\n')}`,
    ...(written ? [written.section.trim()] : []),
    ...(notes.length ? [`## Notes\n${notes.join('\n')}`] : []),
    `## Merge Danger\n**Reversible change:** yes\n**Blast Radius:** ${written?.blastRadius ?? (changed ? 'High - not assessed, so assumed: check it' : 'Low - lint rules only')}`,
    credit.pullRequest
  ].join('\n\n')
  return {
    title:
      changed || !bump
        ? 'Apply the rule changes from the review analysis'
        : `${bump} for the new lint rules`,
    body,
    credit: credit.commit
  }
}

/**
 * Commits everything changed in a repo, through its hooks, pushes it and
 * opens a draft PR.
 * @param {RepoCommands & PullRequestText & { branch: string, env: Record<string, string | undefined> }} pr - Where the repo is, on the PR's branch, the PR's title, description and credit, the environment for its hooks, and how to run commands
 * @returns {Promise<string>} The PR's URL
 */
async function commitAndOpen({ dir, branch, title, body, credit, env, git }) {
  const at = { cwd: dir, env, timeoutMs: HOOKS_TIMEOUT_MS }
  await git({ command: 'git', args: ['add', '--all'], ...at })
  const message = `${title}\n\n${credit}`
  await git({ command: 'git', args: ['commit', '-m', message], ...at })
  await git({
    command: 'git',
    args: ['push', '--set-upstream', 'origin', branch],
    ...at
  })
  const created = await git({
    command: 'gh',
    args: [
      'pr',
      'create',
      '--draft',
      '--base',
      'main',
      '--head',
      branch,
      '--title',
      title,
      '--body-file',
      '-'
    ],
    cwd: dir,
    input: body
  })
  return created.trim().split('\n').at(-1) ?? ''
}

/**
 * Gets a repo's packages as its lockfile has them, so its hooks run the
 * versions main needs, on the Node version it names.
 * @param {string} dir - Where the repo is
 * @returns {Promise<Record<string, string | undefined>>} The environment for its hooks
 */
async function prepareHooks(dir) {
  const nvmrc = join(dir, '.nvmrc')
  const nodeDir = existsSync(nvmrc)
    ? await installNode({ nvmrc: await readFile(nvmrc, 'utf8') })
    : undefined
  if (existsSync(join(dir, 'package-lock.json'))) {
    await installAndBuild({ dir, nodeDir })
  }
  return nodeEnv(nodeDir)
}

/**
 * What went wrong tidying up after a PR opened, which mustn't lose its URL.
 * @param {Promise<unknown>} tidying - The command
 * @returns {Promise<string | undefined>} Why it failed, if it did
 */
const problemOf = (tidying) => tidying.then(() => undefined, outputTail)

/**
 * Opens a draft PR for the changes in one of the team's repos, then puts it
 * back on main. If anything fails, its changes stay where they are, on the
 * PR's branch.
 * @param {{ repo: string, branch: string, describe: () => PullRequestText, env: Record<string, string | undefined>, cwd: string, git: typeof runCommand }} pr - The repo's folder, the PR's branch, how to describe it, the environment for its hooks, the checkout, and how to run commands
 * @returns {Promise<RulesPullRequest>} The PR, or why it wasn't opened
 */
async function openRepoPullRequest({ repo, branch, describe, env, cwd, git }) {
  const dir = join(cwd, repo)
  try {
    await git({ command: 'git', args: ['switch', '-c', branch], cwd: dir })
    const url = await commitAndOpen({
      dir,
      branch,
      ...describe(),
      env,
      git
    })
    const problem = await problemOf(
      git({ command: 'git', args: ['switch', 'main'], cwd: dir })
    )
    return {
      repo,
      url,
      ...(problem && { problem: `${repo} is still on ${branch}: ${problem}` })
    }
  } catch (failure) {
    return {
      repo,
      problem: `its changes are in ${repo}, on ${branch}: ${outputTail(failure)}`
    }
  }
}

/**
 * Gets each repo's hooks ready to run.
 * @param {{ repos: string[], cwd: string, onStep: import('./analysis-progress.js').OnStep, prepare: typeof prepareHooks }} ready - The repos' folders, the checkout, what to call with each step, and how to get one ready
 * @returns {Promise<{ envs: Map<string, Record<string, string | undefined>>, failed: Map<string, string> }>} The environment for each repo's hooks, and why any couldn't be got ready
 */
async function prepareAll({ repos, cwd, onStep, prepare }) {
  const envs = new Map()
  const failed = new Map()
  for (const repo of repos) {
    onStep(`Installing packages in ${repo}`)
    try {
      envs.set(repo, await prepare(join(cwd, repo)))
    } catch (failure) {
      failed.set(
        repo,
        `its changes are in ${repo}, uncommitted on main, as its packages didn't install: ${outputTail(failure)}`
      )
    }
  }
  return { envs, failed }
}

/**
 * Opens nrf-library's PR, with a new version if what it releases changed.
 * @param {{ repo: string, cwd: string, git: typeof runCommand, open: (pr: { repo: string, release: LibraryRelease | null }) => Promise<RulesPullRequest> }} library - Its folder, the checkout, how to run commands, and how to open a repo's PR
 * @returns {Promise<{ pr: RulesPullRequest, version: string | null }>} The PR, and the version it releases: null if none, or if it wasn't opened, as nothing can wait for it
 */
async function openLibraryPullRequest({ repo, cwd, git, open }) {
  const dir = join(cwd, repo)
  try {
    const files = await changedFiles({ dir, git })
    const version = files.some((file) => RELEASED.test(file))
      ? await versionLibrary({ dir, git })
      : null
    const release = version ? { version, services: [] } : null
    const pr = await open({ repo, release })
    return { pr, version: pr.url ? version : null }
  } catch (failure) {
    const problem = `its changes are in ${repo}, uncommitted on main: ${outputTail(failure)}`
    return { pr: { repo, problem }, version: null }
  }
}

/**
 * How to open one repo's PR, for the analysis being applied.
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis, changes: import('./rules-analysis.js').RuleChanges, date: string, onStep: import('./analysis-progress.js').OnStep, cwd: string, git: typeof runCommand, envs: Map<string, Record<string, string | undefined>>, failed: Map<string, string> }} apply - The analysis, what applying it changed, its date, what to call with each step, the checkout, how to run commands, the environment for each repo's hooks, and why any couldn't be got ready
 * @returns {(pr: { repo: string, release: LibraryRelease | null }) => Promise<RulesPullRequest>} Opens it, given the nrf-library release if one is needed
 */
const pullRequestOpener =
  ({ analysis, changes, date, onStep, cwd, git, envs, failed }) =>
  async ({ repo, release }) => {
    if (failed.has(repo)) return { repo, problem: failed.get(repo) }
    onStep(`Running ${repo}'s checks and opening its draft PR`)
    return openRepoPullRequest({
      repo,
      branch: branchOf(analysis),
      describe: () => describePullRequest({ changes, repo, release, date }),
      env: envs.get(repo) ?? nodeEnv(),
      cwd,
      git
    })
  }

/**
 * @param {string | null | undefined} version - The nrf-library version services move to
 * @returns {(repo: string) => RulesPullRequest} Says a repo wasn't moved to it
 */
const notMovedTo = (version) => (repo) => ({
  repo,
  problem: `it wasn't checked for nrf-library v${version}, as its packages didn't install`
})

/**
 * Opens a draft PR in each of the team's repos an analysis changed, and each
 * service that needs the nrf-library version it changed. nrf-library's goes
 * first: services only move to a version that has a PR to release it.
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis, changes: import('./rules-analysis.js').RuleChanges, date: string, onStep: import('./analysis-progress.js').OnStep, cwd?: string, git?: typeof runCommand, prepare?: typeof prepareHooks }} apply - The analysis, what applying it changed, its date, what to call with each step, the checkout, how to run commands, and how to get a repo's hooks ready
 * @returns {Promise<{ prs: RulesPullRequest[], release: LibraryRelease | null }>} The PRs, and the nrf-library release they need
 */
export async function openRepoPullRequests({
  cwd = config.solutionDir,
  git = runCommand,
  prepare = prepareHooks,
  ...apply
}) {
  const { changes, onStep } = apply
  const { repos: changed = [], onMain = [] } = changes
  const library = changed.find(isLibrary)
  // Before any package.json is changed: npm ci refuses one its lockfile
  // doesn't match.
  const ready = await prepareAll({
    repos: library ? onMain : changed,
    cwd,
    onStep,
    prepare
  })
  const open = pullRequestOpener({ ...apply, cwd, git, ...ready })
  const first = library
    ? await openLibraryPullRequest({ repo: library, cwd, git, open })
    : null
  const prs = first ? [first.pr] : []
  const version = first?.version
  const release = version
    ? {
        version,
        services: await pinServices({
          onMain: onMain.filter((repo) => !ready.failed.has(repo)),
          version,
          cwd
        })
      }
    : null
  const others = new Set([...changed, ...(release?.services ?? [])])
  others.delete(library ?? '')
  for (const repo of others) prs.push(await open({ repo, release }))
  const notMoved = version
    ? [...ready.failed.keys()].filter((repo) => !changed.includes(repo))
    : []
  return { prs: [...prs, ...notMoved.map(notMovedTo(version))], release }
}

/**
 * Puts an analysis's changes to nrf-solution in a worktree off main.
 * @param {{ paths: string[], files: string[], dir: string, cwd: string, git: typeof runCommand }} copy - The paths applying edits, staged in the checkout, the analysis's report and snapshot, the worktree, the checkout, and how to run commands
 */
async function copyChanges({ paths, files, dir, cwd, git }) {
  const patch = await git({
    command: 'git',
    args: ['diff', '--cached', '--binary', 'HEAD', '--', ...paths],
    cwd
  })
  if (patch.trim()) {
    await git({
      command: 'git',
      args: ['apply', '--3way', '--index'],
      cwd: dir,
      input: patch
    })
  }
  for (const file of files) {
    await mkdir(dirname(join(dir, file)), { recursive: true })
    await copyFile(join(cwd, file), join(dir, file))
  }
}

/**
 * @param {RepoCommands} worktree - Where nrf-solution's changes are, and how to run commands
 * @returns {Promise<string[]>} What its checks found, for the PR's notes
 */
const checkSolution = ({ dir, git }) =>
  git({
    command: 'node',
    args: ['.ai/skills/tools/check-skill-links.mjs'],
    cwd: dir
  }).then(
    () => [],
    () => ['`check-skill-links.mjs` fails: fix its links before merging.']
  )

/**
 * Commits an analysis's changes to nrf-solution in a worktree off main, so
 * nothing else on the checkout's branch goes with them, and opens a draft PR.
 * @param {{ paths: string[], files: string[], branch: string, describe: (problems: string[]) => PullRequestText, cwd: string, git: typeof runCommand }} pr - The paths applying edits, the analysis's report and snapshot, the branch, how to describe the PR given any problems found, the checkout, and how to run commands
 * @returns {Promise<string>} The PR's URL
 */
async function openFromMain({ paths, files, branch, describe, cwd, git }) {
  const dir = join(cwd, SOLUTION_WORKTREE)
  const inCheckout = (...args) => git({ command: 'git', args, cwd })
  await inCheckout('fetch', 'origin', 'main')
  await inCheckout(
    'worktree',
    'add',
    '--no-track',
    '-b',
    branch,
    dir,
    'origin/main'
  )
  try {
    await copyChanges({ paths, files, dir, cwd, git })
    return await commitAndOpen({
      dir,
      branch,
      ...describe(await checkSolution({ dir, git })),
      env: nodeEnv(),
      git
    })
  } finally {
    // One left behind is removed by hand: it mustn't hide the PR's URL.
    await problemOf(inCheckout('worktree', 'remove', '--force', dir))
  }
}

/**
 * Opens a draft PR for an analysis's changes to nrf-solution, off main, with
 * its report and snapshot. Once it's open, takes the edits out of the
 * checkout, which gets them back from main; if it fails, leaves them.
 * @param {{ analysis: import('./rules-analysis.js').RulesAnalysis, changes: import('./rules-analysis.js').RuleChanges, release: LibraryRelease | null, prs: RulesPullRequest[], date: string, paths: string[], files: string[], onStep: import('./analysis-progress.js').OnStep, cwd?: string, git?: typeof runCommand }} apply - The analysis, what applying it changed, the nrf-library release it needs, the PRs in the other repos, its date, the paths applying edits, the report and snapshot (from the checkout), what to call with each step, the checkout, and how to run commands
 * @returns {Promise<RulesPullRequest>} The PR, or why it wasn't opened
 */
export async function openSolutionPullRequest({
  analysis,
  changes,
  release,
  prs,
  date,
  paths,
  files,
  onStep,
  cwd = config.solutionDir,
  git = runCommand
}) {
  onStep('Opening the draft PR in nrf-solution')
  const repo = SOLUTION_REPO
  const branch = branchOf(analysis)
  const unopened = prs
    .filter(({ url }) => !url)
    .map((pr) => `The changes to ${basename(pr.repo)} have no PR yet.`)
  const describe = (problems) =>
    describePullRequest({
      changes,
      repo,
      release,
      date,
      problems: [...unopened, ...problems]
    })
  const inCheckout = (...args) =>
    git({ command: 'git', args: [...args, '--', ...paths], cwd })
  try {
    // Staged so files it added are in the diff.
    await inCheckout('add', '--all')
    const url = await openFromMain({ paths, files, branch, describe, cwd, git })
    const problem = await problemOf(
      inCheckout('restore', '--source=HEAD', '--staged', '--worktree')
    )
    return {
      repo,
      url,
      ...(problem && {
        problem: `its changes couldn't be taken out of this checkout: ${problem}`
      })
    }
  } catch (failure) {
    await inCheckout('reset', '--quiet')
    return {
      repo,
      problem: `its changes are still in this checkout, uncommitted, and may also be on the branch ${branch}: ${outputTail(failure)}`
    }
  }
}
