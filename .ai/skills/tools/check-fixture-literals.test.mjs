// Run with: node --test ".ai/skills/tools/*.test.mjs"

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

const script = join(import.meta.dirname, 'check-fixture-literals.mjs')
const fixtureFile = 'src/test-utils/fixtures/user.js'
const testFile = 'src/server/user.test.js'

describe('check-fixture-literals', () => {
  let repo

  /**
   * @param {Record<string, string>} files - Each file's path in the repo, and its contents
   */
  const write = (files) => {
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), contents)
    }
  }

  /**
   * @param {string[]} args - Arguments after the repo
   * @returns {import('node:child_process').SpawnSyncReturns<string>} How the script finished
   */
  const check = (args) =>
    spawnSync('node', [script, repo, ...args], { encoding: 'utf8' })

  const checkTestFile = () => check(['--all-lines', testFile])

  const git = (...args) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'check-fixture-literals-'))
    write({
      [fixtureFile]: [
        "export const mockUser = { name: 'Jo Bloggs', timeout: 60_000 }",
        ''
      ].join('\n')
    })
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('reports a value a fixture holds', () => {
    write({ [testFile]: "const name = 'Jo Bloggs'\n" })

    const result = checkTestFile()

    assert.equal(result.status, 1)
    assert.match(
      result.stdout,
      /user\.test\.js:1: 'Jo Bloggs' is held by mockUser/
    )
  })

  it('matches a number however its digits are separated', () => {
    write({ [testFile]: 'const timeout = 60000\n' })

    const result = checkTestFile()

    assert.match(result.stdout, /user\.test\.js:1: 60000 is held by mockUser/)
  })

  it('still reports a fixture value that the source only has in a comment or template text', () => {
    write({
      'src/server/user.js': [
        "// Greets 'Jo Bloggs'",
        'export const greet = (name) => `Jo Bloggs ${name}`',
        ''
      ].join('\n'),
      [testFile]: "const name = 'Jo Bloggs'\n"
    })

    const result = checkTestFile()

    assert.match(result.stdout, /'Jo Bloggs' is held by mockUser/)
  })

  it('does not report a fixture value the source uses as a literal', () => {
    write({
      'src/server/user.js': "export const defaultName = () => 'Jo Bloggs'\n",
      [testFile]: "const name = 'Jo Bloggs'\n"
    })

    const result = checkTestFile()

    assert.equal(result.status, 0)
  })

  it('does not mention the missing-test check when given test files', () => {
    write({ [testFile]: 'const name = mockUser.name\n' })

    const result = checkTestFile()

    assert.equal(result.stdout.trim(), 'Nothing repeated in 1 test file(s).')
  })

  describe('with no files given', () => {
    beforeEach(() => {
      git('init', '--quiet')
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--quiet',
        '--allow-empty',
        '--no-verify',
        '-m',
        'Start'
      )
      git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    })

    it('reports a changed controller written with method shorthand and no test beside it', () => {
      write({
        'src/server/user/controller.js': [
          'export const userController = {',
          '  async handler(request, h) {',
          "    return h.view('user/index')",
          '  }',
          '}',
          ''
        ].join('\n')
      })

      const result = check([])

      assert.equal(result.status, 1)
      assert.match(
        result.stdout,
        /src\/server\/user\/controller\.js: no test file beside it/
      )
    })

    it('does not ask for a test beside a file that only registers routes or declares no function', () => {
      write({
        'src/server/user/index.js': [
          'export const user = {',
          '  plugin: {',
          '    register(server) {',
          '      server.route([])',
          '    }',
          '  }',
          '}',
          ''
        ].join('\n'),
        'src/server/user/constants.js': [
          '// Uses => in a comment',
          "export const name = 'user'",
          ''
        ].join('\n')
      })

      const result = check([])

      assert.equal(result.status, 0)
      assert.match(result.stdout, /no changed module lacks a test file/)
    })
  })
})
