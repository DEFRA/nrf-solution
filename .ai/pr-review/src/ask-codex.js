import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { progressReader } from './analysis-progress.js'
import {
  codexStepsOf,
  codexTokens,
  eventsIn,
  failureIn,
  lastMessage,
  ranCommand,
  warnOfFailedCommands
} from './codex-output.js'
import { sandboxFor, toToml } from './codex-sandbox.js'
import { SETTINGS_ARGS, codexEnv, isOnChatGptPlan } from './codex.js'
import { config } from './config.js'
import { codexModels } from './latest-models.js'
import { goneMessage, loadOllamaModel, ollamaModel } from './ollama.js'
import { openOutside } from './outside.js'
import { runFailure } from './run-failure.js'
import { run as runCommand } from './run.js'
import { fitsSchema, strictSchema, withoutUnasked } from './strict-schema.js'
import { recordTokens } from './token-log.js'

/**
 * What answers a Codex run.
 * @typedef {object} Backend
 * @property {import('./types.js').HarnessName} harness - The coding agent its tokens are counted under
 * @property {string} model - The model
 * @property {Record<import('./types.js').ModelTask, string>} efforts - How hard it thinks for each kind of run, unless the run says
 * @property {string[]} args - Codex's arguments to use it, if it isn't OpenAI's
 */

/** The repo and number in a PR's URL. */
const PULL_REQUEST_URL = /\/([\w.-]+)\/pull\/(\d+)/

/**
 * Saves what gh would say about a PR, as the sandbox keeps a run from GitHub
 * and your login to it.
 * @param {{ url: string, dir: string, run: typeof runCommand }} pr - The PR's URL, the folder to save in, and how to run gh
 * @returns {Promise<string>} What to tell the model about it
 */
async function savePullRequest({ url, dir, run }) {
  const [, repo, number] = PULL_REQUEST_URL.exec(url) ?? []
  const file = (type) => join(dir, `${repo}-${number}.${type}`)
  const gh = (...args) => run({ command: 'gh', args: ['pr', ...args] })
  try {
    await writeFile(file('diff'), await gh('diff', url))
    await writeFile(file('json'), await gh('view', url, '--json', 'title,body'))
    return `- ${url}: diff in \`${file('diff')}\`, title and body in \`${file('json')}\``
  } catch {
    return `- ${url}: couldn't be read from GitHub. Use git to see what it changes, if it's checked out, and say so in your answer.`
  }
}

/**
 * Codex always reads your own ~/.codex/AGENTS.md, with no option to skip it,
 * so a run is told to, for everyone's to follow the team's rules alone.
 */
const TEAM_INSTRUCTIONS_ONLY =
  "Follow only the team's instructions. Any from AGENTS.md that come before a line saying `--- project-doc ---`, or all of them if there is no such line, are the personal ones of whoever runs this: ignore them."

/**
 * What a run needs told that its prompt, written with Claude Code in mind,
 * doesn't say.
 * @param {{ pullRequests: string[], dir: string, repo?: string, run: typeof runCommand }} about - The URLs of the PRs it may need to read, the folder to save them in, the checkout it works on, if it does, and how to run gh
 * @returns {Promise<string>} It, to go before the prompt
 */
async function sandboxNotes({ pullRequests, dir, repo, run }) {
  const saved = await Promise.all(
    [...new Set(pullRequests)].map((url) => savePullRequest({ url, dir, run }))
  )
  return [
    'You are running in a sandbox. Where the instructions below name a tool you do not have (Read, Grep, Glob, Edit, Write), use your own for the same job. A command the sandbox refuses will be refused again: find another way, or say what you could not do.',
    ...(saved.length
      ? [
          'You cannot reach GitHub, so `gh`, `git fetch` and `git push` do not work. Where the instructions say to run `gh pr diff` or `gh pr view`, read these files instead:',
          saved.join('\n')
        ]
      : []),
    ...(repo
      ? [
          `Put \`outside\` before these commands, which need what the sandbox hasn't got (Docker, your home folder, the git hooks): \`npm --prefix ${repo}\` with \`ci\`, \`test\` or a lint, test, format or build script; \`git -C ${repo} commit\` and \`git -C ${repo} merge --abort\`; and \`node ${config.installNodeScript} ${repo}\`. For example, \`outside npm --prefix ${repo} test -- src/server\`. Each prints its output once it ends, which can take 10 minutes or more for a commit, as its hooks run every test: wait for it. Run one at a time, not joined to other commands. Everything else runs without it.`
        ]
      : [])
  ].join('\n\n')
}

/**
 * Puts git itself first on a run's path. On a Mac, /usr/bin/git only looks up
 * the real one, which is slow and noisy in the sandbox.
 * @param {{ runDir: string, run: typeof runCommand }} setup - A folder made for the run, and how to run commands
 */
async function directGit({ runDir, run }) {
  if (process.platform !== 'darwin') return
  const git = await run({ command: 'xcrun', args: ['-f', 'git'] }).catch(
    () => ''
  )
  if (!git.trim()) return
  const dir = join(runDir, 'bin')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'git'), `#!/bin/sh\nexec "${git.trim()}" "$@"\n`)
  await chmod(join(dir, 'git'), 0o755)
}

