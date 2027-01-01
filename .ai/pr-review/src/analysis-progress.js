import { isAbsolute, relative } from 'node:path'

/**
 * A block of what the model sent: a tool call, or text.
 * @typedef {object} ContentBlock
 * @property {string} type - 'tool_use', 'text', or another kind
 * @property {string} [id] - The tool call's ID, which a refusal of it names
 * @property {string} [name] - The tool called
 * @property {Record<string, string>} [input] - What the tool was called with
 * @property {string} [text] - What the model said
 */

/**
 * An event from claude --output-format stream-json. Only the model's own
 * messages show steps.
 * @typedef {object} StreamEvent
 * @property {string} type - 'assistant' for the model's messages, 'stream_event' for parts of one as it's written (with --include-partial-messages), 'system' for the CLI's own, or another kind
 * @property {string} [subtype] - The kind of system event, e.g. 'permission_denied'
 * @property {{ content?: ContentBlock[] }} [message] - The message, for the model's
 * @property {{ type?: string, content_block?: ContentBlock }} [event] - The part, for a stream event: 'content_block_start' when a block begins
 * @property {string} [tool_use_id] - The tool call refused, for a 'permission_denied' event
 */

/**
 * @typedef {(step: string) => void} OnStep - What to call with each step a run takes, to show its progress
 */

/**
 * The output arguments for a run whose steps are shown: each event streamed
 * as the model takes it, including when it starts thinking or writing
 * between tool calls. Its result is the last line.
 */
export const STREAMED_OUTPUT = [
  '--output-format',
  'stream-json',
  '--verbose',
  '--include-partial-messages'
]

/** Said when the model starts its answer: the longest quiet stretch. */
export const WRITING_UP = 'Writing up…'

/** Said when the model starts thinking. */
export const THINKING = 'Thinking…'

/** The longest a step is shown, in characters: the page shows it on one line. */
const MAX_STEP_LENGTH = 120

/**
 * @param {string} text - A step
 * @returns {string} It, cut to fit on one line
 */
export const clip = (text) =>
  text.length > MAX_STEP_LENGTH
    ? `${text.slice(0, MAX_STEP_LENGTH - 1)}…`
    : text

/**
 * Splits streamed output into whole lines.
 * @param {(line: string) => void} onLine - What to call with each line that isn't blank
 * @returns {(chunk: string) => void} What to call with each chunk as it arrives
 */
export function lineSplitter(onLine) {
  let partial = ''
  return (chunk) => {
    const lines = `${partial}${chunk}`.split('\n')
    partial = lines.pop() ?? ''
    for (const line of lines) {
      if (line.trim()) onLine(line)
    }
  }
}

/**
 * @param {{ tool: ContentBlock, cwd: string }} call - A tool call the model made, and the folder it runs in
 * @returns {string} What the call does, in a few words
 */
export function describeTool({ tool: { name, input = {} }, cwd }) {
  const pathOf = (file) =>
    (file && isAbsolute(file) ? relative(cwd, file) : file) || '.'
  switch (name) {
    case 'Read':
      return `Reading ${pathOf(input.file_path)}`
    case 'Grep':
      return input.path
        ? `Searching for "${input.pattern}" in ${pathOf(input.path)}`
        : `Searching for "${input.pattern}"`
    case 'Glob':
      return `Listing ${input.pattern}`
    case 'Edit':
    case 'MultiEdit':
      return `Editing ${pathOf(input.file_path)}`
    case 'Write':
      return `Writing ${pathOf(input.file_path)}`
    case 'Bash':
      return `Running ${(input.command ?? '').replaceAll(cwd, '.')}`
    case 'StructuredOutput':
      return WRITING_UP
    default:
      return `Using ${name}`
  }
}

/**
 * The step a block the model has just begun shows: thinking, or starting its
 * answer. Other tool calls are shown once complete, with what they're for.
 * @param {ContentBlock | undefined} block - The block begun
 * @returns {string[]} The step, if it shows one
 */
function stepsBegun(block) {
  if (block?.type === 'thinking') return [THINKING]
  if (block?.type === 'tool_use' && block.name === 'StructuredOutput') {
    return [WRITING_UP]
  }
  return []
}

/**
 * The steps an event from claude --output-format stream-json shows: each
 * tool call the model makes, the first line of anything it says, when it
 * starts thinking or writing its answer, and when a tool call is refused,
 * naming it, so the page never shows a step that's over.
 * @param {{ event: StreamEvent, cwd: string, called?: Map<string, string> }} streamed - The event, the folder the run is in, and what each tool call so far did by its ID, which this adds to, to name one refused
 * @returns {string[]} The steps
 */
export function stepsOf({ event, cwd, called = new Map() }) {
  if (event?.type === 'stream_event') {
    return event.event?.type === 'content_block_start'
      ? stepsBegun(event.event.content_block)
      : []
  }
  if (event?.type === 'system' && event.subtype === 'permission_denied') {
    const refused = called.get(event.tool_use_id ?? '')
    return [clip(`${refused ?? 'That tool'} isn't allowed: trying another way`)]
  }
  if (event?.type !== 'assistant') return []
  return (event.message?.content ?? []).flatMap((block) => {
    if (block.type === 'tool_use') {
      const step = describeTool({ tool: block, cwd })
      if (block.id) called.set(block.id, step)
      return [clip(step)]
    }
    const said = block.type === 'text' ? (block.text ?? '').trim() : ''
    return said ? [clip(said.split('\n')[0])] : []
  })
}

/**
 * Reads a coding agent's output as it arrives, one JSON event a line, and
 * says each step the model takes.
 * @param {{ cwd: string, onStep: OnStep, stepsOf: (streamed: { event: any, cwd: string, called: Map<string, string> }) => string[] }} reader - The folder the run is in, what to call with each step, and the steps one of the agent's events shows
 * @returns {(chunk: string) => void} What to call with each chunk of stdout
 */
export const progressReader = ({ cwd, onStep, stepsOf: stepsIn }) => {
  const called = new Map()
  return lineSplitter((line) => {
    let steps
    try {
      steps = stepsIn({ event: JSON.parse(line), cwd, called })
    } catch {
      // Not an event, or not one shaped as expected: only its step goes
      // unshown. Throwing here would be uncaught, stopping the bridge.
      return
    }
    for (const step of steps) onStep(step)
  })
}
