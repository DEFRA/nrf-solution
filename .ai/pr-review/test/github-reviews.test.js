import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import {
  AGENT_REVIEW_PREFIX,
  decisionTag,
  feedbackMarker,
  isReviewedByYou,
  peerReviews,
  searchTrackedPullRequests,
  readFeedback,
  toPullRequestView,
  withOpenThreads
} from '../src/github-reviews.js'
import {
  approvalComment,
  botLogin,
  commentUrl,
  findingsSummaryBody,
  fourthReviewerLogin,
  frontendRepo,
  headSha,
  myLogin,
  otherReviewerLogin,
  owner,
  prDetails,
  prOpenedAt,
  pushedSha,
  questionBody,
  reviewerLogin,
  reviewSubmittedAt,
  riskyMergeDanger,
  riskyMergeDangerBody,
  thirdReviewerLogin
} from './fixtures.js'

const { author } = prDetails
const review = ({ login, state, body = '' }) => ({
  author: { login },
  state,
  body,
  commit: { oid: headSha }
})

describe('peerReviews', () => {
  it("marks your agent's note that it found nothing to raise, with no comments counted", () => {
    const reviews = [
      review({
        login: myLogin,
        state: 'COMMENTED',
        body: '🤖 Review agent: nothing to raise at `1a2b3c4`.'
      })
    ]

    assert.deepEqual(peerReviews({ reviews, author, myLogin }), [
      {
        reviewer: myLogin,
        kind: 'agent',
        state: 'COMMENTED',
        commit: headSha,
        comments: 0,
        nothingRaised: true
      }
    ])
  })

  it("marks a person's approval as a sign-off, with or without a comment, but not an agent's", () => {
    const signedOff = (body) =>
      peerReviews({
        reviews: [
          review({ login: otherReviewerLogin, state: 'APPROVED', body })
        ],
        author,
        myLogin
      })[0].signedOff

    assert.equal(signedOff('Reviewed the migration and the rollback.'), true)
    assert.equal(signedOff(''), true)
    assert.equal(signedOff('🤖 Approved.'), undefined)
    assert.equal(
      peerReviews({
        reviews: [
          review({
            login: myLogin,
            state: 'APPROVED',
            body: `${AGENT_REVIEW_PREFIX}: nothing to raise`
          })
        ],
        author,
        myLogin
      })[0].signedOff,
      undefined
    )
  })

  it('reads when the PR was opened into the view', () => {
    const view = {
      state: 'OPEN',
      headRefOid: headSha,
      title: 'A PR',
      createdAt: prOpenedAt
    }

    assert.equal(
      toPullRequestView({ view, comments: [], myLogin }).openedAt,
      prOpenedAt
    )
  })

  it('reads when the PR was last ready for review: when it was marked ready, when it was opened, or null while a draft', () => {
    const view = {
      state: 'OPEN',
      headRefOid: headSha,
      title: 'A PR',
      createdAt: prOpenedAt,
      isDraft: false
    }
    const readyAt = (fields) =>
      toPullRequestView({ view: { ...view, ...fields }, comments: [], myLogin })
        .readyAt

    assert.equal(
      readyAt({
        timelineItems: { nodes: [{ createdAt: '2026-12-21T10:00:00Z' }] }
      }),
      '2026-12-21T10:00:00Z'
    )
    assert.equal(readyAt({ timelineItems: { nodes: [] } }), prOpenedAt)
    assert.equal(readyAt({ isDraft: true }), null)
    // gh pr view doesn't say when a PR was marked ready.
    assert.equal(readyAt({}), undefined)
  })

  it('counts the lines the PR adds and removes, when GitHub says both', () => {
    const view = { state: 'OPEN', headRefOid: headSha, title: 'A PR' }

    assert.equal(
      toPullRequestView({
        view: { ...view, additions: 30, deletions: 12 },
        comments: [],
        myLogin
      }).linesChanged,
      42
    )
    assert.equal(
      'linesChanged' in toPullRequestView({ view, comments: [], myLogin }),
      false
    )
  })

  it("reads the PR description's Merge Danger into the view", () => {
    const view = {
      state: 'OPEN',
      headRefOid: headSha,
      title: 'A PR',
      body: riskyMergeDangerBody
    }

    assert.deepEqual(
      toPullRequestView({ view, comments: [], myLogin }).mergeDanger,
      riskyMergeDanger
    )
  })

  it('still counts comments your agent left before a review with nothing to raise', () => {
    const reviews = [
      review({
        login: myLogin,
        state: 'COMMENTED',
        body: '🤖 Review agent: nothing to raise at `1a2b3c4`.'
      })
    ]
    const comments = [{ login: myLogin, body: '🤖 **Sug' }]

    assert.equal(
      peerReviews({ reviews, comments, author, myLogin })[0].comments,
      1
    )
  })

  it("counts each top-level numbered finding in a person's review summary as a comment", () => {
    const reviews = [
      review({
        login: reviewerLogin,
        state: 'COMMENTED',
        body: findingsSummaryBody
      })
    ]

    assert.equal(peerReviews({ reviews, author, myLogin })[0].comments, 3)
  })

  it("adds a person's inline comments to the findings in their summary", () => {
    const reviews = [
      review({
        login: reviewerLogin,
        state: 'COMMENTED',
        body: findingsSummaryBody
      })
    ]
    const comments = [{ login: reviewerLogin, body: questionBody }]

    assert.equal(
      peerReviews({ reviews, comments, author, myLogin })[0].comments,
      4
    )
  })

  it("doesn't count a numbered list in your agent's review, as its findings are inline comments", () => {
    const reviews = [
      review({
        login: myLogin,
        state: 'COMMENTED',
        body: `${AGENT_REVIEW_PREFIX}\n\n${findingsSummaryBody}`
      })
    ]

    assert.equal(peerReviews({ reviews, author, myLogin })[0].comments, 0)
  })

  it("doesn't mark your own review that happens to start the same way", () => {
    const reviews = [
      review({
        login: myLogin,
        state: 'COMMENTED',
        body: 'Review agent: nothing to raise'
      })
    ]

    assert.equal(
      peerReviews({ reviews, author, myLogin })[0].nothingRaised,
      undefined
    )
  })

  it('is empty when nobody has reviewed', () => {
    assert.deepEqual(peerReviews({ reviews: [], author, myLogin }), [])
  })

  it("keeps each reviewer's latest review", () => {
    const reviews = [
      review({ login: reviewerLogin, state: 'CHANGES_REQUESTED' }),
      review({ login: reviewerLogin, state: 'APPROVED' })
    ]

    assert.deepEqual(peerReviews({ reviews, author, myLogin }), [
      {
        reviewer: reviewerLogin,
        kind: 'human',
        state: 'APPROVED',
        commit: headSha,
        comments: 0,
        signedOff: true
      }
    ])
  })

  it('keeps an approval standing when the reviewer comments later', () => {
    const reviews = [
      review({ login: reviewerLogin, state: 'APPROVED' }),
      review({ login: reviewerLogin, state: 'COMMENTED' })
    ]

    assert.deepEqual(peerReviews({ reviews, author, myLogin }), [
      {
        reviewer: reviewerLogin,
        kind: 'human',
        state: 'APPROVED',
        commit: headSha,
        comments: 0,
        signedOff: true
      }
    ])
  })

  it("tells your agent's reviews apart from your own", () => {
    const reviews = [
      review({
        login: myLogin,
        state: 'COMMENTED',
        body: `${AGENT_REVIEW_PREFIX}: 1 blocker`
      }),
      review({ login: myLogin, state: 'APPROVED', body: approvalComment })
    ]

    assert.deepEqual(peerReviews({ reviews, author, myLogin }), [
      {
        reviewer: myLogin,
        kind: 'agent',
        state: 'COMMENTED',
        commit: headSha,
        comments: 0
      },
      {
        reviewer: myLogin,
        kind: myLogin,
        state: 'APPROVED',
        commit: headSha,
        comments: 0,
        signedOff: true
      }
    ])
  })

  it('leaves out the author, bots, and dismissed or pending reviews', () => {
    const reviews = [
      review({ login: author, state: 'COMMENTED' }),
      review({ login: 'github-actions[bot]', state: 'COMMENTED' }),
      review({ login: otherReviewerLogin, state: 'DISMISSED' }),
      review({ login: thirdReviewerLogin, state: 'PENDING' }),
      review({ login: fourthReviewerLogin, state: 'COMMENTED' })
    ]

    assert.deepEqual(peerReviews({ reviews, author, myLogin }), [
      {
        reviewer: fourthReviewerLogin,
        kind: 'human',
        state: 'COMMENTED',
        commit: headSha,
        comments: 0
      }
    ])
  })
})