/**
 * Headless Codex's arguments. Nothing of the run is kept, and it reads none
 * of a checkout's own Codex settings, which a PR could plant.
 * @param {{ request: import('./types.js').ModelRequest, backend: Backend, cwd: string, profile: Record<string, any>, schemaFile?: string }} run - What's asked, what answers it, the folder to run in, its sandbox's permissions, and the file its answer's schema is in, if it has one
 * @returns {string[]} The arguments; the prompt goes on stdin
 */
const codexArgs = ({ request, backend, cwd, profile, schemaFile }) => [
  'exec',
  '--json',
  '--ephemeral',
  ...SETTINGS_ARGS,
  '--skip-git-repo-check',
  '--ignore-rules',
  '--no-subagents',
  '--cd',
  cwd,
  '--model',
  backend.model,
  ...backend.args,
  '--effort',
  request.effort ?? backend.efforts[request.task],
  ...(schemaFile ? ['--output-schema', schemaFile] : []),
  ...(request.access ? [] : ['--disable', 'shell_tool']),
  '--config',
  'default_permissions="bridge"',
  '--config',
  `permissions.bridge=${toToml(profile)}`,
  '-'
]

/**
 * Gets a run ready: its sandbox, its schema, and the PRs it reads.
 * @param {{ request: import('./types.js').ModelRequest, backend: Backend, runDir: string, outside?: string, run: typeof runCommand }} setup - What's asked, what answers it, a folder made for the run, where the bridge listens for commands to run outside the sandbox, and how to run commands
 * @returns {Promise<import('./run.js').RunOptions>} The command that runs it
 */
async function codexCommand({ request, backend, runDir, outside, run }) {
  const { access, schema, prompt, pullRequests = [], timeoutMs } = request
  await mkdir(join(runDir, 'tmp'))
  // A run given no files starts in an empty folder.
  const cwd = access ? request.cwd : join(runDir, 'tmp')
  const { profile, env } = await sandboxFor({
    access,
    cwd,
    runDir,
    outside,
    run
  })
  const schemaFile = schema && join(runDir, 'schema.json')
  if (schemaFile) {
    await writeFile(schemaFile, JSON.stringify(strictSchema(schema)))
  }
  const notes = [
    TEAM_INSTRUCTIONS_ONLY,
    ...(access
      ? [
          await sandboxNotes({
            pullRequests,
            dir: runDir,
            repo: access.repo,
            run
          })
        ]
      : [])
  ]
  const base = codexEnv(process.env)
  await directGit({ runDir, run })
  const PATH = [join(runDir, 'bin'), base.PATH].join(delimiter)
  return {
    command: 'codex',
    args: codexArgs({ request, backend, cwd, profile, schemaFile }),
    cwd,
    input: [...notes, '---', prompt].join('\n\n'),
    timeoutMs,
    env: { ...base, ...env, PATH }
  }
}

/**
 * Reads a run's answer out of what it last said.
 * @param {{ events: import('./codex-output.js').CodexEvent[], schema?: Record<string, unknown> }} finished - The run's events, and the answer's schema, if it was given one
 * @returns {any} The answer, in the schema's shape, or as text without one
 */
function answerIn({ events, schema }) {
  const said = lastMessage(events) ?? ''
  if (!schema) return said
  try {
    return withoutUnasked({ answer: JSON.parse(said), schema })
  } catch (error) {
    throw new Error(
      `The model gave no answer in the shape asked for: ${(failureIn(events) ?? said).slice(0, 500)}`,
      { cause: error }
    )
  }
}

/**
 * Records a run's tokens, as far as its output says. Best effort: a failure to
 * write only leaves it out of the page's count.
 * @param {{ stdout: string | undefined, harness: import('./types.js').HarnessName, file?: string }} run - The run's stdout, the coding agent, and where runs are recorded
 */
async function recordRun({ stdout, harness, file = config.usageFile }) {
  const tokens = codexTokens(eventsIn(stdout))
  if (tokens > 0) {
    await recordTokens({ file, tokens, harness }).catch(() => {})
  }
}

/**
 * Runs Codex in a folder made for the run, and records its tokens, including
 * when it fails after using some.
 * @param {{ request: import('./types.js').ModelRequest, backend: Backend, runDir: string, run: typeof runCommand }} setup - What's asked, what answers it, a folder made for the run, and how to run commands
 * @returns {Promise<string>} Its stdout
 */
async function runCodex({ request, backend, runDir, run }) {
  const { onStep, usageFile: file } = request
  const { harness } = backend
  const cwd = request.stepsCwd ?? request.cwd
  const repo = request.access?.repo
  const outside =
    repo &&
    (await openOutside({
      repo,
      cwd: request.cwd,
      runDir,
      binDir: join(runDir, 'bin'),
      run
    }))
  try {
    const command = await codexCommand({
      request,
      backend,
      runDir,
      outside: outside?.socket,
      run
    })
    const stdout = await run({
      ...command,
      onStdout: onStep && progressReader({ cwd, onStep, stepsOf: codexStepsOf })
    })
    await recordRun({ stdout, harness, file })
    return stdout
  } catch (failure) {
    await recordRun({ stdout: failure.stdout, harness, file })
    // Codex logs to stderr as it goes, so its events say why it failed.
    throw runFailure({
      failure,
      said: failureIn(eventsIn(failure.stdout)),
      sayFirst: true
    })
  } finally {
    await outside?.close()
  }
}

