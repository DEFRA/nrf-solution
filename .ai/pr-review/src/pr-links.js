const PR_URL_PATTERN =
  /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g

/**
 * What a PR is matched by. GitHub names are case-insensitive.
 * @param {Pick<import('./types.js').PullRequest, 'repo' | 'number'>} pr - A PR
 * @returns {string} Its repo in lower case, and its number
 */
export const prKey = ({ repo, number }) => `${repo.toLowerCase()}#${number}`

/**
 * Finds GitHub pull request links in a Slack message event, including links
 * inside attachments and blocks (where the GitHub Slack app puts them).
 * @param {{ event: { text?: string, attachments?: unknown[], blocks?: unknown[] }, owner: string }} message - The Slack message event, and the GitHub owner whose PRs to accept
 * @returns {{ accepted: import('./types.js').PullRequest[], ignored: string[] }} One entry per distinct PR of that owner, and the links to anyone else's
 */
export function findPullRequests({ event, owner }) {
  const haystack = JSON.stringify([event.text, event.attachments, event.blocks])
  const found = new Map()
  const ignored = new Set()
  for (const [url, prOwner, repo, number] of haystack.matchAll(
    PR_URL_PATTERN
  )) {
    // GitHub names are case-insensitive. . and .. aren't repos, and would be
    // unsafe as folder names.
    const repoName = repo.toLowerCase()
    const key = prKey({ repo, number: Number(number) })
    const isOwners = prOwner.toLowerCase() === owner.toLowerCase()
    if (!isOwners || /^\.+$/.test(repoName)) {
      ignored.add(url)
    } else if (!found.has(key)) {
      found.set(key, {
        owner,
        repo: repoName,
        number: Number(number),
        url: `https://github.com/${owner}/${repoName}/pull/${number}`
      })
    }
  }
  return { accepted: [...found.values()], ignored: [...ignored] }
}
