import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import {
  ALLOWED_CHANNEL_ID,
  channelOf,
  createChannelClient,
  onlyAllowedChannel
} from '../src/channel.js'
import { messageTs, reviewerLogin, slackScopeError } from './fixtures.js'
import { fakeLogger } from './helpers.js'

const otherChannelId = 'C0OTHER0001'

const fakeClient = () => ({
  reactions: {
    add: mock.fn(async () => ({ ok: true })),
    remove: mock.fn(async () => ({ ok: true }))
  }
})

describe('onlyAllowedChannel', () => {
  it('passes on a message from the allowed channel', async () => {
    const next = mock.fn(async () => {})

    await onlyAllowedChannel(fakeLogger())({
      body: { event: { type: 'message', channel: ALLOWED_CHANNEL_ID } },
      next
    })

    assert.equal(next.mock.callCount(), 1)
  })

  it('drops a message from another channel and warns', async () => {
    const next = mock.fn(async () => {})
    const logger = fakeLogger()

    await onlyAllowedChannel(logger)({
      body: { event: { type: 'message', channel: otherChannelId } },
      next
    })

    assert.equal(next.mock.callCount(), 0)
    assert.match(
      logger.warn.mock.calls[0].arguments[0],
      new RegExp(otherChannelId)
    )
  })

  it('drops a payload with no channel', async () => {
    const next = mock.fn(async () => {})

    await onlyAllowedChannel(fakeLogger())({
      body: { event: { type: 'app_home_opened' } },
      next
    })

    assert.equal(next.mock.callCount(), 0)
  })
})

describe('channelOf', () => {
  it('reads the channel from a reaction event item', () => {
    assert.equal(
      channelOf({ event: { item: { channel: otherChannelId } } }),
      otherChannelId
    )
  })

  it('reads the channel from an interaction payload', () => {
    assert.equal(channelOf({ channel: { id: otherChannelId } }), otherChannelId)
  })
})

describe('createChannelClient', () => {
  it('reacts in the allowed channel even if given another', async () => {
    const client = fakeClient()

    await createChannelClient({ client, logger: fakeLogger() }).react({
      action: 'add',
      messageTs,
      name: 'speech_balloon',
      channel: otherChannelId
    })

    assert.deepEqual(client.reactions.add.mock.calls[0].arguments[0], {
      channel: ALLOWED_CHANNEL_ID,
      timestamp: messageTs,
      name: 'speech_balloon'
    })
  })

  it('reacts in the allowed channel and only warns when it fails', async () => {
    const client = fakeClient()
    client.reactions.add = mock.fn(async () => {
      throw slackScopeError()
    })
    const logger = fakeLogger()

    await createChannelClient({ client, logger }).react({
      action: 'add',
      messageTs,
      name: 'eyes'
    })

    assert.equal(
      client.reactions.add.mock.calls[0].arguments[0].channel,
      ALLOWED_CHANNEL_ID
    )
    assert.match(logger.warn.mock.calls[0].arguments[0], /missing_scope/)
  })
})

describe('react when the reaction is already there or already gone', () => {
  for (const error of ['already_reacted', 'no_reaction']) {
    it(`doesn't warn on ${error}`, async () => {
      const client = fakeClient()
      client.reactions.add = mock.fn(async () => {
        throw Object.assign(new Error(error), { data: { error } })
      })
      const logger = fakeLogger()

      await createChannelClient({ client, logger }).react({
        action: 'add',
        messageTs,
        name: 'white_check_mark'
      })

      assert.equal(logger.warn.mock.callCount(), 0)
    })
  }
})

describe('listPeople', () => {
  it('lists people across pages, leaving out bots and deleted accounts', async () => {
    const pages = [
      {
        members: [
          {
            id: 'U1',
            real_name: 'Alice Smith',
            profile: { display_name: reviewerLogin }
          },
          { id: 'B1', is_bot: true, real_name: 'GitHub' }
        ],
        response_metadata: { next_cursor: 'next' }
      },
      { members: [{ id: 'U2', deleted: true, real_name: 'Gone' }] }
    ]
    const client = { users: { list: mock.fn(async () => pages.shift()) } }

    const people = await createChannelClient({
      client,
      logger: fakeLogger()
    }).listPeople()

    assert.deepEqual(people, [
      { id: 'U1', names: ['Alice Smith', reviewerLogin] }
    ])
    assert.equal(client.users.list.mock.calls[1].arguments[0].cursor, 'next')
  })
})

describe('recentMessages', () => {
  it('reads every page and the replies in threads since then, oldest first', async () => {
    const historyPages = [
      {
        messages: [
          { ts: '300', reply_count: 1, latest_reply: '310' },
          { ts: '200' }
        ],
        response_metadata: { next_cursor: 'next' }
      },
      { messages: [{ ts: '100', reply_count: 2, latest_reply: '50' }] }
    ]
    const client = {
      conversations: {
        history: mock.fn(async () => historyPages.shift()),
        replies: mock.fn(async () => ({
          messages: [{ ts: '300' }, { ts: '310', thread_ts: '300' }]
        }))
      }
    }

    const messages = await createChannelClient({
      client,
      logger: fakeLogger()
    }).recentMessages({ since: new Date(150 * 1000) })

    assert.deepEqual(
      messages.map(({ ts }) => ts),
      ['200', '300', '310']
    )
    assert.equal(client.conversations.replies.mock.callCount(), 1)
    assert.equal(
      client.conversations.history.mock.calls.every(
        ({ arguments: [request] }) => request.channel === ALLOWED_CHANNEL_ID
      ),
      true
    )
  })

  it('reads replies since then in older threads, and a broadcast reply once', async () => {
    const client = {
      conversations: {
        history: mock.fn(async () => ({
          messages: [
            { ts: '210', subtype: 'thread_broadcast', thread_ts: '50' },
            { ts: '50', reply_count: 2, latest_reply: '210' }
          ]
        })),
        replies: mock.fn(async () => ({
          messages: [
            { ts: '50' },
            { ts: '60', thread_ts: '50' },
            { ts: '210', subtype: 'thread_broadcast', thread_ts: '50' }
          ]
        }))
      }
    }

    const messages = await createChannelClient({
      client,
      logger: fakeLogger()
    }).recentMessages({
      since: new Date(150 * 1000),
      threadsSince: new Date(10 * 1000)
    })

    assert.deepEqual(
      messages.map(({ ts }) => ts),
      ['210']
    )
    assert.equal(
      client.conversations.history.mock.calls[0].arguments[0].oldest,
      '10'
    )
  })
})
