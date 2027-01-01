import { THINKING, WRITING_UP, clip } from './analysis-progress.js'

/**
 * Something Codex did: a command, a change to files, or a message.
 * @typedef {object} CodexItem
 * @property {string} type - 'command_execution', 'file_change', 'agent_message', 'reasoning' or another kind
 * @property {string} [command] - The command, as the shell was given it
 * @property {string} [status] - How it went, e.g. 'failed'
 * @property {string} [aggregated_output] - What the command printed
 * @property {Array<{ path: string }>} [changes] - The files changed
 * @property {string} [text] - What was said
 */

/**
 * An event from codex exec --json.
 * @typedef {object} CodexEvent
 * @property {string} type - 'turn.started', 'item.started', 'item.completed', 'turn.completed', 'turn.failed', 'error' or another kind
 * @property {CodexItem} [item] - What was done, for an item's events
 * @property {{ input_tokens?: number, cached_input_tokens?: number, output_tokens?: number }} [usage] - The tokens used, once a turn is completed
 * @property {{ message?: string }} [error] - Why a turn failed
 * @property {string} [message] - What went wrong, for an error
 */

/** How Codex runs a command: in a shell, quoted if it needs to be. */
const IN_SHELL = /^\S*sh -l?c (?:(['"])([^]*)\1|([^]*))$/

/**
 * @param {{ command?: string, cwd: string }} ran - A command as Codex gives it, and the folder steps name files relative to
 * @returns {string} The command itself, on one line
 */
function commandOf({ command = '', cwd }) {
  const [, , quoted, bare] = IN_SHELL.exec(command) ?? []
  return (quoted ?? bare ?? command).replaceAll(cwd, '.').split('\n')[0]
}

/**
 * @param {string} text - What Codex said
 * @returns {boolean} Whether it's the answer, in JSON, not a remark on the way
 */
const isAnswer = (text) => /^(?:```(?:json)?\s*)?\{/.test(text)

/**
 * What each kind of item shows as a step. Commands show as they start; the
 * rest are only given once they're done.
 * @type {Map<string, (shown: { item: CodexItem, cwd: string }) => string>}
 */
const ITEM_STEPS = new Map([
  [
    'item.started command_execution',
    ({ item, cwd }) => `Running ${commandOf({ command: item.command, cwd })}`
  ],
  [
    'item.completed file_change',
    ({ item, cwd }) =>
      `Editing ${(item.changes ?? []).map(({ path }) => path.replace(`${cwd}/`, '')).join(', ')}`
  ],
  ['item.completed reasoning', () => THINKING],
  [
    'item.completed agent_message',
    ({ item: { text = '' } }) =>
      isAnswer(text.trim()) ? WRITING_UP : text.trim().split('\n')[0]
  ]
])

/**
 * The steps an event from codex exec --json shows: each command it runs,
 * file it changes and remark it makes, and when it starts thinking.
 * @param {{ event: CodexEvent, cwd: string }} streamed - The event, and the folder steps name files relative to
 * @returns {string[]} The steps
 */
export function codexStepsOf({ event, cwd }) {
  if (event.type === 'turn.started') return [THINKING]
  const { type, item } = event
  const step = item && ITEM_STEPS.get(`${type} ${item.type}`)?.({ item, cwd })
  return step ? [clip(step)] : []
}

/**
 * @param {string | undefined} stdout - What codex exec --json printed
 * @returns {CodexEvent[]} Its events, leaving out any line that isn't one
 */
export const eventsIn = (stdout) =>
  (stdout ?? '').split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)].filter((event) => event?.type)
    } catch {
      return []
    }
  })

/**
 * The tokens a run used: input, less what was read from the cache, and
 * output. Counted as Claude Code's are, so cheap cache reads don't swamp it.
 * @param {CodexEvent[]} events - The run's events
 * @returns {number} The tokens
 */
export const codexTokens = (events) =>
  events.reduce(
    (total, { usage = {} }) =>
      total +
      (usage.input_tokens ?? 0) -
      (usage.cached_input_tokens ?? 0) +
      (usage.output_tokens ?? 0),
    0
  )

/**
 * @param {CodexEvent[]} events - A run's events
 * @returns {string | undefined} The last thing Codex said: its answer
 */
export const lastMessage = (events) =>
  events.findLast(
    ({ type, item }) =>
      type === 'item.completed' && item?.type === 'agent_message'
  )?.item?.text

/**
 * Why a run failed, as its events say. OpenAI's own errors come as JSON
 * inside the message.
 * @param {CodexEvent[]} events - The run's events
 * @returns {string | undefined} Why, if they say
 */
export function failureIn(events) {
  const failed = events.findLast(({ type }) =>
    ['turn.failed', 'error'].includes(type)
  )
  const message = failed?.error?.message ?? failed?.message
  try {
    return JSON.parse(message ?? '').error.message ?? message
  } catch {
    return message
  }
}

/**
 * Says which commands failed, or the sandbox refused, to see what got in the
 * model's way.
 * @param {{ events: CodexEvent[], cwd: string, logger: Pick<import('./types.js').Logger, 'warn'> }} run - The run's events, the folder steps name files relative to, and where to say so
 */
export function warnOfFailedCommands({ events, cwd, logger }) {
  for (const { type, item } of events) {
    if (type !== 'item.completed' || item?.type !== 'command_execution') {
      continue
    }
    if (item.status === 'failed') {
      const why = (item.aggregated_output ?? '').trim().split('\n')[0]
      logger.warn(
        `Running ${commandOf({ command: item.command, cwd })} failed: ${why.slice(0, 200)}`
      )
    }
  }
}

/**
 * @param {CodexEvent[]} events - A run's events
 * @returns {boolean} Whether any command it ran worked, so it can have read something
 */
export const ranCommand = (events) =>
  events.some(
    ({ item }) =>
      item?.type === 'command_execution' && item.status === 'completed'
  )
