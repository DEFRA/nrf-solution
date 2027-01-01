import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { beforeEach, describe, it } from 'node:test'

import {
  openRepoPullRequests,
  openSolutionPullRequest
} from '../src/rules-prs.js'
import { run } from '../src/run.js'
import {
  frontendPath,
  libraryRepo,
  nextDay,
  nextLibraryVersion,
  pullRequest,
  releasedLibraryVersion,
  savedAnalysis,
  solutionRepo,
  whySection
} from './fixtures.js'
import { git, identify } from './git.js'
import { useTempDir } from './helpers.js'

const branch = 'rules-from-analysis-2026-12-16T10-30-00'
const libraryPath = join('..', libraryRepo)
const readme = 'README.md'
const changedText = 'new\n'
const lintConfig = 'eslint/index.js'
const rulesFile = '.ai/rules/tests.md'
const newRulesFile = '.ai/rules/new.md'
const reportFile = '.ai/pr-review/insights/applied-analyses/report.md'
const pinTo = (version) =>
  JSON.stringify({
    dependencies: {
      '@defra/nrf-library': `github:DEFRA/nrf-library#v${version}`
    }
  })
const written = (repo) => ({
  repo,
  summary: '- Shorter rules.',
  section: whySection,
  notes: '- Try the check script.',
  blastRadius: 'Low - rules only'
})

