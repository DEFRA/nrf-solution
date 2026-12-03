#!/usr/bin/env node
// Lists string literals in test files that a fixture under
// src/test-utils/fixtures/ already holds, so the test can import the fixture
// instead of retyping its value.
//
// Usage: node .ai/skills/tools/check-fixture-literals.mjs <repo-dir> [--all-lines] [test files...]
// With no files, checks the *.test.js files changed against origin/main,
// including uncommitted and untracked ones. Only the lines the branch added or
// changed are checked, unless --all-lines is given. Exits 1 when it finds any.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const [repoDir, ...rest] = process.argv.slice(2)
const allLines = rest.includes('--all-lines')
const givenFiles = rest.filter((arg) => arg !== '--all-lines')
if (!repoDir) {
  console.error('Usage: check-fixture-literals.mjs <repo-dir> [test files...]')
  process.exit(2)
}

const fixturesDir = join(repoDir, 'src/test-utils/fixtures')
const literalPattern = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g

// Plain lowercase words ('yes', 'employee', 'draw') are option values used
// everywhere, not fixture data, so they are not reported.
const isReportable = (value) => value.length >= 3 && !/^[a-z]+$/.test(value)

const isTestCode = (file) =>
  file.endsWith('.test.js') || file.includes('/test-utils/')

const listFiles = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? listFiles(path) : [path]
  })

const git = (...args) =>
  execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)

const changedTestFiles = () =>
  [
    ...new Set([
      ...git('diff', '--name-only', 'origin/main...HEAD'),
      ...git('diff', '--name-only', 'HEAD'),
      ...git('ls-files', '--others', '--exclude-standard')
    ])
  ]
    .filter((file) => file.endsWith('.test.js'))
    .map((file) => join(repoDir, file))
    .filter(existsSync)

/**
 * @returns {Map<string, string>} each reportable literal and the fixture export that holds it
 */
const collectFixtureLiterals = () => {
  const literals = new Map()
  if (!existsSync(fixturesDir)) {
    return literals
  }
  for (const file of listFiles(fixturesDir).filter((f) => f.endsWith('.js'))) {
    let exportName = relative(repoDir, file)
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const exported = line.match(/^export const (\w+)/)
      if (exported) {
        exportName = `${exported[1]} (${relative(repoDir, file)})`
      }
      if (/^\s*import\b/.test(line)) {
        continue
      }
      for (const [, single, double] of line.matchAll(literalPattern)) {
        const value = single ?? double
        if (isReportable(value) && !literals.has(value)) {
          literals.set(value, exportName)
        }
      }
    }
  }
  return literals
}

/**
 * Literals the application code itself uses (an HTTP method, a planning type
 * option, a GeoJSON type) are contracts a test may assert as literals, so
 * they are not reported even when a fixture holds them too.
 * @returns {Set<string>}
 */
const collectSourceLiterals = () => {
  const literals = new Set()
  const srcDir = join(repoDir, 'src')
  if (!existsSync(srcDir)) {
    return literals
  }
  for (const file of listFiles(srcDir)) {
    if (!file.endsWith('.js') || isTestCode(file)) {
      continue
    }
    for (const [, single, double] of readFileSync(file, 'utf8').matchAll(
      literalPattern
    )) {
      literals.add(single ?? double)
    }
  }
  return literals
}

const sourceLiterals = collectSourceLiterals()
/**
 * @param {string} file
 * @returns {Set<number> | null} the 1-based line numbers the branch added or changed, or null for every line
 */
const changedLineNumbers = (file) => {
  if (allLines) {
    return null
  }
  const path = relative(repoDir, file)
  if (git('ls-files', '--others', '--exclude-standard', '--', path).length) {
    return null
  }
  const [base] = git('merge-base', 'origin/main', 'HEAD')
  const lines = new Set()
  for (const hunk of git('diff', '-U0', base, '--', path)) {
    const match = hunk.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/)
    if (match) {
      const start = Number(match[1])
      const count = match[2] === undefined ? 1 : Number(match[2])
      for (let line = start; line < start + count; line++) {
        lines.add(line)
      }
    }
  }
  return lines
}

const fixtureLiterals = new Map(
  [...collectFixtureLiterals()].filter(([value]) => !sourceLiterals.has(value))
)
const testFiles = givenFiles.length
  ? givenFiles.map((file) => join(repoDir, file))
  : changedTestFiles()

const findings = testFiles.flatMap((file) => {
  const checkedLines = changedLineNumbers(file)
  return readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line, index) =>
      (checkedLines && !checkedLines.has(index + 1)) ||
      /^\s*(import\b|vi\.mock\()/.test(line)
        ? []
        : [...line.matchAll(literalPattern)]
            .map(([, single, double]) => single ?? double)
            .filter((value) => fixtureLiterals.has(value))
            .map(
              (value) =>
                `${relative(repoDir, file)}:${index + 1}: '${value}' is held by ${fixtureLiterals.get(value)}`
            )
    )
})

if (findings.length) {
  console.log(findings.join('\n'))
  process.exit(1)
}
console.log(`No fixture literals retyped in ${testFiles.length} test file(s).`)
