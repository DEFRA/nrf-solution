import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  approvedMessages,
  findingsFor,
  groupFor,
  heldBackMessages,
  messagesWithFindings,
  parseDependsOn,
  unresolvedBy
} from '../src/groups.js'
import {
  approvedReview,
  backendPath,
  backendRepo,
  blockerFinding,
  frontendPath,
  messageTs,
  myLogin,
  otherReviewerLogin,
  owner,
  pullRequest,
  reviewerLogin,
  riskyMergeDanger,
  signedOffReview,
  suggestionFinding,
  thirdReviewerLogin
} from './fixtures.js'

const backendUrl = 'https://github.com/DEFRA/nrf-backend/pull/438'
const otherMessageTs = '1765880100.000200'
const backendJob = (details) => ({
  pr: { ...pullRequest, repo: backendRepo, number: 438, url: backendUrl },
  groupId: otherMessageTs,
  messageTs: otherMessageTs,
  ...details
})

describe('parseDependsOn', () => {
  it('reads Depends-On lines from a PR description', () => {
    const body = `Adds the levy page.\n\nDepends-On: ${backendUrl}\ndepends-on: <${pullRequest.url}>`

    assert.deepEqual(parseDependsOn(body), [backendUrl, pullRequest.url])
  })

  it('is empty without a description', () => {
    assert.deepEqual(parseDependsOn(undefined), [])
  })
})

describe('groupFor', () => {
  it('starts its own group for a PR found on GitHub, with no Slack message', () => {
    const unlinked = {
      pr: { ...pullRequest, number: 999, url: `${pullRequest.url}9` },
      groupId: 'other',
      messageTs: undefined
    }

    assert.deepEqual(
      groupFor({
        pr: pullRequest,
        messageTs: undefined,
        dependsOn: [],
        jobs: [unlinked]
      }),
      { groupId: pullRequest.url, mergeFrom: [] }
    )
  })

  it('starts a group named after the message', () => {
    assert.deepEqual(
      groupFor({ pr: pullRequest, messageTs, dependsOn: [], jobs: [] }),
      { groupId: messageTs, mergeFrom: [] }
    )
  })

  it('joins a PR linked in the same message', () => {
    const jobs = [backendJob({ messageTs, groupId: 'feature' })]

    assert.deepEqual(
      groupFor({ pr: pullRequest, messageTs, dependsOn: [], jobs }),
      { groupId: 'feature', mergeFrom: [] }
    )
  })

  it('joins a PR it depends on, from another message', () => {
    const jobs = [backendJob()]

    assert.deepEqual(
      groupFor({ pr: pullRequest, messageTs, dependsOn: [backendUrl], jobs }),
      { groupId: otherMessageTs, mergeFrom: [] }
    )
  })

  it('matches Depends-On links whatever their case', () => {
    const jobs = [backendJob()]

    assert.deepEqual(
      groupFor({
        pr: pullRequest,
        messageTs,
        dependsOn: [backendUrl.replace(owner, 'defra')],
        jobs
      }),
      { groupId: otherMessageTs, mergeFrom: [] }
    )
  })

  it('joins a PR that depends on it', () => {
    const jobs = [backendJob({ dependsOn: [pullRequest.url] })]

    assert.deepEqual(
      groupFor({ pr: pullRequest, messageTs, dependsOn: [], jobs }),
      { groupId: otherMessageTs, mergeFrom: [] }
    )
  })

  it('joins every group it relates to into one', () => {
    const sameMessage = {
      pr: { ...pullRequest, number: 999, url: `${pullRequest.url}9` },
      groupId: messageTs,
      messageTs
    }
    const jobs = [sameMessage, backendJob()]

    assert.deepEqual(
      groupFor({ pr: pullRequest, messageTs, dependsOn: [backendUrl], jobs }),
      { groupId: messageTs, mergeFrom: [otherMessageTs] }
    )
  })
})

describe('findingsFor', () => {
  it("keeps only the PR's own findings", () => {
    const findings = [
      { ...blockerFinding, pr: pullRequest.url },
      { ...suggestionFinding, pr: backendUrl }
    ]

    assert.deepEqual(
      findingsFor({ findings, url: backendUrl, path: backendPath }),
      [findings[1]]
    )
  })

  it('makes a path given from the workspace root relative to the repo', () => {
    const findings = [
      {
        ...blockerFinding,
        pr: pullRequest.url,
        file: `frontend/${blockerFinding.file}`
      }
    ]

    const [finding] = findingsFor({
      findings,
      url: pullRequest.url,
      path: frontendPath
    })

    assert.equal(finding.file, blockerFinding.file)
  })
})

describe('messagesWithFindings', () => {
  it('picks the messages where any PR has findings, and no others', () => {
    const messages = messagesWithFindings([
      { messageTs, findings: [blockerFinding] },
      { messageTs, findings: [] },
      { messageTs: otherMessageTs, findings: [] },
      { findings: [blockerFinding] }
    ])

    assert.deepEqual(messages, new Set([messageTs]))
  })
})

