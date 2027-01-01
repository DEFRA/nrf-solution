import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'

import { isHarness } from './harness.js'
import { parseFilters } from './insights-filters.js'
import { withFileLinks } from './left-for-you.js'
import { markReadyToApprove } from './ready.js'
import { TimingsWaiting } from './pr-timings.js'
import { AnalysisRefused } from './rules-apply.js'
import { canSignIn } from './sign-in.js'
import { workingHoursOf } from './working-hours.js'

const TOKEN_HEADER = 'x-pr-review-token'
const DECISION_PATH = /^\/api\/jobs\/([\w-]+)\/(review|skip)$/
const POST_PATH = /^\/api\/jobs\/([\w-]+)\/post$/
const LEFT_PATH = /^\/api\/jobs\/([\w-]+)\/left\/([0-9a-f]+)\/(post|dismiss)$/
const ADDRESS_PATH = /^\/api\/jobs\/([\w-]+)\/address$/
const ANALYSIS_PATH = /^\/api\/rules-analysis$/
const APPLY_PATH = /^\/api\/rules-analysis\/apply$/
const SIGN_IN_PATH = /^\/api\/harnesses\/(\w+)\/sign-in$/
const DISCARD_PATH = /^\/api\/rules-analysis\/discard$/

/**
 * The settings the page can change: what the log calls each, and which
 * values it takes.
 * @type {Map<string, { label: string, isValid: (value: unknown) => boolean }>}
 */
const SETTINGS = new Map([
  [
    'autoReview',
    {
      label: 'Auto-review and post',
      isValid: (value) => typeof value === 'boolean'
    }
  ],
  [
    'autoAddress',
    { label: 'Auto-address', isValid: (value) => typeof value === 'boolean' }
  ],
  ['harness', { label: 'Coding agent', isValid: isHarness }],
  [
    'ollamaModel',
    {
      label: 'Ollama model',
      isValid: (value) => typeof value === 'string' && value !== ''
    }
  ]
])
const MAX_BODY_BYTES = 1024

/** The HTTP statuses the API answers with. */
const HTTP = {
  ok: 200,
  noContent: 204,
  badRequest: 400,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  serverError: 500,
  unavailable: 503
}

/**
 * @typedef {{ headers: Record<string, string | string[] | undefined> }} IncomingRequest
 */

/**
 * @param {number} port - This server's port
 * @returns {string[]} The hosts this server answers as
 */
const allowedHostsOf = (port) => [`localhost:${port}`, `127.0.0.1:${port}`]

/**
 * Whether a request names this server in its Host header, which stops DNS
 * rebinding.
 * @param {{ request: IncomingRequest, port: number }} incoming - The request, and this server's port
 * @returns {boolean} Whether the host is localhost or 127.0.0.1 on this port
 */
const isAllowedHost = ({ request, port }) =>
  allowedHostsOf(port).includes(String(request.headers.host))

/**
 * Whether a request came from this server's own page. Any website you visit
 * can send requests to localhost, so every API request must:
 * - name this server in its Host header (stops DNS rebinding)
 * - come from this server's origin, when the browser says (stops cross-site posts)
 * - carry the token that's only in this server's page
 * @param {{ request: IncomingRequest, port: number, token: string }} incoming - The request, and this server's port and token
 * @returns {boolean} Whether to trust it
 */
