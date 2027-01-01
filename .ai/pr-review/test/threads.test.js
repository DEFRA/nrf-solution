import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import {
  commentOnPullRequest,
  agentThreads,
  fetchYourOpenThreads,
  followUpActions,
  followUpReason,
  canPush,
  hasPushAccess,
  incomingComments,
  isFromTeam,
  replyToThread
} from '../src/threads.js'
import {
  botLogin,
  commentUrl,
  commentedAt,
  headSha,
  myLogin,
  otherReviewerLogin,
  prDetails,
  pullRequest,
  pushedSha,
  reviewThread,
  reviewerLogin,
  strangerLogin
} from './fixtures.js'

const { author } = prDetails
const checkedAt = '2026-12-16T10:00:00Z'
const comment = ({ login, body, createdAt = commentedAt }) => ({
  databaseId: 1,
  author: { login },
  body,
  createdAt
})
const graphqlThread = ({ id, isResolved = false, comments }) => ({
  id,
  isResolved,
  path: 'src/server/quote/controller.js',
  line: 12,
  originalLine: 12,
  comments: { nodes: comments }
})
const agentThread = (comments) => ({
  id: 'T1',
  path: 'src/server/quote/controller.js',
  line: 12,
  comments: [
    {
      databaseId: 1,
      author: myLogin,
      body: '🤖 **Blocker:** pass the error',
      createdAt: commentedAt
    },
    ...comments
  ]
})

describe('fetchYourOpenThreads', () => {
  it('keeps only unresolved threads started from your account', async () => {
    const threads = [
      graphqlThread({
        id: 'agent',
        comments: [comment({ login: myLogin, body: '🤖 **Blocker:** x' })]
      }),
      graphqlThread({
        id: 'resolved',
        isResolved: true,
        comments: [comment({ login: myLogin, body: '🤖 **Suggestion:** y' })]
      }),
      graphqlThread({
        id: 'yours',
        comments: [comment({ login: myLogin, body: 'Why this?' })]
      }),
      graphqlThread({
        id: 'theirs',
        comments: [comment({ login: author, body: '🤖 **Blocker:** z' })]
      })
    ]
    const run = mock.fn(async () =>
      JSON.stringify({
        data: {
          repository: { pullRequest: { reviewThreads: { nodes: threads } } }
        }
      })
    )

    const open = await fetchYourOpenThreads({ pr: pullRequest, myLogin, run })

    assert.deepEqual(
      open.map(({ id }) => id),
      ['agent', 'yours']
    )
  })
})

describe('agentThreads', () => {
  it('keeps the threads your agent started, not ones you started yourself', () => {
    const threads = [
      { ...agentThread([]), id: 'agent' },
      reviewThread({ id: 'yours', authors: [myLogin] })
    ]

    assert.deepEqual(
      agentThreads(threads).map(({ id }) => id),
      ['agent']
    )
  })
})

describe('followUpReason', () => {
  const state = { headSha, checkedSha: headSha, checkedAt, myLogin }

  it('is nothing when the agent has no open threads', () => {
    assert.equal(
      followUpReason({ ...state, threads: [], headSha: pushedSha }),
      undefined
    )
  })

  it('flags new commits with no open threads when watching commits', () => {
    assert.equal(
      followUpReason({
        ...state,
        threads: [],
        headSha: pushedSha,
        watchCommits: true
      }),
      'new-commits'
    )
  })

  it('is nothing with no open threads and no new commits', () => {
    assert.equal(
      followUpReason({ ...state, threads: [], watchCommits: true }),
      undefined
    )
  })

  it('flags commits pushed since the last check', () => {
    assert.equal(
      followUpReason({
        ...state,
        threads: [agentThread([])],
        headSha: pushedSha
      }),
      'fixes-pushed'
    )
  })

  it('flags a reply from someone else since the last check', () => {
    const threads = [
      agentThread([
        {
          databaseId: 2,
          author,
          body: 'Done',
          createdAt: '2026-12-16T11:00:00Z'
        }
      ])
    ]

    assert.equal(followUpReason({ ...state, threads }), 'replied')
  })

  it('ignores a thread where you have the last word', () => {
    const threads = [
      agentThread([
        {
          databaseId: 2,
          author,
          body: 'Done',
          createdAt: '2026-12-16T11:00:00Z'
        },
        {
          databaseId: 3,
          author: myLogin,
          body: '🤖 Still open',
          createdAt: '2026-12-16T11:05:00Z'
        }
      ])
    ]

    assert.equal(followUpReason({ ...state, threads }), undefined)
  })

  it('ignores replies from before the last check', () => {
    const threads = [
      agentThread([
        {
          databaseId: 2,
          author,
          body: 'Done',
          createdAt: '2026-12-16T09:30:00Z'
        }
      ])
    ]

    assert.equal(followUpReason({ ...state, threads }), undefined)
  })
})

describe('followUpActions', () => {
  const threads = [
    agentThread([]),
    { ...agentThread([]), id: 'T2' },
    { ...agentThread([]), id: 'T3' }
  ]

  it('resolves fixed threads, replies on open ones and skips unchanged ones', () => {
    const actions = followUpActions({
      threads,
      decisions: [
        { id: 'T1', status: 'resolved', reply: 'Fixed in `abc1234`.' },
        {
          id: 'T2',
          status: 'not-addressed',
          reply: 'The test still retypes it.'
        },
        { id: 'T3', status: 'unchanged', reply: '' },
        { id: 'T1', status: 'not-addressed', reply: 'A second decision.' },
        { id: 'T9', status: 'resolved', reply: 'Not an agent thread.' }
      ]
    })

    assert.deepEqual(
      actions.map(({ thread, resolve, body }) => ({
        id: thread.id,
        resolve,
        body
      })),
      [
        { id: 'T1', resolve: true, body: '🤖 Fixed in `abc1234`.' },
        { id: 'T2', resolve: false, body: '🤖 The test still retypes it.' }
      ]
    )
  })
})