describe('peerReviews comment counts', () => {
  it("counts each reviewer's inline comments, splitting your agent's from yours", () => {
    const reviews = [
      review({ login: reviewerLogin, state: 'COMMENTED' }),
      review({
        login: myLogin,
        state: 'COMMENTED',
        body: `${AGENT_REVIEW_PREFIX}: 1 blocker`
      }),
      review({ login: myLogin, state: 'COMMENTED', body: 'A thought' })
    ]
    const comments = [
      { login: reviewerLogin, body: questionBody },
      { login: reviewerLogin, body: 'Typo' },
      { login: myLogin, body: '🤖 **Bl' },
      { login: myLogin, body: 'Also' }
    ]

    const counts = peerReviews({ reviews, comments, author, myLogin }).map(
      ({ kind, comments: count }) => [kind, count]
    )

    assert.deepEqual(counts, [
      ['human', 2],
      ['agent', 1],
      [myLogin, 1]
    ])
  })
})

describe('peerReviews conversation comments', () => {
  it('lists someone who has only commented in the conversation', () => {
    const comments = [
      { login: myLogin, body: 'test' },
      { login: author, body: 'Thanks' },
      { login: 'sonarqubecloud[bot]', body: 'Quality' }
    ]

    assert.deepEqual(peerReviews({ reviews: [], comments, author, myLogin }), [
      {
        reviewer: myLogin,
        kind: myLogin,
        state: 'COMMENTED',
        comments: 1,
        commentsOnly: true
      }
    ])
  })

  it("doesn't count a comment alone as you having reviewed the PR", () => {
    const reviews = peerReviews({
      reviews: [],
      comments: [{ login: myLogin, body: 'test' }],
      author,
      myLogin
    })

    assert.equal(isReviewedByYou({ reviews, headSha, anyCommit: true }), false)
  })
})

