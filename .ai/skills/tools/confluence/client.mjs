// Shared Confluence Cloud REST client for the scripts in this folder.
// Uses the v2 API: Atlassian removed the v1 /rest/api/content endpoints, which now return HTTP 410.

const { ATLASSIAN_USER: user, ATLASSIAN_TOKEN: token } = process.env
export const BASE = 'https://eaflood.atlassian.net/wiki'

export function fail(msg) { console.error(msg); process.exit(1) }

if (!user || !token) fail('Error: ATLASSIAN_USER and ATLASSIAN_TOKEN must be set')

const headers = {
  Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`,
  'Content-Type': 'application/json',
  Accept: 'application/json'
}

/**
 * @typedef {{ number: number, authorId: string, createdAt: string, message?: string }} Version
 * @typedef {{ representation: string, value: string }} Body
 * @typedef {{ id: string, title: string, spaceId: string, version: Version,
 *   body?: { storage?: Body, view?: Body }, _links: { webui: string } }} Page
 */

export function pageIdFrom(input) {
  const pageId = /^https?:\/\//.test(input) ? input.match(/\/pages\/(\d+)/)?.[1] : input
  if (!pageId || !/^\d+$/.test(pageId)) fail(`Error: unable to determine page ID from: ${input}`)
  return pageId
}

const MAX_ATTEMPTS = 4

/**
 * @param {{ url: string, method: string, body?: string }} params
 * @returns {Promise<Response>}
 */
async function fetchWithRetry({ url, method, body }) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { method, headers, body })
    if (res.status !== 429 || attempt === MAX_ATTEMPTS) return res
    const waitSeconds = Number(res.headers.get('retry-after')) || 2 ** attempt
    await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000))
  }
}

/**
 * Calls the API, retrying when rate limited, and exits with the error when the response is not OK.
 * @param {{ path: string, method?: string, body?: unknown }} params - path is under /wiki, e.g. /api/v2/pages/123
 * @returns {Promise<any>} the parsed JSON response
 */
export async function confluence({ path, method = 'GET', body }) {
  const res = await fetchWithRetry({ url: `${BASE}${path}`, method, body: body && JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = data.errors?.map((e) => e.title ?? e.detail).join('; ') || data.message || 'Unknown error'
    fail(`Error: Confluence API returned HTTP ${res.status}: ${detail}`)
  }
  return data
}

/** Fetches every page of a cursor-paginated list. */
export async function listAll(path) {
  const results = []
  for (let next = path; next; ) {
    const data = await confluence({ path: next })
    results.push(...data.results)
    next = data._links?.next?.replace(/^\/wiki/, '')
  }
  return results
}

/**
 * @param {{ pageId: string, bodyFormat?: 'storage' | 'view' }} params
 * @returns {Promise<Page>}
 */
export const getPage = ({ pageId, bodyFormat = 'storage' }) =>
  confluence({ path: `/api/v2/pages/${pageId}?body-format=${bodyFormat}` })

/**
 * Replaces the page's storage body, bumping its version.
 * @param {{ page: Page, storage: string, message?: string }} params
 * @returns {Promise<Page>}
 */
export const updatePage = ({ page, storage, message }) =>
  confluence({
    path: `/api/v2/pages/${page.id}`,
    method: 'PUT',
    body: {
      id: page.id,
      status: 'current',
      title: page.title,
      body: { representation: 'storage', value: storage },
      version: { number: page.version.number + 1, message }
    }
  })

/** @param {Page} page */
export const pageUrl = (page) => `${BASE}${page._links.webui}`

/**
 * @param {string[]} accountIds
 * @returns {Promise<Map<string, string>>} display name by account ID
 */
export async function displayNames(accountIds) {
  const unique = [...new Set(accountIds.filter(Boolean))]
  if (!unique.length) return new Map()
  const data = await confluence({ path: '/api/v2/users-bulk', method: 'POST', body: { accountIds: unique } })
  return new Map(data.results.map((u) => [u.accountId, u.displayName ?? u.publicName]))
}
