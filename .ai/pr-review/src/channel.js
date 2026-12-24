// The bridge reads from and writes to one Slack channel only. Slack can't
// enforce that: anyone can invite the bot to another private channel, and its
// scopes then cover that channel too. So it's enforced here, twice:
// - onlyAllowedChannel drops every incoming event from anywhere else, before
//   any listener runs.
// - createChannelClient is the only way the bridge writes to Slack (it adds
//   and removes reactions, and replies in threads), and it takes no channel
//   argument, so nothing can be sent anywhere else. It also lists the
//   workspace's people, to tag reviewers in those replies.
// The ID is a constant, not config, so changing it takes a reviewed commit.

/** #nrf-engineering-prs */
export const ALLOWED_CHANNEL_ID = 'C0AE2HMMRQD'

/** Slack's errors for a reaction that's already added, or already removed. */
const ALREADY_DONE = new Set(['already_reacted', 'no_reaction'])
/**
 * @typedef {object} SlackPerson
 * @property {string} id - Their Slack user ID
 * @property {string[]} names - Their real and display names
 */

/**
 * Finds the channel an incoming Slack payload belongs to, wherever that type of
 * payload keeps it.
 * @param {{ event?: { channel?: string | { id?: string }, item?: { channel?: string } }, channel?: { id?: string } }} body - Bolt request body
 * @returns {string | undefined} Channel ID, if the payload has one
 */
export function channelOf(body) {
  const { event } = body
  const eventChannel =
    typeof event?.channel === 'string' ? event.channel : event?.channel?.id
  return eventChannel ?? event?.item?.channel ?? body.channel?.id
}

/**
 * Bolt global middleware that stops anything not from the allowed channel,
 * including payloads with no channel at all.
 * @param {{ warn: (message: string) => void }} logger - Where to report dropped events
 * @returns {(args: { body: Parameters<typeof channelOf>[0], next: () => Promise<void> }) => Promise<void>} The middleware
 */
export function onlyAllowedChannel(logger) {
  return async ({ body, next }) => {
    const channel = channelOf(body)
    if (channel === ALLOWED_CHANNEL_ID) {
      await next()
      return
    }
    const what = body.event?.type ?? body.type ?? 'payload'
    logger.warn(
      `Ignored ${what} from ${channel ?? 'no channel'}. The bridge only acts in ${ALLOWED_CHANNEL_ID}. If the bot was invited elsewhere, remove it from that channel.`
    )
  }
}

/**
 * @typedef {object} SlackMessage
 * @property {string} ts - Its timestamp, which is also its ID
 * @property {string} [thread_ts] - The thread it's a reply in
 * @property {string} [text] - What it says
 * @property {string} [user] - Who posted it
 * @property {string} [bot_id] - The bot that posted it
 * @property {string} [subtype] - What kind of message it is, if not a plain post
 * @property {number} [reply_count] - How many replies its thread has
 * @property {string} [latest_reply] - When its thread was last replied to
 * @property {unknown[]} [attachments] - Attachments, where the GitHub app puts links
 * @property {unknown[]} [blocks] - Blocks
 * @property {Array<{ name: string, users?: string[] }>} [reactions] - Its reactions
 */

/**
 * Reads every page of a Slack list.
 * @param {(cursor: string | undefined) => Promise<{ messages?: SlackMessage[], response_metadata?: { next_cursor?: string } }>} readPage - Reads one page
 * @returns {Promise<SlackMessage[]>} Every message
 */
async function allPages(readPage) {
  const messages = []
  let cursor
  do {
    const page = await readPage(cursor)
    messages.push(...(page.messages ?? []))
    cursor = page.response_metadata?.next_cursor || undefined
  } while (cursor)
  return messages
}

/**
 * The bridge's only way to use Slack's Web API: reading recent messages,
 * reacting and replying in threads, in the allowed channel only (callers
 * can't name another channel), and listing people to tag.
 * @param {{ client: import('@slack/web-api').WebClient, logger: Pick<import('./types.js').Logger, 'warn'> }} deps - Slack client and logger
 */
