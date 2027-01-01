import { homedir } from 'node:os'
import { join } from 'node:path'

const prReviewDir = join(import.meta.dirname, '..')
// Per-machine data: the bridge's clone of nrf-solution and the per-PR reports.
// Kept outside this repo so its tests, Tilt, CodeGraph and agents don't pick
// up a second copy of every submodule.
const cacheDir =
  process.env.REVIEW_CACHE_DIR ?? join(homedir(), '.cache', 'nrf-pr-review')

export const config = {
  githubOwner: 'DEFRA',
  solutionRepoUrl: 'git@github.com:DEFRA/nrf-solution.git',
  workspaceDir: join(cacheDir, 'nrf-solution'),
  // Per-PR reports, for the review page. Local only, not committed.
  reportsDir: join(cacheDir, 'reports'),
  // Shared and committed: findings collated across reviews.
  insightsDir: join(prReviewDir, 'insights'),
  // Every finding with its classifications, and what authors did about them.
  // Append-only, so git merges everyone's additions.
  findingsFile: join(prReviewDir, 'insights', 'findings.jsonl'),
  outcomesFile: join(prReviewDir, 'insights', 'outcomes.jsonl'),
  overlapsFile: join(prReviewDir, 'insights', 'overlaps.jsonl'),
  repeatsFile: join(prReviewDir, 'insights', 'repeats.jsonl'),
  // One line per review, so reviews that found nothing still count. Patterns
  // are worked out from this and the findings log when needed, never saved,
  // so there's no shared summary file for people's commits to conflict on.
  reviewsFile: join(prReviewDir, 'insights', 'reviews.jsonl'),
  // Rules moved, renamed, merged or dropped, so saved findings can be mapped
  // to where their rule is now. Append-only, like the logs.
  ruleRenamesFile: join(prReviewDir, 'insights', 'rule-renames.jsonl'),
  // Each applied analysis's report and snapshot of the insights, committed
  // with the changes it made. The newest snapshot is what the next analysis
  // compares with, so the bridge's checkout keeps this folder too.
  appliedAnalysesDir: join(prReviewDir, 'insights', 'applied-analyses'),
  // Rule changes are best proposed once at least this many different PRs have
  // been reviewed since the rules were last updated from an analysis: enough
  // for a pattern in 1 PR in 10 to show in the 2 PRs a new rule needs, about
  // 4 times in 5.
  prsPerRulesRun: 30,
  promptsDir: join(prReviewDir, 'prompts'),
  // Installs the Node version a repo's .nvmrc names, for a run that changes it.
  installNodeScript: join(prReviewDir, 'scripts', 'install-node.js'),
  // What a sandboxed Codex run asks the bridge to run a command with.
  outsideClientScript: join(prReviewDir, 'scripts', 'outside-client.js'),
  // This checkout of nrf-solution, so its files can be found in the
  // workspace's checkout too. Your PRs are worked on in worktrees under its
  // .worktrees, where you can step in.
  solutionDir: join(prReviewDir, '..', '..'),
  // The team's repos that aren't submodules, cloned beside nrf-solution.
  // Applying an analysis may change one found there, as it does a submodule,
  // and each analysis reads their latest main, cloned in the workspace.
  siblingRepos: ['nrf-library'],
  reviewTimeoutMs: 30 * 60 * 1000,
  // The review page, on 127.0.0.1 only.
  webPort: Number(process.env.REVIEW_WEB_PORT ?? 4747),
  // How long a PR waits on the review page for an answer before it expires,
  // and how far back Slack is checked for unfinished links at startup.
  pendingMaxAgeMs: 24 * 60 * 60 * 1000,
  // At startup, the channel is scanned back to the last message seen before
  // the bridge stopped, but never further back than this.
  catchUpMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  lastSeenFile: join(cacheDir, 'last-seen.json'),
  // Tokens each run of a coding agent used, for the review page's 5-hour total.
  usageFile: join(cacheDir, 'usage.jsonl'),
  usageWindowMs: 5 * 60 * 60 * 1000,
  settingsFile: join(cacheDir, 'settings.json'),
  // Every 5 seconds, a cheap check (1 point for up to 30 PRs) asks GitHub
  // which tracked PRs have changed, and only those are read in full: their
  // reviews, comments, threads and checks. Every fullRefreshMs, every PR is
  // read in full anyway, in case the check misses a change. Checks slow
  // down only if they've spent refreshPointsPerHour of GitHub's 5,000 query
  // points in the last hour (5-second checks alone spend 720). If fewer than
  // refreshPointsReserve are left, checks wait for the hour to reset, leaving
  // the rest for reviews, the PR timings page and your own gh.
  refreshMinMs: 5 * 1000,
  // After failed checks, the wait doubles each time, up to this.
  refreshMaxMs: 5 * 60 * 1000,
  fullRefreshMs: 2 * 60 * 1000,
  refreshPointsPerHour: 1200,
  refreshPointsReserve: 1000,
  // Work on your PRs (addressing comments, fixing checks, merging main in)
  // in different repos runs at once, up to this many, each with its own
  // run of the coding agent.
  ownWorkAtOnce: 5,
  // The model each coding agent uses for each kind of run. Reviews,
  // follow-up checks, rule proposals and work on your PRs need the most
  // judgement, so they use the most capable. The quick check, just before
  // posting, for findings someone has already raised on the PR only compares
  // comments, so a small one is enough. Classifying what people raised in
  // their reviews is in between: whether a person wrote it, and which rule
  // covers it. These name the kind of model, and the latest of
  // each is used (see latest-models.js); an exact ID is used as it is.
  models: {
    claude: {
      review: process.env.REVIEW_MODEL || 'opus',
      repeats: process.env.REVIEW_REPEATS_MODEL || 'haiku',
      humanComments: process.env.REVIEW_HUMAN_COMMENTS_MODEL || 'sonnet'
    },
    codex: {
      review: process.env.REVIEW_CODEX_MODEL || 'astra',
      repeats: process.env.REVIEW_CODEX_REPEATS_MODEL || 'luna',
      humanComments: process.env.REVIEW_CODEX_HUMAN_COMMENTS_MODEL || 'sol'
    }
  },
  // How hard Codex thinks, unless a run asks for more: its own default for
  // the review model is low, too shallow for a review.
  codexEfforts: { review: 'medium', repeats: 'low', humanComments: 'medium' },
  // The same for a local model, which is weaker, and uses none of a plan to
  // think harder. It has the same time limit: reviewTimeoutMs.
  localEfforts: { review: 'high', repeats: 'low', humanComments: 'medium' },
  // Packages Codex's runs download, as they can't write to your own caches.
  codexToolsDir: join(cacheDir, 'codex-tools'),
  // Proposing rule changes weighs every finding since the last update, about
  // once every 30 PRs, so it thinks hardest: a shallow grouping or a rule
  // from one PR's quirk would still read convincingly.
  rulesAnalysisEffort: 'high',
  repeatsTimeoutMs: 5 * 60 * 1000,
  humanCommentsTimeoutMs: 10 * 60 * 1000,
  // How far back to look for merged PRs whose comments haven't been logged,
  // so none are missed while the bridge is off.
  humanCommentsDays: 14
}