describe('incomingComments', () => {
  const thread = reviewThread

  it("counts others' threads: which are waiting for an answer from you, and which you've replied to", () => {
    const threads = [
      thread({ id: 'new', authors: [reviewerLogin] }),
      thread({ id: 'answered', authors: [otherReviewerLogin, myLogin] }),
      thread({
        id: 'reopened',
        authors: [otherReviewerLogin, myLogin, otherReviewerLogin]
      }),
      thread({ id: 'resolved', isResolved: true, authors: [reviewerLogin] }),
      thread({ id: 'mine', authors: [myLogin] })
    ]

    const incoming = incomingComments({ threads, myLogin })

    assert.equal(incoming.total, 4)
    assert.equal(incoming.resolved, 1)
    assert.deepEqual(
      incoming.unanswered.map(({ id }) => id),
      ['new', 'reopened']
    )
    assert.deepEqual(incoming.from, [reviewerLogin, otherReviewerLogin])
    assert.equal(incoming.replied, 1)
    assert.deepEqual(incoming.repliedFrom, [otherReviewerLogin])
  })
})

describe('isFromTeam', () => {
  const team = new Set([reviewerLogin])

  it('trusts a thread from people who can push to the repo', () => {
    const thread = reviewThread({ id: 'T1', authors: [reviewerLogin, myLogin] })

    assert.equal(isFromTeam({ thread, myLogin, team }), true)
  })

  it("doesn't trust a thread with a comment from anyone else", () => {
    const thread = reviewThread({
      id: 'T1',
      authors: [reviewerLogin, strangerLogin]
    })

    assert.equal(isFromTeam({ thread, myLogin, team }), false)
  })

  it("doesn't trust a thread from a bot, even one with access", () => {
    const thread = reviewThread({ id: 'T1', authors: [botLogin] })

    assert.equal(
      isFromTeam({ thread, myLogin, team: new Set([botLogin]) }),
      false
    )
  })
})

describe('canPush', () => {
  it('is true for write access', async () => {
    const run = mock.fn(async () => 'write\n')

    assert.equal(
      await canPush({ pr: pullRequest, login: reviewerLogin, run }),
      true
    )
    assert.deepEqual(run.mock.calls[0].arguments[0].args.slice(0, 2), [
      'api',
      `repos/DEFRA/nrf-frontend/collaborators/alice/permission`
    ])
  })

  it('is false for read access, such as any org member', async () => {
    const run = mock.fn(async () => 'read\n')

    assert.equal(
      await canPush({ pr: pullRequest, login: otherReviewerLogin, run }),
      false
    )
  })

  it('is false when GitHub has no permission for them', async () => {
    const run = mock.fn(async () => {
      throw new Error('gh api exited 1: HTTP 404')
    })

    assert.equal(
      await canPush({ pr: pullRequest, login: strangerLogin, run }),
      false
    )
  })
})

describe('hasPushAccess', () => {
  const failingWith = (message) => async () => {
    throw new Error(message)
  }

  it("is false for someone GitHub doesn't know", async () => {
    assert.equal(
      await hasPushAccess({
        pr: pullRequest,
        login: strangerLogin,
        run: failingWith('gh api exited with 1: HTTP 404')
      }),
      false
    )
  })

  it("fails when GitHub can't say, rather than give no access", async () => {
    await assert.rejects(
      hasPushAccess({
        pr: pullRequest,
        login: reviewerLogin,
        run: failingWith('gh api exited with 1: HTTP 502')
      }),
      /502/
    )
  })
})

describe('replyToThread', () => {
  it("replies to the thread's first comment, giving the reply's link", async () => {
    const run = mock.fn(async () => `${commentUrl}\n`)
    const thread = reviewThread({ id: 'T1', authors: [reviewerLogin] })

    const url = await replyToThread({
      pr: pullRequest,
      thread,
      body: 'Done',
      run
    })

    assert.equal(url, commentUrl)
    assert.deepEqual(run.mock.calls[0].arguments[0].args, [
      'api',
      `repos/${pullRequest.owner}/${pullRequest.repo}/pulls/${pullRequest.number}/comments/${thread.comments[0].databaseId}/replies`,
      '-f',
      'body=Done',
      '--jq',
      '.html_url'
    ])
  })
})

describe('commentOnPullRequest', () => {
  it("comments in the PR's conversation, giving the comment's link", async () => {
    const run = mock.fn(async () => `${commentUrl}\n`)

    const url = await commentOnPullRequest({
      pr: pullRequest,
      body: 'Hello',
      run
    })

    assert.equal(url, commentUrl)
    assert.deepEqual(run.mock.calls[0].arguments[0], {
      command: 'gh',
      args: [
        'api',
        `repos/${pullRequest.owner}/${pullRequest.repo}/issues/${pullRequest.number}/comments`,
        '-f',
        'body=Hello',
        '--jq',
        '.html_url'
      ]
    })
  })
})
