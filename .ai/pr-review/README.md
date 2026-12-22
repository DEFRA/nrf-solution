# NRF PR review dashboard

Reviews PRs linked in #nrf-engineering-prs with Claude Code, and helps with your own PRs. Runs on your machine, with your Claude Code and `gh` logins.

## What it does

- **Others' PRs:** PRs linked in the channel appear at http://localhost:4747.
  - **Review** runs the `review-nrf-code` skill. Linked or `Depends-On:` PRs are reviewed together.
  - Findings are posted as one GitHub review of 🤖 comments, never an approval. Points already raised are skipped.
  - **Auto-review** reviews and posts without asking.
- **Follow-ups:** after new commits or replies to its comments, it resolves fixed threads and replies on the rest. It reads the whole PR, focusing on the new commits and what they break elsewhere, and reviews the whole PR afresh when they rework much of it. It never raises what its open threads already cover.
- **Slack reactions:**
  - 👀 reviewing, 💬 comments, ❌ failed, nothing if there's nothing to raise.
  - ✅ once every linked PR is approved and no reviewer still has comments open.
  - Back to 💬 if comments or a change request arrive after the ✅.
- **Merge Danger:** each PR description has a `## Merge Danger` section (see the `manage-pull-requests` skill).
  - A PR marked not reversible, or with a High blast radius, needs an approval with a comment saying the code was reviewed. Until then it gets no ✅ and isn't ready to merge.
  - The agent's review raises a Blocker if the diff contradicts the section. A missing section is ignored for now.
- **Ready to approve:** your comments resolved, checks, journey tests and SonarCloud passed, and you haven't approved yet.
- **Your PRs:**
  - **Address comments** has Claude fix or answer comments, push, reply and tag the reviewers in Slack. Numbered findings in a review's summary, and comments in the PR's conversation, count as comments too, each answered in one PR comment. Anything it can't fix or needs you to decide gets a reply tagging you, a red line on the dashboard, and a mention in Slack. Reply with your decision and it carries on: in the thread, or for a review summary or conversation comment, in a PR comment that tags the reviewer or quotes its reply.
  - **Auto-fix** also fixes failed CI checks and new SonarCloud issues caused by the PR, at most twice in a row, and says what it left.
    - For failed journey tests, Claude also gets the warnings and errors the services logged in the run (its `docker-compose-logs` artifact), each once with a count. These usually name the real cause, such as the backend rejecting a request.
    - When Claude says it fixed something but nothing was committed, the card shows what Claude said, and any Depends-On it asked for that the bridge wouldn't add.
    - Journey tests that failed while CI checked out the Depends-On PRs, before any test ran, aren't given to Claude: the card says why. That's two Depends-On PRs from one repo (`remote fork already exists`), or a Depends-On PR that doesn't merge with its main.
    - Failed journey tests are re-run once one of your PRs they depend on moves, since CI doesn't: when its head changes, or its head commit was made after the tests finished. Others' PRs aren't watched.
    - When SonarCloud's analysis itself fails, there's nothing to fix, so its scan is re-run, once per commit. If it fails again, or gives no result in 30 minutes, the card has a red line linking to the job to re-run.
    - It adds Depends-On lines only for PRs in the running services and journey tests (never nrf-library or nrf-solution), never a second PR from a repo the PR already depends on one in, and the card warns when a description has two: CI can't check them out, so keep only the top of the stack.
  - Keeps PRs up to date with main: merges (never rebases or force-pushes), with Claude resolving conflicts.
  - Notifies you when a PR is approved, and when it's ready to merge: approved, no comments waiting, checks passed.