export function isTrustedRequest({ request, port, token }) {
  const { origin } = request.headers
  if (!isAllowedHost({ request, port })) {
    return false
  }
  if (
    origin &&
    !allowedHostsOf(port).some((allowed) => origin === `http://${allowed}`)
  ) {
    return false
  }
  const given = Buffer.from(String(request.headers[TOKEN_HEADER] ?? ''))
  const expected = Buffer.from(token)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/**
 * @param {string} body - A settings request's JSON body
 * @returns {Partial<import('./saved-settings.js').Settings> | undefined} The settings to change, or undefined if the body isn't one or more known settings with values they take
 */
function parseSettings(body) {
  let changes
  try {
    changes = JSON.parse(body)
  } catch {
    return undefined
  }
  const entries = Object.entries(changes ?? {})
  const isValid =
    entries.length > 0 &&
    entries.every(([name, value]) => SETTINGS.get(name)?.isValid(value))
  return isValid ? changes : undefined
}

/**
 * Why the page can't have the coding agent or model it asks for: every run
 * would fail.
 * @param {{ changes: Partial<import('./saved-settings.js').Settings>, harnesses: () => Promise<import('./harness-status.js').HarnessStatus[]> }} check - The settings to change, and how to see whether each coding agent can be used
 * @returns {Promise<string | undefined>} Why, or undefined if it can
 */
async function refusalOf({ changes, harnesses }) {
  const { harness, ollamaModel } = changes
  if (!harness && !ollamaModel) return undefined
  const statuses = await harnesses()
  const statusOf = (wanted) => statuses.find(({ name }) => name === wanted)
  if (ollamaModel) {
    const { choices = [] } = statusOf('ollama') ?? {}
    if (!choices.some(({ name }) => name === ollamaModel)) {
      return `Ollama has no ${ollamaModel} that can call tools.`
    }
  }
  const notReady = harness && statusOf(harness)?.notReady
  if (!notReady) return undefined
  const { problem, fix } = notReady
  return fix ? `${problem} Run: ${fix}` : problem
}

/**
 * Reads a small request body, refusing anything larger.
 * @param {import('node:http').IncomingMessage} request - Incoming request
 * @returns {Promise<string>} The body
 */
async function readBody(request) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > MAX_BODY_BYTES) {
      throw new Error('Request body too large')
    }
  }
  return body
}

/**
 * @param {string} body - A request body, e.g. {"id":"2026-12-16T10-30-00.000Z"}
 * @returns {string | undefined} The analysis ID in it, or undefined if there isn't one
 */
function parseAnalysisId(body) {
  try {
    const { id } = JSON.parse(body) ?? {}
    return typeof id === 'string' && id ? id : undefined
  } catch {
    return undefined
  }
}

/**
 * Gives the Insights page's report, for the filters in the request.
 * @param {(filters: import('./insights-filters.js').InsightsFilters) => Promise<import('./insights-report.js').InsightsReport>} insightsReport - How to make it
 * @returns {RouteHandler} The route's handler
 */
const insightsHandler =
  (insightsReport) =>
  async ({ request, response }) => {
    const { searchParams } = new URL(request.url ?? '/', 'http://localhost')
    send({
      response,
      status: HTTP.ok,
      body: await insightsReport(parseFilters(searchParams))
    })
  }

/**
 * Lists the coding agents, whether each can be used, and the one chosen.
 * @param {{ settings: import('./saved-settings.js').Settings, harnesses: () => Promise<import('./harness-status.js').HarnessStatus[]> }} deps - The settings, and how to see whether each can be used
 * @returns {RouteHandler} The route's handler
 */
const harnessesHandler =
  ({ settings, harnesses }) =>
  async ({ response }) =>
    send({
      response,
      status: HTTP.ok,
      body: { chosen: settings.harness, harnesses: await harnesses() }
    })

/**
 * Signs in to a coding agent in your browser, answering once that's done.
 * @param {{ signIn: (name: string) => Promise<void>, logger: Pick<import('./types.js').Logger, 'info' | 'error'> }} deps - How to sign in, and a logger
 * @returns {RouteHandler} The route's handler
 */
const signInHandler =
  ({ signIn, logger }) =>
  async ({ response, match: [, name] }) => {
    if (!canSignIn(name)) {
      send({ response, status: HTTP.notFound, body: { error: 'Not found' } })
      return
    }
    logger.info(`Signing in to ${name} in the browser`)
    try {
      await signIn(name)
    } catch (error) {
      // Its output has the link signed in with, so isn't logged.
      logger.info(`Signing in to ${name} ${error.reason ?? 'was stopped'}`)
      send({
        response,
        status: HTTP.conflict,
        body: { error: "Signing in wasn't finished. Try again." }
      })
      return
    }
    send({ response, status: HTTP.ok, body: {} })
  }

