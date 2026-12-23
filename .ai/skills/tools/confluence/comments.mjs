#!/usr/bin/env node
// Usage: node comments.mjs PAGE_ID_OR_URL
// Lists footer and inline comments, with replies, and their resolution status (open, resolved, reopened, dangling) as JSON.

import { displayNames, fail, listAll, pageIdFrom } from './client.mjs'

const [input] = process.argv.slice(2)
if (!input) fail('Usage: node comments.mjs PAGE_ID_OR_URL')
const pageId = pageIdFrom(input)

/**
 * @typedef {{ id: string, kind: 'footer' | 'inline', parentCommentId?: string, resolutionStatus?: string,
 *   version: import('./client.mjs').Version, properties?: { inlineOriginalSelection?: string },
 *   body: { storage: import('./client.mjs').Body } }} Comment
 */

/**
 * Returns the comment followed, depth first, by its replies.
 * @param {{ kind: 'footer' | 'inline', comment: Omit<Comment, 'kind'> }} params
 * @returns {Promise<Comment[]>}
 */
async function withThread({ kind, comment }) {
  const replies = await listAll(`/api/v2/${kind}-comments/${comment.id}/children?body-format=storage&limit=100`)
  return [{ ...comment, kind }, ...await withReplies({ kind, comments: replies })]
}

/**
 * @param {{ kind: 'footer' | 'inline', comments: Omit<Comment, 'kind'>[] }} params
 * @returns {Promise<Comment[]>}
 */
async function withReplies({ kind, comments }) {
  const threads = await Promise.all(comments.map((comment) => withThread({ kind, comment })))
  return threads.flat()
}

// The current version's author is whoever last edited or resolved the comment, so read version 1 for the writer.
/** @param {Comment} comment */
async function originalAuthorId(comment) {
  if (comment.version.number === 1) return comment.version.authorId
  const versions = await listAll(`/api/v2/${comment.kind}-comments/${comment.id}/versions?limit=50`)
  return versions.find((v) => v.number === 1)?.authorId ?? comment.version.authorId
}

const listComments = async (kind) =>
  withReplies({ kind, comments: await listAll(`/api/v2/pages/${pageId}/${kind}-comments?body-format=storage&limit=100`) })

const comments = (await Promise.all([listComments('footer'), listComments('inline')])).flat()
const authorIds = await Promise.all(comments.map(originalAuthorId))
const names = await displayNames(authorIds)

const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

console.log(JSON.stringify(comments.map((c, i) => ({
  id: c.id,
  status: c.resolutionStatus ?? 'none',
  inline: c.kind === 'inline',
  replyTo: c.parentCommentId ?? null,
  author: names.get(authorIds[i]) ?? authorIds[i],
  onText: c.properties?.inlineOriginalSelection ?? null,
  comment: text(c.body.storage.value)
})), null, 2))
