import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { createJobStore } from '../src/jobs.js'
import { createSlackLinks } from '../src/slack-links.js'
import { messageTs, parentTs, prDetails, pullRequest } from './fixtures.js'

const message = { ts: messageTs, text: `Please review ${pullRequest.url}` }

const setUp = () => {
  const jobs = createJobStore({ reports: [] })
  const saveLink = mock.fn(async () => {})
  const links = createSlackLinks({ jobs, owner: pullRequest.owner, saveLink })
  return { jobs, saveLink, links }
}

describe('createSlackLinks', () => {
  it('links a PR found on GitHub after its Slack message was read', async () => {
    const { jobs, saveLink, links } = setUp()
    const link = { messageTs, threadTs: messageTs }
    await links.remember(message)
    assert.deepEqual(links.linkFor(pullRequest), link)
    const job = jobs.add({ ...prDetails, status: 'yours' })

    await links.linkJobs()

    assert.equal(jobs.get(job.id).messageTs, messageTs)
    assert.equal(jobs.get(job.id).threadTs, messageTs)
    assert.deepEqual(saveLink.mock.calls[0].arguments[0].link, link)
  })

  it('links a PR already listed when its message is read, to the thread the message is in', async () => {
    const { jobs, links } = setUp()
    const job = jobs.add({ ...prDetails, status: 'yours' })

    await links.remember({ ...message, thread_ts: parentTs })

    assert.equal(jobs.get(job.id).messageTs, messageTs)
    assert.equal(jobs.get(job.id).threadTs, parentTs)
  })

  it('links a PR to the first message remembered for it', async () => {
    const { jobs, links } = setUp()
    await links.remember(message)
    await links.remember({ ...message, ts: '1765890000.000100' })
    const job = jobs.add({ ...prDetails, status: 'yours' })

    await links.linkJobs()

    assert.equal(jobs.get(job.id).messageTs, messageTs)
  })

  it('leaves alone a PR that has a message, and one never linked in Slack', async () => {
    const { jobs, saveLink, links } = setUp()
    const linked = jobs.add({ ...prDetails, messageTs: parentTs })
    const unlinked = jobs.add({
      ...prDetails,
      pr: { ...pullRequest, number: 413 }
    })

    await links.remember(message)

    assert.equal(jobs.get(linked.id).messageTs, parentTs)
    assert.equal(jobs.get(unlinked.id).messageTs, undefined)
    assert.equal(saveLink.mock.callCount(), 0)
  })
})
