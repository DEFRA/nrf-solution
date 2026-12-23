#!/usr/bin/env node
// Usage: node page.mjs PAGE_ID_OR_URL [format]
// Formats: full (default), summary, json, storage (raw storage-format body only)

import { confluence, displayNames, fail, getPage, pageIdFrom, pageUrl } from './client.mjs'

const [input, format = 'full'] = process.argv.slice(2)
if (!input) fail('Usage: node page.mjs PAGE_ID_OR_URL [format]\nFormats: full (default), summary, json, storage')

const pageId = pageIdFrom(input)
const page = await getPage({ pageId })

/** Fetches the space, last editor, rendered body and labels that the other formats show. */
async function getDetails() {
  const withBodyAndLabels = format !== 'summary'
  const [space, names, view, labels] = await Promise.all([
    confluence({ path: `/api/v2/spaces/${page.spaceId}` }),
    displayNames([page.version.authorId]),
    withBodyAndLabels ? getPage({ pageId, bodyFormat: 'view' }) : undefined,
    withBodyAndLabels ? confluence({ path: `/api/v2/pages/${pageId}/labels?limit=250` }) : undefined
  ])
  return {
    space,
    updatedBy: names.get(page.version.authorId) ?? page.version.authorId,
    view: view?.body?.view,
    labels: labels?.results.map((l) => l.name) ?? []
  }
}

const details = format === 'storage' ? undefined : await getDetails()

switch (format) {
  case 'storage':
    console.log(page.body?.storage?.value ?? '')
    break
  case 'json':
    console.log(JSON.stringify({
      ...page,
      body: { storage: page.body?.storage, view: details.view },
      space: { id: details.space.id, key: details.space.key, name: details.space.name },
      labels: details.labels,
      updatedBy: details.updatedBy
    }, null, 2))
    break
  case 'summary':
    console.log(JSON.stringify({
      id: page.id,
      title: page.title,
      space: details.space.key,
      version: page.version.number,
      updated: page.version.createdAt,
      updatedBy: details.updatedBy,
      url: pageUrl(page)
    }, null, 2))
    break
  default:
    console.log(`=== Page ${pageId} ===`)
    console.log(`Title: ${page.title}`)
    console.log(`Space: ${details.space.key}`)
    console.log(`Version: ${page.version.number} (Updated: ${page.version.createdAt})`)
    console.log(`Updated by: ${details.updatedBy}`)
    console.log(`URL: ${pageUrl(page)}`)
    console.log('\n=== Labels ===')
    for (const label of details.labels) console.log(label)
    console.log('\n=== Body (HTML) ===')
    console.log(details.view?.value ?? 'No content')
}
