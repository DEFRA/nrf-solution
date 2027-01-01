import { config } from './config.js'
import { modelFor } from './harness.js'
import { analyseRules } from './rules-analysis.js'
import {
  AnalysisRefused,
  applyRuleChanges,
  prepareToApply
} from './rules-apply.js'

/**
 * Where the rules analysis the review page started stands.
 * @typedef {object} RulesAnalysisState
 * @property {'idle' | 'queued' | 'running' | 'applying' | 'failed'} status - Whether an analysis is waiting or running, its rule changes are being made, or the last of these failed
 * @property {string | null} error - What failed last time, and why
 * @property {string | null} since - When the work waiting was queued, or the work running started (ISO), for the page's timer; null if neither
 * @property {string | null} step - The latest step the work running has taken; null if none is running
 * @property {Omit<import('./rules-analysis.js').RulesAnalysis, 'snapshot'> | null} analysis - The latest analysis since the bridge started, or null if there's been none or it was discarded
 * @property {{ model?: string, effort: string }} uses - The model, if known, that an analysis would run on now, and how hard it thinks
 */

/**
 * Runs analyses and applies their rule changes for the review page, one
 * thing at a time. Analyses are queued with reviews, since each checks out
 * main in the workspace; applying works in this checkout, so it isn't. The
 * latest analysis is only kept in memory: one not applied is easy to run
 * again, and applying saves its report.
 * @param {{ enqueue: import('./types.js').Enqueue, logger: import('./types.js').Logger, analyse?: typeof analyseRules, prepare?: typeof prepareToApply, apply?: typeof applyRuleChanges, now?: () => Date, model?: () => Promise<string | undefined> }} options - How to queue work with reviews, a logger, how to analyse, check an analysis can be applied and apply it, a clock, and how to tell which model one would run on
 * @returns {{ state: () => Promise<RulesAnalysisState>, start: () => boolean, apply: (read: { id: string }) => Promise<void>, discard: (read: { id: string }) => void }} Where it stands, how to start an analysis (false if something is already waiting or running), how to start applying the one the person read (refused if it can't be applied now), and how to discard it (refused while work runs)
 */
export function createRulesAnalyser({
  enqueue,
  logger,
  analyse = analyseRules,
  prepare = prepareToApply,
  apply = applyRuleChanges,
  now = () => new Date(),
  model = () => modelFor('review')
}) {
  /** @type {RulesAnalysisState['status']} */
  let status = 'idle'
  /** @type {string | null} */
  let error = null
  /** @type {string | null} */
  let since = null
  /** @type {string | null} */
  let step = null
  /** @type {import('./rules-analysis.js').RulesAnalysis | null} */
  let latest = null
  /** @param {string} taken - A step the work running has taken */
  const onStep = (taken) => {
    step = taken
  }
  const busy = () => ['queued', 'running', 'applying'].includes(status)

  /**
   * Runs work, saying where it stands, and how it failed if it does.
   * @param {{ work: () => Promise<unknown>, done: string, failed: string }} task - The work, and what to log when it's done or fails
   */
  const runWork = async ({ work, done, failed }) => {
    since = now().toISOString()
    step = null
    try {
      await work()
      status = 'idle'
      logger.info(done)
    } catch (failure) {
      status = 'failed'
      error = `${failed}: ${failure.message}`
      logger.error(failed, failure)
    }
    since = null
    step = null
  }

  const start = () => {
    if (busy()) return false
    status = 'queued'
    error = null
    since = now().toISOString()
    logger.info('Queued an analysis of the findings for rule changes')
    enqueue(async () => {
      status = 'running'
      await runWork({
        work: async () => {
          const started = now()
          const analysis = await analyse({ logger, onStep })
          latest = { ...analysis, durationMs: now() - started }
        },
        done: 'Analysed the findings for rule changes',
        failed: "Couldn't analyse the findings for rule changes"
      })
    })
    return true
  }

  const state = async () => {
    const uses = {
      model: await model(),
      effort: config.rulesAnalysisEffort
    }
    if (!latest) return { status, error, since, step, analysis: null, uses }
    const { snapshot, ...shown } = latest
    return { status, error, since, step, analysis: shown, uses }
  }

  /**
   * Forgets the analysis the person read and chose not to apply. One newer
   * than it is kept, as they haven't read it.
   * @param {{ id: string }} read - The analysis the person read
   */
  const discard = ({ id }) => {
    if (busy()) {
      throw new AnalysisRefused(
        'An analysis is waiting or running, or its changes are being made: wait for it first.'
      )
    }
    if (latest?.id === id) latest = null
  }

  /**
   * Checks the analysis can be applied, then makes its rule changes in the
   * background, for the page to follow.
   * @param {{ id: string }} read - The analysis the person read
   */
  const startApplying = async ({ id }) => {
    if (busy()) {
      throw new AnalysisRefused(
        'An analysis is waiting or running, or its changes are being made: wait for it first.'
      )
    }
    // Taken before the checks, so nothing else starts while they run.
    const before = status
    status = 'applying'
    let analysis
    try {
      analysis = await prepare({ analysis: latest, id })
    } catch (refusal) {
      status = before
      throw refusal
    }
    error = null
    logger.info('Applying the rule changes the analysis proposed')
    // Not awaited: the page follows it through state().
    runWork({
      work: async () => {
        latest = await apply({ analysis, onStep })
      },
      done: 'Applied the rule changes the analysis proposed',
      failed: "Couldn't apply the rule changes the analysis proposed"
    })
  }

  return { state, start, apply: startApplying, discard }
}
