import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { feedbackMarker } from '../src/github-reviews.js'
import { createJobStore } from '../src/jobs.js'
import { WorktreeNeedsYou } from '../src/workspace.js'
import {
  addressActions,
  addressedMessage,
  commentsStatus,
  createOwnPullRequests,
  decisionsMessage,
  decisionsWaiting,
  mergeNudge,
  isReadyToMerge,
  newThreads,
  feedbackActions
} from '../src/own-prs.js'
import {
  analysisFailed,
  approvedReview,
  backendRepo,
  blockerFinding,
  branchName,
  checksCompletedAt,
  commentUrl,
  conflictFile,
  failedAnalysis,
  failedLog,
  feedbackItem,
  fourthReviewerLogin,
  frontendPath,
  headCommittedAt,
  headSha,
  heldQueue,
  journeyTestsCheck,
  libraryRepo,
  mainSha,
  messageTs,
  myLogin,
  otherReviewerLogin,
  parentTs,
  passingChecks,
  prDetails,
  pullRequest,
  pushedSha,
  repoPaths,
  reviewerLogin,
  reviewThread,
  riskyMergeDanger,
  secondForkLog,
  signedOffReview,
  silentLogger,
  slackScopeError,
  sonarIssue,
  sonarProject,
  staticChecks,
  strangerLogin
} from './fixtures.js'

// The agent's replies to a review's findings.
const reviewId = feedbackItem().id
const fixedReply = 'Checked the id.'
const designReply = 'A design call.'
const needsYourDecision = `@${myLogin}, this needs your decision:`

describe('isReadyToMerge', () => {
  const view = {
    reviewDecision: 'APPROVED',
    mergeStateStatus: 'CLEAN',
    checks: passingChecks
  }
  const ready = (fields) =>
    isReadyToMerge({ view: { ...view, ...fields }, openComments: 0 })

  it('is ready when approved, with no thread waiting for you and checks passing', () => {
    assert.equal(ready({}), true)
  })

  it('is ready in a repo with no checks', () => {
    assert.equal(ready({ checks: { ...passingChecks, state: 'none' } }), true)
  })

  it('is not ready until someone signs off a PR whose Merge Danger needs it', () => {
    const risky = (reviews) => ready({ mergeDanger: riskyMergeDanger, reviews })

    assert.equal(risky([approvedReview]), false)
    assert.equal(risky([signedOffReview]), true)
  })

  it('is not ready while a thread is waiting for your answer', () => {
    assert.equal(isReadyToMerge({ view, openComments: 1 }), false)
  })

  it('is not ready while GitHub blocks the merge', () => {
    assert.equal(ready({ mergeStateStatus: 'BLOCKED' }), false)
  })

  it('is not ready while any check is running or failing, SonarCloud included', () => {
    for (const state of ['pending', 'failing']) {
      assert.equal(ready({ checks: { ...passingChecks, state } }), false)
    }
  })

  it('is not ready until the checks have been read', () => {
    assert.equal(ready({ checks: undefined }), false)
  })

  it('is not ready before approval', () => {
    assert.equal(ready({ reviewDecision: 'REVIEW_REQUIRED' }), false)
  })

  it("is not ready while another reviewer's comments are open, though one approved", () => {
    const reviews = [
      {
        reviewer: reviewerLogin,
        kind: 'human',
        state: 'APPROVED',
        comments: 0
      },
      {
        reviewer: otherReviewerLogin,
        kind: 'human',
        state: 'COMMENTED',
        comments: 2,
        openThreads: 2
      }
    ]
    assert.equal(ready({ reviews }), false)
  })

  it("is ready when the approver's own comments are still open", () => {
    const reviews = [
      {
        reviewer: reviewerLogin,
        kind: 'human',
        state: 'APPROVED',
        comments: 3,
        openThreads: 3
      }
    ]
    assert.equal(ready({ reviews }), true)
  })
})

describe('newThreads', () => {
  it('leaves out threads already addressed', () => {
    const threads = [
      reviewThread({ id: 'T1', authors: [reviewerLogin] }),
      reviewThread({ id: 'T2', authors: [otherReviewerLogin] })
    ]

    const waiting = newThreads({ threads, handled: [20], myLogin })

    assert.deepEqual(
      waiting.map(({ id }) => id),
      ['T1']
    )
  })
  // alice's comment, the bridge's reply leaving it to you, then your reply.
  const answeredThread = ({
    decision = 'ok, update to v5',
    isResolved = false
  } = {}) => {
    const thread = reviewThread({
      id: 'T3',
      authors: [reviewerLogin, myLogin, myLogin],
      isResolved
    })
    thread.comments[1].body = `🤖 ${needsYourDecision} Bump the major version?`
    thread.comments[2].body = decision
    return thread
  }

  it('includes a thread where you answered the comment left for you to decide', () => {
    const waiting = newThreads({
      threads: [answeredThread()],
      handled: [],
      myLogin
    })

    assert.deepEqual(
      waiting.map(({ id }) => id),
      ['T3']
    )
  })

  it("leaves out an answered thread once it's resolved, addressed, or ends with the bridge's reply", () => {
    const threads = [
      answeredThread({ isResolved: true }),
      answeredThread({ decision: '🤖 Fixed in `bbbbbbb`: Bumped it.' })
    ]

    assert.deepEqual(newThreads({ threads, handled: [], myLogin }), [])
    assert.deepEqual(
      newThreads({ threads: [answeredThread()], handled: [32], myLogin }),
      []
    )
  })
})

describe('addressActions', () => {
  const threads = [
    reviewThread({ id: 'T1', authors: [reviewerLogin] }),
    reviewThread({ id: 'T2', authors: [otherReviewerLogin] }),
    reviewThread({ id: 'T3', authors: [otherReviewerLogin] })
  ]
  const threadLocation = {
    path: blockerFinding.file,
    line: blockerFinding.line
  }

  it('replies to every thread, tagging you on one left for you', () => {
    const { actions, needsYou } = addressActions({
      decisions: [
        { id: 'T1', status: 'fixed', reply: 'Passed the error.' },
        { id: 'T2', status: 'answered', reply: 'It is logged upstream.' },
        { id: 'T3', status: 'needs-you', reply: 'Change of scope?' }
      ],
      threads,
      headSha: pushedSha,
      myLogin
    })

    assert.deepEqual(
      actions.map(({ thread: { id }, body, fixed, outcomes }) => ({
        id,
        body,
        fixed,
        outcomes
      })),
      [
        {
          id: 'T1',
          body: '🤖 Fixed in `bbbbbbb`: Passed the error.',
          fixed: true,
          outcomes: ['fixed']
        },
        {
          id: 'T2',
          body: '🤖 It is logged upstream.',
          fixed: false,
          outcomes: ['answered']
        },
        {
          id: 'T3',
          body: `🤖 ${needsYourDecision} Change of scope?`,
          fixed: false,
          outcomes: ['flagged']
        }
      ]
    )
    assert.deepEqual(needsYou, [
      {
        where: `${threadLocation.path}:${threadLocation.line}`,
        ...threadLocation,
        reply: 'Change of scope?'
      }
    ])
  })

  it('keeps the first decision on a thread, and ignores made-up threads', () => {
    const { actions } = addressActions({
      decisions: [
        { id: 'T1', status: 'answered', reply: 'First' },
        { id: 'T1', status: 'fixed', reply: 'Second' },
        { id: 'T9', status: 'fixed', reply: 'Made up' }
      ],
      threads: threads.slice(0, 1),
      headSha: pushedSha,
      myLogin
    })

    assert.deepEqual(
      actions.map(({ body }) => body),
      ['🤖 First']
    )
  })

  it('leaves a thread with no decision for you', () => {
    const { actions, needsYou } = addressActions({
      decisions: [],
      threads: threads.slice(0, 1),
      headSha: pushedSha,
      myLogin
    })

    assert.deepEqual(actions[0].outcomes, ['flagged'])
    assert.match(needsYou[0].reply, /No decision/)
  })
})