describe('withOpenThreads', () => {
  const thread = ({ author, body = 'A comment', isResolved = false }) => ({
    isResolved,
    comments: [
      { author, body },
      { author: 'someone', body: 'A reply' }
    ]
  })
  const reviews = [
    { reviewer: reviewerLogin, kind: 'human', state: 'APPROVED', comments: 1 },
    {
      reviewer: otherReviewerLogin,
      kind: 'human',
      state: 'COMMENTED',
      comments: 2
    },
    { reviewer: myLogin, kind: 'agent', state: 'COMMENTED', comments: 1 },
    { reviewer: myLogin, kind: myLogin, state: 'COMMENTED', comments: 1 }
  ]

  it("counts each reviewer's unresolved threads by who started them", () => {
    const threads = [
      thread({ author: otherReviewerLogin }),
      thread({ author: otherReviewerLogin }),
      thread({ author: reviewerLogin, isResolved: true }),
      thread({ author: myLogin, body: '🤖 **Suggestion**' }),
      thread({ author: myLogin, body: 'Mine', isResolved: true })
    ]

    assert.deepEqual(
      withOpenThreads({ reviews, threads, myLogin }).map(
        ({ reviewer, kind, openThreads }) => [reviewer, kind, openThreads]
      ),
      [
        [reviewerLogin, 'human', 0],
        [otherReviewerLogin, 'human', 2],
        [myLogin, 'agent', 1],
        [myLogin, myLogin, 0]
      ]
    )
  })

  it('is added by toPullRequestView only once the threads are read', () => {
    const view = {
      state: 'OPEN',
      headRefOid: headSha,
      headRefName: 'feature',
      baseRefName: 'main',
      title: 'A PR',
      author: { login: thirdReviewerLogin },
      reviews: [review({ login: otherReviewerLogin, state: 'COMMENTED' })]
    }
    const read = (threads) =>
      toPullRequestView({ view, comments: [], myLogin, threads }).reviews[0]
        .openThreads

    assert.equal(read(undefined), undefined)
    assert.equal(read([thread({ author: otherReviewerLogin })]), 1)
  })
})

