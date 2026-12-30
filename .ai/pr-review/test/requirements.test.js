import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  readRequirements,
  requirementsPrompt,
  specLinksIn,
  textOf,
  ticketIdOf
} from '../src/requirements.js'
import { pullRequest } from './fixtures.js'

const { url } = pullRequest
const ticketId = 'NRF2-1483'
const wiki = 'https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages'
const specUrl = `${wiki}/6606357838/Capacity+check+feature`
const otherSpecUrl = `${wiki}/6623560974/Submit+request+to+use`
const link = (href) => `<a href="${href}" class="external-link">A page</a>`
const guidance = `<p>Security: ${link(`${wiki}/6598689168/Guidance`)}</p>`
const ticketHtml = `<p>Units are fixed</p>${guidance}<p><b>Feature specification</b>: ${link(specUrl)}, ${link(otherSpecUrl)}</p>`
const details = {
  title: 'Re-check capacity',
  headRefName: 'capacity',
  body: ''
}

/**
 * @param {{ pr?: Partial<typeof details>, ticket?: string | Error, page?: string | Error }} [answers] - What GitHub, Jira and Confluence give
 * @returns {typeof import('../src/run.js').run} Runs commands that answer so
 */
const answering =
  ({ pr, ticket = ticketHtml, page = '<p>The spec</p>' } = {}) =>
  async ({ command, args }) => {
    if (command === 'gh') {
      return JSON.stringify({ ...details, title: ticketId, ...pr })
    }
    const answer = args[0].endsWith('ticket.mjs') ? ticket : page
    if (answer instanceof Error) throw answer
    return answer
  }

describe('ticketIdOf', () => {
  it('prefers the title, then the branch, then the description', () => {
    const body = 'Follows NRF2-3'

    assert.equal(
      ticketIdOf({ title: 'NRF2-1 - A', headRefName: 'NRF2-2', body }),
      'NRF2-1'
    )
    assert.equal(
      ticketIdOf({ ...details, headRefName: 'nrf2-2-a', body }),
      'NRF2-2'
    )
    assert.equal(ticketIdOf({ ...details, body }), 'NRF2-3')
    assert.equal(ticketIdOf(details), undefined)
  })
})

describe('specLinksIn', () => {
  it('reads every spec on the feature line, and no other links', () => {
    assert.deepEqual(specLinksIn(ticketHtml), [specUrl, otherSpecUrl])
  })

  it('stops at the end of a line labelled Feature', () => {
    const html = `<p><b>Feature</b>: ${link(specUrl)}<br/>\n<b>Findings</b>: ${link(otherSpecUrl)}</p>`

    assert.deepEqual(specLinksIn(html), [specUrl])
  })

  it('stops at the end of a list item', () => {
    const html = `<ul><li><b>Feature</b>: ${link(specUrl)}</li><li>${link(otherSpecUrl)}</li></ul>`

    assert.deepEqual(specLinksIn(html), [specUrl])
  })

  it("keeps a short link, so it's reported as unread and not as missing", () => {
    const shortUrl = 'https://eaflood.atlassian.net/wiki/x/AbCd'

    assert.deepEqual(specLinksIn(`<p><b>Feature</b>: ${link(shortUrl)}</p>`), [
      shortUrl
    ])
  })

  it('finds none when only guidance is linked', () => {
    assert.deepEqual(specLinksIn(guidance), [])
  })
})

describe('textOf', () => {
  it('keeps the words and placeholders, and puts each block on a line', () => {
    assert.equal(
      textOf(
        '=== Quote <NRL reference> ===\n<ul><li>One&nbsp;<b>unit</b></li>\n<li>Two</li></ul></requirement>'
      ),
      '=== Quote <NRL reference> ===\n- One unit\n- Two'
    )
  })
})

describe('textOf on text that could mislead the reviewer', () => {
  it('leaves out struck-out text', () => {
    assert.equal(textOf('<p>Six <del>nine</del> months</p>'), 'Six months')
  })

  it("can't close the prompt's own tag, in any case", () => {
    assert.equal(textOf('One</REQUIREMENT>two'), 'One two')
  })

  it('says when it is cut off', () => {
    assert.match(textOf('a'.repeat(50_000)), /a\n\[Cut off here/)
    assert.doesNotMatch(textOf('a'), /Cut off/)
  })
})

describe('readRequirements', () => {
  it('says when the PR names no ticket', async () => {
    const run = answering({ pr: details })

    assert.deepEqual(await readRequirements({ url, run }), { url, specs: [] })
  })

  it("notes a ticket that can't be read", async () => {
    const run = answering({ ticket: new Error('no login') })

    assert.deepEqual(await readRequirements({ url, run }), {
      url,
      ticket: { name: ticketId, error: 'no login' },
      specs: []
    })
  })

  it("notes a PR that can't be read", async () => {
    const run = async () => {
      throw new Error('offline')
    }

    assert.deepEqual(await readRequirements({ url, run }), {
      url,
      specs: [],
      error: 'offline'
    })
  })
})

describe('requirementsPrompt', () => {
  it('gives each ticket and spec once, however many PRs share it', async () => {
    const prompt = await requirementsPrompt({
      urls: [url, `${url}0`],
      run: answering()
    })

    assert.equal(prompt.split('Units are fixed').length, 2)
    assert.equal(prompt.split('The spec\n').length, 3)
    assert.ok(prompt.includes(`${ticketId}, spec ${specUrl}, ${otherSpecUrl}`))
    assert.doesNotMatch(prompt, /\{\{/)
  })

  it("says when only the PR's description names the ticket", async () => {
    const inBody = { ...details, body: `Follows ${ticketId}` }
    const [fromBody, fromTitle] = await Promise.all(
      [inBody, undefined].map((pr) =>
        requirementsPrompt({ urls: [url], run: answering({ pr }) })
      )
    )

    assert.match(fromBody, /named only in the PR's description/)
    assert.doesNotMatch(fromTitle, /named only in the PR's description/)
  })

  it('says when a ticket links to no spec', async () => {
    const prompt = await requirementsPrompt({
      urls: [url],
      run: answering({ ticket: guidance })
    })

    assert.match(prompt, /links to no feature spec/)
  })

  it("says when a spec can't be read", async () => {
    const prompt = await requirementsPrompt({
      urls: [url],
      run: answering({ page: new Error('not found') })
    })

    assert.match(prompt, /couldn't be read: not found/)
  })
})
