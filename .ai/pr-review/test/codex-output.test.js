import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  codexStepsOf,
  codexTokens,
  eventsIn,
  failureIn,
  lastMessage,
  ranCommand,
  warnOfFailedCommands
} from '../src/codex-output.js'
import { modelNotOnPlan } from './fixtures.js'
import { fakeLogger } from './helpers.js'

const turnStarted = { type: 'turn.started' }
const cwd = '/work/frontend-675'
const completed = (item) => ({ type: 'item.completed', item })
const said = (text) => completed({ type: 'agent_message', text })
const failedCommand = {
  type: 'command_execution',
  command: "/bin/zsh -c 'cat ~/.npmrc'",
  status: 'failed',
  aggregated_output: 'Command denied by sandbox\nmore'
}

describe('codexStepsOf', () => {
  const stepOf = (event) => codexStepsOf({ event, cwd })
  const starting = (command) =>
    stepOf({
      type: 'item.started',
      item: { type: 'command_execution', command }
    })

  it('shows each command as it starts, without the shell around it', () => {
    assert.deepEqual(starting(`/bin/zsh -lc 'git -C ${cwd} status'`), [
      'Running git -C . status'
    ])
    assert.deepEqual(starting('/bin/bash -c "echo \'a\'\nls"'), [
      "Running echo 'a'"
    ])
    assert.deepEqual(starting('/bin/zsh -c ls'), ['Running ls'])
  })

  it('shows the files it changes, what it says, and when it writes its answer or thinks', () => {
    const changes = ['src/a.js', 'src/b.js'].map((file) => ({
      path: `${cwd}/${file}`
    }))

    assert.deepEqual(
      [
        completed({ type: 'file_change', changes }),
        said('Checking the tests\nthen more'),
        said('{"summary":"ok"}'),
        turnStarted
      ].flatMap(stepOf),
      [
        'Editing src/a.js, src/b.js',
        'Checking the tests',
        'Writing up…',
        'Thinking…'
      ]
    )
  })

  it('shows nothing for other events', () => {
    assert.deepEqual(
      [
        { type: 'thread.started' },
        completed({ type: 'tool_call', tool: 'exec' }),
        completed(failedCommand)
      ].flatMap(stepOf),
      []
    )
  })
})

describe("a run's events", () => {
  it('are read from its output, skipping anything else', () => {
    assert.deepEqual(
      eventsIn('warning\n{"type":"turn.started"}\nnull\n{"a":1}\n'),
      [turnStarted]
    )
    assert.deepEqual(eventsIn(undefined), [])
  })

  it('give its tokens, leaving out cache reads', () => {
    const usage = {
      input_tokens: 500,
      cached_input_tokens: 200,
      output_tokens: 100,
      reasoning_output_tokens: 25
    }

    assert.equal(codexTokens([{ type: 'turn.completed', usage }]), 400)
    assert.equal(codexTokens([turnStarted]), 0)
  })

  it('give the last thing it said', () => {
    assert.equal(lastMessage([said('On it'), said('{}')]), '{}')
    assert.equal(lastMessage([]), undefined)
  })

  it('tell whether any command it ran worked', () => {
    assert.ok(!ranCommand([completed(failedCommand)]))
    assert.ok(
      ranCommand([completed({ ...failedCommand, status: 'completed' })])
    )
    assert.ok(!ranCommand([turnStarted, said('I ran git log')]))
  })

  it("say why it failed, out of OpenAI's JSON if it's in that", () => {
    const inJson = JSON.stringify({ error: { message: modelNotOnPlan } })

    for (const event of [
      { type: 'turn.failed', error: { message: inJson } },
      { type: 'error', message: modelNotOnPlan }
    ]) {
      assert.equal(failureIn([turnStarted, event]), modelNotOnPlan)
    }
    assert.equal(failureIn([]), undefined)
  })
})

describe('warnOfFailedCommands', () => {
  it('says which failed, and why', () => {
    const logger = fakeLogger()

    warnOfFailedCommands({
      events: [
        { type: 'item.started', item: failedCommand },
        completed({ ...failedCommand, status: 'completed' }),
        completed(failedCommand)
      ],
      cwd,
      logger
    })

    assert.deepEqual(
      logger.warn.mock.calls.map(({ arguments: [message] }) => message),
      ['Running cat ~/.npmrc failed: Command denied by sandbox']
    )
  })
})