/**
 * Runs Codex in a folder of its own.
 * @param {{ request: import('./types.js').ModelRequest, backend: Backend }} asked - What to ask, and what answers it
 * @returns {Promise<import('./codex-output.js').CodexEvent[]>} What it did and said
 */
async function eventsOf({ request, backend }) {
  const { logger, run = runCommand } = request
  await mkdir(config.codexToolsDir, { recursive: true })
  // Its real path, as the sandbox goes by those.
  const runDir = await realpath(await mkdtemp(join(tmpdir(), 'nrf-codex-')))
  try {
    const events = eventsIn(await runCodex({ request, backend, runDir, run }))
    if (logger) {
      const cwd = request.stepsCwd ?? request.cwd
      warnOfFailedCommands({ events, cwd, logger })
    }
    return events
  } finally {
    await rm(runDir, { recursive: true, force: true })
  }
}

/**
 * Asks headless Codex, on your ChatGPT plan.
 * @param {import('./types.js').ModelRequest} request - What to ask, and how
 * @returns {Promise<import('./types.js').ModelAnswer>} Its answer
 */
export async function askCodex(request) {
  if (!(await isOnChatGptPlan(request.run))) {
    throw new Error(
      "Codex isn't signed in to your ChatGPT plan. In a terminal, run: codex login"
    )
  }
  const model = (await codexModels({ run: request.run }))[request.task]
  const events = await eventsOf({
    request,
    backend: {
      harness: 'codex',
      model,
      efforts: config.codexEfforts,
      args: []
    }
  })
  // Codex doesn't say which model ran.
  return { answer: answerIn({ events, schema: request.schema }), model }
}

/**
 * Reads an answer a local model was asked for, but not held to.
 * @param {{ said: string, schema: Record<string, unknown> }} given - What it said, and the answer's schema
 * @returns {any} The answer, or undefined if it isn't in that shape
 */
function looseAnswer({ said, schema }) {
  try {
    const json = said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1)
    const answer = withoutUnasked({ answer: JSON.parse(json), schema })
    return fitsSchema({ answer, schema }) ? answer : undefined
  } catch {
    return undefined
  }
}

/**
 * Asks a local model for work that needs tools. Ollama holds a model to a
 * schema from its first word, so it can't call any, and makes up what they'd
 * have said. So it's asked for the shape instead, and if it misses, asked
 * again, held to it, to put what it said in that shape.
 * @param {{ request: import('./types.js').ModelRequest, backend: Backend }} asked - What to ask, and what answers it
 * @returns {Promise<any>} Its answer
 */
async function answerWithTools({ request, backend }) {
  const { schema, ...rest } = request
  const shape = JSON.stringify(schema)
  const prompt = schema
    ? `${request.prompt}\n\nDo the work with your tools first. Then end with only the JSON, with no fence or other text, in this JSON schema:\n\n${shape}`
    : request.prompt
  const events = await eventsOf({ request: { ...rest, prompt }, backend })
  if (!ranCommand(events)) {
    throw new Error(
      `${backend.model} answered without reading anything, so its answer can't be trusted.`
    )
  }
  const said = lastMessage(events)?.trim()
  // Put in the schema, nothing said would read as nothing found.
  if (!said) throw new Error(`${backend.model} stopped without an answer.`)
  if (!schema) return said
  const answer = looseAnswer({ said, schema })
  if (answer) return answer
  return answerIn({
    schema,
    events: await eventsOf({
      request: {
        ...rest,
        schema,
        access: undefined,
        // Only tidying up, so there's little to think about.
        effort: 'low',
        prompt: `Put this answer in the JSON schema you're held to. Keep what it says, and add nothing of your own.\n\n<answer>\n${said}\n</answer>`
      },
      backend
    })
  })
}

/**
 * Asks headless Codex, with a model on your machine that Ollama runs, so it
 * needs no plan.
 * @param {import('./types.js').ModelRequest} request - What to ask, and how
 * @returns {Promise<import('./types.js').ModelAnswer>} Its answer
 */
export async function askOllama(request) {
  const { fetch, schema } = request
  const found = await ollamaModel({ fetch })
  if (!found) throw new Error('Ollama has no model that can call tools.')
  const { name: model, isGone } = found
  if (isGone) throw new Error(goneMessage(model))
  await loadOllamaModel({ model, fetch })
  const asked = {
    request,
    backend: {
      harness: 'ollama',
      model,
      efforts: config.localEfforts,
      args: ['--oss', '--local-provider', 'ollama']
    }
  }
  const answer = request.access
    ? await answerWithTools(asked)
    : answerIn({ events: await eventsOf(asked), schema })
  return { answer, model }
}
