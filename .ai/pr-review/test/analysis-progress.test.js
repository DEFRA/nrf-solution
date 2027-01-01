import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  lineSplitter,
  progressReader,
  stepsOf
} from '../src/analysis-progress.js'

const cwd = '/work/main'
/** @typedef {import('../src/analysis-progress.js').ContentBlock} ContentBlock */

/**
 * @param {...ContentBlock} content - What the model sent: tool calls and text
 * @returns {import('../src/analysis-progress.js').StreamEvent} A stream-json event of it
 */
const said = (...content) => ({ type: 'assistant', message: { content } })

/**
 * @param {Pick<ContentBlock, 'name' | 'input'>} call - The tool called, and what with
 * @returns {ContentBlock} The model's call to it
 */
const toolCall = ({ name, input }) => ({ type: 'tool_use', name, input })

describe('lineSplitter', () => {
  it('passes on each whole line once it ends, joining lines split across chunks and skipping blank ones', () => {
    const lines = []
    const split = lineSplitter((line) => lines.push(line))

    split('{"a":1}\n{"b"')
    split(':2}\n\n{"c"')

    assert.deepEqual(lines, ['{"a":1}', '{"b":2}'])
  })
})

describe('stepsOf', () => {
  it('describes each tool call, with paths in the checkout made relative', () => {
    assert.deepEqual(
      stepsOf({
        event: said(
          toolCall({
            name: 'Read',
            input: { file_path: `${cwd}/.ai/rules/index.md` }
          }),
          toolCall({
            name: 'Grep',
            input: { pattern: 'logger', path: `${cwd}/.ai/rules` }
          }),
          toolCall({ name: 'Grep', input: { pattern: 'logger' } }),
          toolCall({ name: 'Glob', input: { pattern: '.ai/rules/*.md' } }),
          toolCall({
            name: 'Bash',
            input: { command: `git -C ${cwd} log -- .ai/rules` }
          }),
          toolCall({ name: 'StructuredOutput', input: {} })
        ),
        cwd
      }),
      [
        'Reading .ai/rules/index.md',
        'Searching for "logger" in .ai/rules',
        'Searching for "logger"',
        'Listing .ai/rules/*.md',
        'Running git -C . log -- .ai/rules',
        'Writing up…'
      ]
    )
  })

  it('describes edits and new files, for runs that change code', () => {
    assert.deepEqual(
      stepsOf({
        event: said(
          toolCall({
            name: 'Edit',
            input: { file_path: `${cwd}/src/server/index.js` }
          }),
          toolCall({
            name: 'Write',
            input: { file_path: `${cwd}/src/server/index.test.js` }
          })
        ),
        cwd
      }),
      ['Editing src/server/index.js', 'Writing src/server/index.test.js']
    )
  })

  it('shows the first line of what the model says, cut to fit one line', () => {
    const [step] = stepsOf({
      event: said({ type: 'text', text: `${'a'.repeat(200)}\nmore` }),
      cwd
    })

    assert.equal(step.length, 120)
    assert.ok(step.endsWith('…'))
  })

  it('says when the model starts thinking or writing its answer, and when a tool is refused, so a finished step never stays shown', () => {
    const begun = (contentBlock) => ({
      type: 'stream_event',
      event: { type: 'content_block_start', content_block: contentBlock }
    })

    assert.deepEqual(
      [
        begun({ type: 'thinking' }),
        begun({ type: 'tool_use', name: 'StructuredOutput' }),
        begun({ type: 'tool_use', name: 'Read' }),
        { type: 'stream_event', event: { type: 'content_block_delta' } },
        { type: 'system', subtype: 'permission_denied' }
      ].flatMap((event) => stepsOf({ event, cwd })),
      [
        'Thinking…',
        'Writing up…',
        "That tool isn't allowed: trying another way"
      ]
    )
  })

  it('shows nothing for events that are not the model speaking, or for blank text', () => {
    assert.deepEqual(stepsOf({ event: { type: 'user' }, cwd }), [])
    assert.deepEqual(
      stepsOf({ event: said({ type: 'text', text: ' ' }), cwd }),
      []
    )
  })
})

describe('progressReader', () => {
  it('skips events shaped other than expected, rather than throwing in the stream', () => {
    const steps = []
    const read = progressReader({
      cwd,
      onStep: (step) => steps.push(step),
      stepsOf
    })
    const unexpected = { type: 'assistant', message: { content: 'text' } }

    assert.doesNotThrow(() => read(`${JSON.stringify(unexpected)}\n`))
    assert.deepEqual(steps, [])
  })

  it('says the steps in streamed output, skipping lines that are not JSON', () => {
    const steps = []
    const read = progressReader({
      cwd,
      onStep: (step) => steps.push(step),
      stepsOf
    })

    read(
      `not json\n${JSON.stringify(said(toolCall({ name: 'Glob', input: { pattern: '*' } })))}\n`
    )

    assert.deepEqual(steps, ['Listing *'])
  })

  it('names the tool call refused', () => {
    const steps = []
    const read = progressReader({
      cwd,
      onStep: (step) => steps.push(step),
      stepsOf
    })
    const refused = {
      id: 'toolu_1',
      ...toolCall({ name: 'Bash', input: { command: 'git blame x.md' } })
    }

    read(
      [
        said(refused),
        { type: 'system', subtype: 'permission_denied', tool_use_id: 'toolu_1' }
      ]
        .map((event) => `${JSON.stringify(event)}\n`)
        .join('')
    )

    assert.deepEqual(steps, [
      'Running git blame x.md',
      "Running git blame x.md isn't allowed: trying another way"
    ])
  })
})