describe('approvedMessages', () => {
  const approval = approvedReview
  const comment = { ...approvedReview, state: 'COMMENTED' }
  const frontendJob = (reviews) => ({ pr: pullRequest, messageTs, reviews })

  it('picks a message once every PR it linked is approved', () => {
    const jobs = [
      frontendJob([approval]),
      backendJob({ messageTs, reviews: [approval] })
    ]

    assert.deepEqual(approvedMessages(jobs), new Set([messageTs]))
  })

  it('waits for an approval with a comment on a PR whose Merge Danger needs a sign-off', () => {
    const risky = (reviews) => ({
      ...frontendJob(reviews),
      mergeDanger: riskyMergeDanger
    })

    assert.deepEqual(approvedMessages([risky([approval])]), new Set())
    assert.deepEqual(
      approvedMessages([risky([signedOffReview])]),
      new Set([messageTs])
    )
  })

  it('waits while any PR the message linked is unapproved', () => {
    const jobs = [
      frontendJob([approval]),
      backendJob({ messageTs, reviews: [comment] })
    ]

    assert.deepEqual(approvedMessages(jobs), new Set())
  })

  it("waits while a PR's reviews haven't been read", () => {
    const jobs = [frontendJob([approval]), backendJob({ messageTs })]

    assert.deepEqual(approvedMessages(jobs), new Set())
  })

  it("uses each PR's newest job with reviews", () => {
    const jobs = [frontendJob([approval]), frontendJob([comment])]

    assert.deepEqual(approvedMessages(jobs), new Set([messageTs]))
  })

  it('waits while anyone asks for changes', () => {
    const changes = {
      ...approvedReview,
      reviewer: otherReviewerLogin,
      state: 'CHANGES_REQUESTED'
    }

    assert.deepEqual(
      approvedMessages([frontendJob([approval, changes])]),
      new Set()
    )
  })

  it('ignores jobs with no Slack message', () => {
    assert.deepEqual(
      approvedMessages([{ pr: pullRequest, reviews: [approval] }]),
      new Set()
    )
  })

  it("waits while another reviewer's comments are open, though one approved", () => {
    const openComments = {
      ...comment,
      reviewer: otherReviewerLogin,
      comments: 2,
      openThreads: 2
    }

    assert.deepEqual(
      approvedMessages([frontendJob([approval, openComments])]),
      new Set()
    )
  })

  it("doesn't wait for the approver's own open comments", () => {
    assert.deepEqual(
      approvedMessages([frontendJob([{ ...approval, openThreads: 2 }])]),
      new Set([messageTs])
    )
  })
})

describe('heldBackMessages', () => {
  const comment = {
    ...approvedReview,
    reviewer: otherReviewerLogin,
    state: 'COMMENTED'
  }
  const frontendJob = (reviews) => ({ pr: pullRequest, messageTs, reviews })

  it("picks a message whose approved PR has another reviewer's comments open", () => {
    const jobs = [
      frontendJob([approvedReview, { ...comment, comments: 1, openThreads: 1 }])
    ]

    assert.deepEqual(heldBackMessages(jobs), new Set([messageTs]))
  })

  it('picks a message whose approved PR has a change request', () => {
    const jobs = [
      frontendJob([approvedReview, { ...comment, state: 'CHANGES_REQUESTED' }])
    ]

    assert.deepEqual(heldBackMessages(jobs), new Set([messageTs]))
  })

  it('picks a message whose risky PR is approved without a sign-off', () => {
    const risky = (reviews) => ({
      ...frontendJob(reviews),
      mergeDanger: riskyMergeDanger
    })

    assert.deepEqual(
      heldBackMessages([risky([approvedReview])]),
      new Set([messageTs])
    )
    assert.deepEqual(heldBackMessages([risky([signedOffReview])]), new Set())
  })

  it('leaves out merged PRs, whose reviews are no longer read', () => {
    const jobs = [
      {
        ...frontendJob([
          approvedReview,
          { ...comment, comments: 1, openThreads: 1 }
        ]),
        prState: 'MERGED'
      }
    ]

    assert.deepEqual(heldBackMessages(jobs), new Set())
  })

  it('leaves out approved PRs, and PRs nobody has approved', () => {
    const jobs = [
      frontendJob([approvedReview]),
      backendJob({
        messageTs: otherMessageTs,
        reviews: [{ ...comment, comments: 1, openThreads: 1 }]
      })
    ]

    assert.deepEqual(heldBackMessages(jobs), new Set())
  })
})

describe('unresolvedBy', () => {
  const review = ({ reviewer, state, openThreads }) => ({
    reviewer,
    kind: 'human',
    state,
    comments: openThreads,
    openThreads
  })

  it('names reviewers who have open threads and have not approved', () => {
    const reviews = [
      review({ reviewer: reviewerLogin, state: 'APPROVED', openThreads: 1 }),
      review({
        reviewer: otherReviewerLogin,
        state: 'COMMENTED',
        openThreads: 2
      }),
      review({
        reviewer: thirdReviewerLogin,
        state: 'COMMENTED',
        openThreads: 0
      })
    ]

    assert.deepEqual(unresolvedBy(reviews), [otherReviewerLogin])
  })

  it("counts someone as approving if any of their account's reviews approves", () => {
    const reviews = [
      review({ reviewer: myLogin, state: 'APPROVED', openThreads: 0 }),
      { ...review(myLogin, 'COMMENTED', 2), kind: 'agent' }
    ]

    assert.deepEqual(unresolvedBy(reviews), [])
  })

  it('is empty when open threads have not been counted', () => {
    assert.deepEqual(
      unresolvedBy([
        { reviewer: otherReviewerLogin, kind: 'human', state: 'COMMENTED' }
      ]),
      []
    )
  })
})