describe('feedbackActions', () => {
  it("answers a review's findings in one comment, tagging the reviewer, and you on those left for you", () => {
    const review = feedbackItem()
    const { actions, needsYou } = feedbackActions({
      decisions: [
        { review: reviewId, number: 1, status: 'fixed', reply: fixedReply },
        {
          review: reviewId,
          number: 2,
          status: 'answered',
          reply: 'QC covers it.'
        },
        {
          review: reviewId,
          number: 3,
          status: 'needs-you',
          reply: designReply
        }
      ],
      feedback: [review],
      headSha: pushedSha,
      myLogin
    })

    assert.deepEqual(actions, [
      {
        review,
        body: [
          `🤖 @${reviewerLogin}, on your review:`,
          '',
          `1. Fixed in \`${pushedSha.slice(0, 7)}\`: ${fixedReply}`,
          '2. QC covers it.',
          `3. ${needsYourDecision} ${designReply}`,
          '',
          feedbackMarker(reviewId)
        ].join('\n'),
        fixed: true,
        outcomes: ['fixed', 'answered', 'flagged'],
        flagged: [`${reviewerLogin}'s point 3`]
      }
    ])
    assert.deepEqual(needsYou, [
      { where: `${reviewerLogin}'s point 3`, reply: designReply }
    ])
  })

  it('answers a comment with no numbered headings as a whole, linking to it', () => {
    const comment = {
      ...feedbackItem({ id: 'C1', findings: [1] }),
      kind: 'comment',
      url: commentUrl
    }
    const { actions, needsYou } = feedbackActions({
      decisions: [
        { review: 'C1', number: 1, status: 'needs-you', reply: designReply }
      ],
      feedback: [comment],
      headSha: pushedSha,
      myLogin
    })

    assert.equal(
      actions[0].body,
      [
        `🤖 @${reviewerLogin}, on [your comment](${comment.url}):`,
        '',
        `${needsYourDecision} ${designReply}`,
        '',
        feedbackMarker('C1')
      ].join('\n')
    )
    assert.deepEqual(needsYou, [
      { where: `${reviewerLogin}'s comment`, reply: designReply }
    ])
  })

  it('leaves a finding with no decision for you', () => {
    const { needsYou } = feedbackActions({
      decisions: [],
      feedback: [feedbackItem({ findings: [1] })],
      headSha: pushedSha,
      myLogin
    })

    assert.match(needsYou[0].reply, /No decision/)
  })
})

describe('decisionsWaiting', () => {
  const flaggedThread = ({ isResolved = false, lastAuthor = myLogin } = {}) => {
    const thread = reviewThread({
      id: 'T1',
      authors: [reviewerLogin, myLogin],
      isResolved
    })
    thread.comments[1].body = `🤖 ${needsYourDecision} Rename it?`
    if (lastAuthor !== myLogin) {
      thread.comments.push({ ...thread.comments[0], author: lastAuthor })
    }
    return thread
  }
  const answerUrl = commentUrl
  const answeredReview = (status) => ({
    ...feedbackItem({ findings: [1, 2], status }),
    answerUrl,
    answer: [
      `🤖 @${reviewerLogin}, on your review:`,
      '',
      `1. Fixed in \`${pushedSha.slice(0, 7)}\`: ${fixedReply}`,
      `2. ${needsYourDecision} ${designReply}`
    ].join('\n')
  })

  it('lists a thread whose last word is the reply tagging you, and the points tagging you in an answer to a review', () => {
    assert.deepEqual(
      decisionsWaiting({
        prUrl: pullRequest.url,
        threads: [flaggedThread()],
        feedback: [answeredReview('replied')],
        myLogin
      }),
      [
        {
          where: `${blockerFinding.file}:${blockerFinding.line}`,
          reply: 'Rename it?',
          url: `${pullRequest.url}#discussion_r${flaggedThread().comments[1].databaseId}`
        },
        {
          where: `${reviewerLogin}'s point 2`,
          reply: designReply,
          url: answerUrl
        }
      ]
    )
  })

  it('drops one once the thread is resolved or answered, or the reviewer approves', () => {
    assert.deepEqual(
      decisionsWaiting({
        prUrl: pullRequest.url,
        threads: [
          flaggedThread({ isResolved: true }),
          flaggedThread({ lastAuthor: reviewerLogin })
        ],
        feedback: [answeredReview('settled')],
        myLogin
      }),
      []
    )
  })
})

describe('commentsStatus', () => {
  it("counts each finding in a review's summary as a comment", () => {
    const incoming = {
      total: 2,
      resolved: 1,
      unanswered: [reviewThread({ id: 'T1', authors: [otherReviewerLogin] })],
      from: [otherReviewerLogin],
      replied: 0,
      repliedFrom: []
    }

    assert.deepEqual(
      commentsStatus({
        incoming,
        feedback: [
          feedbackItem({ findings: [1, 2, 3] }),
          feedbackItem({
            id: 'R2',
            reviewer: 'carol',
            findings: [1],
            status: 'replied'
          }),
          feedbackItem({
            id: 'R3',
            reviewer: fourthReviewerLogin,
            findings: [1, 2],
            status: 'settled'
          })
        ]
      }),
      {
        total: 8,
        resolved: 3,
        unanswered: 4,
        from: [otherReviewerLogin, reviewerLogin],
        replied: 1,
        repliedFrom: ['carol']
      }
    )
  })
})

describe('addressedMessage', () => {
  const message = (mentions) =>
    addressedMessage({
      pr: pullRequest,
      mentions,
      done: { fixed: 2, answered: 1, skipped: 0 },
      headSha: pushedSha,
      pushed: true
    })

  it('links the PR, names the commit and tags the reviewers', () => {
    assert.equal(
      message([{ text: '<@U1>' }, { text: '<@U2>' }]),
      `Comments on <${pullRequest.url}|nrf-frontend#412> addressed in \`bbbbbbb\` (2 fixed, 1 answered). <@U1> <@U2> ready for another look.`
    )
  })

  it("names anyone it can't tag, and asks them to set their GitHub name", () => {
    const text = message([
      { text: '<@U1>' },
      { text: 'bob-gh', unmatched: true }
    ])

    assert.match(text, /<@U1> bob-gh ready for another look\./)
    assert.match(
      text,
      /Couldn't tag bob-gh: set the name on your GitHub profile to your Slack name/
    )
  })
})

describe('decisionsMessage', () => {
  it('tags you with the comments left for you', () => {
    const text = decisionsMessage({
      pr: pullRequest,
      owner: { text: '<@ME>' },
      needsYou: [
        { where: 'src/a.js:3', reply: 'Rename it?' },
        { where: `${reviewerLogin}'s point 2`, reply: designReply }
      ]
    })

    assert.equal(
      text,
      [
        `<@ME>: 2 comments need your decision on <${pullRequest.url}|nrf-frontend#412>:`,
        '• src/a.js:3: Rename it?',
        `• ${reviewerLogin}'s point 2: ${designReply}`
      ].join('\n')
    )
  })

  it('links each comment to the reply tagging you', () => {
    const text = decisionsMessage({
      pr: pullRequest,
      owner: { text: '<@ME>' },
      needsYou: [{ where: 'src/a.js:3', reply: 'Rename it?', url: commentUrl }]
    })

    assert.match(
      text,
      new RegExp(`• <${commentUrl}\\|src/a.js:3>: Rename it\\?$`)
    )
  })
})

describe('mergeNudge', () => {
  const pending = ({ fixed, answered = 0, pushed = true, reviewers }) => ({
    done: { fixed, answered, flagged: 0, skipped: 0 },
    headSha: pushed ? pushedSha : headSha,
    pushed,
    reviewers
  })

  it("adds a run's replies to those held back, keeping the last commit pushed", () => {
    const earlier = mergeNudge({
      pending: pending({ fixed: 2, reviewers: [reviewerLogin] })
    })

    assert.deepEqual(
      mergeNudge({
        earlier,
        pending: pending({
          fixed: 0,
          answered: 1,
          pushed: false,
          reviewers: [otherReviewerLogin]
        })
      }),
      {
        reviewers: [reviewerLogin, otherReviewerLogin],
        done: { fixed: 2, answered: 1 },
        headSha: pushedSha,
        pushed: true
      }
    )
  })

  it('keeps what was held back when a run answered nothing', () => {
    const earlier = mergeNudge({
      pending: pending({ fixed: 1, reviewers: [reviewerLogin] })
    })

    assert.equal(
      mergeNudge({ earlier, pending: pending({ fixed: 0, reviewers: [] }) }),
      earlier
    )
  })
})

