#!/usr/bin/env node
// Lists what the changed test lines repeat that should be shared: a string, a
// template literal's text or a number (3+ digits or a decimal) a fixture
// under src/test-utils/fixtures/ already holds, one another test file also
// types, one typed 3 or more times in the same file, and a helper or vi.mock
// factory another test file already has. Also lists changed source modules
// that declare a function and have no <name>.test.js beside them. It skips
// whole numbers under 100, and from 100 to 599 as HTTP statuses.
//
// Usage: node .ai/skills/tools/check-fixture-literals.mjs <repo-dir> [--all-lines] [test files...]
// With no files, checks the test files changed against origin/main, including
// uncommitted and untracked ones: *.test.js, and for journey-tests, the
// JavaScript under test/. Only the lines the branch added or changed are
// checked, unless --all-lines is given. Exits 1 when it finds any.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const [repoDir, ...rest] = process.argv.slice(2)
const allLines = rest.includes('--all-lines')
const givenFiles = rest.filter((arg) => arg !== '--all-lines')
if (!repoDir) {
  console.error('Usage: check-fixture-literals.mjs <repo-dir> [test files...]')
  process.exit(2)
}

const fixturesDir = join(repoDir, 'src/test-utils/fixtures')
const testUtilsDir = join(repoDir, 'src/test-utils')
const literalPattern = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g
const functionPattern =
  /^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>/
