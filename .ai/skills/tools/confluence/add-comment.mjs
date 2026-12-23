#!/usr/bin/env node
// Usage: node add-comment.mjs PAGE_ID_OR_URL -   (comment body in Confluence storage format on stdin)
//        node add-comment.mjs PAGE_ID_OR_URL --parent COMMENT_ID -   (reply to a footer comment)

import { readFileSync } from 'node:fs'
import { BASE, confluence, fail, pageIdFrom } from './client.mjs'

const args = process.argv.slice(2)
const parentIdx = args.indexOf('--parent')
const parentId = parentIdx >= 0 ? args.splice(parentIdx, 2)[1] : undefined
const [input, bodyArg] = args

if (!input || bodyArg !== '-') fail('Usage: node add-comment.mjs PAGE_ID_OR_URL [--parent COMMENT_ID] -  (body on stdin)')

const pageId = pageIdFrom(input)
if (parentId && !/^\d+$/.test(parentId)) fail(`Error: invalid parent comment ID: ${parentId}`)

const body = readFileSync(0, 'utf8').trim()
if (!body) fail('Error: comment body on stdin is empty')

const data = await confluence({
  path: '/api/v2/footer-comments',
  method: 'POST',
  body: {
    ...(parentId ? { parentCommentId: parentId } : { pageId }),
    body: { representation: 'storage', value: body }
  }
})

console.log(`Comment ${data.id} added: ${BASE}${data._links.webui}`)