describe('createOwnPullRequests', () => {
  const view = {
    headSha,
    branch: branchName,
    baseBranch: 'main',
    isFromFork: false,
    reviewDecision: 'REVIEW_REQUIRED',
    mergeStateStatus: 'BLOCKED'
  }

  const uncommittedReason = 'it has uncommitted changes'
  const addressTask = 'address comments'

  const setUp = ({
    threads = [reviewThread({ id: 'T1', authors: [reviewerLogin] })],
    decisions = [{ id: 'T1', status: 'fixed', reply: 'Passed the error.' }],
    findingDecisions = [],
    pushed = pushedSha,
    pullRequestView = view,
    autoAddress = false,
    replyInThread = mock.fn(async () => {}),
    sonarIssues = [sonarIssue],
    serviceErrors = '',
    fixResult = {
      summary: 'Used a Set.',
      fixed: [sonarIssue.key],
      notFixed: []
    },
    updateBranch = async () => {},
    conflicts = [],
    markers = [],
    resolved = { summary: 'Kept both changes.', resolved: true }
  } = {}) => {
    const jobs = createJobStore({ reports: [] })
    const job = jobs.add({
      ...prDetails,
      author: myLogin,
      messageTs,
      threadTs: parentTs,
      status: 'yours'
    })
    const { tasks, enqueue } = heldQueue()
    const github = {
      fetchThreads: mock.fn(async () => threads),
      fetchPullRequest: mock.fn(async () => pullRequestView),
      replyToThread: mock.fn(async () => {}),
      commentOnPullRequest: mock.fn(async () => {}),
      canPush: mock.fn(async ({ login }) => login !== strangerLogin),
      updateBranch: mock.fn(updateBranch),
      addDependsOn: mock.fn(async () => {}),
      rerunJob: mock.fn(async () => {})
    }
    const workspace = {
      checkOutBranch: mock.fn(async () => ({
        path: frontendPath,
        headSha,
        githubSha: headSha,
        localCommits: 0
      })),
      pushBranch: mock.fn(async () => pushed),
      mergeBase: mock.fn(async () => ({ conflicts, baseSha: mainSha })),
      conflictMarkers: mock.fn(async () => markers),
      finishRun: mock.fn(async () => {}),
      isWorktreeSettled: mock.fn(async () => true)
    }
    const resolve = mock.fn(async () => resolved)
    const address = mock.fn(async () => ({
      summary: 'Passed the error; lint and tests pass.',
      threads: decisions,
      findings: findingDecisions
    }))
    const checks = {
      fetchIssues: mock.fn(async () => sonarIssues),
      fetchLog: mock.fn(async () => failedLog),
      fetchServiceErrors: mock.fn(async () => serviceErrors),
      fix: mock.fn(async () => fixResult)
    }
    const settings = { autoAddress }
    const own = createOwnPullRequests({
      jobs,
      slack: { replyInThread },
      people: { mention: async (login) => ({ text: `@${login}` }) },
      settings,
      logger: silentLogger,
      myLogin,
      pathOf: async (pr) => repoPaths.get(pr.repo),
      enqueue,
      github,
      workspace,
      address,
      checks,
      resolve
    })
    const runQueued = async () => {
      while (tasks.length > 0) {
        await tasks.shift()()
      }
    }
    return {
      jobs,
      job,
      own,
      settings,
      github,
      workspace,
      address,
      checks,
      resolve,
      runQueued
    }
  }

  it("records the comments' state on refresh, without addressing them when auto-address is off", async () => {
    const { jobs, job, own, address, runQueued } = setUp()

    await own.refresh({ job, view })
    await runQueued()

    assert.deepEqual(jobs.get(job.id).own, {
      headSha,
      total: 1,
      resolved: 0,
      unanswered: 1,
      waiting: 1,
      from: [reviewerLogin],
      replied: 0,
      repliedFrom: [],
      needsYou: [],
      readyToMerge: false
    })
    assert.equal(address.mock.callCount(), 0)
  })

  it('flags a PR ready to merge once approved with every thread resolved', async () => {
    const { jobs, job, own } = setUp({
      threads: [
        reviewThread({ id: 'T1', authors: [reviewerLogin], isResolved: true })
      ]
    })

    await own.refresh({
      job,
      view: {
        ...view,
        reviewDecision: 'APPROVED',
        mergeStateStatus: 'CLEAN',
        checks: passingChecks
      }
    })

    assert.equal(jobs.get(job.id).own.readyToMerge, true)
  })

  it("flags a PR ready to merge once approved with threads you've replied to still open", async () => {
    const { jobs, job, own } = setUp({
      threads: [reviewThread({ id: 'T1', authors: [reviewerLogin, myLogin] })]
    })

    await own.refresh({
      job,
      view: {
        ...view,
        reviewDecision: 'APPROVED',
        mergeStateStatus: 'CLEAN',
        checks: passingChecks
      }
    })

    assert.equal(jobs.get(job.id).own.readyToMerge, true)
  })

  it('shows each step the agent takes while addressing, then clears it', async () => {
    const { jobs, job, own, address, runQueued } = setUp({ autoAddress: true })
    const seen = []
    address.mock.mockImplementation(async ({ onStep }) => {
      onStep('Editing src/server/index.js')
      seen.push(jobs.get(job.id).progress)
      return { summary: 'Done.', threads: [], findings: [] }
    })

    await own.refresh({ job, view })
    await runQueued()

    assert.equal(seen[0].step, 'Editing src/server/index.js')
    assert.ok(seen[0].since)
    assert.equal(jobs.get(job.id).progress, undefined)
  })

  it("notes the stash holding a stopped run's changes, set aside so it starts again", async () => {
    const stash = 'pr-review: address comments, stopped part way (started then)'
    const { jobs, job, own, workspace, runQueued } = setUp({
      autoAddress: true
    })
    workspace.checkOutBranch.mock.mockImplementation(async () => ({
      path: frontendPath,
      headSha,
      githubSha: headSha,
      localCommits: 0,
      setAsideRun: stash
    }))

    await own.refresh({ job, view })
    await runQueued()

    assert.equal(jobs.get(job.id).setAsideRun, stash)
    assert.equal(workspace.finishRun.mock.callCount(), 1)
  })

  it("doesn't auto-address again on the same commit once the worktree needs you", async () => {
    const { jobs, job, own, workspace, address, runQueued } = setUp({
      autoAddress: true
    })
    workspace.checkOutBranch.mock.mockImplementation(async () => {
      throw new WorktreeNeedsYou({
        worktree: '.worktrees/frontend-412',
        reason: uncommittedReason
      })
    })

    await own.refresh({ job, view })
    await runQueued()
    await own.refresh({ job: jobs.get(job.id), view })
    await runQueued()

    assert.equal(workspace.checkOutBranch.mock.callCount(), 1)
    assert.ok(jobs.get(job.id).stuckWorktree)
    assert.equal(address.mock.callCount(), 0)
  })

  describe('once a worktree that needs you is dealt with', () => {
    /**
     * @param {{ settled?: boolean, isWorktreeSettled?: () => Promise<boolean>, runAt?: string }} [options] - Whether everything in the worktree is on GitHub, or how that's checked, and the PR's head when the run starts
     * @returns {Promise<{ stuckAt: (head: string) => Promise<unknown>, runs: () => number }>} A PR whose run got stuck: what it says once refreshed at a head commit, and how many runs there have been
     */
    const setUpStuck = async ({
      settled = true,
      isWorktreeSettled = async () => settled,
      runAt = headSha
    } = {}) => {
      const { jobs, job, own, github, workspace, runQueued } = setUp({
        autoAddress: true
      })
      workspace.isWorktreeSettled.mock.mockImplementation(isWorktreeSettled)
      workspace.checkOutBranch.mock.mockImplementation(async () => {
        throw new WorktreeNeedsYou({
          worktree: '.worktrees/frontend-412',
          reason: uncommittedReason
        })
      })
      await own.refresh({ job, view })
      const runView = { ...view, headSha: runAt }
      github.fetchPullRequest.mock.mockImplementation(async () => runView)
      await runQueued()
      const stuckAt = async (head) => {
        await own.refresh({
          job: jobs.get(job.id),
          view: { ...view, headSha: head },
          threads: []
        })
        return jobs.get(job.id).stuckWorktree
      }
      return { stuckAt, runs: () => workspace.checkOutBranch.mock.callCount() }
    }

    it('stops saying so when the PR has a new commit and nothing is left in it', async () => {
      const { stuckAt } = await setUpStuck()

      assert.equal(await stuckAt(pushedSha), undefined)
    })

    it('keeps saying so while the worktree still holds work', async () => {
      const { stuckAt } = await setUpStuck({ settled: false })

      assert.ok(await stuckAt(pushedSha))
    })

    it('keeps saying so on the commit the run got stuck on, though the PR moved before it started', async () => {
      const { stuckAt, runs } = await setUpStuck({ runAt: pushedSha })

      assert.ok(await stuckAt(pushedSha))
      assert.equal(runs(), 1)
    })

    it("keeps saying so if it can't tell", async () => {
      const { stuckAt } = await setUpStuck({
        isWorktreeSettled: async () => {
          throw new Error('offline')
        }
      })

      assert.ok(await stuckAt(pushedSha))
    })
  })

  it('addresses, pushes, replies and tells the reviewers in Slack', async () => {
    const replyInThread = mock.fn(async () => {})
    const { jobs, job, own, github, workspace, runQueued } = setUp({
      autoAddress: true,
      replyInThread
    })

    await own.refresh({ job, view })
    await runQueued()

    assert.deepEqual(workspace.checkOutBranch.mock.calls[0].arguments[0], {
      pr: pullRequest,
      repoPath: frontendPath,
      branch: branchName,
      task: addressTask
    })
    assert.deepEqual(workspace.pushBranch.mock.calls[0].arguments[0], {
      path: frontendPath,
      branch: branchName,
      startSha: headSha,
      githubSha: headSha
    })
    assert.equal(
      github.replyToThread.mock.calls[0].arguments[0].body,
      '🤖 Fixed in `bbbbbbb`: Passed the error.'
    )
    const { threadTs, text } = replyInThread.mock.calls[0].arguments[0]
    assert.equal(threadTs, parentTs)
    assert.match(text, /@alice ready for another look/)
    const updated = jobs.get(job.id)
    assert.equal(updated.pendingAddress, undefined)
    assert.equal(updated.lastAddress.fixed, 1)
    assert.deepEqual(updated.handledComments, [10])
  })

  it("addresses a review's findings, answers them in one comment, and tags only you in Slack while some are left for you", async () => {
    const replyInThread = mock.fn(async () => {})
    const withReview = {
      ...view,
      feedback: [feedbackItem({ findings: [1, 2] })]
    }
    const { jobs, job, own, github, address, runQueued } = setUp({
      autoAddress: true,
      replyInThread,
      threads: [],
      pullRequestView: withReview,
      findingDecisions: [
        { review: reviewId, number: 1, status: 'fixed', reply: fixedReply },
        {
          review: reviewId,
          number: 2,
          status: 'needs-you',
          reply: designReply
        }
      ]
    })

    await own.refresh({ job, view: withReview })
    assert.equal(jobs.get(job.id).own.unanswered, 2)
    await runQueued()

    assert.deepEqual(
      address.mock.calls[0].arguments[0].reviews,
      withReview.feedback
    )
    assert.equal(
      github.commentOnPullRequest.mock.calls[0].arguments[0].body,
      [
        `🤖 @${reviewerLogin}, on your review:`,
        '',
        `1. Fixed in \`${pushedSha.slice(0, 7)}\`: ${fixedReply}`,
        `2. ${needsYourDecision} ${designReply}`,
        '',
        feedbackMarker(reviewId)
      ].join('\n')
    )
    assert.equal(replyInThread.mock.callCount(), 1)
    assert.equal(
      replyInThread.mock.calls[0].arguments[0].text,
      `@${myLogin}: 1 comment needs your decision on <${pullRequest.url}|nrf-frontend#412>:\n• ${reviewerLogin}'s point 2: ${designReply}`
    )
    const updated = jobs.get(job.id)
    assert.deepEqual(updated.handledReviews, [reviewId])
    assert.equal(updated.lastAddress.fixed, 1)
    assert.equal(updated.lastAddress.needsYou.length, 1)
    assert.deepEqual(updated.reviewNudge.reviewers, [reviewerLogin])
  })

  it('tells the reviewers once nothing is waiting for your decision', async () => {
    const replyInThread = mock.fn(async () => {})
    const withReview = {
      ...view,
      feedback: [feedbackItem({ findings: [1, 2] })]
    }
    const { jobs, job, own, runQueued } = setUp({
      autoAddress: true,
      replyInThread,
      threads: [],
      pullRequestView: withReview,
      findingDecisions: [
        { review: reviewId, number: 1, status: 'fixed', reply: fixedReply },
        {
          review: reviewId,
          number: 2,
          status: 'needs-you',
          reply: designReply
        }
      ]
    })
    await own.refresh({ job, view: withReview })
    await runQueued()

    await own.refresh({ job: jobs.get(job.id), view })

    assert.equal(replyInThread.mock.callCount(), 2)
    assert.equal(
      replyInThread.mock.calls[1].arguments[0].text,
      `Comments on <${pullRequest.url}|nrf-frontend#412> addressed in \`${pushedSha.slice(0, 7)}\` (1 fixed). @${reviewerLogin} ready for another look.`
    )
    assert.equal(jobs.get(job.id).reviewNudge, undefined)
  })

  describe("when the PR's Slack message hasn't been found yet", () => {
    const waitingReply = `🤖 ${needsYourDecision} ${designReply}`
    const decisions = [
      { id: 'T1', status: 'fixed', reply: fixedReply },
      { id: 'T2', status: 'needs-you', reply: designReply }
    ]
    const threads = [
      reviewThread({ id: 'T1', authors: [reviewerLogin] }),
      reviewThread({ id: 'T2', authors: [reviewerLogin] })
    ]
    const waitingThread = () => {
      const thread = reviewThread({
        id: 'T2',
        authors: [reviewerLogin, myLogin]
      })
      thread.comments[1].body = waitingReply
      return thread
    }
    const addressUnlinked = async (replyInThread) => {
      const context = setUp({ replyInThread, threads, decisions })
      const { jobs, job, own, runQueued } = context
      jobs.update({ id: job.id, messageTs: undefined, threadTs: undefined })
      own.queueAddress({ id: job.id, headSha })
      await runQueued()
      return context
    }

    it('holds back both messages, then sends each once the PR is linked', async () => {
      const replyInThread = mock.fn(async () => {})
      const { jobs, job, own } = await addressUnlinked(replyInThread)
      await own.refresh({ job, view, threads: [waitingThread()] })
      assert.equal(replyInThread.mock.callCount(), 0)

      jobs.update({ id: job.id, messageTs, threadTs: parentTs })
      await own.refresh({ job, view, threads: [waitingThread()] })
      await own.refresh({ job, view, threads: [waitingThread()] })

      assert.equal(replyInThread.mock.callCount(), 1)
      const [toYou] = replyInThread.mock.calls[0].arguments
      assert.equal(toYou.threadTs, parentTs)
      assert.ok(toYou.text.includes('1 comment needs your decision'))

      await own.refresh({ job, view, threads: [] })

      assert.equal(replyInThread.mock.callCount(), 2)
      const [toReviewers] = replyInThread.mock.calls[1].arguments
      assert.equal(toReviewers.threadTs, parentTs)
      assert.match(toReviewers.text, /1 fixed.*ready for another look/)
    })

    it('tells only the reviewers if you decided before the PR was linked', async () => {
      const replyInThread = mock.fn(async () => {})
      const { jobs, job, own } = await addressUnlinked(replyInThread)

      jobs.update({ id: job.id, messageTs, threadTs: parentTs })
      await own.refresh({ job, view, threads: [] })

      assert.equal(replyInThread.mock.callCount(), 1)
      assert.match(
        replyInThread.mock.calls[0].arguments[0].text,
        /ready for another look/
      )
    })

    it('tries again to tell you when Slack fails', async () => {
      const replyInThread = mock.fn(async () => {})
      const { jobs, job, own } = await addressUnlinked(replyInThread)
      replyInThread.mock.mockImplementationOnce(async () => {
        throw slackScopeError()
      })

      jobs.update({ id: job.id, messageTs, threadTs: parentTs })
      await own.refresh({ job, view, threads: [waitingThread()] })
      await own.refresh({ job, view, threads: [waitingThread()] })

      assert.equal(replyInThread.mock.callCount(), 2)
      assert.equal(jobs.get(job.id).decisionsUntold, undefined)
    })
  })

  it('tags you in Slack when every comment is left for you', async () => {
    const replyInThread = mock.fn(async () => {})
    const { job, own, github, runQueued } = setUp({
      autoAddress: true,
      replyInThread,
      decisions: [{ id: 'T1', status: 'needs-you', reply: 'Your call' }],
      pushed: headSha
    })

    await own.refresh({ job, view })
    await runQueued()

    assert.equal(
      github.replyToThread.mock.calls[0].arguments[0].body,
      `🤖 ${needsYourDecision} Your call`
    )
    const { text } = replyInThread.mock.calls[0].arguments[0]
    assert.doesNotMatch(text, /ready for another look/)
    assert.ok(text.includes(`@${myLogin}: 1 comment needs your decision`))
  })

  it('links each of two comments left for you on one line to its own reply', async () => {
    const replyInThread = mock.fn(async () => {})
    const { job, own, github, runQueued } = setUp({
      autoAddress: true,
      replyInThread,
      threads: [
        reviewThread({ id: 'T1', authors: [reviewerLogin] }),
        reviewThread({ id: 'T2', authors: [reviewerLogin] })
      ],
      decisions: [
        { id: 'T1', status: 'needs-you', reply: 'First' },
        { id: 'T2', status: 'needs-you', reply: 'Second' }
      ],
      pushed: headSha
    })
    github.replyToThread.mock.mockImplementation(
      async ({ thread }) => `${pullRequest.url}#reply-${thread.id}`
    )

    await own.refresh({ job, view })
    await runQueued()

    const { text } = replyInThread.mock.calls[0].arguments[0]
    const where = `${blockerFinding.file}:${blockerFinding.line}`
    assert.ok(text.includes(`<${pullRequest.url}#reply-T1|${where}>: First`))
    assert.ok(text.includes(`<${pullRequest.url}#reply-T2|${where}>: Second`))
  })

  it('links you in Slack to the reply on each comment left for you', async () => {
    const replyInThread = mock.fn(async () => {})
    const { job, own, github, runQueued } = setUp({
      autoAddress: true,
      replyInThread,
      decisions: [{ id: 'T1', status: 'needs-you', reply: 'Your call' }],
      pushed: headSha
    })
    github.replyToThread.mock.mockImplementation(async () => commentUrl)

    await own.refresh({ job, view })
    await runQueued()

    assert.ok(
      replyInThread.mock.calls[0].arguments[0].text.includes(`<${commentUrl}|`)
    )
  })

  it("doesn't flag a PR ready to merge while a review's findings aren't settled", async () => {
    const approved = {
      ...view,
      reviewDecision: 'APPROVED',
      mergeStateStatus: 'CLEAN',
      checks: passingChecks,
      feedback: [feedbackItem({ status: 'replied' })]
    }
    const { jobs, job, own } = setUp({ threads: [] })

    await own.refresh({ job, view: approved })

    assert.equal(jobs.get(job.id).own.readyToMerge, false)
  })

  it('flags a PR ready to merge once a conversation comment is answered', async () => {
    const approved = {
      ...view,
      reviewDecision: 'APPROVED',
      mergeStateStatus: 'CLEAN',
      checks: passingChecks,
      feedback: [
        {
          ...feedbackItem({ id: 'C1', findings: [1], status: 'replied' }),
          kind: 'comment'
        }
      ]
    }
    const { jobs, job, own } = setUp({ threads: [] })

    await own.refresh({ job, view: approved })

    assert.equal(jobs.get(job.id).own.readyToMerge, true)
  })

  it('acts on your decision on feedback it already answered, replying on the points you decided', async () => {
    const decided = {
      ...feedbackItem({ findings: [1, 2] }),
      decision: 'Use the catchment boundary.',
      decisionId: 'C9',
      decided: [2]
    }
    const withDecision = { ...view, feedback: [decided] }
    const { jobs, job, own, github, address, runQueued } = setUp({
      autoAddress: true,
      threads: [],
      pullRequestView: withDecision,
      findingDecisions: [
        { review: reviewId, number: 2, status: 'fixed', reply: fixedReply }
      ]
    })
    jobs.update({ id: job.id, handledReviews: [reviewId] })

    await own.refresh({ job: jobs.get(job.id), view: withDecision })
    await runQueued()

    assert.deepEqual(address.mock.calls[0].arguments[0].reviews, [decided])
    assert.equal(
      github.commentOnPullRequest.mock.calls[0].arguments[0].body,
      [
        `🤖 @${reviewerLogin}, on your review:`,
        '',
        `2. Fixed in \`${pushedSha.slice(0, 7)}\`: ${fixedReply}`,
        '',
        feedbackMarker(reviewId)
      ].join('\n')
    )
    assert.deepEqual(jobs.get(job.id).handledReviews, [
      reviewId,
      `${reviewId}@C9`
    ])
  })

  it("keeps the reviewers' nudge to try again when Slack fails", async () => {
    const replyInThread = mock.fn(async () => {
      throw new Error('ratelimited')
    })
    const { jobs, job, own } = setUp({ replyInThread, threads: [] })
    const nudge = {
      reviewers: [reviewerLogin],
      done: { fixed: 1, answered: 0 },
      headSha: pushedSha,
      pushed: true
    }
    jobs.update({ id: job.id, reviewNudge: nudge })

    await own.refresh({ job: jobs.get(job.id), view })

    assert.equal(replyInThread.mock.callCount(), 1)
    assert.deepEqual(jobs.get(job.id).reviewNudge, nudge)
  })

  it("doesn't address a review from outside the team", async () => {
    const withReview = {
      ...view,
      feedback: [feedbackItem({ reviewer: strangerLogin })]
    }
    const { job, own, address, runQueued } = setUp({
      autoAddress: true,
      threads: [],
      pullRequestView: withReview
    })

    await own.refresh({ job, view: withReview })
    await runQueued()

    assert.equal(address.mock.callCount(), 0)
  })

  it('never addresses comments from outside the team', async () => {
    const { job, own, address, runQueued } = setUp({
      autoAddress: true,
      threads: [
        reviewThread({ id: 'T1', authors: [reviewerLogin, strangerLogin] })
      ]
    })

    await own.refresh({ job, view })
    own.queueAddress({ id: job.id })
    await runQueued()

    assert.equal(address.mock.callCount(), 0)
  })

  it("doesn't address a thread again once it's been handled", async () => {
    const { job, own, address, runQueued } = setUp({
      autoAddress: true,
      decisions: [{ id: 'T1', status: 'needs-you', reply: 'Your call' }],
      pushed: headSha
    })

    await own.refresh({ job, view })
    await runQueued()
    await own.refresh({ job, view })
    await runQueued()

    assert.equal(address.mock.callCount(), 1)
  })

  it('posts nothing if the agent says it fixed a thread but made no commit', async () => {
    const { jobs, job, own, github, runQueued } = setUp({ pushed: headSha })

    own.queueAddress({ id: job.id, headSha })
    await runQueued()

    assert.equal(github.replyToThread.mock.callCount(), 0)
    assert.match(jobs.get(job.id).addressError, /no commit/)
  })

  it("doesn't retry automatically on the commit a manual run failed on", async () => {
    const { jobs, job, own, settings, address, runQueued } = setUp({
      pushed: headSha
    })

    await own.refresh({ job, view })
    own.queueAddress({ id: job.id })
    await runQueued()
    settings.autoAddress = true
    await own.refresh({ job: jobs.get(job.id), view })
    await runQueued()

    assert.equal(address.mock.callCount(), 1)
  })

  it("doesn't queue a second run while one is queued", async () => {
    const { job, own, address, runQueued } = setUp({ autoAddress: true })

    await own.refresh({ job, view })
    await own.refresh({ job, view })
    await runQueued()

    assert.equal(address.mock.callCount(), 1)
  })

  describe('fixing failed checks', () => {
    const resolvedThreads = [
      reviewThread({ id: 'T1', authors: [reviewerLogin], isResolved: true })
    ]
    const failedView = {
      ...view,
      checks: {
        state: 'failing',
        failing: [staticChecks],
        pending: [],
        warnings: ['SonarCloud: 1 new issue'],
        sonar: { project: sonarProject, pullRequest: 1, issues: 1 },
        failedRuns: [{ name: staticChecks, jobId: 154203527654 }]
      }
    }
    const setUpFailed = (options = {}) =>
      setUp({
        autoAddress: true,
        threads: resolvedThreads,
        pullRequestView: failedView,
        ...options
      })

    it("gives the agent each failed job's log and SonarCloud's issues, then pushes", async () => {
      const { jobs, job, own, github, checks, workspace, runQueued } =
        setUpFailed()

      await own.refresh({ job, view: failedView })
      await runQueued()

      assert.equal(
        checks.fetchLog.mock.calls[0].arguments[0].jobId,
        154203527654
      )
      assert.equal(checks.fetchServiceErrors.mock.callCount(), 0)
      assert.deepEqual(
        checks.fix.mock.calls[0].arguments[0].problems.map(
          ({ id, source }) => ({
            id,
            source
          })
        ),
        [
          { id: staticChecks, source: 'check' },
          { id: sonarIssue.key, source: 'sonar' }
        ]
      )
      assert.equal(workspace.pushBranch.mock.callCount(), 1)
      assert.equal(github.replyToThread.mock.callCount(), 0)
      const { lastChecksFix, checksFixing } = jobs.get(job.id)
      assert.equal(checksFixing, undefined)
      assert.equal(lastChecksFix.fixed, 1)
      assert.equal(lastChecksFix.pushed, true)
      assert.equal(lastChecksFix.attempt, 1)
    })

    it('leaves them with auto-fix off', async () => {
      const { job, own, checks, runQueued } = setUpFailed({
        autoAddress: false
      })

      await own.refresh({ job, view: failedView })
      await runQueued()

      assert.equal(checks.fix.mock.callCount(), 0)
    })

    it("leaves a draft's, which can fail on purpose", async () => {
      const { job, own, checks, runQueued } = setUpFailed()

      await own.refresh({ job, view: { ...failedView, readyAt: null } })
      await runQueued()

      assert.equal(checks.fix.mock.callCount(), 0)
    })

    it('waits for every check to finish', async () => {
      const { job, own, checks, runQueued } = setUpFailed()
      const running = {
        ...failedView,
        checks: { ...failedView.checks, pending: [journeyTestsCheck] }
      }

      await own.refresh({ job, view: running })
      await runQueued()

      assert.equal(checks.fix.mock.callCount(), 0)
    })

    it('addresses comments first, and fixes checks on a later refresh', async () => {
      const { job, own, address, checks, runQueued } = setUpFailed({
        threads: [reviewThread({ id: 'T1', authors: [reviewerLogin] })]
      })

      await own.refresh({ job, view: failedView })
      await runQueued()

      assert.equal(address.mock.callCount(), 1)
      assert.equal(checks.fix.mock.callCount(), 0)
    })

    it('tries once per commit, and twice in a row at most on commits its fixes pushed', async () => {
      const { jobs, job, own, github, checks, workspace, runQueued } =
        setUpFailed()
      const secondPush = 'c'.repeat(40)
      const refreshAt = async ({ head, pushes }) => {
        github.fetchPullRequest.mock.mockImplementation(async () => ({
          ...failedView,
          headSha: head
        }))
        workspace.checkOutBranch.mock.mockImplementation(async () => ({
          path: frontendPath,
          headSha: head,
          githubSha: head,
          localCommits: 0
        }))
        workspace.pushBranch.mock.mockImplementation(async () => pushes)
        await own.refresh({
          job: jobs.get(job.id),
          view: { ...failedView, headSha: head }
        })
        await runQueued()
      }

      await refreshAt({ head: headSha, pushes: pushedSha })
      await refreshAt({ head: headSha, pushes: pushedSha })
      await refreshAt({ head: pushedSha, pushes: secondPush })
      await refreshAt({ head: secondPush, pushes: 'd'.repeat(40) })

      assert.equal(checks.fix.mock.callCount(), 2)
      assert.equal(jobs.get(job.id).lastChecksFix.attempt, 2)
    })

    describe('a SonarCloud analysis that failed to run', () => {
      const { checkId, scanJobId } = failedAnalysis
      const analysisView = ({ pending = [], ...changes } = {}) => ({
        ...view,
        checks: {
          state: 'failing',
          failing: [analysisFailed],
          pending,
          failedAnalysis: { ...failedAnalysis, ...changes }
        }
      })
      const setUpAnalysis = (options) => {
        const setup = setUpFailed(options)
        const refreshWith = (pullRequestView) =>
          setup.own.refresh({
            job: setup.jobs.get(setup.job.id),
            view: pullRequestView
          })
        const scanRerun = () => setup.jobs.get(setup.job.id).scanRerun
        return { ...setup, refreshWith, scanRerun }
      }

      it('re-runs the scan once, without a run of the agent', async () => {
        const { github, checks, runQueued, refreshWith, scanRerun } =
          setUpAnalysis()

        await refreshWith(analysisView())
        await refreshWith(analysisView())
        await runQueued()

        assert.deepEqual(
          github.rerunJob.mock.calls.map(({ arguments: [call] }) => call),
          [{ pr: pullRequest, jobId: scanJobId }]
        )
        assert.equal(checks.fix.mock.callCount(), 0)
        assert.equal(scanRerun().needsYou, undefined)
      })

      it('needs you when it fails again, linking to the newest job', async () => {
        const { github, refreshWith, scanRerun } = setUpAnalysis()

        await refreshWith(analysisView())
        await refreshWith(
          analysisView({ checkId: checkId + 1, scanJobId: scanJobId + 1 })
        )

        assert.equal(github.rerunJob.mock.callCount(), 1)
        assert.equal(scanRerun().needsYou, 'it failed again after a re-run')
        assert.equal(
          scanRerun().url,
          `https://github.com/DEFRA/nrf-frontend/runs/${scanJobId + 1}`
        )
      })

      it('needs you when the re-run gives no result in 30 minutes', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 0 })
        const { refreshWith, scanRerun } = setUpAnalysis()

        await refreshWith(analysisView())
        t.mock.timers.tick(31 * 60 * 1000)
        await refreshWith(analysisView())

        assert.equal(scanRerun().needsYou, 'a re-run gave no new result')
      })

      it('needs you when GitHub refuses the re-run', async () => {
        const { github, refreshWith, scanRerun } = setUpAnalysis()
        github.rerunJob.mock.mockImplementation(async () => {
          throw new Error('HTTP 403')
        })

        await refreshWith(analysisView())

        assert.equal(scanRerun().needsYou, 're-running it failed: HTTP 403')
      })

      it("needs you when the scan's job isn't known", async () => {
        const { github, refreshWith, scanRerun } = setUpAnalysis()

        await refreshWith(analysisView({ scanJobId: undefined }))

        assert.equal(github.rerunJob.mock.callCount(), 0)
        assert.equal(
          scanRerun().needsYou,
          "the CI job that runs the scan wasn't found"
        )
      })

      it('re-runs it again on a new commit', async () => {
        const { github, refreshWith } = setUpAnalysis()

        await refreshWith(analysisView())
        await refreshWith({ ...analysisView(), headSha: pushedSha })

        assert.equal(github.rerunJob.mock.callCount(), 2)
      })

      it('waits for running checks, and leaves it with auto-fix off', async () => {
        const running = setUpAnalysis()
        const off = setUpAnalysis({ autoAddress: false })

        await running.refreshWith(
          analysisView({ pending: [journeyTestsCheck] })
        )
        await off.refreshWith(analysisView())

        assert.equal(running.github.rerunJob.mock.callCount(), 0)
        assert.equal(off.github.rerunJob.mock.callCount(), 0)
      })
    })

    describe('journey tests that need another PR', () => {
      const journeyTests = journeyTestsCheck
      const backendPr = 'https://github.com/DEFRA/nrf-backend/pull/441'
      const journeyJobId = 7
      const journeyView = {
        ...failedView,
        checks: {
          state: 'failing',
          failing: [journeyTests],
          pending: [],
          failedRuns: [{ name: journeyTests, jobId: journeyJobId }]
        }
      }
      const setUpJourney = ({ dependsOn = [backendPr], ...options } = {}) => {
        const setup = setUpFailed({
          pullRequestView: journeyView,
          pushed: headSha,
          fixResult: {
            summary: 'The page needs the backend endpoint.',
            fixed: [journeyTests],
            notFixed: [],
            dependsOn
          },
          ...options
        })
        setup.jobs.add({
          ...prDetails,
          pr: {
            ...pullRequest,
            repo: backendRepo,
            number: 441,
            url: backendPr
          },
          author: myLogin,
          status: 'yours'
        })
        return setup
      }

      it("gives the agent the services' warnings and errors for the journey tests only", async () => {
        const rejected =
          'nrf-backend: WARN (7): "boundaryFilename" is not allowed'
        const { own, job, checks, runQueued } = setUpJourney({
          serviceErrors: rejected
        })

        await own.refresh({ job, view: journeyView })
        await runQueued()

        assert.deepEqual(checks.fetchServiceErrors.mock.calls[0].arguments[0], {
          pr: pullRequest,
          jobId: journeyJobId
        })
        assert.deepEqual(
          checks.fix.mock.calls[0].arguments[0].problems[0].details,
          { log: failedLog, serviceErrors: rejected }
        )
      })

      it("doesn't read the services' logs when CI failed while setting up", async () => {
        const { own, job, checks, runQueued } = setUpJourney()
        checks.fetchLog.mock.mockImplementation(async () => secondForkLog)

        await own.refresh({ job, view: journeyView })
        await runQueued()

        assert.equal(checks.fetchServiceErrors.mock.callCount(), 0)
      })

      it('adds a Depends-On for one of your open PRs, leaving that edit to run the tests again', async () => {
        const { jobs, job, own, github, checks, runQueued } = setUpJourney()

        await own.refresh({ job, view: journeyView })
        await runQueued()

        assert.deepEqual(
          checks.fix.mock.calls[0].arguments[0].related.map(({ url }) => url),
          [backendPr]
        )
        assert.deepEqual(github.addDependsOn.mock.calls[0].arguments[0], {
          pr: pullRequest,
          urls: [backendPr]
        })
        assert.equal(github.rerunJob.mock.callCount(), 0)
        const last = jobs.get(job.id).lastChecksFix
        assert.deepEqual(last.dependsOnAdded, [backendPr])
        assert.equal(jobs.get(job.id).checksFixError, undefined)
      })

      it("never adds a PR it wasn't offered", async () => {
        const { job, own, github, runQueued } = setUpJourney({
          dependsOn: ['https://github.com/someone/else/pull/1']
        })

        await own.refresh({ job, view: journeyView })
        await runQueued()

        assert.equal(github.addDependsOn.mock.callCount(), 0)
      })

      it('never adds a PR outside the running services and journey tests, such as an nrf-library one', async () => {
        const libraryPr = 'https://github.com/DEFRA/nrf-library/pull/42'
        const { jobs, job, own, github, checks, runQueued } = setUpJourney({
          dependsOn: [libraryPr]
        })
        jobs.add({
          ...prDetails,
          pr: {
            ...pullRequest,
            repo: libraryRepo,
            number: 42,
            url: libraryPr
          },
          author: myLogin,
          status: 'yours'
        })

        await own.refresh({ job, view: journeyView })
        await runQueued()

        assert.ok(
          checks.fix.mock.calls[0].arguments[0].related.some(
            ({ url }) => url === libraryPr
          )
        )
        assert.equal(github.addDependsOn.mock.callCount(), 0)
      })

      it('never adds a second PR from a repo the PR already depends on one in', async () => {
        const { job, own, github, runQueued } = setUpJourney({
          pullRequestView: {
            ...journeyView,
            dependsOn: ['https://github.com/DEFRA/nrf-backend/pull/440']
          }
        })

        await own.refresh({ job, view: journeyView })
        await runQueued()

        assert.equal(github.addDependsOn.mock.callCount(), 0)
      })

      it('leaves a CI setup failure with its reason, without a run of the agent', async () => {
        const { jobs, job, own, checks, workspace, runQueued } = setUpJourney()
        checks.fetchLog.mock.mockImplementation(async () => secondForkLog)

        await own.refresh({ job, view: journeyView })
        await runQueued()

        assert.equal(checks.fix.mock.callCount(), 0)
        assert.equal(workspace.checkOutBranch.mock.callCount(), 0)
        const [left] = jobs.get(job.id).lastChecksFix.notFixed
        assert.equal(left.what, journeyTests)
        assert.match(left.reason, /same repo/)
      })

      it('re-runs failed journey tests once a PR they depend on moves, and only once', async () => {
        const { jobs, job, own, github, checks, runQueued } = setUpJourney()
        checks.fetchLog.mock.mockImplementation(async () => secondForkLog)
        const dependedOn = { ...journeyView, dependsOn: [backendPr] }
        const backend = jobs.list().find(({ pr }) => pr.url === backendPr)
        const moveBackendTo = (sha) =>
          jobs.update({ id: backend.id, own: { ...backend.own, headSha: sha } })
        const refreshNow = async () => {
          await own.refresh({ job: jobs.get(job.id), view: dependedOn })
          await runQueued()
        }

        moveBackendTo(headSha)
        await refreshNow()
        await refreshNow()
        assert.equal(github.rerunJob.mock.callCount(), 0)

        moveBackendTo(pushedSha)
        await refreshNow()
        assert.equal(jobs.get(job.id).checksFixHead, undefined)
        await refreshNow()

        assert.deepEqual(
          github.rerunJob.mock.calls.map(({ arguments: [call] }) => call),
          [{ pr: pullRequest, jobId: journeyJobId }]
        )
      })

      it('re-runs failed journey tests once, at once, when a PR they depend on has a commit made after they finished', async () => {
        const { jobs, job, own, github, checks, runQueued } = setUpJourney()
        checks.fetchLog.mock.mockImplementation(async () => secondForkLog)
        const backend = jobs.list().find(({ pr }) => pr.url === backendPr)
        jobs.update({
          id: backend.id,
          own: { headSha: pushedSha, headCommittedAt }
        })
        const finishedEarlier = {
          ...journeyView,
          dependsOn: [backendPr],
          checks: {
            ...journeyView.checks,
            failedRuns: [
              {
                name: journeyTests,
                jobId: journeyJobId,
                completedAt: checksCompletedAt
              }
            ]
          }
        }

        await own.refresh({ job, view: finishedEarlier })
        await runQueued()
        await own.refresh({ job: jobs.get(job.id), view: finishedEarlier })
        await runQueued()

        assert.equal(github.rerunJob.mock.callCount(), 1)
      })
    })

    it('gives the agent only the problems that are not CI setup failures, and lists those with why', async () => {
      const { jobs, job, own, checks, runQueued } = setUpFailed()
      checks.fetchLog.mock.mockImplementation(async () => secondForkLog)

      await own.refresh({ job, view: failedView })
      await runQueued()

      assert.deepEqual(
        checks.fix.mock.calls[0].arguments[0].problems.map(({ id }) => id),
        [sonarIssue.key]
      )
      assert.deepEqual(
        jobs.get(job.id).lastChecksFix.notFixed.map(({ what }) => what),
        [staticChecks]
      )
    })

    it('lists the problems it left, with why', async () => {
      const { jobs, job, own, runQueued } = setUpFailed({
        pushed: headSha,
        fixResult: {
          summary: 'Left it.',
          fixed: [],
          notFixed: [
            { id: sonarIssue.key, reason: 'It would change behaviour.' }
          ]
        }
      })

      await own.refresh({ job, view: failedView })
      await runQueued()

      assert.deepEqual(jobs.get(job.id).lastChecksFix.notFixed, [
        {
          what: `SonarCloud: ${sonarIssue.file}:${sonarIssue.line}: ${sonarIssue.message}`,
          reason: 'It would change behaviour.'
        }
      ])
    })

    it('records a failure when the agent says it fixed one but made no commit', async () => {
      const { jobs, job, own, runQueued } = setUpFailed({ pushed: headSha })

      await own.refresh({ job, view: failedView })
      await runQueued()

      assert.match(jobs.get(job.id).checksFixError, /no commit/)
      assert.match(
        jobs.get(job.id).checksFixError,
        /The agent said it fixed some checks but made no commit\..*Used a Set\./
      )
    })

    it('says which Depends-On it asked for that the bridge refused, when that was all it did', async () => {
      const library = 'https://github.com/DEFRA/nrf-library/pull/12'
      const { jobs, job, own, runQueued } = setUpFailed({
        pushed: headSha,
        fixResult: {
          summary: 'Needs the library change.',
          fixed: [staticChecks],
          dependsOn: [library],
          notFixed: []
        }
      })

      await own.refresh({ job, view: failedView })
      await runQueued()

      assert.match(
        jobs.get(job.id).checksFixError,
        new RegExp(
          `asked for Depends-On ${library}, which the bridge only adds`
        )
      )
    })

    it("keeps the agent's summary when the worktree needs you, as it says why nothing was committed", async () => {
      const { jobs, job, own, workspace, runQueued } = setUpFailed()
      const worktree = `.worktrees/${frontendPath}-${pullRequest.number}`
      workspace.pushBranch.mock.mockImplementation(async () => {
        throw new WorktreeNeedsYou({
          worktree,
          reason: "The agent didn't commit its changes, so nothing was pushed"
        })
      })

      await own.refresh({ job, view: failedView })
      await runQueued()

      assert.equal(jobs.get(job.id).stuckWorktree.summary, 'Used a Set.')
      assert.equal(jobs.get(job.id).checksFixError, undefined)
    })
  })

  describe('bringing a PR up to date with main', () => {
    const resolvedThreads = [
      reviewThread({ id: 'T1', authors: [reviewerLogin], isResolved: true })
    ]
    const behind = { ...view, mergeStateStatus: 'BEHIND' }
    const conflicting = { ...view, mergeStateStatus: 'DIRTY' }
    const setUpBehind = ({ at = behind, ...options } = {}) =>
      setUp({
        autoAddress: true,
        threads: resolvedThreads,
        pullRequestView: at,
        ...options
      })

    it('has GitHub update a branch that is only behind', async () => {
      const { jobs, job, own, github, workspace, runQueued } = setUpBehind()

      await own.refresh({ job, view: behind })
      await runQueued()

      assert.deepEqual(github.updateBranch.mock.calls[0].arguments[0], {
        pr: pullRequest,
        headSha
      })
      assert.equal(workspace.checkOutBranch.mock.callCount(), 0)
      assert.equal(jobs.get(job.id).lastBranchUpdate.pushed, true)
    })

    it('merges locally when GitHub refuses, and pushes a clean merge', async () => {
      const { jobs, job, own, workspace, resolve, runQueued } = setUpBehind({
        updateBranch: async () => {
          throw new Error('HTTP 422: merge conflict')
        }
      })

      await own.refresh({ job, view: behind })
      await runQueued()

      assert.deepEqual(workspace.mergeBase.mock.calls[0].arguments[0], {
        path: frontendPath,
        base: 'main'
      })
      assert.equal(resolve.mock.callCount(), 0)
      assert.equal(
        workspace.pushBranch.mock.calls[0].arguments[0].baseSha,
        mainSha
      )
      assert.equal(jobs.get(job.id).lastBranchUpdate.headSha, pushedSha)
    })

    it("doesn't trust a stacked PR's base with script changes, as it's another PR's branch", async () => {
      const { job, own, workspace, runQueued } = setUpBehind({
        at: { ...behind, baseBranch: 'feature/parent' },
        updateBranch: async () => {
          throw new Error('HTTP 422: merge conflict')
        }
      })

      await own.refresh({
        job,
        view: { ...behind, baseBranch: 'feature/parent' }
      })
      await runQueued()

      assert.equal(
        workspace.pushBranch.mock.calls[0].arguments[0].baseSha,
        undefined
      )
    })

    it('has the agent resolve conflicts, then pushes the merge', async () => {
      const conflicts = ['src/server/auth/sign-out.js']
      const { jobs, job, own, github, resolve, workspace, runQueued } =
        setUpBehind({ at: conflicting, conflicts })

      await own.refresh({ job, view: conflicting })
      await runQueued()

      assert.equal(github.updateBranch.mock.callCount(), 0)
      assert.deepEqual(resolve.mock.calls[0].arguments[0].files, conflicts)
      assert.equal(workspace.pushBranch.mock.callCount(), 1)
      assert.deepEqual(jobs.get(job.id).lastBranchUpdate.conflicts, conflicts)
    })

    it("pushes nothing when the agent can't resolve the conflicts", async () => {
      const { jobs, job, own, workspace, runQueued } = setUpBehind({
        at: conflicting,
        conflicts: [conflictFile],
        resolved: { summary: 'Both rewrote the handler.', resolved: false }
      })

      await own.refresh({ job, view: conflicting })
      await runQueued()

      assert.equal(workspace.pushBranch.mock.callCount(), 0)
      const update = jobs.get(job.id).lastBranchUpdate
      assert.equal(update.pushed, false)
      assert.equal(update.summary, 'Both rewrote the handler.')
    })

    it('pushes nothing with conflict markers left in', async () => {
      const { jobs, job, own, workspace, runQueued } = setUpBehind({
        at: conflicting,
        conflicts: [conflictFile],
        markers: ['a.js:3']
      })

      await own.refresh({ job, view: conflicting })
      await runQueued()

      assert.equal(workspace.pushBranch.mock.callCount(), 0)
      assert.match(jobs.get(job.id).branchUpdateError, /a\.js:3/)
    })

    it('tries once per head commit, and only with auto-fix on', async () => {
      const { jobs, job, own, settings, github, runQueued } = setUpBehind({
        autoAddress: false
      })

      await own.refresh({ job, view: behind })
      settings.autoAddress = true
      await own.refresh({ job: jobs.get(job.id), view: behind })
      await runQueued()
      await own.refresh({ job: jobs.get(job.id), view: behind })
      await runQueued()

      assert.equal(github.updateBranch.mock.callCount(), 1)
    })
  })

  it('refuses to push to the base branch', async () => {
    const { jobs, job, own, workspace, runQueued } = setUp({
      pullRequestView: { ...view, branch: 'main' }
    })

    own.queueAddress({ id: job.id, headSha })
    await runQueued()

    assert.equal(workspace.checkOutBranch.mock.callCount(), 0)
    assert.match(jobs.get(job.id).addressError, /base branch/)
  })

  it("stops if the branch isn't at the PR's head", async () => {
    const { jobs, job, own, workspace, address, runQueued } = setUp()
    workspace.checkOutBranch.mock.mockImplementation(async () => ({
      path: frontendPath,
      headSha: pushedSha,
      githubSha: pushedSha,
      localCommits: 0
    }))

    own.queueAddress({ id: job.id, headSha })
    await runQueued()

    assert.equal(address.mock.callCount(), 0)
    assert.match(jobs.get(job.id).addressError, /PR's head/)
  })

  /**
   * @param {{ checkout: { headSha: string, localCommits: number, setAside?: import('../src/workspace.js').SetAside } } & Parameters<typeof setUp>[0]} options - What checking out the PR's branch finds, and setUp's options
   * @returns {ReturnType<typeof setUp>} setUp's result, with checkOutBranch returning that
   */
  const setUpCheckedOut = ({ checkout, ...options }) => {
    const setup = setUp(options)
    setup.workspace.checkOutBranch.mock.mockImplementation(async () => ({
      path: frontendPath,
      githubSha: headSha,
      ...checkout
    }))
    return setup
  }

  describe('with your commits not on GitHub rebased onto the PR head', () => {
    const localSha = 'd'.repeat(40)
    const setUpLocal = (options) =>
      setUpCheckedOut({
        checkout: { headSha: localSha, localCommits: 1 },
        ...options
      })

    it('builds on them, and flags them while nothing has been pushed', async () => {
      const { jobs, job, own, address, runQueued } = setUpLocal({
        decisions: [{ id: 'T1', status: 'answered', reply: 'It is.' }],
        pushed: localSha
      })

      own.queueAddress({ id: job.id, headSha })
      await runQueued()

      assert.equal(address.mock.calls[0].arguments[0].headSha, localSha)
      assert.equal(jobs.get(job.id).localCommits, 1)
    })

    it('stops flagging them once a push takes them to GitHub', async () => {
      const { jobs, job, own, runQueued } = setUpLocal()

      own.queueAddress({ id: job.id, headSha })
      await runQueued()

      assert.equal(jobs.get(job.id).localCommits, undefined)
      assert.equal(jobs.get(job.id).addressError, undefined)
    })
  })

  describe('with your commits not on GitHub set aside, as they clashed with the PR head', () => {
    const setAside = {
      ref: `refs/pr-review/set-aside/${frontendPath}-${pullRequest.number}-ddddddd`,
      commits: 1
    }
    const setUpSetAside = (options) =>
      setUpCheckedOut({
        checkout: { headSha, localCommits: 0, setAside },
        ...options
      })

    it('carries on from the PR head, and says where they were kept', async () => {
      const { jobs, job, own, address, runQueued } = setUpSetAside({
        decisions: [{ id: 'T1', status: 'answered', reply: 'It is.' }],
        pushed: headSha
      })

      own.queueAddress({ id: job.id, headSha })
      await runQueued()

      assert.equal(address.mock.calls[0].arguments[0].headSha, headSha)
      assert.deepEqual(jobs.get(job.id).setAside, setAside)
      assert.equal(jobs.get(job.id).stuckWorktree, undefined)
    })

    it('stops saying so once a push goes out', async () => {
      const { jobs, job, own, runQueued } = setUpSetAside()

      own.queueAddress({ id: job.id, headSha })
      await runQueued()

      assert.equal(jobs.get(job.id).setAside, undefined)
    })
  })

  it('names the worktree that needs you, until a later checkout works', async () => {
    const { jobs, job, own, workspace, address, runQueued } = setUp()
    const worktree = `.worktrees/${frontendPath}-${pullRequest.number}`
    workspace.checkOutBranch.mock.mockImplementationOnce(async () => {
      throw new WorktreeNeedsYou({
        worktree,
        reason: uncommittedReason
      })
    })

    own.queueAddress({ id: job.id, headSha })
    await runQueued()

    assert.equal(address.mock.callCount(), 0)
    assert.deepEqual(jobs.get(job.id).stuckWorktree, {
      name: worktree,
      reason: uncommittedReason,
      task: addressTask,
      headSha
    })
    assert.equal(jobs.get(job.id).addressError, undefined)
    own.queueAddress({ id: job.id, headSha })
    await runQueued()
    assert.equal(jobs.get(job.id).stuckWorktree, undefined)
  })

  it("refuses to push a fork's branch", async () => {
    const { jobs, job, own, workspace, runQueued } = setUp({
      pullRequestView: { ...view, isFromFork: true }
    })

    own.queueAddress({ id: job.id, headSha })
    await runQueued()

    assert.equal(workspace.checkOutBranch.mock.callCount(), 0)
    assert.match(jobs.get(job.id).addressError, /fork/)
  })

  it('records a Slack failure without failing the replies', async () => {
    const replyInThread = mock.fn(async () => {
      throw slackScopeError()
    })
    const { jobs, job, own, runQueued } = setUp({ replyInThread })

    own.queueAddress({ id: job.id, headSha })
    await runQueued()

    const updated = jobs.get(job.id)
    assert.equal(updated.addressError, undefined)
    assert.equal(updated.lastAddress.slackError, 'missing_scope')
  })

  it('skips a reply GitHub will never take, rather than getting stuck', async () => {
    const { jobs, job, own, github, runQueued } = setUp()
    github.replyToThread.mock.mockImplementation(async () => {
      throw new Error('gh api exited 1: HTTP 404: Not Found')
    })

    own.queueAddress({ id: job.id, headSha })
    await runQueued()

    const updated = jobs.get(job.id)
    assert.equal(updated.pendingAddress, undefined)
    assert.equal(updated.lastAddress.skipped, 1)
  })

  it('posts the remaining replies without repeating any on Post replies', async () => {
    const { jobs, job, own, github, runQueued } = setUp({
      threads: [
        reviewThread({ id: 'T1', authors: [reviewerLogin] }),
        reviewThread({ id: 'T2', authors: [otherReviewerLogin] })
      ],
      decisions: [
        { id: 'T1', status: 'fixed', reply: 'Done.' },
        { id: 'T2', status: 'answered', reply: 'Kept as is.' }
      ]
    })
    github.replyToThread.mock.mockImplementation(async ({ thread }) => {
      if (thread.id === 'T2') throw new Error('HTTP 502')
    })

    own.queueAddress({ id: job.id, headSha })
    await runQueued()
    github.replyToThread.mock.mockImplementation(async () => {})
    await own.postAddress({ id: job.id })

    const repliedTo = github.replyToThread.mock.calls.map(
      ({ arguments: [{ thread }] }) => thread.id
    )
    assert.deepEqual(repliedTo, ['T1', 'T2', 'T2'])
    const { lastAddress } = jobs.get(job.id)
    assert.equal(lastAddress.fixed, 1)
    assert.equal(lastAddress.answered, 1)
  })
})