/**
 * The handlers for choosing a coding agent: listing them, and signing in.
 * @param {Parameters<typeof harnessesHandler>[0] & Parameters<typeof signInHandler>[0]} deps - What each needs
 * @returns {Record<'showHarnesses' | 'signInToHarness', RouteHandler>} Them
 */
const harnessHandlers = ({ settings, harnesses, signIn, logger }) => ({
  showHarnesses: harnessesHandler({ settings, harnesses }),
  signInToHarness: signInHandler({ signIn, logger })
})

/**
 * Serves the review page on 127.0.0.1 only: open PRs with Review and Skip
 * buttons, what's running, what's been reviewed with a button to post your
 * agent's comments, your own PRs with a button to address their comments,
 * the auto-review (and post) and auto-address settings, the coding agent that
 * does the work, and a reminder when it's time to update the rules from the review insights. A second page,
 * Insights, summarises what kinds of problem the reviews are finding, with a
 * button to analyse them for rule changes.
 * @param {{ store: import('./jobs.js').JobStore, port: number, pageFile: string, onDecision: (decision: { id: string, review: boolean }) => Promise<void>, onPost: (request: { id: string }) => Promise<void>, onLeftForYou: (choice: { id: string, findingId: string, action: 'post' | 'dismiss' }) => Promise<string | undefined | void>, onRecheck: (request: { id: string, headSha?: string }) => void, onSkipFollowUp: (request: { id: string }) => Promise<void>, onAddress: (request: { id: string }) => void, settings: import('./saved-settings.js').Settings, onSettingsChange?: (settings: import('./saved-settings.js').Settings) => Promise<void>, harnesses: () => Promise<import('./harness-status.js').HarnessStatus[]>, signIn: (name: string) => Promise<void>, recentTokens?: () => Promise<number | undefined>, tokenWindowHours?: number, insightsPageFile: string, insightsReport: (filters: import('./insights-filters.js').InsightsFilters) => Promise<import('./insights-report.js').InsightsReport>, pullRequestTimings: () => Promise<import('./pr-timings.js').PullRequestTimings>, rulesAnalysis: ReturnType<typeof import('./rules-analyser.js').createRulesAnalyser>, isLoading?: () => boolean, workingHours?: () => import('./pr-timings.js').HoursBetween, now?: () => Date, logger: Pick<import('./types.js').Logger, 'info' | 'error'> }} options - The job store, port, page template, what to do when you decide, how to post a review's comments, a follow-up or the replies from addressing comments, how to post or dismiss a point left for you (giving a note to show, if any), how to queue a follow-up check, how to skip one, how to queue addressing your PR's comments, the settings the page can change, how to save them when they change, the coding agents and whether each can be used, how to sign in to one, how many tokens the one chosen used recently and over how many hours, the Insights page's template and report, how long PRs took over the last 3 months and the last month, the analysis of the findings for rule changes, whether it's still finding PRs at startup, how to count working hours (by default leaving out weekends only), the clock, and a logger
 * @returns {Promise<import('node:http').Server>} The running server
 */
