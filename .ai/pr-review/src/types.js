/**
 * @typedef {object} PullRequest
 * @property {string} owner - GitHub owner, e.g. DEFRA
 * @property {string} repo - Repo name, e.g. nrf-frontend
 * @property {number} number - PR number
 * @property {string} url - PR URL
 */

/**
 * @typedef {'blocker' | 'suggestion' | 'nit'} Severity
 * @typedef {'readability' | 'maintainability' | 'correctness' | 'security' | 'accessibility' | 'performance'} Concern
 * @typedef {'javascript' | 'html' | 'styling' | 'tests' | 'python' | 'sql-migrations' | 'config-infra' | 'docs'} Area
 * @typedef {'lint' | 'rule' | 'spec' | 'none'} PreventableBy
 * @typedef {'covered' | 'unclear' | 'missing' | 'one-off'} RuleStatus
 */

/**
 * @typedef {object} Finding
 * @property {string} file - Path of the file the finding is in
 * @property {number | null} line - Line in the new version of the file
 * @property {Severity} severity - How serious it is
 * @property {Concern} concern - What kind of problem it is, at heart
 * @property {boolean} ruleNotFollowed - Whether an existing rule covers it and wasn't followed
 * @property {Area} area - What kind of code it's in
 * @property {PreventableBy} preventableBy - What would stop it recurring: a lint setting, a written rule, a clearer spec (it follows a wrong assumption), or none of them
 * @property {string} category - Short kebab-case label, e.g. test-fixtures
 * @property {string | null} rule - Rule file and heading that covers it, e.g. "tests.md > Fixtures"
 * @property {RuleStatus} ruleStatus - How the rules relate to it
 * @property {string} summary - One generalised sentence
 * @property {string} comment - The comment to post on the PR, specific to this change
 * @property {number | null} startLine - First line of a multi-line comment, or null
 * @property {boolean} [inDoubt] - Whether the reviewer isn't certain it's right and worth the author's time, so it's left for you; not in reviews saved before it was asked
 * @property {string} [pr] - URL of the PR it's on, in a review of several PRs
 * @property {string} [id] - Ties it to its GitHub comment and its insights record
 */

/**
 * @typedef {object} ReviewResult
 * @property {string} summary - One or two sentences
 * @property {string} report - Markdown report
 * @property {Finding[]} findings - Each finding, classified against the rules
 * @property {string} [model] - The exact model that reviewed, such as claude-opus-5-5
 */

/**
 * @typedef {object} ReviewTarget
 * @property {PullRequest} pr - The PR
 * @property {string} path - Where its repo is checked out in the workspace: a submodule path, or . for nrf-solution itself
 * @property {string} headSha - The commit checked out
 * @property {boolean} isContext - Whether it's only there for context: a related PR that isn't being reviewed this time
 */

/**
 * @typedef {object} PullRequestFindings
 * @property {PullRequest} pr - The PR
 * @property {string} [messageTs] - The Slack message that linked it
 * @property {Finding[]} findings - Its findings from a group review
 * @property {string} [headSha] - The commit reviewed
 * @property {string} [openedAt] - When the PR was opened (ISO)
 * @property {number} [linesChanged] - Lines the PR adds and removes
 * @property {string} [model] - The exact model that reviewed it, such as claude-opus-5-5
 */

/**
 * @typedef {object} FollowUp
 * @property {string} headSha - The commit checked
 * @property {string} checkedAt - When the check read the threads (ISO)
 * @property {string} summary - Where the PR stands now
 * @property {import('./threads.js').ThreadAction[]} actions - Replies still to post
 * @property {Finding[]} findings - New findings still to post, or to leave for you
 * @property {number} newComments - How many of them the agent will post
 * @property {string} [model] - The exact model that checked, if known
 * @property {{ resolved: number, notAddressed: number }} [done] - Replies posted so far
 */

/**
 * @typedef {object} ReviewToPost
 * @property {PullRequest} pr - The PR
 * @property {string} headSha - The commit reviewed
 * @property {Finding[]} findings - What the review found
 * @property {string} [model] - The exact model that reviewed, if known, such as claude-opus-5-5
 */

/**
 * @typedef {object} Logger
 * @property {(message: string) => void} info - Logs progress
 * @property {(message: string) => void} warn - Logs a problem that's been handled
 * @property {(message: string, error?: unknown) => void} error - Logs a failure
 */

/**
 * Queues work that uses the workspace. Given the repo it works in, it runs
 * alongside work in other repos; otherwise it runs on its own.
 * @typedef {(task: () => Promise<void>, options?: { repo?: string }) => void} Enqueue
 */

export {}