describe('isReviewedByYou', () => {
  const olderSha = pushedSha
  const yours = ({ kind, commit }) => ({
    reviewer: myLogin,
    kind,
    state: 'COMMENTED',
    commit
  })

  it('is true when you or your agent reviewed the head commit', () => {
    assert.equal(
      isReviewedByYou({
        reviews: [yours({ kind: myLogin, commit: headSha })],
        headSha
      }),
      true
    )
    assert.equal(
      isReviewedByYou({
        reviews: [yours({ kind: 'agent', commit: headSha })],
        headSha
      }),
      true
    )
  })

  it('is false when only someone else has reviewed it', () => {
    const reviews = [
      {
        reviewer: reviewerLogin,
        kind: 'human',
        state: 'APPROVED',
        commit: headSha,
        comments: 0,
        signedOff: true
      }
    ]

    assert.equal(isReviewedByYou({ reviews, headSha }), false)
  })

  it('is false when your review is of an older commit', () => {
    assert.equal(
      isReviewedByYou({
        reviews: [yours({ kind: myLogin, commit: olderSha })],
        headSha
      }),
      false
    )
  })

  it('counts a review of any commit when asked to', () => {
    assert.equal(
      isReviewedByYou({
        reviews: [yours({ kind: myLogin, commit: olderSha })],
        headSha,
        anyCommit: true
      }),
      true
    )
  })
})

describe('searchTrackedPullRequests', () => {
  it('finds your PRs and those you review, each once, in the repos wanted', async () => {
    const hit = ({ repo, number }) => ({
      url: `https://github.com/DEFRA/${repo}/pull/${number}`,
      number,
      repository: { name: repo }
    })
    const answers = [
      [hit({ repo: frontendRepo, number: 673 })],
      [
        hit({ repo: 'nrf-admin-frontend', number: 204 }),
        hit({ repo: 'other-repo', number: 1 })
      ],
      [hit({ repo: 'nrf-admin-frontend', number: 204 })]
    ]
    const gh = mock.fn(async () => JSON.stringify(answers.shift()))

    const found = await searchTrackedPullRequests({
      owner,
      isWanted: (repo) => repo.startsWith('nrf-'),
      gh
    })

    assert.deepEqual(
      found.map(({ repo, number }) => `${repo}#${number}`),
      ['nrf-frontend#673', 'nrf-admin-frontend#204']
    )
    assert.deepEqual(
      gh.mock.calls.map(({ arguments: [{ args }] }) => args.slice(6, 8)),
      [
        ['--author', '@me'],
        ['--reviewed-by', '@me'],
        ['--review-requested', '@me']
      ]
    )
  })
})