export async function startWebServer({
  store,
  port,
  pageFile,
  onDecision,
  onPost,
  onLeftForYou,
  onRecheck,
  onSkipFollowUp,
  onAddress,
  settings,
  onSettingsChange = async () => {},
  harnesses,
  signIn,
  recentTokens = async () => undefined,
  tokenWindowHours,
  insightsPageFile,
  insightsReport,
  pullRequestTimings,
  rulesAnalysis,
  isLoading = () => false,
  workingHours = () => workingHoursOf(new Set()),
  now = () => new Date(),
  logger
}) {
  const token = randomBytes(24).toString('hex')
  const pages = pageFiles({ pageFile, insightsPageFile })

  // How many tokens the coding agent chosen used recently, for a page's top right.
  const tokenUsage = async () => ({
    recentTokens: await recentTokens().catch(() => undefined),
    tokenWindowHours
  })

  // Each PR's working hours since it was ready for review, as of now: none
  // for a draft.
  const withWaitingHours = (jobs) => {
    const hoursBetween = workingHours()
    const end = now().toISOString()
    return jobs.map((job) => {
      const start = job.readyAt === null ? null : (job.readyAt ?? job.openedAt)
      return start
        ? { ...job, waitingHours: hoursBetween({ start, end }) }
        : job
    })
  }

  const listJobs = async ({ response }) =>
    send({
      response,
      status: HTTP.ok,
      body: {
        jobs: withFileLinks(withWaitingHours(markReadyToApprove(store.list()))),
        // Until startup has found every PR, the list isn't complete.
        loading: isLoading(),
        settings,
        ...(await tokenUsage())
      }
    })

  // How long PRs took over the last 3 months and the last month.
  const showPullRequestTimings = async ({ response }) => {
    let timings
    try {
      timings = await pullRequestTimings()
    } catch (error) {
      if (error instanceof TimingsWaiting) {
        send({
          response,
          status: HTTP.unavailable,
          body: { error: error.message }
        })
        return
      }
      logger.error("Couldn't read PR timings from GitHub", error)
      send({
        response,
        status: HTTP.serverError,
        body: { error: "Couldn't read the PRs from GitHub." }
      })
      return
    }
    send({ response, status: HTTP.ok, body: timings })
  }

  // Where the analysis stands, with the tokens used recently, which it adds to.
  const analysisState = async () => ({
    ...(await rulesAnalysis.state()),
    ...(await tokenUsage())
  })

  const showRulesAnalysis = async ({ response }) => {
    send({ response, status: HTTP.ok, body: await analysisState() })
  }

  const startRulesAnalysis = async ({ response }) => {
    if (!rulesAnalysis.start()) {
      send({
        response,
        status: HTTP.conflict,
        body: {
          error:
            'An analysis is already waiting or running, or its rule changes are being made.'
        }
      })
      return
    }
    send({ response, status: HTTP.ok, body: await analysisState() })
  }

  /**
   * Acts on the analysis the person read, named by its ID, so a newer one
   * that finished since can't be applied or discarded unread.
   * @param {(read: { id: string }) => Promise<void> | void} act - What to do with it, refused with AnalysisRefused if it can't be done now
   * @returns {RouteHandler} The route's handler
   */
  const actOnAnalysis =
    (act) =>
    async ({ request, response }) => {
      const id = parseAnalysisId(await readBody(request))
      if (!id) {
        send({
          response,
          status: HTTP.badRequest,
          body: { error: "Send the analysis's id." }
        })
        return
      }
      try {
        await act({ id })
      } catch (error) {
        // Anything else is a fault, for the 500 handler.
        if (!(error instanceof AnalysisRefused)) throw error
        send({
          response,
          status: HTTP.conflict,
          body: { error: error.message }
        })
        return
      }
      send({ response, status: HTTP.ok, body: await analysisState() })
    }

  const changeSettings = async ({ request, response }) => {
    const changes = parseSettings(await readBody(request))
    if (!changes) {
      send({
        response,
        status: HTTP.badRequest,
        body: {
          error: `Send one or more of ${[...SETTINGS.keys()].join(', ')}, with a value it takes`
        }
      })
      return
    }
    const refusal = await refusalOf({ changes, harnesses })
    if (refusal) {
      send({
        response,
        status: HTTP.conflict,
        body: { error: refusal }
      })
      return
    }
    for (const [name, value] of Object.entries(changes)) {
      settings[name] = value
      logger.info(`${SETTINGS.get(name).label}: ${value}`)
    }
    try {
      await onSettingsChange({ ...settings })
    } catch (error) {
      logger.error("Couldn't save the settings for the next start", error)
    }
    send({ response, status: HTTP.ok, body: { settings } })
  }

  const postComments = async ({ response, match: [, id] }) => {
    const job = store.get(id)
    if (!job) {
      send({ response, status: HTTP.notFound, body: { error: 'Not found' } })
      return
    }
    const hasSomethingToPost =
      !job.posting &&
      !job.rechecking &&
      !job.addressing &&
      ((job.status === 'done' && job.posted === false) ||
        Boolean(job.pendingFollowUp) ||
        Boolean(job.pendingAddress))
    if (!hasSomethingToPost) {
      send({
        response,
        status: HTTP.conflict,
        body: { error: 'That review has nothing to post.' }
      })
      return
    }
    await onPost({ id })
    send({ response, status: HTTP.ok, body: { job: store.get(id) } })
  }

  // Post or Dismiss, for one point your agent left for you.
  const decideLeft = async ({ response, match: [, id, findingId, action] }) => {
    const isWaiting = store
      .get(id)
      ?.leftForYou?.some((left) => left.id === findingId && !left.dismissed)
    if (!isWaiting) {
      send({
        response,
        status: HTTP.conflict,
        body: { error: 'That point has already been posted or dismissed.' }
      })
      return
    }
    const note = await onLeftForYou({ id, findingId, action })
    send({ response, status: HTTP.ok, body: { job: store.get(id), note } })
  }

  const address = async ({ response, match: [, id] }) => {
    const job = store.get(id)
    if (!job) {
      send({ response, status: HTTP.notFound, body: { error: 'Not found' } })
      return
    }
    if (
      job.status !== 'yours' ||
      job.prState ||
      job.addressing ||
      job.pendingAddress ||
      job.checksFixing ||
      job.branchUpdating
    ) {
      send({
        response,
        status: HTTP.conflict,
        body: {
          error: "That PR's comments can't be addressed now."
        }
      })
      return
    }
    await onAddress({ id })
    send({ response, status: HTTP.ok, body: { job: store.get(id) } })
  }

  // Review or Skip: for a PR waiting for its first review, or a reviewed PR
  // with new commits or replies waiting for a follow-up check.
  const decide = async ({ response, match: [, id, action] }) => {
    const job = store.get(id)
    const isReviewed = ['done', 'reviewedByYou'].includes(job?.status)
    const isFollowUpWaiting =
      isReviewed &&
      job.followUp &&
      !job.rechecking &&
      !job.pendingFollowUp &&
      !job.posting &&
      !job.prState
    if (isFollowUpWaiting) {
      await (action === 'review'
        ? onRecheck({ id, headSha: job.followUpSeenHead })
        : onSkipFollowUp({ id }))
      send({ response, status: HTTP.ok, body: { job: store.get(id) } })
      return
    }
    if (job?.status !== 'pending') {
      send({
        response,
        status: HTTP.conflict,
        body: { error: 'That PR is no longer waiting.' }
      })
      return
    }
    await onDecision({ id, review: action === 'review' })
    send({ response, status: HTTP.ok, body: { job: store.get(id) } })
  }

  // Every API route needs a trusted request.
  /** @type {Array<{ method: string, path: RegExp, handle: (context: { request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, match: RegExpExecArray }) => Promise<void> }>} */
  const apiRoutes = apiRoutesFor({
    listJobs,
    showInsights: insightsHandler(insightsReport),
    showPullRequestTimings,
    showRulesAnalysis,
    startRulesAnalysis,
    // Starts making the rule changes it proposed.
    applyRulesAnalysis: actOnAnalysis(rulesAnalysis.apply),
    // Forgets it, unapplied.
    discardRulesAnalysis: actOnAnalysis(rulesAnalysis.discard),
    ...harnessHandlers({ settings, harnesses, signIn, logger }),
    changeSettings,
    postComments,
    decideLeft,
    address,
    decide
  })

  /**
   * Serves a page, which holds the token, only to a request naming this
   * server in its Host header.
   * @param {{ request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, pathname: string }} exchange - The request, its response, and the page's path
   */
  const servePage = async ({ request, response, pathname }) => {
    const allowed = isAllowedHost({ request, port })
    send({
      response,
      status: allowed ? HTTP.ok : HTTP.forbidden,
      body: allowed
        ? (await readFile(pages.get(pathname), 'utf8')).replace(
            '{{token}}',
            token
          )
        : 'Forbidden',
      type: allowed ? 'text/html' : 'text/plain'
    })
  }

  /**
   * @param {{ request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, pathname: string }} exchange - The request, its response, and its path
   */
  const serveApi = async ({ request, response, pathname }) => {
    if (!isTrustedRequest({ request, port, token })) {
      send({ response, status: HTTP.forbidden, body: { error: 'Forbidden' } })
      return
    }
    for (const route of apiRoutes) {
      const match = request.method === route.method && route.path.exec(pathname)
      if (match) {
        await route.handle({ request, response, match })
        return
      }
    }
    send({ response, status: HTTP.notFound, body: { error: 'Not found' } })
  }

  /**
   * @param {{ request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse }} exchange - The request, and its response
   */
  const handle = async ({ request, response }) => {
    const { pathname } = new URL(request.url, `http://localhost:${port}`)
    const isGet = request.method === 'GET'
    if (pathname === '/favicon.ico') {
      response.writeHead(HTTP.noContent).end()
    } else if (isGet && ASSETS.has(pathname)) {
      const { file, type } = ASSETS.get(pathname)
      send({
        response,
        status: HTTP.ok,
        body: await readFile(file, 'utf8'),
        type
      })
    } else if (isGet && pages.has(pathname)) {
      await servePage({ request, response, pathname })
    } else {
      await serveApi({ request, response, pathname })
    }
  }

  return listen({ handle, port, logger })
}

