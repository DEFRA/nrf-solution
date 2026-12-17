import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { createPeople, matchPerson } from '../src/people.js'
import {
  botLogin,
  reviewerLogin,
  silentLogger,
  slackScopeError
} from './fixtures.js'
import { fakeLogger } from './helpers.js'

const people = [
  { id: 'U1', names: ['Alice Smith', reviewerLogin] },
  { id: 'U2', names: ['Bob Jones'] },
  { id: 'U3', names: ['Bob Jones'] }
]

describe('matchPerson', () => {
  it('matches a GitHub name to a Slack name, ignoring case and spacing', () => {
    assert.equal(matchPerson({ name: ' alice  SMITH', people }), 'U1')
  })

  it('matches nobody when two people share the name', () => {
    assert.equal(matchPerson({ name: 'Bob Jones', people }), undefined)
  })

  it('matches nobody when the GitHub profile has no name', () => {
    assert.equal(matchPerson({ name: null, people }), undefined)
  })
})

describe('createPeople', () => {
  const hour = 60 * 60 * 1000
  const create = ({
    listPeople = async () => people,
    run = mock.fn(async () => 'Alice Smith\n'),
    logger = silentLogger,
    now = () => 0
  } = {}) => createPeople({ listPeople, logger, run, now })

  it("tags the Slack person with the GitHub user's name", async () => {
    assert.deepEqual(await create().mention('alice-gh'), { text: '<@U1>' })
  })

  it('names someone with no GitHub name by their login, to be nudged', async () => {
    const run = mock.fn(async () => '\n')

    assert.deepEqual(await create({ run }).mention('fabs-gh'), {
      text: 'fabs-gh',
      unmatched: true
    })
  })

  it("names someone by their login, without a nudge, when Slack can't be read", async () => {
    const logger = fakeLogger()
    const listPeople = async () => {
      throw slackScopeError()
    }

    assert.deepEqual(await create({ listPeople, logger }).mention('alice-gh'), {
      text: 'alice-gh'
    })
    assert.match(logger.warn.mock.calls.at(-1).arguments[0], /missing_scope/)
  })

  it('reads the Slack people and each GitHub name once an hour', async () => {
    const listPeople = mock.fn(async () => people)
    const run = mock.fn(async () => 'Alice Smith\n')
    let time = 0
    const finder = create({ listPeople, run, now: () => time })

    await finder.mention('alice-gh')
    await finder.mention('alice-gh')
    time = hour + 1
    await finder.mention('alice-gh')

    assert.equal(listPeople.mock.callCount(), 2)
    assert.equal(run.mock.callCount(), 2)
  })

  it("doesn't ask GitHub again within the hour when the name can't be read", async () => {
    const run = mock.fn(async () => {
      throw new Error('gh api exited 1: Not Found')
    })
    const finder = create({ run })

    await finder.mention(botLogin)
    await finder.mention(botLogin)

    assert.equal(run.mock.callCount(), 1)
  })
})
