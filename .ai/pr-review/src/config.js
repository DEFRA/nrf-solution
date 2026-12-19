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
  // What the insights looked like when rule changes were last proposed, so
  // the next proposals can say what's changed since.
  lastRulesRunFile: join(prReviewDir, 'insights', 'last-rules-run.json'),
  // Rules moved, renamed, merged or dropped, so saved findings can be mapped
  // to where their rule is now. Append-only, like the logs.
  ruleRenamesFile: join(prReviewDir, 'insights', 'rule-renames.jsonl'),
  // Each applied analysis's report, committed with the changes it made.
  appliedAnalysesDir: join(prReviewDir, 'insights', 'applied-analyses'),
  // Each analysis of the findings for rule changes, until someone applies
  // it. Local only, not committed.
  rulesAnalysesDir: join(cacheDir, 'rules-analyses'),
  // Rule changes are best proposed from this many new PR reviews, and no
  // sooner than this many days after the last proposals, whichever is later.
  reviewsPerRulesRun: 15,
  daysPerRulesRun: 14,
  promptsDir: join(prReviewDir, 'prompts'),
  // This checkout of nrf-solution, so its files can be found in the
  // workspace's checkout too. Your PRs are worked on in worktrees under its
  // .worktrees, where you can step in.
  solutionDir: join(prReviewDir, '..', '..'),
  // The coding rules in this checkout, for the review skill's findings. The
  // bridge's reviews read the workspace's copy instead.
  rulesDir: join(prReviewDir, '..', 'rules'),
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
  // Tokens each Claude run used, for the review page's 5-hour total.
  usageFile: join(cacheDir, 'usage.jsonl'),
  usageWindowMs: 5 * 60 * 60 * 1000,
  settingsFile: join(cacheDir, 'settings.json'),
  // The rules version at each commit that changed the rules, and the rules
  // changed between two, so each is worked out once per machine.
  rulesCommitsFile: join(cacheDir, 'rules-commits.json'),
  // Open PRs' reviews, comments and state are read from GitHub in one query
  // every 5 seconds, or less often if that would use more than
  // refreshPointsPerHour of GitHub's 5,000 query points an hour (a query for
  // 6 PRs costs about 3). If fewer than refreshPointsReserve are left, checks
  // wait for the hour to reset, leaving the rest for reviews and your own gh.
  refreshMinMs: 5 * 1000,
  // After failed checks, the wait doubles each time, up to this.
  refreshMaxMs: 5 * 60 * 1000,
  refreshPointsPerHour: 2500,
  refreshPointsReserve: 1000,
  // Reviews, follow-up checks and rule proposals need the most judgement, so
  // they use the most capable model. "opus" always means the latest Opus.
  reviewModel: process.env.REVIEW_MODEL || 'opus',
  // The quick check, just before posting, for findings someone has already
  // raised on the PR. A small model is enough to compare comments.
  repeatsModel: process.env.REVIEW_REPEATS_MODEL ?? 'haiku',
  repeatsTimeoutMs: 5 * 60 * 1000
}