/**
 * Starts the server on 127.0.0.1 only, answering a request that fails with
 * a generic error.
 * @param {{ handle: (exchange: { request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse }) => Promise<void>, port: number, logger: Pick<import('./types.js').Logger, 'info' | 'error'> }} server - How to handle each request, the port, and a logger
 * @returns {Promise<import('node:http').Server>} The running server
 */
async function listen({ handle, port, logger }) {
  const server = createServer((request, response) => {
    handle({ request, response }).catch((error) => {
      logger.error('Web request failed', error)
      if (!response.headersSent) {
        send({
          response,
          status: HTTP.serverError,
          body: { error: 'Something went wrong' }
        })
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  logger.info(`Review page: http://localhost:${port}`)
  return server
}

/**
 * @param {{ response: import('node:http').ServerResponse, status: number, body: unknown, type?: string }} reply - The response, its status, its body, and the body's type
 */
function send({ response, status, body, type = 'application/json' }) {
  response.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'"
  })
  response.end(type === 'application/json' ? JSON.stringify(body) : body)
}

/**
 * Where each page comes from. Pages and their assets are read from disk on
 * each request, so an edit to one shows on the next reload, without
 * restarting the bridge.
 * @param {{ pageFile: string, insightsPageFile: string }} pages - The review and Insights pages' templates (the others are always the same)
 * @returns {Map<string, string>} Each page's template, by its path
 */
function pageFiles({ pageFile, insightsPageFile }) {
  return new Map([
    ['/', pageFile],
    ['/insights', insightsPageFile],
    ['/pr-timings', PR_TIMINGS_PAGE_FILE],
    ['/improve-rules', IMPROVE_RULES_PAGE_FILE]
  ])
}

/** The page template, next to this module's folder. */
export const PAGE_FILE = join(import.meta.dirname, '..', 'web', 'index.html')

/** The Insights page template: what kinds of problem reviews are finding. */
export const INSIGHTS_PAGE_FILE = join(
  import.meta.dirname,
  '..',
  'web',
  'insights.html'
)

/** The Improve rules & skills page: analysing the findings for rule changes, reading the report and applying it. */
const IMPROVE_RULES_PAGE_FILE = join(
  import.meta.dirname,
  '..',
  'web',
  'improve-rules.html'
)

/** The PR timings page: how long PRs wait for review and stay open. */
const PR_TIMINGS_PAGE_FILE = join(
  import.meta.dirname,
  '..',
  'web',
  'pr-timings.html'
)

/** The styles every page shares. */
const STYLES_FILE = join(import.meta.dirname, '..', 'web', 'common.css')
/** Helpers every page shares. */
const SCRIPT_FILE = join(import.meta.dirname, '..', 'web', 'common.js')

/** The tab icon: the GitHub mark in white on green. */
const FAVICON_FILE = join(import.meta.dirname, '..', 'web', 'favicon.svg')

/** Chart.js, for the Insights page's chart, as installed with the bridge. */
const CHART_FILE = join(
  import.meta.dirname,
  '..',
  'node_modules',
  'chart.js',
  'dist',
  'chart.umd.min.js'
)

/** The files pages load, and their types, by path. */
const ASSETS = new Map([
  ['/favicon.svg', { file: FAVICON_FILE, type: 'image/svg+xml' }],
  ['/common.css', { file: STYLES_FILE, type: 'text/css' }],
  ['/common.js', { file: SCRIPT_FILE, type: 'text/javascript' }],
  ['/chart.js', { file: CHART_FILE, type: 'text/javascript' }]
])

/**
 * @typedef {(exchange: { request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, match: RegExpExecArray }) => Promise<void>} RouteHandler
 */

/**
 * The API's routes, each by method and path.
 * @param {Record<'listJobs' | 'showInsights' | 'showPullRequestTimings' | 'showRulesAnalysis' | 'startRulesAnalysis' | 'applyRulesAnalysis' | 'discardRulesAnalysis' | 'showHarnesses' | 'signInToHarness' | 'changeSettings' | 'postComments' | 'decideLeft' | 'address' | 'decide', RouteHandler>} handlers - What handles each
 * @returns {Array<{ method: string, path: RegExp, handle: RouteHandler }>} The routes
 */
function apiRoutesFor({
  listJobs,
  showInsights,
  showPullRequestTimings,
  showRulesAnalysis,
  startRulesAnalysis,
  applyRulesAnalysis,
  discardRulesAnalysis,
  showHarnesses,
  signInToHarness,
  changeSettings,
  postComments,
  decideLeft,
  address,
  decide
}) {
  return [
    { method: 'GET', path: /^\/api\/jobs$/, handle: listJobs },
    { method: 'GET', path: /^\/api\/insights$/, handle: showInsights },
    {
      method: 'GET',
      path: /^\/api\/pr-timings$/,
      handle: showPullRequestTimings
    },
    { method: 'GET', path: ANALYSIS_PATH, handle: showRulesAnalysis },
    { method: 'POST', path: ANALYSIS_PATH, handle: startRulesAnalysis },
    { method: 'POST', path: APPLY_PATH, handle: applyRulesAnalysis },
    { method: 'POST', path: DISCARD_PATH, handle: discardRulesAnalysis },
    { method: 'GET', path: /^\/api\/harnesses$/, handle: showHarnesses },
    { method: 'POST', path: SIGN_IN_PATH, handle: signInToHarness },
    { method: 'POST', path: /^\/api\/settings$/, handle: changeSettings },
    { method: 'POST', path: POST_PATH, handle: postComments },
    { method: 'POST', path: LEFT_PATH, handle: decideLeft },
    { method: 'POST', path: ADDRESS_PATH, handle: address },
    { method: 'POST', path: DECISION_PATH, handle: decide }
  ]
}
