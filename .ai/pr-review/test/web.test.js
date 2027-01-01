import assert from 'node:assert/strict'
import { appendFile, copyFile } from 'node:fs/promises'
import { join } from 'node:path'

import { after, afterEach, before, describe, it, mock } from 'node:test'

import { createJobStore } from '../src/jobs.js'
import { TimingsWaiting } from '../src/pr-timings.js'
import { AnalysisRefused } from '../src/rules-apply.js'
import {
  INSIGHTS_PAGE_FILE,
  isTrustedRequest,
  PAGE_FILE,
  startWebServer
} from '../src/web.js'
import {
  allSettingsOff,
  analysisId,
  findingId,
  headSha,
  messageTs,
  nitFinding,
  prDetails,
  pushedSha,
  silentLogger,
  staleAnalysisId
} from './fixtures.js'
import { localModel } from './fake-ollama.js'
import { useTempDir } from './helpers.js'

const port = 40_000 + Math.floor(Math.random() * 20_000)
const base = `http://127.0.0.1:${port}`
const token = 'a'.repeat(48)
const host = `localhost:${port}`

const followUp = 'new-commits'

describe('isTrustedRequest', () => {
  const trusted = { host, origin: `http://${host}`, 'x-pr-review-token': token }

  it('trusts a request from its own page with the token', () => {
    assert.equal(
      isTrustedRequest({ request: { headers: trusted }, port, token }),
      true
    )
  })

  it('rejects a request without the token', () => {
    const headers = { ...trusted, 'x-pr-review-token': undefined }

    assert.equal(isTrustedRequest({ request: { headers }, port, token }), false)
  })

  it('rejects a request from another website', () => {
    const headers = { ...trusted, origin: 'https://evil.example' }

    assert.equal(isTrustedRequest({ request: { headers }, port, token }), false)
  })

  it('rejects a request for another host name (DNS rebinding)', () => {
    const headers = { ...trusted, host: `evil.example:${port}` }

    assert.equal(isTrustedRequest({ request: { headers }, port, token }), false)
  })
})