- **Missed links:** at startup it rescans the channel (up to a week). Every 15 minutes it also finds your team's open PRs on GitHub.
- **Insights:** each finding is classified (severity, issue type and category, area, rule broken, preventable by lint, a rule or neither) and logged in `insights/`. Each review and finding also records when it ran (date and time), and each review the model it ran on (and its effort, if set), the commit and the lines it changed.
  - The Insights page breaks every finding down, at both stages together, including by repo. Open a row to see what's under it. A toggle counts every review, or only those since the rules were last updated from an analysis.
  - **Effect of rule changes** charts blockers and suggestions per review over time (by day, or by week once the reviews span more than 60 days), at both stages together, with a dashed line when each applied analysis's rule changes merged to main. Small edits to the rules by hand aren't marked. Follow-up checks are left out, as they only look at new commits. A table under the chart gives the same figures.
  - **PR timings** (its own page) charts, for the last 3 months by week or the last month by day, the median time from ready for review to first review and to approval, and from opened to merged. Every PR in the DEFRA `nrf-*` repos is read from GitHub once the bridge has started (about 20 searches of a point or so each, two at a time), then again in the background once an hour, unless GitHub's points are low, so the page doesn't wait. Both periods come from the one 3-month read. Nothing is saved. Reviews by the author, bots and AI reviewers don't count, nor do Dependabot's PRs: a review starting with 🤖 is an AI reviewer's, and so is a review with no text from an account that has posted one (its replies in threads). Times are elapsed hours, so weekends count.
  - **People's comments:** once an hour, the bridge reads the comments people left on the team's PRs merged in the last 14 days, each PR once, and logs the problems no agent's review had raised, with `"source": "human"`. The rules analysis gives them more weight: it reads each one, groups them by theme, and says in its report what it did about them.
    - Bots, the PR's author, people who can't push to the repo, and AI reviewers' comments are left out. Teammates' AI reviewers post from their own accounts, so they're told apart by their labels and signatures, then by Sonnet's judgement: a few may be misjudged either way.
    - Nobody's name or words are logged, only a general summary of the problem.
    - They aren't counted as reviews, or in the chart of findings per review.
    - It waits while GitHub's query points are low, and stops until the next hour if GitHub refuses a request for a rate limit.
  - **Who catches the blockers** gives each model's reviews, blockers, blockers per review, and how many were fixed or disputed, grouped by model name with its versions under it. The logs keep the exact model ID, such as `claude-opus-5-5`, and the page works the name out from it (`src/by-reviewer.js`). What people caught is given apart: it's only what no agent's review had raised, so isn't comparable.
  - Only production code counts: reviews of nrf-solution (tooling such as this bridge) aren't recorded.
  - The logs only grow, and `.gitattributes` merges them, so commit them now and then.
  - The `review-nrf-code` skill logs its findings there too. See [How findings are counted](#how-findings-are-counted).
  - When a teammate's agent has already reviewed the same commit, the two reviews' blockers are compared (`insights/overlaps.jsonl`), with the model each ran on, read from a marker hidden in the posted review. The Insights page shows how many only one review caught, to judge whether more than one AI review is worth it. The earlier review counts only what it posted, after leaving out points already raised, so the share is an upper bound.

## How findings are counted

1. **Each review records its findings.** Your bridge does this, and so does the `review-nrf-code` skill when a teammate runs it. Each finding gets an ID.
2. **Each comment on GitHub carries its finding's ID**, hidden at the end of the comment.
3. **Before posting, each review reads the PR's comments.** It doesn't post a point that's already there.
4. **If that comment has an ID, the point is logged as a repeat** of that finding.
5. **Insights count each problem once,** under whoever posted it first. If that review's findings were never committed, the repeat counts instead, so nothing is lost.
6. **Rerunning a review on the same PR or branch** doesn't record the same problem again.

Everyone commits `insights/` now and then, so all the findings end up in one place.

## Setup

1. Put `SLACK_BOT_TOKEN` (`xoxb-`) and `SLACK_APP_TOKEN` (`xapp-`) in `.ai/pr-review/.env` (git-ignored).
2. In `.ai/pr-review`, on Node 24 or later:

   ```sh
   npm ci      # once, and after the lockfile changes
   npm start   # the bridge and review page
   ```

3. Once 30 different PRs have been reviewed since the rules were last updated from an analysis (a PR reviewed again after new commits counts once), analyse the findings for rule changes. That's enough for a pattern in 1 PR in 10 to show in the 2 PRs a new rule needs, about 4 times in 5. The Improve rules & skills page says when it's due.

   Run it from the Improve rules & skills page. It runs Opus with high effort, as it weighs every finding at once. It reads every rule, skill and agent, `AGENTS.md`, and each repo's README and docs, with every submodule at its latest main in the bridge's workspace. It first runs Claude Code's `/doctor prompt-audit` on the same checkout, read-only, and weighs its findings in the report; if the audit fails, the analysis goes on without it. The report shows below the button, each section folded under its heading, after how long it took and anything that got in its way (tool calls refused or failed, and what the model said could be better): press **Apply recommended changes** once you've read it, or **Cancel** to discard it. `npm run insights` prints the findings by classification and outcome.

   - Pull main first to include teammates' findings.
   - **When the rules count as updated:** when an applied analysis's rule changes merge to main, read from git as the commit on main that added its report (`insights/applied-analyses/<id>.md`, committed with the changes). That's when the bridge's reviews start reading them. The 30-PR count, the analysis window, the Insights toggle and the chart lines all start from then. Reviews and findings saved before records had a time count as before an update on the same day. Until the changes merge, the pages say they haven't yet.
   - The analysis weighs the findings since the last rules update (all of them before the first), leaving out any found against an older wording of a rule edited since. Applying also saves a snapshot in `insights/last-rules-run.json` for the next analysis to compare with. Older findings are only counted per pattern, to spot ones that keep coming back. It aims for rules that make the coding agent leave fewer problems, and proposes cuts too.
   - An analysis isn't saved until it's applied: the page shows the latest one until the bridge restarts, and it's easy to run again. Applying saves its report in `insights/applied-analyses/`.
   - Applying needs `.ai/rules/` and `AGENTS.md` clean and matching main. It edits them, and turns on lint settings in each clean submodule on latest main, fixing the code they flag. It edits the Python rules in `impact-assessor/.ai/rules/` too, if that submodule is clean. Proposals for skills, agents and docs are listed under Not done, to make by hand.
   - Review with `git diff`, then commit `.ai/rules/`, `AGENTS.md` and `insights/` together. Raise a PR for each submodule's lint and rule changes; a setting that needed code fixes may be easier to review in a PR of its own.
   - It won't propose copying Sonar's rules into lint (for example `eslint-plugin-sonarjs`): SonarCloud's rules are set centrally, and lint mustn't drift from them.
   - If it fails part way: `git restore .ai/rules AGENTS.md` (and `git restore .` in changed submodules), then apply again.

- Slack tags: someone is tagged when the name on their GitHub profile matches their Slack name. Anyone who can't be matched is named by their GitHub login, and the Slack reply asks them to set their GitHub name.
- Changing the bridge: `npm test`, `npm run lint` and `npm run format`. Lint and format use the frontend's ESLint and Prettier and their configs, so run `npm ci` in `frontend` first. On top of the frontend's lint, it checks two of the team's rules: one object param on named functions, and functions under 40 lines of their own (functions inside them are counted on their own, so a factory passes). They're in `eslint-rules/`.
- Optional environment variables: `REVIEW_WEB_PORT` (4747), `REVIEW_CACHE_DIR` (`~/.cache/nrf-pr-review`), `REVIEW_MODEL` (`opus`), `REVIEW_REPEATS_MODEL` (`haiku`), `REVIEW_HUMAN_COMMENTS_MODEL` (`sonnet`).

## How it works

- **Slack:** Bolt in Socket Mode, restricted in code to channel `C0AE2HMMRQD` only (`src/channel.js`).
- **Workspace:** PRs are reviewed in a clone of nrf-solution in the cache folder, on `origin/main`, so reviews use main's rules and skills. Repos that aren't submodules are cloned under `.pr-review-repos/`. Git runs with hooks off.
- **Your PRs' worktrees:** addressing comments, fixing checks and resolving conflicts happen in a worktree in this checkout, `.worktrees/<repo>-<number>` (e.g. `.worktrees/frontend-675`), kept until the PR closes. To step in, `cd` there. If a worktree has commits not on GitHub (yours, say, made before someone else pushed), the bridge rebases them onto GitHub's branch, and the card says they'll go out with the next push the bridge makes; it doesn't push them on its own. If those commits conflict with GitHub's branch (nearly always the same change pushed from elsewhere while the bridge's push failed), it keeps them under a ref (`refs/pr-review/set-aside/<worktree>-<sha>`, e.g. `git -C frontend log refs/pr-review/set-aside/frontend-679-db1d1d6`), carries on from GitHub's branch, and the card says so until its next push. Clean merges of main not on GitHub, such as the bridge's own merge cut off before its push by a restart, are kept under the same kind of ref and dropped, and the PR is brought up to date again: only when every other commit is on main, and each merge is exactly what git makes merging its two parents without help, so it's redone exactly. A merge with conflicts resolved, a change of its own, or of another branch is left for you. The bridge leaves a worktree alone if it has uncommitted changes, a merge in progress, or commits not on GitHub that include a merge or come from main, and shows one red line saying what it couldn't do and why, naming the worktree: "Couldn't address comments: Claude didn't commit its changes, so nothing was pushed. Needs you in worktree .worktrees/frontend-675". If you have the branch checked out yourself (e.g. in `frontend`), the worktree is detached at GitHub's branch instead, since git allows a branch in one place only; it pushes to the branch by commit and leaves your checkout alone, so pull there to catch up. It stays detached after you switch away. A closed PR's worktree is removed once everything in it is on GitHub. Before Claude runs there, the bridge runs `npm ci` and any client build (`build:frontend`), again only when `package-lock.json` changes; if that fails, the worktree is left for you. If a worktree is left for you after Claude ran, the card shows what Claude said, which is often why nothing was committed. Hooks always run there, without the variables `npm start` sets for the bridge (with `npm_config_prefix` set, `nvm use` in a repo's hook refuses to run): Claude can't skip them, and before pushing the bridge runs the repo's pre-commit checks (`git:pre-commit-hook`) itself and your pre-push hook. It won't push commits that change `package.json`'s scripts, `.npmrc` or `.husky`, other than changes merged in from main. While a job runs, the dashboard shows its latest step.

  **Stepping in, by hand or with a coding agent:** it's often quicker to switch the submodule itself (e.g. `frontend`) to the PR's branch than to work in the worktree, since its `node_modules` and client build are already there. Do this only when the submodule has no uncommitted changes, or stash them and say so (`git stash push -m "before <branch>"`). Run `npm ci` only if `package-lock.json` differs between the two branches. Git allows a branch in only one place, so if the bridge's worktree for that PR is on the branch (not detached), first remove it, from the submodule (e.g. `git -C frontend worktree remove ../.worktrees/frontend-675`); if it holds work not on GitHub, commit it there first. When you're done, switch back and pop any stash.
- **Claude runs:** headless `claude -p` runs on your Claude Code login (your plan's allowance), with a tool allowlist, and no Slack tokens or Anthropic API key, so nothing is billed to an API account. The page shows the tokens they used in the last 5 hours. Reviews are read-only. Addressing comments can edit and commit in the PR's repo only, and only acts on comments from people with write access. The bridge does all posting and pushing itself, never forced.
- **GitHub:** every 5 seconds, one cheap GraphQL query (1 point for up to 30 PRs) checks which tracked PRs have changed: new commits, reviews, comments, threads resolved, checks or main moving on. Only those are read in full, and every PR is read in full every 2 minutes in case the check misses something. Checks slow down only if they've spent 1,200 of your 5,000 hourly query points in the last hour (5-second checks alone spend 720), and wait for the hour to reset if fewer than 1,000 are left. The PR timings page also waits then, rather than reading GitHub. At most 3 `gh` calls run at once, so bursts such as the startup scan can't trip GitHub's abuse limits; and once GitHub refuses a call for a rate limit, every `gh` call pauses rather than extending GitHub's block by retrying: until the hourly allowance resets if it's used up (read from the headers GitHub sends with one small query, as `gh api rate_limit` doesn't always match what GitHub enforces), otherwise for a minute, doubling each time, up to 10 minutes.
- **State:** jobs are kept in memory. Reviews are saved in `~/.cache/nrf-pr-review/reports/`, the page's settings in `settings.json` and token counts in `usage.jsonl` there, so the bridge starts as you left it.
- **Review page:** served on 127.0.0.1 only. Its settings are kept by the bridge, not the browser. API calls need the page's token and its own origin. Its Insights page (`/insights`) breaks the findings down and shows how they changed with the rules. Its Improve rules & skills page (`/improve-rules`) says when the rules are next due an update, analyses the findings for rule changes and applies them.