const mockPattern =
  /^\s*vi\.mock\(\s*(?:import\(\s*)?(['"])([^'"]+)\1\s*\)?\s*,/
// A test's or suite's title, which names it rather than holding data, even
// when Prettier puts it on the line after the call. An it.each table's title
// follows its rows: ...])('returns 400 when %s'. Not regex.test('value').
const titlePattern =
  /((?:(?<!\.)\b(?:it|test|describe)(?:\.\w+)*|\])\)?\(\s*)(['"`])(?:(?!\2)[^\\\n]|\\.)*\2/g
const templatePattern = /`(?:[^`\\]|\\.)*`/g
// A comment, or a string or template literal matched first so a // inside
// one ('https://...') isn't taken for a comment.
const commentPattern =
  /('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g
// A method written in shorthand: async handler(request, h) {
const methodPattern =
  /^\s*(?:async\s+)?(?!(?:if|for|while|switch|catch)\b)\w+\s*\([^)]*\)\s*\{/m
const templateExpressionPattern = /\$\{[^}]*\}/g
// A number in code, not part of a name or a longer number. Digits may be
// separated by _ (60_000), which literalsIn strips before comparing.
const numberPattern =
  /(?<![\w.$])(\d(?:_?\d)*\.\d(?:_?\d)*|\d(?:_?\d){2,})(?![\w.])/g
/** How many other files to name before saying how many more. */
const FILES_NAMED = 3
/** A literal this many times in one file should be a const or a fixture. */
const REPEATS_IN_FILE = 3

// Plain lowercase words ('yes', 'employee', 'draw') are option values used
// everywhere, not fixture data, and paths ('/quote/email') are routes a test
// asserts as written, so neither is reported.
const isReportableText = (value) =>
  value.length >= 3 && !/^[a-z]+$/.test(value) && !value.startsWith('/')

// A whole number from 100 to 599 is an HTTP status, which tests assert as a
// literal.
const isReportableNumber = (value) =>
  value.includes('.') || !/^[1-5]\d\d$/.test(value)

/**
 * @param {string} literal - A literal as found: quoted text, or a number
 * @returns {boolean} Whether it's data a test should share rather than retype
 */
const isReportable = (literal) =>
  literal.startsWith("'")
    ? isReportableText(literal.slice(1, -1))
    : isReportableNumber(literal)

/**
 * @param {string} path - A path
 * @returns {string} Its path in the repo, with / between folders on every OS
 */
const repoPath = (path) => relative(repoDir, path).split(sep).join('/')

const listFiles = (dir) =>
  readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return []
    const path = join(dir, name)
    return statSync(path).isDirectory() ? listFiles(path) : [path]
  })

/**
 * @param {string} file - A path in the repo
 * @returns {boolean} Whether it's a test file: a *.test.js file, or JavaScript under a top-level test/ folder, as journey-tests has
 */
const isTestFile = (file) => {
  const path = repoPath(file)
  return (
    path.endsWith('.test.js') ||
    (path.startsWith('test/') && path.endsWith('.js'))
  )
}

const isTestCode = (file) =>
  isTestFile(file) || `/${repoPath(file)}`.includes('/test-utils/')

const git = (...args) =>
  execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)

const changedFiles = () =>
  [
    ...new Set([
      ...git('diff', '--name-only', 'origin/main...HEAD'),
      ...git('diff', '--name-only', 'HEAD'),
      ...git('ls-files', '--others', '--exclude-standard')
    ])
  ]
    .map((file) => join(repoDir, file))
    .filter((file) => existsSync(file))

const changedTestFiles = () => changedFiles().filter(isTestFile)

/**
 * @param {string} file - A source file
 * @returns {boolean} Whether it declares a function, so holds logic rather than only typedefs, constants or re-exports
 */
const declaresFunction = (file) => {
  const code = withoutComments(readFileSync(file, 'utf8'))
  return /\bfunction\b|=>/.test(code) || methodPattern.test(code)
}

/** Files that only register routes or plugins, so hold no logic to test. */
const WIRING_FILES = ['index.js', 'route-path.js', 'router.js', 'routes.js']

/**
 * A module with logic needs its own test file: WIRING_FILES only wire things
 * together, a file that declares no function has no logic, and test-utils is
 * test code.
 * @param {string} file - A changed file
 * @returns {boolean} Whether it's a source module that needs a <name>.test.js beside it
 */
const needsTestFile = (file) => {
  const path = repoPath(file)
  const name = path.split('/').pop()
  return (
    path.startsWith('src/') &&
    path.endsWith('.js') &&
    !isTestCode(file) &&
    !WIRING_FILES.includes(name) &&
    declaresFunction(file)
  )
}

/**
 * @returns {string[]} Each changed source module with no test file beside it
 */
const missingTestFindings = () =>
  changedFiles()
    .filter(needsTestFile)
    .filter((file) => !existsSync(file.replace(/\.js$/, '.test.js')))
    .map((file) => `${repoPath(file)}: no test file beside it`)

/**
 * Quotes inside a template literal ('${heading}') aren't string literals, so
 * each run of its own text becomes one single-quoted literal instead.
 * @param {string} template - A template literal, backticks included
 * @returns {string} Its text between expressions as quoted literals, with the same line breaks
 */
const templateTextAsLiterals = (template) =>
  template
    .slice(1, -1)
    .replace(
      templateExpressionPattern,
      (expression) => `\0${expression.replace(/[^\n]/g, '')}`
    )
    .split('\n')
    .map((line) =>
      line
        .split('\0')
        .map((text) => text.replaceAll(/['"\\]/g, '').trim())
        .filter(Boolean)
        .map((text) => `'${text}'`)
        .join(' ')
    )
    .join('\n')

/**
 * @param {string} text - Code
 * @returns {string} The code without comments, keeping its line breaks
 */
const withoutComments = (text) =>
  text.replace(
    commentPattern,
    (comment, literal) => literal ?? comment.replace(/[^\n]/g, '')
  )

/**
 * @param {{ text: string, templates: boolean }} code - Code, and whether to keep template literals' text
 * @returns {string} The code without comments or test titles, and with template literals' text as quoted literals or, without templates, removed, keeping its line breaks so line numbers still match
 */
const withoutTitlesOrTemplates = ({ text, templates }) =>
  withoutComments(text)
    .replace(titlePattern, '$1')
    .replace(templatePattern, (template) =>
      templates
        ? templateTextAsLiterals(template)
        : template.replace(/[^\n]/g, '')
    )

/**
 * @param {string} file - A file
 * @param {{ templates?: boolean }} [options] - Whether to keep template literals' text as quoted literals (the default) or leave it out
 * @returns {string[]} Its lines, without comments or test titles
 */
const linesOf = (file, { templates = true } = {}) =>
  withoutTitlesOrTemplates({
    text: readFileSync(file, 'utf8'),
    templates
  }).split('\n')

/**
 * @param {string} line - A line of code, without titles or templates
 * @returns {string[]} The literals in it: text single-quoted, numbers as written
 */
const literalsIn = (line) => [
  ...[...line.matchAll(literalPattern)].map(
    ([, single, double]) => `'${single ?? double}'`
  ),
  ...[...line.replace(literalPattern, "''").matchAll(numberPattern)].map(
    ([number]) => number.replaceAll('_', '')
  )
]

/**
 * @param {string} line - A line of code
 * @returns {boolean} Whether to leave its literals alone: an import, including the last line of one over several lines, or a vi.mock's module
 */
const skipsLiterals = (line) =>
  /^\s*(import\b|vi\.mock\()|\bfrom\s+['"]|\bimport\(\s*['"]/.test(line)

/**
 * @returns {Map<string, string>} Each reportable literal a fixture holds, and the fixture export that holds it
 */
const collectFixtureLiterals = () => {
  const literals = new Map()
  if (!existsSync(fixturesDir)) return literals
  for (const file of listFiles(fixturesDir).filter((f) => f.endsWith('.js'))) {
    let exportName = repoPath(file)
    for (const line of linesOf(file)) {
      const exported = line.match(/^export const (\w+)/)
      if (exported) {
        exportName = `${exported[1]} (${repoPath(file)})`
      }
      if (/^\s*import\b/.test(line)) continue
      for (const value of literalsIn(line)) {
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
 * they are not reported. Text in a template (a log message) is only prose, so
 * it doesn't stop a value a fixture holds from being reported.
 * @returns {{ all: Set<string>, quoted: Set<string> }} Every literal in the source, and those outside template text
 */
const collectSourceLiterals = () => {
  const all = new Set()
  const quoted = new Set()
  const srcDir = join(repoDir, 'src')
  if (!existsSync(srcDir)) return { all, quoted }
  for (const file of listFiles(srcDir)) {
    if (!file.endsWith('.js') || isTestCode(file)) continue
    for (const value of literalsIn(linesOf(file).join('\n'))) {
      all.add(value)
    }
    const code = linesOf(file, { templates: false }).join('\n')
    for (const value of literalsIn(code)) quoted.add(value)
  }
  return { all, quoted }
}

/**
 * @param {string} line - A line of code
 * @returns {string | undefined} The name of the top-level function it declares, if it declares one
 */
const functionDeclaredBy = (line) => {
  const match = line.match(functionPattern)
  return match ? (match[1] ?? match[2]) : undefined
}

/**
 * @param {{ lines: string[], index: number }} at - A file's lines, and the line a call starts on
 * @returns {string} The call, up to the line its brackets close on
 */
const callFrom = ({ lines, index }) => {
  let depth = 0
  let end = index
  for (; end < lines.length; end++) {
    depth +=
      (lines[end].match(/\(/g) ?? []).length -
      (lines[end].match(/\)/g) ?? []).length
    if (depth <= 0) break
  }
  return lines.slice(index, end + 1).join('\n')
}

/**
 * A factory that loads a shared one from test-utils follows the rule, so it
 * isn't counted as a copy.
 * @param {{ lines: string[], index: number, file: string }} at - A file's lines, the line to look at, and the file
 * @returns {string | undefined} The module a vi.mock with its own factory on that line mocks, resolved to its path if relative
 */
const moduleMockedAt = ({ lines, index, file }) => {
  const specifier = lines[index].match(mockPattern)?.[2]
  if (!specifier || callFrom({ lines, index }).includes('test-utils/')) {
    return undefined
  }
  return specifier.startsWith('.')
    ? repoPath(resolve(dirname(file), specifier))
    : specifier
}

/**
 * @typedef {Map<string, Set<string>>} FilesHaving - For each literal, helper name or mocked module, the files that have it
 */

/**
 * @param {{ map: FilesHaving, key: string, file: string }} found - The map, what was found, and the file it's in
 */
const add = ({ map, key, file }) => {
  if (!map.has(key)) map.set(key, new Set())
  map.get(key).add(repoPath(file))
}

/**
 * Records what one test file holds that another may repeat.
 * @param {{ file: string, sourceLiterals: Set<string>, found: { literalFiles: FilesHaving, functionFiles: FilesHaving, mockFiles: FilesHaving } }} test - The file, literals the source uses (not recorded), and where to record
 */
const recordTestFile = ({ file, sourceLiterals, found }) => {
  const inTestUtils = file.startsWith(testUtilsDir)
  const lines = linesOf(file)
  lines.forEach((line, index) => {
    const name = functionDeclaredBy(line)
    if (name && (!inTestUtils || line.startsWith('export'))) {
      add({ map: found.functionFiles, key: name, file })
    }
    const mocked = !inTestUtils && moduleMockedAt({ lines, index, file })
    if (mocked) add({ map: found.mockFiles, key: mocked, file })
    if (inTestUtils || skipsLiterals(line)) return
    for (const value of literalsIn(line)) {
      if (isReportable(value) && !sourceLiterals.has(value)) {
        add({ map: found.literalFiles, key: value, file })
      }
    }
  })
}

/**
 * What every test file in the repo holds that another may repeat.
 * @param {Set<string>} sourceLiterals - Literals the source uses, which aren't recorded
 * @returns {{ literalFiles: FilesHaving, functionFiles: FilesHaving, mockFiles: FilesHaving }} The files that have each literal, helper name and mocked module
 */
const collectTestFiles = (sourceLiterals) => {
  const found = {
    literalFiles: new Map(),
    functionFiles: new Map(),
    mockFiles: new Map()
  }
  const testCode = listFiles(repoDir).filter(
    (file) => isTestCode(file) && file.endsWith('.js')
  )
  for (const file of testCode) recordTestFile({ file, sourceLiterals, found })
  return found
}

/**
 * @param {string} file - A test file
 * @returns {Set<number> | null} The 1-based line numbers the branch added or changed, or null for every line
 */
const changedLineNumbers = (file) => {
  if (allLines) return null
  const path = repoPath(file)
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
      for (let line = start; line < start + count; line++) lines.add(line)
    }
  }
  return lines
}

/**
 * @param {{ files: Set<string> | undefined, path: string }} found - The files that have something, and the file being checked
 * @returns {string[]} The other files that have it
 */
const othersThan = ({ files, path }) =>
  [...(files ?? [])].filter((other) => other !== path)

/**
 * @param {string[]} files - Other files
 * @returns {string} The first few, and how many more
 */
const named = (files) =>
  files.length > FILES_NAMED
    ? `${files.slice(0, FILES_NAMED).join(', ')} and ${files.length - FILES_NAMED} more`
    : files.join(', ')

const { all: sourceLiterals, quoted: quotedSourceLiterals } =
  collectSourceLiterals()
const fixtureLiterals = new Map(
  [...collectFixtureLiterals()].filter(
    ([value]) => !quotedSourceLiterals.has(value)
  )
)
const { literalFiles, functionFiles, mockFiles } =
  collectTestFiles(sourceLiterals)

/**
 * @param {{ value: string, path: string, counts: Map<string, number>, where: string }} literal - A literal on a changed line, the file it's in, how often each literal appears in that file, and where it is
 * @returns {string[]} What's wrong with it, if anything
 */
const literalFindings = ({ value, path, counts, where }) => {
  if (fixtureLiterals.has(value)) {
    return [`${where}: ${value} is held by ${fixtureLiterals.get(value)}`]
  }
  if (!isReportable(value) || sourceLiterals.has(value)) return []
  const others = othersThan({ files: literalFiles.get(value), path })
  if (others.length) {
    return [`${where}: ${value} is also typed in ${named(others)}`]
  }
  if (counts.get(value) >= REPEATS_IN_FILE) {
    return [
      `${where}: ${value} is typed ${counts.get(value)} times in this file`
    ]
  }
  return []
}

/**
 * @param {{ lines: string[], index: number, file: string, path: string, where: string }} at - The file's lines, the changed line's index, the file, its path in the repo, and where the line is
 * @returns {string[]} A helper or vi.mock factory on it that another test file already has
 */
const sharedCodeFindings = ({ lines, index, file, path, where }) => {
  const name = functionDeclaredBy(lines[index])
  const helpers = name
    ? othersThan({ files: functionFiles.get(name), path })
    : []
  const mocked = moduleMockedAt({ lines, index, file })
  const mocks = mocked ? othersThan({ files: mockFiles.get(mocked), path }) : []
  return [
    ...(helpers.length
      ? [`${where}: helper ${name} is also declared in ${named(helpers)}`]
      : []),
    ...(mocks.length
      ? [`${where}: vi.mock('${mocked}') factory is also in ${named(mocks)}`]
      : [])
  ]
}

/**
 * @param {string[]} lines - A file's lines
 * @returns {Map<string, number>} How many times each literal is typed in it, leaving out imports and mocked modules
 */
const countLiterals = (lines) => {
  const counts = new Map()
  for (const line of lines.filter((each) => !skipsLiterals(each))) {
    for (const value of literalsIn(line)) {
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
  }
  return counts
}

/**
 * @param {string} file - A test file to check
 * @returns {string[]} What its changed lines repeat
 */
const findingsIn = (file) => {
  const path = repoPath(file)
  const checkedLines = changedLineNumbers(file)
  const lines = linesOf(file)
  const counts = countLiterals(lines)
  const reported = new Set()
  return lines.flatMap((line, index) => {
    if (checkedLines && !checkedLines.has(index + 1)) return []
    const where = `${path}:${index + 1}`
    const literals = skipsLiterals(line)
      ? []
      : literalsIn(line)
          .filter((value) => !reported.has(value))
          .flatMap((value) => {
            reported.add(value)
            return literalFindings({ value, path, counts, where })
          })
    return [
      ...literals,
      ...sharedCodeFindings({ lines, index, file, path, where })
    ]
  })
}

const testFiles = givenFiles.length
  ? givenFiles.map((file) => join(repoDir, file))
  : changedTestFiles()
const findings = [
  ...testFiles.flatMap(findingsIn),
  ...(givenFiles.length ? [] : missingTestFindings())
]

if (findings.length) {
  console.log(findings.join('\n'))
  process.exit(1)
}
console.log(
  givenFiles.length
    ? `Nothing repeated in ${testFiles.length} test file(s).`
    : `Nothing repeated in ${testFiles.length} test file(s), and no changed module lacks a test file.`
)