describe('opening the PRs for an applied analysis', () => {
  const tempDir = useTempDir({ prefix: 'rules-prs-', each: true })
  let solution
  let opened

  /**
   * Runs commands for real, but opens no PRs on GitHub.
   * @param {Parameters<typeof run>[0]} command - What to run
   * @returns {Promise<string>} What it printed
   */
  const runWithoutGitHub = async (command) => {
    if (command.command !== 'gh') return run(command)
    opened.push(command)
    return `${pullRequest.url}\n`
  }

  /**
   * @param {{ dir: string, files: Record<string, string> }} repo - Where to write, and each file's text by path
   * @returns {Promise<void>}
   */
  const write = async ({ dir, files }) => {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, file)), { recursive: true })
      await writeFile(join(dir, file), text)
    }
  }

  /**
   * Makes a repo with one commit on main, pushed to its own bare origin.
   * @param {{ dir: string, files: Record<string, string> }} repo - Where it goes, and its files
   * @returns {Promise<void>}
   */
  const makeRepo = async ({ dir, files }) => {
    const origin = `${dir}-origin.git`
    git({ cwd: tempDir(), args: ['init', '--bare', '-b', 'main', origin] })
    git({ cwd: tempDir(), args: ['clone', origin, dir] })
    identify(dir)
    await write({ dir, files })
    git({ cwd: dir, args: ['add', '.'] })
    git({ cwd: dir, args: ['commit', '-m', 'Start'] })
    git({ cwd: dir, args: ['push', 'origin', 'main'] })
  }

  const inFrontend = (...args) =>
    git({ cwd: join(solution, frontendPath), args })
  const inLibrary = (...args) => git({ cwd: join(solution, libraryPath), args })
  const inSolution = (...args) => git({ cwd: solution, args })

  beforeEach(async () => {
    opened = []
    solution = join(tempDir(), solutionRepo)
    await makeRepo({
      dir: solution,
      files: {
        [rulesFile]: 'old rule\n',
        '.gitignore': `/${frontendPath}*\n.worktrees/\n`
      }
    })
    await makeRepo({
      dir: join(solution, frontendPath),
      files: { 'package.json': pinTo(releasedLibraryVersion) }
    })
    await makeRepo({
      dir: join(solution, libraryPath),
      files: {
        'package.json': JSON.stringify({
          name: 'lib',
          version: releasedLibraryVersion
        }),
        [lintConfig]: 'old\n'
      }
    })
  })

  /**
   * @param {{ repos: string[], prepare?: (dir: string) => Promise<NodeJS.ProcessEnv>, harness?: import('../src/types.js').HarnessName }} applied - The repos the model changed, how to get a repo's hooks ready, and the coding agent that made the changes
   * @returns {ReturnType<typeof openRepoPullRequests>} The PRs opened
   */
  const openInRepos = ({
    repos,
    prepare = async () => process.env,
    harness = 'claude'
  }) =>
    openRepoPullRequests({
      analysis: savedAnalysis,
      changes: {
        harness,
        made: '',
        notDone: '',
        repos,
        onMain: [frontendPath, libraryPath],
        why: repos.map(written)
      },
      date: nextDay,
      onStep: () => {},
      cwd: solution,
      git: runWithoutGitHub,
      prepare
    })

  const failInFrontend = async (dir) => {
    if (dir.endsWith(frontendPath)) throw new Error('npm ci exited 1')
    return process.env
  }

  describe('in the repos', () => {
    it('releases a changed lint config as a new nrf-library version, and moves the service to it in a PR of its own', async () => {
      await write({
        dir: join(solution, libraryPath),
        files: { [lintConfig]: changedText }
      })

      const { prs, release } = await openInRepos({ repos: [libraryPath] })

      assert.deepEqual(release, {
        version: nextLibraryVersion,
        services: [frontendPath]
      })
      assert.deepEqual(prs, [
        { repo: libraryPath, url: pullRequest.url },
        { repo: frontendPath, url: pullRequest.url }
      ])
      assert.match(
        inLibrary('show', `origin/${branch}:package.json`),
        /"version": ?"5\.4\.0"/
      )
      assert.equal(
        inFrontend('show', `origin/${branch}:package.json`),
        pinTo(nextLibraryVersion)
      )
      assert.equal(inFrontend('branch', '--show-current'), 'main')
      const [, bump] = opened
      assert.ok(bump.args.includes('--draft'))
      assert.ok(
        bump.args.includes(
          `Bump nrf-library to v${nextLibraryVersion} for the new lint rules`
        )
      )
      assert.match(bump.input, /Not ready to merge until nrf-library/)
    })

    it("opens no PR to move the service when nrf-library's can't be opened, but opens the service's own", async () => {
      await write({
        dir: join(solution, libraryPath),
        files: { [lintConfig]: changedText, 'package.json': 'not JSON' }
      })
      await write({
        dir: join(solution, frontendPath),
        files: { [readme]: changedText }
      })

      const { prs, release } = await openInRepos({
        repos: [frontendPath, libraryPath]
      })

      assert.equal(release, null)
      assert.match(prs[0].problem, /uncommitted on main/)
      assert.deepEqual(prs[1], { repo: frontendPath, url: pullRequest.url })
      assert.equal(
        inFrontend('show', `origin/${branch}:package.json`),
        pinTo(releasedLibraryVersion)
      )
    })

    it('needs no release when only its docs changed, and gives the PR the reasons, notes and danger', async () => {
      await write({
        dir: join(solution, libraryPath),
        files: { [readme]: changedText }
      })

      const { prs, release } = await openInRepos({ repos: [libraryPath] })

      assert.equal(release, null)
      assert.equal(prs.length, 1)
      assert.equal(
        opened[0].input,
        [
          `Applies the ${nextDay} analysis of the PR review findings.`,
          '## Summary\n- Shorter rules.',
          whySection,
          '## Notes\n- Try the check script.',
          '## Merge Danger\n**Reversible change:** yes\n**Blast Radius:** Low - rules only',
          '🤖 Generated with [Claude Code](https://claude.com/claude-code)'
        ].join('\n\n')
      )
    })

    it('credits the coding agent that made the changes, whichever is chosen now', async () => {
      await write({
        dir: join(solution, libraryPath),
        files: { [readme]: changedText }
      })

      await openInRepos({ repos: [libraryPath], harness: 'codex' })

      assert.ok(
        opened[0].input.endsWith(
          '🤖 Generated with [Codex](https://openai.com/codex/)'
        )
      )
      assert.match(
        inLibrary('log', '-1', '--format=%B', `origin/${branch}`),
        /Co-Authored-By: Codex <noreply@openai\.com>/
      )
    })

    it("opens no PR when the repo's hooks fail, leaving its changes on the branch", async () => {
      const hook = join(solution, frontendPath, '.git', 'hooks', 'pre-commit')
      await writeFile(hook, '#!/bin/sh\necho "2 tests failed" >&2\nexit 1\n', {
        mode: 0o755
      })
      await write({
        dir: join(solution, frontendPath),
        files: { [readme]: changedText }
      })

      const { prs } = await openInRepos({ repos: [frontendPath] })

      assert.match(prs[0].problem, /2 tests failed/)
      assert.equal(opened.length, 0)
      assert.equal(inFrontend('branch', '--show-current'), branch)
      assert.match(inFrontend('status', '--porcelain'), /README\.md/)
    })

    it("opens no PR for a repo whose packages don't install, but still opens the others", async () => {
      for (const path of [frontendPath, libraryPath]) {
        await write({
          dir: join(solution, path),
          files: { [readme]: changedText }
        })
      }

      const { prs } = await openInRepos({
        repos: [frontendPath, libraryPath],
        prepare: failInFrontend
      })

      assert.equal(prs[0].url, pullRequest.url)
      assert.match(prs[1].problem, /npm ci exited 1/)
    })

    it("says when a service couldn't be moved to the new nrf-library version", async () => {
      await write({
        dir: join(solution, libraryPath),
        files: { [lintConfig]: changedText }
      })

      const { prs } = await openInRepos({
        repos: [libraryPath],
        prepare: failInFrontend
      })

      assert.equal(prs.length, 2)
      assert.equal(prs[1].repo, frontendPath)
      assert.match(prs[1].problem, /wasn't checked for nrf-library v/)
    })
  })

  describe('in nrf-solution', () => {
    const openInSolution = () =>
      openSolutionPullRequest({
        analysis: savedAnalysis,
        changes: {
          harness: 'claude',
          made: '',
          notDone: '',
          why: [written(solutionRepo)]
        },
        release: { version: nextLibraryVersion, services: [frontendPath] },
        prs: [{ repo: libraryPath, problem: 'its tests failed' }],
        date: nextDay,
        paths: ['.ai/rules'],
        files: [reportFile],
        onStep: () => {},
        cwd: solution,
        git: runWithoutGitHub
      })

    beforeEach(async () => {
      // The bridge runs from a branch with commits of its own.
      inSolution('switch', '-c', 'dashboard')
      await write({ dir: solution, files: { 'dashboard.md': 'bridge\n' } })
      inSolution('add', '.')
      inSolution('commit', '-m', 'Dashboard')
      await write({
        dir: solution,
        files: {
          [rulesFile]: 'new rule\n',
          [newRulesFile]: 'added\n',
          [reportFile]: 'report\n'
        }
      })
    })

    it('commits only the edits and the report off main, then takes the edits out of the checkout and keeps the report', async () => {
      assert.deepEqual(await openInSolution(), {
        repo: solutionRepo,
        url: pullRequest.url
      })

      assert.deepEqual(
        inSolution(
          'diff',
          '--name-only',
          'origin/main',
          `origin/${branch}`
        ).split('\n'),
        [reportFile, newRulesFile, rulesFile]
      )
      assert.equal(
        await readFile(join(solution, rulesFile), 'utf8'),
        'old rule\n'
      )
      assert.equal(existsSync(join(solution, newRulesFile)), false)
      assert.equal(existsSync(join(solution, reportFile)), true)
      assert.equal(inSolution('branch', '--show-current'), 'dashboard')
      assert.match(opened[0].input, /changes to nrf-library have no PR yet/)
      assert.match(opened[0].input, /Merge this after the services move/)
      assert.match(opened[0].input, /check-skill-links\.mjs` fails/)
    })

    it('leaves the edits in the checkout when the push fails, and removes its worktree', async () => {
      inSolution('remote', 'set-url', '--push', 'origin', '/nowhere')

      const { problem } = await openInSolution()

      assert.match(problem, /still in this checkout/)
      assert.equal(
        await readFile(join(solution, rulesFile), 'utf8'),
        'new rule\n'
      )
      assert.equal(existsSync(join(solution, newRulesFile)), true)
      assert.equal(inSolution('worktree', 'list').split('\n').length, 1)
    })
  })
})
