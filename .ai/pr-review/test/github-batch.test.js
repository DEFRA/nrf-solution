import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import {
  buildChangeQuery,
  buildQuery,
  fetchChangeMarks,
  fetchPullRequests,
  nextCheckDelay,
  toSnapshot
} from '../src/github-batch.js'
import {
  headCommittedAt,
  botLogin,
  branchName,
  commentedAt,
  headSha,
  journeyTestsCheck,
  myLogin,
  passingChecks,
  pullRequest,
  questionBody,
  refreshedAt,
  reviewerLogin
} from './fixtures.js'

const person = (login) => ({ login, __typename: 'User' })
const bot = (login) => ({ login, __typename: 'Bot' })

const node = {
  state: 'OPEN',
  headRefOid: headSha,
  headRefName: branchName,
  baseRefName: 'main',
  isCrossRepository: false,
  title: 'NRF2-1: A change',
  body: '',
  reviewDecision: 'REVIEW_REQUIRED',
  mergeStateStatus: 'BLOCKED',
  author: person('octocat'),
  reviews: {
    nodes: [
      {
        author: person(reviewerLogin),
        state: 'COMMENTED',
        body: '',
        commit: { oid: headSha }
      },
      {
        author: bot('sonarqubecloud'),
        state: 'COMMENTED',
        body: '',
        commit: { oid: headSha }
      }
    ]
  },
  comments: { nodes: [{ author: bot('github-actions'), body: 'Report' }] },
  commits: {
    nodes: [
      {
        commit: {
          committedDate: headCommittedAt,
          statusCheckRollup: {
            contexts: {
              nodes: [
                {
                  __typename: 'CheckRun',
                  name: journeyTestsCheck,
                  status: 'IN_PROGRESS',
                  conclusion: null,
                  summary: null
                }
              ]
            }
          }
        }
      }
    ]
  },
  reviewThreads: {
    totalCount: 1,
    nodes: [
      {
        id: 'T1',
        isResolved: false,
        path: 'src/a.js',
        line: 3,
        originalLine: 3,
        comments: {
          totalCount: 2,
          nodes: [
            {
              databaseId: 1,
              author: person(reviewerLogin),
              body: questionBody,
              createdAt: commentedAt
            },
            {
              databaseId: 2,
              author: bot('copilot'),
              body: 'Hm',
              createdAt: '2026-12-16T09:01:00Z'
            }
          ]
        }
      }
    ]
  }
}