describe('startWebServer', () => {
  const logger = silentLogger
  const onDecision = mock.fn(async () => {})
  const onPost = mock.fn(async () => {})
  const onLeftForYou = mock.fn(async () => {})
  const onRecheck = mock.fn(() => {})
  const onSkipFollowUp = mock.fn(async () => {})
  const onAddress = mock.fn(() => {})
  const onSettingsChange = mock.fn(async () => {})
  const report = { findings: 0, reviews: 0, codingReviews: 0 }
  const insightsReport = mock.fn(async () => report)
  const timings = { from: '2026-06-23', points: [] }
  const pullRequestTimings = mock.fn(async () => timings)
  const idleAnalysis = {
    status: 'idle',
    error: null,
    since: null,
    step: null,
    analysis: null
  }
  const analysisState = { ...idleAnalysis }
  const rulesAnalysis = {
    state: async () => analysisState,
    start: mock.fn(() => analysisState.status === 'idle'),
    apply: mock.fn(async ({ id }) => {
      if (id !== analysisId) {
        throw new AnalysisRefused('A newer analysis has finished.')
      }
    }),
    discard: mock.fn(() => {
      if (analysisState.status !== 'idle') {
        throw new AnalysisRefused('Wait for it first.')
      }
    })
  }
  const tokensUsedRecently = 1234
  const tokenWindow = 5
  const initialSettings = allSettingsOff
  const settings = { ...initialSettings }
  const readyClaude = { name: 'claude', label: 'Claude Code', models: {} }
  const readyCodex = { name: 'codex', label: 'Codex', models: {} }
  const ollamaStatus = {
    name: 'ollama',
    label: 'Ollama / Codex',
    models: {},
    choices: [{ name: localModel, size: 36e9 }]
  }
  const signIn = mock.fn(async () => {})
  // Codex as it stands now, so a test can make it unready.
  const codexStatus = { ...readyCodex }
  // Whether the bridge is still finding PRs at startup.
  let loading = false
  // A copy of the review page, so a test can edit it.
  const tempDir = useTempDir({ prefix: 'web-page-' })
  let pageFile
  let server
  let store
  let job
  let pageToken

  before(async () => {
    store = createJobStore({ reports: [] })
    job = store.add({ ...prDetails, messageTs })
    pageFile = join(tempDir(), 'index.html')
    await copyFile(PAGE_FILE, pageFile)
    server = await startWebServer({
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
      onSettingsChange,
      harnesses: async () => [readyClaude, codexStatus, ollamaStatus],
      signIn,
      insightsPageFile: INSIGHTS_PAGE_FILE,
      insightsReport,
      pullRequestTimings,
      rulesAnalysis,
      recentTokens: async () => tokensUsedRecently,
      tokenWindowHours: tokenWindow,
      isLoading: () => loading,
      now: () => new Date('2026-12-22T12:00:00Z'),
      logger
    })
    const page = await (await fetch(`${base}/`)).text()
    pageToken = /const TOKEN = '(\w+)'/.exec(page)[1]
  })

  afterEach(() => {
    loading = false
    Object.assign(settings, initialSettings)
    delete codexStatus.notReady
    Object.assign(analysisState, idleAnalysis)
  })

  after(async () => {
    server.close()
  })

  const authed = ({ path, ...options }) =>
    fetch(`${base}${path}`, {
      ...options,
      headers: { 'x-pr-review-token': pageToken }
    })

  it('serves the page with a token', () => {
    assert.match(pageToken, /^[0-9a-f]{48}$/)
  })

  it('serves a page as it is now, so an edit shows without a restart', async () => {
    await appendFile(pageFile, '<!-- edited -->')

    const page = await (await fetch(`${base}/`)).text()

    assert.ok(page.includes('<!-- edited -->'))
    assert.ok(page.includes(`const TOKEN = '${pageToken}'`))
  })

  it('serves the tab icon', async () => {
    const response = await fetch(`${base}/favicon.svg`)

    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /image\/svg\+xml/)
  })

  it('serves the Insights page with the same token, and the styles and script every page shares', async () => {
    const insightsPage = await (await fetch(`${base}/insights`)).text()
    const styles = await fetch(`${base}/common.css`)
    const script = await fetch(`${base}/common.js`)

    assert.ok(insightsPage.includes(`const TOKEN = '${pageToken}'`))
    assert.equal(styles.status, 200)
    assert.match(styles.headers.get('content-type'), /text\/css/)
    assert.equal(script.status, 200)
    assert.match(script.headers.get('content-type'), /text\/javascript/)
  })

  it('serves Chart.js for the Insights page', async () => {
    const chart = await fetch(`${base}/chart.js`)

    assert.equal(chart.status, 200)
    assert.match(chart.headers.get('content-type'), /text\/javascript/)
  })

  it('serves the Improve rules & skills page with the same token', async () => {
    const improvePage = await (await fetch(`${base}/improve-rules`)).text()

    assert.ok(improvePage.includes(`const TOKEN = '${pageToken}'`))
  })

  it('links every page to the dashboard, the Insights page and the Improve rules & skills page', async () => {
    const pages = await Promise.all(
      ['/', '/insights', '/improve-rules'].map(async (path) =>
        (await fetch(`${base}${path}`)).text()
      )
    )

    for (const page of pages) {
      assert.ok(page.includes('<a href="/insights"'))
      assert.ok(page.includes('<a href="/improve-rules"'))
      assert.ok(page.includes('<a href="/"'))
    }
  })

  it('refuses the insights without the token', async () => {
    const response = await fetch(`${base}/api/insights`)

    assert.equal(response.status, 403)
  })

  it('sends the insights report with the token', async () => {
    const response = await authed({ path: '/api/insights' })

    assert.deepEqual(await response.json(), report)
  })

  it('sends how long PRs took', async () => {
    const response = await authed({ path: '/api/pr-timings' })

    assert.deepEqual(await response.json(), timings)
  })

  it("says when GitHub's query points are too low to read the PRs", async () => {
    pullRequestTimings.mock.mockImplementationOnce(async () => {
      throw new TimingsWaiting('Try again after 12:48.')
    })

    const response = await authed({ path: '/api/pr-timings' })

    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'Try again after 12:48.' })
  })

  it('says it could not read the PRs when GitHub fails', async () => {
    pullRequestTimings.mock.mockImplementationOnce(async () => {
      throw new Error('gh: rate limited')
    })

    const response = await authed({ path: '/api/pr-timings' })

    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), {
      error: "Couldn't read the PRs from GitHub."
    })
  })

  it('starts an analysis of the findings for rule changes, and sends where it stands', async () => {
    const response = await authed({
      path: '/api/rules-analysis',
      method: 'POST'
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      ...idleAnalysis,
      recentTokens: tokensUsedRecently,
      tokenWindowHours: tokenWindow
    })
    assert.equal(rulesAnalysis.start.mock.callCount(), 1)
  })

  it('refuses to start an analysis while one is waiting or running', async () => {
    analysisState.status = 'running'

    const response = await authed({
      path: '/api/rules-analysis',
      method: 'POST'
    })

    assert.equal(response.status, 409)
  })

  it('sends where the analysis of the findings for rule changes stands, with the tokens used recently', async () => {
    const response = await authed({ path: '/api/rules-analysis' })

    assert.deepEqual(await response.json(), {
      ...idleAnalysis,
      recentTokens: tokensUsedRecently,
      tokenWindowHours: tokenWindow
    })
  })

  const applyAnalysis = (body) =>
    authed({
      path: '/api/rules-analysis/apply',
      method: 'POST',
      body: JSON.stringify(body)
    })

  it("starts applying the analysis named, and refuses one the bridge won't apply", async () => {
    const applied = await applyAnalysis({ id: analysisId })
    const refused = await applyAnalysis({ id: staleAnalysisId })

    assert.equal(applied.status, 200)
    assert.equal(refused.status, 409)
    assert.match((await refused.json()).error, /newer analysis/)
  })

  it('sends a fault applying an analysis to the error handler, not as a refusal', async () => {
    rulesAnalysis.apply.mock.mockImplementationOnce(async () => {
      throw new Error('EACCES: permission denied')
    })

    const response = await applyAnalysis({ id: analysisId })

    assert.equal(response.status, 500)
  })

  it('discards the analysis named, refusing while work runs', async () => {
    const discard = () =>
      authed({
        path: '/api/rules-analysis/discard',
        method: 'POST',
        body: JSON.stringify({ id: analysisId })
      })

    const discarded = await discard()
    analysisState.status = 'running'
    const refused = await discard()

    assert.equal(discarded.status, 200)
    assert.deepEqual(rulesAnalysis.discard.mock.calls[0].arguments, [
      { id: analysisId }
    ])
    assert.equal(refused.status, 409)
  })

  it('needs the id of the analysis to apply', async () => {
    const response = await applyAnalysis({})

    assert.equal(response.status, 400)
  })

  it('refuses the job list without the token', async () => {
    const response = await fetch(`${base}/api/jobs`)

    assert.equal(response.status, 403)
  })

  it('lists jobs with the token', async () => {
    const { jobs, settings: current } = await (
      await authed({ path: '/api/jobs' })
    ).json()

    assert.deepEqual(current, initialSettings)

    assert.deepEqual(
      jobs.map(({ id, status }) => ({ id, status })),
      [{ id: job.id, status: 'pending' }]
    )
  })

  it('links each point left for you to its line in the PR', async () => {
    store.update({
      id: job.id,
      leftForYou: [{ ...nitFinding, id: findingId, headSha }]
    })

    const { jobs } = await (await authed({ path: '/api/jobs' })).json()

    assert.match(
      jobs[0].leftForYou[0].fileUrl,
      /\/files\/[0-9a-f]{40}#diff-[0-9a-f]{64}/
    )
  })

  it('says the job list is still loading while the bridge finds PRs at startup', async () => {
    loading = true

    const body = await (await authed({ path: '/api/jobs' })).json()

    assert.equal(body.loading, true)
  })

  it("gives each PR's working hours since it was ready for review, and none for a draft", async () => {
    // Ready at 16:00 on Friday 18 Dec: an hour that day, then Monday's 8
    // and 3 so far on Tuesday 22 Dec.
    store.update({ id: job.id, readyAt: '2026-12-18T16:00:00Z' })
    const ready = await (await authed({ path: '/api/jobs' })).json()
    store.update({ id: job.id, readyAt: null })
    const draft = await (await authed({ path: '/api/jobs' })).json()
    store.update({ id: job.id, readyAt: undefined })

    assert.equal(ready.jobs[0].waitingHours, 12)
    assert.equal(draft.jobs[0].waitingHours, undefined)
  })

  it('says the job list has loaded once startup has finished', async () => {
    const body = await (await authed({ path: '/api/jobs' })).json()

    assert.equal(body.loading, false)
  })

  it('turns auto-review on', async () => {
    const response = await authed({
      path: '/api/settings',
      method: 'POST',
      body: JSON.stringify({ autoReview: true })
    })

    assert.equal(response.status, 200)
    assert.equal(settings.autoReview, true)
  })

  it('saves the settings when they change, for the next start', async () => {
    onSettingsChange.mock.resetCalls()

    await authed({
      path: '/api/settings',
      method: 'POST',
      body: JSON.stringify({ autoReview: true })
    })

    assert.deepEqual(onSettingsChange.mock.calls[0].arguments[0], {
      ...initialSettings,
      autoReview: true
    })
  })

  it('refuses a setting it does not know', async () => {
    const response = await authed({
      path: '/api/settings',
      method: 'POST',
      body: JSON.stringify({ autoReview: true, autoPost: true })
    })

    assert.equal(response.status, 400)
    assert.equal(settings.autoReview, false)
  })

  it('refuses a setting that is not true or false', async () => {
    const response = await authed({
      path: '/api/settings',
      method: 'POST',
      body: JSON.stringify({ autoReview: 'yes' })
    })

    assert.equal(response.status, 400)
    assert.equal(settings.autoReview, false)
  })

  const choose = (harness) =>
    authed({
      path: '/api/settings',
      method: 'POST',
      body: JSON.stringify({ harness })
    })

  it('gives the coding agents, and the one chosen', async () => {
    const response = await authed({ path: '/api/harnesses' })

    assert.deepEqual(await response.json(), {
      chosen: 'claude',
      harnesses: [readyClaude, readyCodex, ollamaStatus]
    })
  })

  it('changes the coding agent, and saves it', async () => {
    onSettingsChange.mock.resetCalls()

    const response = await choose('codex')

    assert.equal(response.status, 200)
    assert.equal(settings.harness, 'codex')
    assert.equal(onSettingsChange.mock.calls[0].arguments[0].harness, 'codex')
  })

  it("refuses a coding agent that isn't ready, saying what to run", async () => {
    codexStatus.notReady = { problem: 'Not signed in.', fix: 'codex login' }

    const response = await choose('codex')

    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), {
      error: 'Not signed in. Run: codex login'
    })
    assert.equal(settings.harness, 'claude')
  })

  it('picks a model in Ollama, without changing the coding agent', async () => {
    const pick = (ollamaModel) =>
      authed({
        path: '/api/settings',
        method: 'POST',
        body: JSON.stringify({ ollamaModel })
      })

    assert.equal((await pick(localModel)).status, 200)
    assert.equal(settings.ollamaModel, localModel)
    assert.equal(settings.harness, 'claude')

    const refused = await pick('qwen3-embedding')
    assert.equal(refused.status, 409)
    assert.match((await refused.json()).error, /no qwen3-embedding/)
    assert.equal((await pick('')).status, 400)
    assert.equal(settings.ollamaModel, localModel)
  })

  it('signs in to a coding agent, and says if that was not finished', async () => {
    const signInTo = (name) =>
      authed({ path: `/api/harnesses/${name}/sign-in`, method: 'POST' })

    assert.equal((await signInTo('codex')).status, 200)
    assert.deepEqual(signIn.mock.calls[0].arguments, ['codex'])

    signIn.mock.mockImplementationOnce(async () => {
      throw new Error('timed out')
    })
    const unfinished = await signInTo('claude')
    assert.equal(unfinished.status, 409)
    assert.match((await unfinished.json()).error, /wasn't finished/)
  })

  it('signs in to nothing else, or without the token', async () => {
    signIn.mock.resetCalls()

    for (const name of ['ollama', 'constructor']) {
      const response = await authed({
        path: `/api/harnesses/${name}/sign-in`,
        method: 'POST'
      })
      assert.equal(response.status, 404)
    }
    const untrusted = await fetch(`${base}/api/harnesses/codex/sign-in`, {
      method: 'POST'
    })

    assert.equal(untrusted.status, 403)
    assert.equal(signIn.mock.callCount(), 0)
  })

  it("refuses a coding agent there isn't", async () => {
    for (const name of ['gemini', 'constructor', true]) {
      assert.equal((await choose(name)).status, 400)
    }
    assert.equal(settings.harness, 'claude')
  })

  it('refuses to change settings without the token', async () => {
    const response = await fetch(`${base}/api/settings`, {
      method: 'POST',
      body: JSON.stringify({ autoReview: true })
    })

    assert.equal(response.status, 403)
    assert.equal(settings.autoReview, false)
  })

  it('passes a Review decision on', async () => {
    const response = await authed({
      path: `/api/jobs/${job.id}/review`,
      method: 'POST'
    })

    assert.equal(response.status, 200)
    assert.deepEqual(onDecision.mock.calls[0].arguments[0], {
      id: job.id,
      review: true
    })
  })

  it('refuses a decision on a job that is no longer waiting', async () => {
    store.update({ id: job.id, status: 'done' })

    const response = await authed({
      path: `/api/jobs/${job.id}/skip`,
      method: 'POST'
    })

    assert.equal(response.status, 409)
  })

  it('passes Post comments on for a review not yet posted', async () => {
    store.update({ id: job.id, status: 'done', posted: false })

    const response = await authed({
      path: `/api/jobs/${job.id}/post`,
      method: 'POST'
    })

    assert.equal(response.status, 200)
    assert.deepEqual(onPost.mock.calls[0].arguments[0], { id: job.id })
  })

  it('passes on a choice to post or dismiss a point left for you', async () => {
    store.update({
      id: job.id,
      status: 'done',
      leftForYou: [{ ...nitFinding, id: findingId }]
    })

    for (const action of ['post', 'dismiss']) {
      const response = await authed({
        path: `/api/jobs/${job.id}/left/${findingId}/${action}`,
        method: 'POST'
      })

      assert.equal(response.status, 200)
      assert.deepEqual(onLeftForYou.mock.calls.at(-1).arguments[0], {
        id: job.id,
        findingId,
        action
      })
    }
  })

  it('refuses a choice on a point already posted or dismissed', async () => {
    const refused = [[], [{ ...nitFinding, id: findingId, dismissed: true }]]
    for (const leftForYou of refused) {
      store.update({ id: job.id, status: 'done', leftForYou })

      const response = await authed({
        path: `/api/jobs/${job.id}/left/${findingId}/post`,
        method: 'POST'
      })

      assert.equal(response.status, 409)
    }
  })

  it('refuses Post comments for an unknown review', async () => {
    const response = await authed({
      path: '/api/jobs/no-such-job/post',
      method: 'POST'
    })

    assert.equal(response.status, 404)
  })

  it('refuses Post comments for a review with no findings', async () => {
    store.update({ id: job.id, status: 'done', posted: undefined })

    const response = await authed({
      path: `/api/jobs/${job.id}/post`,
      method: 'POST'
    })

    assert.equal(response.status, 409)
  })

  it('refuses Post comments for a review already posted', async () => {
    store.update({ id: job.id, status: 'done', posted: true })

    const response = await authed({
      path: `/api/jobs/${job.id}/post`,
      method: 'POST'
    })

    assert.equal(response.status, 409)
  })

  it('refuses Post comments while they are being posted', async () => {
    store.update({ id: job.id, status: 'done', posted: false, posting: true })

    const response = await authed({
      path: `/api/jobs/${job.id}/post`,
      method: 'POST'
    })

    assert.equal(response.status, 409)
  })

  it('passes Post comments on for a follow-up waiting to be posted', async () => {
    store.update({
      id: job.id,
      status: 'done',
      posted: true,
      posting: false,
      pendingFollowUp: { actions: [], findings: [] }
    })

    const response = await authed({
      path: `/api/jobs/${job.id}/post`,
      method: 'POST'
    })

    assert.equal(response.status, 200)
    store.update({ id: job.id, pendingFollowUp: undefined })
  })

  it('reviews the new commits on a reviewed PR flagged for a follow-up', async () => {
    onRecheck.mock.resetCalls()
    store.update({
      id: job.id,
      status: 'done',
      rechecking: undefined,
      followUp,
      followUpSeenHead: pushedSha
    })

    const response = await authed({
      path: `/api/jobs/${job.id}/review`,
      method: 'POST'
    })

    assert.equal(response.status, 200)
    assert.deepEqual(onRecheck.mock.calls[0].arguments[0], {
      id: job.id,
      headSha: pushedSha
    })
  })

  it('skips the new commits on a reviewed PR flagged for a follow-up', async () => {
    store.update({
      id: job.id,
      status: 'done',
      rechecking: undefined,
      followUp
    })

    const response = await authed({
      path: `/api/jobs/${job.id}/skip`,
      method: 'POST'
    })

    assert.equal(response.status, 200)
    assert.deepEqual(onSkipFollowUp.mock.calls[0].arguments[0], {
      id: job.id
    })
    store.update({ id: job.id, followUp: undefined })
  })

  it('refuses to review the new commits while a check is running', async () => {
    onRecheck.mock.resetCalls()
    store.update({
      id: job.id,
      status: 'done',
      rechecking: 'running',
      followUp
    })

    const response = await authed({
      path: `/api/jobs/${job.id}/review`,
      method: 'POST'
    })

    assert.equal(response.status, 409)
    assert.equal(onRecheck.mock.callCount(), 0)
    store.update({ id: job.id, rechecking: undefined, followUp: undefined })
  })

  it('refuses Post follow-up while a re-check is running', async () => {
    store.update({
      id: job.id,
      status: 'done',
      rechecking: 'running',
      pendingFollowUp: { actions: [], findings: [] }
    })

    const response = await authed({
      path: `/api/jobs/${job.id}/post`,
      method: 'POST'
    })

    assert.equal(response.status, 409)
  })

  it('passes Address comments on for one of your open PRs', async () => {
    store.update({
      id: job.id,
      status: 'yours',
      addressing: undefined,
      pendingAddress: undefined
    })

    const response = await authed({
      path: `/api/jobs/${job.id}/address`,
      method: 'POST'
    })

    assert.equal(response.status, 200)
    assert.deepEqual(onAddress.mock.calls[0].arguments[0], { id: job.id })
  })

  it("refuses Address comments on someone else's PR", async () => {
    store.update({ id: job.id, status: 'done' })

    const response = await authed({
      path: `/api/jobs/${job.id}/address`,
      method: 'POST'
    })

    assert.equal(response.status, 409)
  })

  it('refuses Address comments while addressing is under way', async () => {
    store.update({ id: job.id, status: 'yours', addressing: 'running' })

    const response = await authed({
      path: `/api/jobs/${job.id}/address`,
      method: 'POST'
    })

    assert.equal(response.status, 409)
    store.update({ id: job.id, addressing: undefined })
  })

  it('passes Post replies on for replies waiting to be posted', async () => {
    store.update({
      id: job.id,
      status: 'yours',
      posting: false,
      rechecking: undefined,
      pendingAddress: { actions: [] }
    })

    const response = await authed({
      path: `/api/jobs/${job.id}/post`,
      method: 'POST'
    })

    assert.equal(response.status, 200)
    store.update({ id: job.id, pendingAddress: undefined })
  })

  it('turns auto-address on', async () => {
    const response = await authed({
      path: '/api/settings',
      method: 'POST',
      body: JSON.stringify({ autoAddress: true })
    })

    assert.equal(response.status, 200)
    assert.equal(settings.autoAddress, true)
  })
})