describe('readFeedback', () => {
  const reviewedAt = reviewSubmittedAt
  const later = '2026-12-15T11:00:00Z'
  const findingsReview = {
    id: 'R1',
    author: { login: reviewerLogin },
    state: 'COMMENTED',
    body: findingsSummaryBody,
    submittedAt: reviewedAt
  }

  it('lists a review with numbered findings as open, with their numbers', () => {
    assert.deepEqual(readFeedback({ reviews: [findingsReview], author }), [
      {
        id: 'R1',
        kind: 'review',
        reviewer: reviewerLogin,
        submittedAt: reviewedAt,
        body: findingsSummaryBody,
        findings: [1, 2, 3],
        status: 'open'
      }
    ])
  })

  it("is replied to once the PR's author tags the reviewer in its conversation after it", () => {
    const answer = `@${reviewerLogin}, on your review:`
    const [found] = readFeedback({
      reviews: [findingsReview],
      conversation: [
        { author: { login: reviewerLogin }, body: answer, createdAt: later },
        {
          author: { login: author },
          body: answer,
          createdAt: '2026-12-15T09:00:00Z'
        },
        { author: { login: author }, body: answer, createdAt: later }
      ],
      author
    })

    assert.equal(found.status, 'replied')
    assert.equal(found.answer, answer)
  })

  it("matches each of a reviewer's reviews with the bridge's answer marked for it", () => {
    const answerFor = (id) => ({
      author: { login: author },
      body: `@${reviewerLogin}, on your review:\n\n${feedbackMarker(id)}`,
      createdAt: '2026-12-15T13:00:00Z'
    })
    const found = readFeedback({
      reviews: [
        findingsReview,
        { ...findingsReview, id: 'R2', submittedAt: '2026-12-15T12:00:00Z' }
      ],
      conversation: [answerFor('R2'), answerFor('R1')],
      author
    })

    assert.deepEqual(
      found.map(({ answer }) => answer),
      [answerFor('R1').body, answerFor('R2').body]
    )
  })

  it('reads a conversation comment as feedback, one point per numbered heading', () => {
    const comment = {
      id: 'C1',
      author: { login: reviewerLogin },
      body: '## 1. Capacity\n\n1. Step one\n2. Step two\n\n## 2. Boundary',
      createdAt: later,
      url: commentUrl
    }

    const [found] = readFeedback({
      reviews: [],
      conversation: [comment],
      author
    })

    assert.deepEqual(
      {
        kind: found.kind,
        url: found.url,
        findings: found.findings,
        status: found.status
      },
      { kind: 'comment', url: comment.url, findings: [1, 2], status: 'open' }
    )
  })

  it("reads a comment with no numbered headings as one point, and leaves out the author's, bots' and your agent's", () => {
    const comment = ({ login, body = 'Should this check the owner?' }) => ({
      id: `C-${login}`,
      author: { login },
      body,
      createdAt: later
    })

    const found = readFeedback({
      reviews: [],
      conversation: [
        comment({ login: reviewerLogin }),
        comment({ login: author }),
        comment({ login: 'sonarqubecloud[bot]' }),
        comment({
          login: otherReviewerLogin,
          body: '🤖 Review agent: nothing to raise'
        })
      ],
      author
    })

    assert.deepEqual(
      found.map(({ id, findings }) => ({ id, findings })),
      [{ id: `C-${reviewerLogin}`, findings: [1] }]
    )
  })

  it("isn't replied to by a comment from the author that doesn't tag the reviewer", () => {
    const [found] = readFeedback({
      reviews: [findingsReview],
      conversation: [
        { author: { login: author }, body: 'Merged main.', createdAt: later }
      ],
      author
    })

    assert.equal(found.status, 'open')
  })

  it("is replied to by the author's own reply tagging the reviewer, even after the bridge's answer", () => {
    const own = `@${reviewerLogin}, I'll leave point 2 for a later PR.`
    const [found] = readFeedback({
      reviews: [findingsReview],
      conversation: [
        {
          author: { login: author },
          body: `🤖 @${reviewerLogin}, on your review:\n\n1. Fixed.\n\n${feedbackMarker('R1')}`,
          createdAt: later
        },
        {
          author: { login: author },
          body: own,
          createdAt: '2026-12-15T12:00:00Z'
        }
      ],
      author
    })

    assert.deepEqual(
      { status: found.status, answer: found.answer },
      { status: 'replied', answer: own }
    )
  })

  it("is open again with the author's decision once they reply to the bridge's answer leaving points for them", () => {
    const bridgeAnswer = {
      author: { login: author },
      body: [
        `🤖 @${reviewerLogin}, on your review:`,
        '',
        '1. Fixed.',
        `2. ${decisionTag(author)}which boundary should it use?`,
        '',
        feedbackMarker('R1')
      ].join('\n'),
      createdAt: later
    }
    const decision = {
      id: 'C2',
      author: { login: author },
      body: '> which boundary should it use?\n\nUse the catchment boundary.',
      createdAt: '2026-12-15T12:00:00Z'
    }

    const [found] = readFeedback({
      reviews: [findingsReview],
      conversation: [bridgeAnswer, decision],
      author
    })

    assert.deepEqual(
      {
        status: found.status,
        answer: found.answer,
        decision: found.decision,
        decisionId: found.decisionId,
        decided: found.decided
      },
      {
        status: 'open',
        answer: bridgeAnswer.body,
        decision: decision.body,
        decisionId: decision.id,
        decided: [2]
      }
    )
  })

  it("doesn't take a comment about another reviewer's points as a decision", () => {
    const answerFor = ({ id, reviewer }) => ({
      author: { login: author },
      body: `🤖 @${reviewer}, on your review:\n\n${decisionTag(author)}which way?\n\n${feedbackMarker(id)}`,
      createdAt: later
    })
    const decision = {
      id: 'C3',
      author: { login: author },
      body: `@${otherReviewerLogin} go with option 2`,
      createdAt: '2026-12-15T12:00:00Z'
    }

    const found = readFeedback({
      reviews: [
        findingsReview,
        {
          ...findingsReview,
          id: 'R2',
          author: { login: otherReviewerLogin }
        }
      ],
      conversation: [
        answerFor({ id: 'R1', reviewer: reviewerLogin }),
        answerFor({ id: 'R2', reviewer: otherReviewerLogin }),
        decision
      ],
      author
    })

    assert.deepEqual(
      found.map(({ id, status, decision: text }) => ({ id, status, text })),
      [
        { id: 'R1', status: 'replied', text: undefined },
        { id: 'R2', status: 'open', text: decision.body }
      ]
    )
  })

  it('settles a comment from someone whose latest review is an approval', () => {
    const [found] = readFeedback({
      reviews: [{ ...findingsReview, state: 'APPROVED', body: '' }],
      conversation: [
        {
          id: 'C1',
          author: { login: reviewerLogin },
          body: 'Nice one.',
          createdAt: later
        }
      ],
      author
    })

    assert.equal(found.status, 'settled')
  })

  it('reads a comment whose numbered headings repeat as one point', () => {
    const [found] = readFeedback({
      reviews: [],
      conversation: [
        {
          id: 'C1',
          author: { login: reviewerLogin },
          body: '## 1. Capacity\n\n## 1. Boundary',
          createdAt: later
        }
      ],
      author
    })

    assert.deepEqual(found.findings, [1])
  })

  it("settles an approval's own findings", () => {
    const [found] = readFeedback({
      reviews: [{ ...findingsReview, state: 'APPROVED' }],
      author
    })

    assert.equal(found.status, 'settled')
  })

  it('numbers findings by their place when two lists both start at 1', () => {
    const [found] = readFeedback({
      reviews: [
        { ...findingsReview, body: '1. **A**\n2. **B**\n\nNits:\n\n1. **C**' }
      ],
      author
    })

    assert.deepEqual(found.findings, [1, 2, 3])
  })

  it('is settled once the reviewer approves after it', () => {
    const [found] = readFeedback({
      reviews: [
        findingsReview,
        {
          id: 'R2',
          author: { login: reviewerLogin },
          state: 'APPROVED',
          body: '',
          submittedAt: later
        }
      ],
      author
    })

    assert.equal(found.status, 'settled')
  })

  it("leaves out your agent's, the author's, bots' and reviews with no numbered findings", () => {
    const reviews = [
      {
        ...findingsReview,
        body: `${AGENT_REVIEW_PREFIX}\n\n${findingsSummaryBody}`
      },
      { ...findingsReview, author: { login: author } },
      { ...findingsReview, author: { login: botLogin } },
      { ...findingsReview, body: 'Looks fine.' }
    ]

    assert.deepEqual(readFeedback({ reviews, author }), [])
  })
})