describe('buildQuery', () => {
  it('asks for each PR under its own alias, with the rate limit', () => {
    const query = buildQuery([pullRequest, { ...pullRequest, number: 413 }])

    assert.match(
      query,
      /pr0: repository\(owner: "DEFRA", name: "nrf-frontend"\) \{ pullRequest\(number: 412\)/
    )
    assert.match(query, /pr1: .*pullRequest\(number: 413\)/)
    assert.match(query, /rateLimit \{ cost remaining resetAt \}/)
  })
})

describe('toSnapshot', () => {
  const { view, threads } = toSnapshot({ node, myLogin })

  it("reads the head commit's checks, and when it was made", () => {
    assert.deepEqual(view.checks, {
      ...passingChecks,
      state: 'pending',
      pending: [journeyTestsCheck]
    })
    assert.equal(view.headCommittedAt, headCommittedAt)
  })

  it("counts people's comments and leaves bots out of the reviewers", () => {
    assert.deepEqual(
      view.reviews.map(({ reviewer, comments }) => [reviewer, comments]),
      [[reviewerLogin, 1]]
    )
  })

  it('names bots in threads as REST does, so they are never trusted', () => {
    assert.deepEqual(
      threads[0].comments.map(({ author }) => author),
      [reviewerLogin, botLogin]
    )
  })

  it('reads the fields addressing comments needs', () => {
    assert.equal(view.branch, branchName)
    assert.equal(view.isFromFork, false)
    assert.equal(view.headSha, headSha)
  })
})

describe('toSnapshot with more threads than a check reads', () => {
  it('leaves the threads out, to be read in full', () => {
    const long = {
      ...node,
      reviewThreads: { ...node.reviewThreads, totalCount: 51 }
    }

    assert.equal(toSnapshot({ node: long, myLogin }).threads, undefined)
  })

  it('leaves them out when a thread has more comments than a check reads', () => {
    const [thread] = node.reviewThreads.nodes
    const long = {
      ...node,
      reviewThreads: {
        totalCount: 1,
        nodes: [{ ...thread, comments: { ...thread.comments, totalCount: 31 } }]
      }
    }

    assert.equal(toSnapshot({ node: long, myLogin }).threads, undefined)
  })
})

describe('fetchPullRequests', () => {
  it('records an error for each PR when the whole query fails', async () => {
    const run = mock.fn(async () => {
      throw Object.assign(new Error('gh api exited 1: rate limited'), {
        stdout: JSON.stringify({
          data: null,
          errors: [{ type: 'RATE_LIMITED' }]
        })
      })
    })

    const { snapshots, errors } = await fetchPullRequests({
      prs: [pullRequest],
      myLogin,
      run
    })

    assert.equal(snapshots.size, 0)
    assert.deepEqual([...errors.keys()], [pullRequest.url])
  })

  it('reads every PR it can, even when GitHub can no longer find one', async () => {
    const gone = { ...pullRequest, number: 999, url: `${pullRequest.url}9` }
    const answer = {
      data: {
        pr0: { pullRequest: node },
        pr1: null,
        rateLimit: { cost: 1, remaining: 4000, resetAt: '2026-12-16T13:00:00Z' }
      },
      errors: [{ message: 'Could not resolve to a PullRequest' }]
    }
    const run = mock.fn(async () => {
      throw Object.assign(new Error('gh api exited 1: Could not resolve'), {
        stdout: JSON.stringify(answer)
      })
    })

    const { snapshots, errors, rateLimit } = await fetchPullRequests({
      prs: [pullRequest, gone],
      myLogin,
      run
    })

    assert.deepEqual([...snapshots.keys()], [pullRequest.url])
    assert.deepEqual([...errors.keys()], [gone.url])
    assert.equal(rateLimit.cost, 1)
  })
})

describe('fetchChangeMarks', () => {
  const answer = ({ updatedAt, conclusion }) =>
    JSON.stringify({
      data: {
        pr0: {
          pullRequest: {
            updatedAt,
            state: 'OPEN',
            commits: {
              nodes: [
                {
                  commit: {
                    statusCheckRollup: {
                      contexts: { nodes: [{ status: 'COMPLETED', conclusion }] }
                    }
                  }
                }
              ]
            }
          }
        },
        rateLimit: { cost: 1, remaining: 4000, resetAt: '2026-12-16T13:00:00Z' }
      }
    })

  it('reads a cheap mark for each PR, which changes when a check finishes without the PR changing', async () => {
    const markOf = async (conclusion) => {
      const run = mock.fn(async () =>
        answer({ updatedAt: refreshedAt, conclusion })
      )
      const { marks, rateLimit } = await fetchChangeMarks({
        prs: [pullRequest],
        run
      })
      assert.equal(rateLimit.cost, 1)
      return marks.get(pullRequest.url)
    }

    assert.notEqual(await markOf('SUCCESS'), await markOf('FAILURE'))
  })

  it('gives no mark for a PR GitHub can no longer find', async () => {
    const run = mock.fn(async () =>
      JSON.stringify({ data: { pr0: { pullRequest: null } } })
    )

    const { marks } = await fetchChangeMarks({ prs: [pullRequest], run })

    assert.equal(marks.size, 0)
  })

  it('asks only for fields with no review comments or bodies in them, to stay cheap', () => {
    const query = buildChangeQuery([pullRequest])

    assert.doesNotMatch(query, /comments|body|reviews\(/)
  })
})

describe('nextCheckDelay', () => {
  const now = Date.parse(refreshedAt)
  const pacing = {
    minMs: 5000,
    maxMs: 300_000,
    budgetPerHour: 2500,
    reserve: 1000,
    now
  }
  const rateLimit = ({ cost, remaining }) => ({
    cost,
    remaining,
    resetAt: '2026-12-16T12:20:00Z'
  })

  const minutesAgo = (minutes) => now - minutes * 60 * 1000

  it('checks every 5 seconds while the last hour fits the budget, even after a costly check', () => {
    assert.equal(
      nextCheckDelay({
        ...pacing,
        rateLimit: rateLimit({ cost: 25, remaining: 4000 }),
        spent: [
          { at: minutesAgo(30), cost: 2000 },
          { at: now, cost: 25 }
        ]
      }),
      5000
    )
  })

  it('waits until enough of the last hour is an hour old once it has spent the budget', () => {
    assert.equal(
      nextCheckDelay({
        ...pacing,
        rateLimit: rateLimit({ cost: 3, remaining: 4000 }),
        spent: [
          { at: minutesAgo(70), cost: 1000 },
          { at: minutesAgo(50), cost: 1500 },
          { at: minutesAgo(40), cost: 1000 },
          { at: now, cost: 3 }
        ]
      }),
      10 * 60 * 1000
    )
  })

  it('waits for the hour to reset when few points are left', () => {
    assert.equal(
      nextCheckDelay({
        ...pacing,
        rateLimit: rateLimit({ cost: 3, remaining: 500 })
      }),
      20 * 60 * 1000
    )
  })

  it('backs off after a failed check, up to the longest wait', () => {
    assert.equal(nextCheckDelay({ ...pacing, failed: true }), 10_000)
    assert.equal(
      nextCheckDelay({ ...pacing, failed: true, lastDelay: 40_000 }),
      80_000
    )
    assert.equal(
      nextCheckDelay({ ...pacing, failed: true, lastDelay: 200_000 }),
      300_000
    )
  })
})
