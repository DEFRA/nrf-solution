import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

import bolt from '@slack/bolt'

import { createSlackReceiver, onReconnect } from '../src/slack-connection.js'
import { fakeLogger, settle } from './helpers.js'

const createReceiver = () =>
  createSlackReceiver({
    appToken: 'xapp-test',
    logLevel: bolt.LogLevel.ERROR
  })

describe('createSlackReceiver', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] })
    // The retry library passes its repeated wait as [30000]. Node's timers
    // read that as a number, but the mocked ones don't.
    const mockedSetTimeout = globalThis.setTimeout
    mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
      mockedSetTimeout(callback, Number(delay), ...args)
    )
  })

  afterEach(() => {
    mock.restoreAll()
    mock.timers.reset()
  })

  it('keeps trying at least every 30 seconds, however long the network is down', async () => {
    const minutesDown = 120
    const fetchMock = mock.method(globalThis, 'fetch', async () => {
      throw new TypeError('fetch failed')
    })
    let stopped = false
    createReceiver()
      .start()
      .catch(() => {
        stopped = true
      })
    await settle()

    for (let tries = 0; tries < minutesDown * 2; tries++) {
      const before = fetchMock.mock.callCount()
      mock.timers.tick(30 * 1000)
      await settle()
      assert.ok(fetchMock.mock.callCount() > before)
    }

    assert.equal(stopped, false)
  })
})

describe('onReconnect', () => {
  it('logs each reconnect and catches up', async () => {
    const receiver = createReceiver()
    const logger = fakeLogger()
    const catchUp = mock.fn(async () => {})
    onReconnect({ receiver, catchUp, logger })
    assert.equal(catchUp.mock.callCount(), 0)

    receiver.client.emit('connected')
    receiver.client.emit('connected')
    await settle()

    assert.equal(catchUp.mock.callCount(), 2)
    assert.deepEqual(logger.info.mock.calls[0].arguments, [
      'Reconnected to Slack'
    ])
  })

  it('only warns when catching up fails', async () => {
    const receiver = createReceiver()
    const logger = fakeLogger()
    const catchUp = async () => {
      throw new Error('channel_not_found')
    }
    onReconnect({ receiver, catchUp, logger })

    receiver.client.emit('connected')
    await settle()

    assert.deepEqual(logger.warn.mock.calls[0].arguments, [
      "Couldn't check Slack for links missed while disconnected: channel_not_found"
    ])
  })
})
