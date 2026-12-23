#!/usr/bin/env node
// Usage: node patch-page.mjs PAGE_ID_OR_URL [--apply] -
// Edits JSON on stdin: [{ "before": "<exact storage text>", "after": "<replacement>" }, ...]
// Each "before" must occur exactly once in the page's storage body. Without --apply this only checks.
// Everything outside the edited strings is left byte-for-byte unchanged.

import { readFileSync } from 'node:fs'
import { fail, getPage, pageIdFrom, pageUrl, updatePage } from './client.mjs'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const [input, bodyArg] = args.filter((a) => a !== '--apply')

if (!input || bodyArg !== '-') fail('Usage: node patch-page.mjs PAGE_ID_OR_URL [--apply] -  (edits JSON on stdin)')

const pageId = pageIdFrom(input)

let edits
try { edits = JSON.parse(readFileSync(0, 'utf8')) } catch (e) { fail(`Error: stdin is not valid JSON: ${e.message}`) }
if (!Array.isArray(edits) || edits.length === 0) fail('Error: edits must be a non-empty JSON array')
for (const [i, e] of edits.entries()) {
  if (typeof e?.before !== 'string' || !e.before || typeof e?.after !== 'string') {
    fail(`Error: edit ${i + 1} needs non-empty string "before" and string "after"`)
  }
}

const page = await getPage({ pageId })

let body = page.body.storage.value
const problems = []
for (const [i, { before, after }] of edits.entries()) {
  const count = body.split(before).length - 1
  if (count !== 1) {
    problems.push(`Edit ${i + 1}: "before" text found ${count} times (need exactly 1): ${before.slice(0, 80)}`)
    continue
  }
  body = body.replace(before, () => after)
}

if (problems.length) fail(`No changes made.\n${problems.join('\n')}`)

if (!apply) {
  console.log(`Check passed: all ${edits.length} edit(s) match exactly once on version ${page.version.number}. Re-run with --apply to write.`)
  process.exit(0)
}

await updatePage({ page, storage: body, message: `Applied ${edits.length} approved edit(s) from feature breakdown` })
console.log(`Updated: ${pageUrl(page)} (${edits.length} edit(s))`)
