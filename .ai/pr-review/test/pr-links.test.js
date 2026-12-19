import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { findPullRequests } from '../src/pr-links.js'
import { libraryRepo, owner, pullRequest } from './fixtures.js'

const options = { owner }
const accepted = (event) => findPullRequests({ event, ...options }).accepted

describe('findPullRequests', () => {
  it('finds a PR link in Slack-formatted message text', () => {
    const event = { text: `Please review <${pullRequest.url}|frontend PR>` }

    assert.deepEqual(accepted(event), [pullRequest])
  })

  it('finds a PR link the GitHub app put in an attachment', () => {
    const event = { text: '', attachments: [{ title_link: pullRequest.url }] }

    assert.deepEqual(accepted(event), [pullRequest])
  })

  it('returns a PR linked twice once', () => {
    const event = { text: `${pullRequest.url} and again <${pullRequest.url}>` }

    assert.equal(accepted(event).length, 1)
  })

  it("accepts PRs in any of the owner's repos", () => {
    const event = { text: 'https://github.com/DEFRA/nrf-library/pull/39' }

    assert.deepEqual(
      accepted(event).map(({ repo }) => repo),
      [libraryRepo]
    )
  })

  it('ignores PRs from another GitHub owner', () => {
    const url = 'https://github.com/someone/nrf-frontend/pull/9'

    assert.deepEqual(findPullRequests({ event: { text: url }, ...options }), {
      accepted: [],
      ignored: [url]
    })
  })

  it('lower-cases the repo, so it matches its submodule', () => {
    const event = { text: 'https://github.com/defra/NRF-Frontend/pull/412' }

    assert.deepEqual(accepted(event), [pullRequest])
  })

  it("ignores links whose repo is . or .., which aren't repos", () => {
    const url = 'https://github.com/DEFRA/../pull/1'

    assert.deepEqual(
      findPullRequests({ event: { text: url }, ...options }).ignored,
      [url]
    )
  })
})
