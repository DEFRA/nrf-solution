/**
 * A coding agent the bridge can run, by the name it's saved under.
 * @typedef {'claude' | 'codex' | 'ollama'} HarnessName
 */

/**
 * What kind of run it is, which decides the model: the work needing most
 * judgement, the quick check for repeats, or classifying people's comments.
 * @typedef {'review' | 'repeats' | 'humanComments'} ModelTask
 */

/**
 * The model used for each kind of run.
 * @typedef {Record<ModelTask, string>} TaskModels
 */

/**
 * A model in Ollama that will do for a run.
 * @typedef {object} LocalModel
 * @property {string} name - Its name, e.g. gpt-oss:20b
 * @property {number} size - Its size in bytes
 * @property {boolean} canThink - Whether it can think before it answers
 */

/**
 * What a Claude Code run may use, as its permission rules take it.
 * @typedef {object} ClaudeTools
 * @property {string[]} allowed - The tools it may use
 * @property {string[]} [disallowed] - Those it may not, whatever allows them; those no run may use, if not given
 * @property {string[]} [dirs] - Folders it works in outside the one it runs in
 */

/**
 * What a Codex run may reach, which its sandbox enforces. It can always read
 * the folder it runs in.
 * @typedef {object} CodexAccess
 * @property {string[]} [write] - Files and folders it may change, relative to the folder it runs in
 * @property {string} [repo] - The checkout it may change, commit in and run the scripts of, with the network
 */

/**
 * Something to ask a coding agent, run headless.
 * @typedef {object} ModelRequest
 * @property {ModelTask} task - What kind of run it is
 * @property {string} prompt - What to ask
 * @property {string} cwd - The folder to run in
 * @property {number} timeoutMs - How long it may take
 * @property {Record<string, unknown>} [schema] - The JSON schema to answer in; a text answer if not given
 * @property {string} [effort] - How hard to think; the agent's usual if not given
 * @property {ClaudeTools} [tools] - What it may use, in Claude Code; nothing if not given
 * @property {CodexAccess} [access] - The same, in Codex; nothing if not given
 * @property {string[]} [pullRequests] - URLs of the PRs it may need to read
 * @property {import('./analysis-progress.js').OnStep} [onStep] - What to call with each step it takes
 * @property {string} [stepsCwd] - The folder steps name files relative to, if not the one it runs in
 * @property {Pick<Logger, 'warn'>} [logger] - Where to say which tool calls were refused or failed
 * @property {string} [usageFile] - Where its tokens are recorded
 * @property {typeof import('./run.js').run} [run] - How to run commands
 * @property {typeof globalThis.fetch} [fetch] - How to reach Ollama
 */

/**
 * @typedef {object} ModelAnswer
 * @property {any} answer - The answer, in the schema's shape, or as text without one
 * @property {string} [model] - The exact model that gave it, if the agent says
 */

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
