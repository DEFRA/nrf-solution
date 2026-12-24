import { run as runCommand } from './run.js'

/** How long the list of Slack people is kept before it's read again. */
const PEOPLE_MAX_AGE_MS = 60 * 60 * 1000

/**
 * @param {string} name - A person's name
 * @returns {string} It lower-cased with spaces collapsed, for comparing
 */
const normalise = (name) => name.trim().toLowerCase().replaceAll(/\s+/g, ' ')

/**
 * Finds the Slack person with a GitHub user's name.
 * @param {{ name: string | null, people: import('./channel.js').SlackPerson[] }} match - The GitHub user's name, and the Slack people
 * @returns {string | undefined} Their Slack ID, if exactly one person has that name
 */
export function matchPerson({ name, people }) {
  if (!name) {
    return undefined
  }
  const wanted = normalise(name)
  const matches = people.filter(({ names }) =>
    names.some((candidate) => normalise(candidate) === wanted)
  )
  return matches.length === 1 ? matches[0].id : undefined
}

/**
 * How a GitHub user is named in a Slack message.
 * @typedef {object} Mention
 * @property {string} text - A Slack mention, or their login if they couldn't be tagged
 * @property {boolean} [unmatched] - Set when no Slack person has their GitHub name, so they can be asked to set it
 */

/**
 * Turns GitHub logins into Slack mentions, so a reply in the PR's Slack
 * thread tags the people who left comments. A login is matched to the one
 * Slack person with the same name as its GitHub profile. Nothing is kept by
 * hand: someone who can't be matched is named by their login, and asked to
 * set their GitHub name. Names are read again after an hour, so a name just
 * set is picked up.
 * @param {{ listPeople: () => Promise<import('./channel.js').SlackPerson[]>, logger: Pick<import('./types.js').Logger, 'warn'>, run?: typeof runCommand, now?: () => number }} deps - How to list Slack people, a logger, how to run gh, and the clock
 * @returns {{ mention: (login: string) => Promise<Mention> }} The mention finder
 */
export function createPeople({
  listPeople,
  logger,
  run = runCommand,
  now = Date.now
}) {
  let cached
  /** @type {Map<string, { name: string | null, at: number }>} */
  const githubNames = new Map()
  const isFresh = (entry) => entry && now() - entry.at <= PEOPLE_MAX_AGE_MS

  const slackPeople = async () => {
    if (!isFresh(cached)) {
      cached = { at: now(), people: await listPeople() }
    }
    return cached.people
  }

  // A failed lookup (such as a [bot] login, which has no profile) is kept as
  // no name, so it isn't retried and warned about on every mention.
  const githubName = async (login) => {
    if (!isFresh(githubNames.get(login))) {
      const name = await run({
        command: 'gh',
        args: ['api', `users/${login}`, '--jq', '.name']
      })
        .then((output) => output.trim() || null)
        .catch((error) => {
          logger.warn(`Couldn't read ${login}'s GitHub name: ${error.message}`)
          return null
        })
      githubNames.set(login, { name, at: now() })
    }
    return githubNames.get(login).name
  }

  return {
    async mention(login) {
      try {
        const id = matchPerson({
          name: await githubName(login),
          people: await slackPeople()
        })
        return id ? { text: `<@${id}>` } : { text: login, unmatched: true }
      } catch (error) {
        logger.warn(
          `Couldn't find ${login} on Slack (${error.data?.error ?? error.message})`
        )
        return { text: login }
      }
    }
  }
}