export function createChannelClient({ client, logger }) {
  /**
   * @param {{ message: SlackMessage, oldest: string }} thread - A thread's first message, and how far back to read (a Slack timestamp)
   * @returns {Promise<SlackMessage[]>} Its replies since then, without the first message
   */
  const repliesSince = async ({ message, oldest }) => {
    const thread = await allPages((cursor) =>
      client.conversations.replies({
        channel: ALLOWED_CHANNEL_ID,
        ts: message.ts,
        oldest,
        limit: 200,
        cursor
      })
    )
    return thread.filter(
      ({ ts }) => ts !== message.ts && Number(ts) >= Number(oldest)
    )
  }

  return {
    /**
     * Reads the allowed channel's messages since a time, oldest first: every
     * page of top-level messages, and the replies since then in threads
     * started since threadsSince (which can be further back). Replies carry
     * their thread's timestamp in thread_ts. A reply also sent to the channel
     * is only returned once.
     * @param {{ since: Date, threadsSince?: Date }} range - How far back to read, and how far back to look for threads
     * @returns {Promise<SlackMessage[]>} The messages
     */
    async recentMessages({ since, threadsSince = since }) {
      const oldest = String(since.getTime() / 1000)
      const parents = await allPages((cursor) =>
        client.conversations.history({
          channel: ALLOWED_CHANNEL_ID,
          oldest: String(
            Math.min(since.getTime(), threadsSince.getTime()) / 1000
          ),
          limit: 200,
          cursor
        })
      )
      const topLevel = parents.filter(({ ts }) => Number(ts) >= Number(oldest))
      const replies = []
      for (const message of parents) {
        if (
          message.reply_count &&
          Number(message.latest_reply) >= Number(oldest)
        ) {
          replies.push(...(await repliesSince({ message, oldest })))
        }
      }
      const byTs = new Map(
        [...topLevel, ...replies].map((message) => [message.ts, message])
      )
      return [...byTs.values()].sort(
        (first, second) => Number(first.ts) - Number(second.ts)
      )
    },

    /**
     * Adds or removes a reaction, logging rather than failing if it can't (for
     * example before the reactions:write scope is added).
     * @param {{ action: 'add' | 'remove', messageTs: string, name: string }} reaction - What to do, to which message, with which emoji
     */
    async react({ action, messageTs, name }) {
      try {
        await client.reactions[action]({
          channel: ALLOWED_CHANNEL_ID,
          timestamp: messageTs,
          name
        })
      } catch (error) {
        // Already there, or already gone: nothing to do.
        if (ALREADY_DONE.has(error.data?.error)) {
          return
        }
        logger.warn(
          `Couldn't ${action} :${name}: (${error.data?.error ?? error.message})`
        )
      }
    },

    /**
     * Replies in a message's thread. Throws if it can't, so the caller can
     * show it (for example before the chat:write scope is added).
     * @param {{ threadTs: string, text: string }} reply - The message to reply to, and what to say
     */
    async replyInThread({ threadTs, text }) {
      await client.chat.postMessage({
        channel: ALLOWED_CHANNEL_ID,
        thread_ts: threadTs,
        text
      })
    },

    /**
     * Lists the workspace's people, to match GitHub users to. Needs the
     * users:read scope.
     * @returns {Promise<SlackPerson[]>} Each person
     */
    async listPeople() {
      const people = []
      let cursor
      do {
        const page = await client.users.list({ cursor, limit: 200 })
        for (const member of page.members ?? []) {
          if (!member.deleted && !member.is_bot) {
            people.push({
              id: member.id,
              names: [
                member.real_name,
                member.profile?.real_name,
                member.profile?.display_name
              ].filter(Boolean)
            })
          }
        }
        cursor = page.response_metadata?.next_cursor
      } while (cursor)
      return people
    }
  }
}
