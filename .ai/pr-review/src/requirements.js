import { join } from 'node:path'

import { config } from './config.js'
import { loadPrompt } from './prompt.js'
import { run as runCommand } from './run.js'

const TIMEOUT_MS = 60 * 1000
const MAX_CHARS = 40_000
const CUT_OFF = '\n[Cut off here: the rest was not read]'

const TICKET_ID = /\bNRF2-\d+\b/i
/** The line of a ticket that links its feature spec, up to the end of the line. */
const SPEC_LINE =
  /<b>\s*Feature(?: spec\w*)?\s*:?\s*<\/b>(.*?)(?:<br|<\/p>|<\/li>|$)/gis
const PAGE_LINK = /href="(https:\/\/eaflood\.atlassian\.net\/wiki\/[^"]+)"/g

/**
 * A document read, or why it couldn't be.
 * @typedef {object} Reading
 * @property {string} name - A ticket's ID, or a page's URL
 * @property {string} [text] - What it says
 * @property {string} [error] - Why it couldn't be read
 */

/**
 * What a PR was asked to do.
 * @typedef {object} Requirements
 * @property {string} url - The PR
 * @property {Reading} [ticket] - Its Jira ticket, if it names one
 * @property {Reading[]} specs - The feature specs the ticket links to
 * @property {boolean} [isFromDescription] - Whether only the PR's description names the ticket, so it may be another PR's
 * @property {string} [error] - Why the PR's own details couldn't be read
 */

/**
 * @param {{ title: string, headRefName: string, body: string }} details - A PR's title, branch and description
 * @returns {string | undefined} The ticket it's for. The description comes last, as it may name others too
 */
export const ticketIdOf = ({ title, headRefName, body }) =>
  [title, headRefName, body]
    .map((text) => text.match(TICKET_ID)?.[0].toUpperCase())
    .find(Boolean)

/**
 * @param {string} html - A ticket, as ticket.mjs prints it
 * @returns {string[]} The feature specs it links to, each once, leaving out other links such as general guidance
 */
export const specLinksIn = (html) => {
  const byPage = new Map()
  for (const [, line] of html.matchAll(SPEC_LINE)) {
    for (const [, url] of line.matchAll(PAGE_LINK)) {
      const pageId = url.match(/\/pages\/(\d+)/)?.[1] ?? url
      if (!byPage.has(pageId)) byPage.set(pageId, url)
    }
  }
  return [...byPage.values()]
}

/**
 * Only lowercase tags are removed, so a placeholder such as <NRL reference>
 * stays, except the prompt's own tag, which no text may close. Struck-out
 * text goes, as it no longer applies.
 * @param {string} html - HTML from Jira or Confluence
 * @returns {string} Its text, with a line for each block, saying so if it's cut off
 */
export const textOf = (html) => {
  const text = html
    .replaceAll(/<(del|s)\b[^>]*>.*?<\/\1>/gs, ' ')
    .replaceAll(/<\/?requirement\b[^>]*>/gi, ' ')
    .replaceAll(/<li\b[^>]*>/g, '\n- ')
    .replaceAll(/<\/(?:p|h\d|tr|table|div)>|<br\b[^>]*>/g, '\n')
    .replaceAll(/<\/?[a-z][^>]*>/g, ' ')
    .replaceAll('&nbsp;', ' ')
    .replaceAll(/[^\S\n]+/g, ' ')
    .replaceAll(/\s*\n\s*/g, '\n')
    .trim()
  return text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) + CUT_OFF : text
}

/**
 * @param {{ script: string, name: string, run: typeof runCommand }} read - The script that reads it, the ticket's ID or page's URL, and how to run commands
 * @returns {Promise<Reading & { html?: string }>} The document, with its HTML
 */
async function readDocument({ script, name, run }) {
  try {
    const html = await run({
      command: process.execPath,
      args: [join(config.solutionDir, '.ai/skills/tools', script), name],
      timeoutMs: TIMEOUT_MS
    })
    return { name, html, text: textOf(html) }
  } catch (error) {
    return { name, error: (error.stderr || error.message).trim() }
  }
}

/**
 * Reads the Jira ticket a PR is for, and the feature specs it links to. The
 * bridge does this, not the reviewer, which reads untrusted code so isn't
 * allowed to run the scripts that use your Atlassian login. Anything that can't be read is noted, never thrown: the
 * review goes ahead without it.
 * @param {{ url: string, run?: typeof runCommand }} read - The PR's URL, and how to run commands
 * @returns {Promise<Requirements>} What it was asked to do
 */
export async function readRequirements({ url, run = runCommand }) {
  let details
  try {
    details = JSON.parse(
      await run({
        command: 'gh',
        args: ['pr', 'view', url, '--json', 'title,headRefName,body']
      })
    )
  } catch (error) {
    return { url, specs: [], error: error.message }
  }
  const id = ticketIdOf(details)
  if (!id) return { url, specs: [] }
  const { html = '', ...ticket } = await readDocument({
    script: 'jira/ticket.mjs',
    name: id,
    run
  })
  const pages = await Promise.all(
    specLinksIn(html).map((name) =>
      readDocument({ script: 'confluence/page.mjs', name, run })
    )
  )
  return {
    url,
    ticket,
    ...(!ticketIdOf({ ...details, body: '' }) && { isFromDescription: true }),
    specs: pages.map(({ html: _, ...spec }) => spec)
  }
}

/**
 * @param {Requirements} requirements - What a PR was asked to do
 * @returns {string} Its line in the prompt, saying what it's for and what's missing
 */
const describe = ({ url, ticket, specs, isFromDescription, error }) => {
  if (error) return `- ${url}: its ticket couldn't be looked up (${error})`
  if (!ticket) return `- ${url}: names no ticket`
  if (ticket.error) {
    return `- ${url}: ${ticket.name}, which couldn't be read (${ticket.error})`
  }
  const read = specs.map(({ name, error: failed }) =>
    failed ? `${name} (couldn't be read: ${failed})` : name
  )
  const doubt = isFromDescription
    ? " (named only in the PR's description, so check it's the ticket this PR is for)"
    : ''
  return `- ${url}: ${ticket.name}${doubt}, ${read.length > 0 ? `spec ${read.join(', ')}` : 'which links to no feature spec'}`
}

/**
 * The part of a prompt giving PRs' tickets and specs, and how to check
 * against them. PRs often share a ticket or spec, so each is given once.
 * @param {{ urls: string[], run?: typeof runCommand }} prs - The PRs' URLs, and how to run commands
 * @returns {Promise<string>} The instructions, tickets and specs
 */
export async function requirementsPrompt({ urls, run = runCommand }) {
  const all = await Promise.all(
    urls.map((url) => readRequirements({ url, run }))
  )
  const documents = new Map(
    all
      .flatMap(({ ticket, specs }) => [ticket, ...specs])
      .filter((document) => document?.text)
      .map(({ name, text }) => [name, text])
  )
  return loadPrompt({
    name: 'requirements',
    values: {
      prs: all.map(describe).join('\n'),
      documents: [...documents]
        .map(
          ([name, text]) =>
            `<requirement source="${name}">\n${text}\n</requirement>`
        )
        .join('\n\n')
    }
  })
}
