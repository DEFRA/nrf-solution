#!/usr/bin/env node
// Usage: node add-jira-link.mjs PAGE_ID_OR_URL JIRA_KEY JIRA_URL

import { fail, getPage, pageIdFrom, pageUrl, updatePage } from './client.mjs'

const [input, jiraKey, jiraUrl] = process.argv.slice(2)

if (!input || !jiraKey || !jiraUrl) fail('Usage: node add-jira-link.mjs PAGE_ID_OR_URL JIRA_KEY JIRA_URL')
if (!/^[A-Z][A-Z0-9]*-\d+$/.test(jiraKey)) fail(`Error: invalid Jira key format: ${jiraKey}`)

const page = await getPage({ pageId: pageIdFrom(input) })
const jiraLink = `<p><strong>Jira story</strong>: <a href="${jiraUrl}">${jiraKey}</a></p>`

await updatePage({ page, storage: jiraLink + page.body.storage.value })
console.log(`Updated: ${pageUrl(page)}`)
