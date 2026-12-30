---
name: multi-model-reviewer
description: Manual only, started by typing /multi-model-reviewer. A Claude-and-Codex review of a PR, a branch, the current branch, or every local branch for a Jira ticket, in this repo or a submodule. Covers bugs, regressions, security, missing tests and coding standards (it runs review-nrf-code as a third reviewer).
argument-hint: "[pr-url ... | ticket-number | repo-dir] [pr-number | branch-name] [base-branch] [codex-model] [major] [post]"
disable-model-invocation: true
---

Arguments: `$ARGUMENTS`, in this order, all optional:

- **PR URLs**: one or more GitHub PR URLs, in place of Repo and Target. The repo name gives Repo: `nrf-solution` is `.`, and `nrf-<dir>` is `<dir>`. With several, run every step for each PR, start all their reviewers together, and give each PR its own section in the report and its own question in step 7.
- **Ticket number**: a Jira key such as `NRF2-1496`, in any case, in place of Target. Reviews the local branches with that number in their name, in every repo, or only in Repo if it is given. See step 1.
- **Repo**: `.` for nrf-solution, or a submodule directory (`frontend`, `backend`, `impact-assessor`, `journey-tests`, `admin-frontend`, `performance-tests`). If the first argument is none of these, treat it as the Target and use the repo of the current directory.
- **Target**: PR number or branch name. Default `HEAD`.
- **Base**: base branch override.
- **Codex model**: any argument starting with `gpt-`, in any position. Default `gpt-6.3-astra`.
- **`major`**: the literal word, in any position. Reports and posts only `blocking` and `major` findings.
- **`post`**: the literal word, in any position. Posts the `blocking` and `major` findings to the PR (step 8) without asking first; the comments are still listed before they are sent.

**Review only.** Never fix what is under review: do not edit, commit or push to the reviewed repos or branches, and do not offer to. A finding may suggest a fix for the author to make. Code broken or changed to prove a finding stays in the scratch directory.

Resolve Repo to an absolute path, `<repo>`. Run every `git` command as `git -C <repo>` and every `gh` command from inside `<repo>`. A submodule is its own GitHub repo, so PR numbers belong to it, not to nrf-solution.

1. Pin both ends to SHAs. Never check out files in `<repo>`; only the scratch clone in step 3 has a checkout.
   - PR number (strip any `#`): get its base and state with `gh pr view <num> --json baseRefName,state`. If the state is `CLOSED` or `MERGED`, stop and say so: a review cannot change it. Otherwise run `git fetch origin <base>` and `git fetch origin pull/<num>/head`. If Base was given, run `git fetch origin <Base>` before the `pull/<num>/head` fetch. Head is `git rev-parse FETCH_HEAD`, read straight after the second fetch.
   - Ticket number: in `.` and each submodule, list the matching local branches with `git for-each-ref --format='%(refname:short)' refs/heads | grep -iE '<ticket>([^0-9]|$)'`, so `NRF2-149` does not match `NRF2-1496`.
     - Show the repos and branches found before starting. If nothing matches, say so and stop. If one repo has several matches, ask which to review.
     - For each match run `git fetch origin`. Head is the local branch, `refs/heads/<branch>`, even if `origin/<branch>` exists. If `origin/<branch>` has commits the local one does not, say how many are excluded. If the branch is checked out and the tree is dirty, say that uncommitted changes are excluded.
     - Skip a branch with an empty diff and say so. Run every other step for each branch, start all their reviewers together, and give each repo its own section in the report. Treat them as branches, not PRs: nothing is posted, and step 7 asks one question for all of them.
   - Otherwise: run `git fetch origin`. Head is `origin/<target>`, or the local ref if there is no remote one, or `HEAD` if Target is empty. If a local branch of that name has commits that `origin/<target>` does not (`git rev-list --count origin/<target>..<target>`), say how many unpushed commits are excluded.
   - Base is `origin/<Base>` if given, else the PR's base, else `origin/main`.
   - Stop if the diff is empty. If Target is `HEAD` and the tree is dirty, say that uncommitted changes are excluded.

2. Give Codex and the Claude bug reviewer this prompt, with the repo path and SHAs filled in. Leave out the sentences from "The service is not live" to "is a bug" if the root `AGENTS.md` no longer has its "Not live yet" section:

   > Review `git -C <repo> diff <base-sha>...<head-sha>` for bugs, regressions, security issues and missing tests. Do not report coding standards or style: a separate review covers them. The working tree may be on another revision: read files only with `git -C <repo> show <head-sha>:<path>`. Do not read commit messages or PR text. Do not edit files. The service is not live: old quotes and users are test data that can be deleted, and services can be incompatible for a short time while they deploy. Do not report missing backfills, handling for old rows, support for an old contract or deploy order. Reference data (EDPs, base prices, spatial layers) is real, and a caller left on an old contract is a bug. For each finding give severity, path, line and a concrete failure scenario. Severity is one of: `blocking` (breaks production, loses or exposes data, or fails a main journey), `major` (a real bug, or a missing test for important behaviour, to fix before merge) or `minor` (anything else worth fixing).

3. Start all three before reading any result:
   - Codex, as a background command, with the prompt saved to a scratch file first (its backticks would be executed inside double quotes): `codex exec -C <repo> -m <codex-model> -c model_reasoning_effort=medium -s read-only --ephemeral -o <result-file> - < <prompt-file>`
   - Claude: a fresh subagent, not a fork.
   - Standards: another fresh subagent, told to follow [review-nrf-code](../review-nrf-code/SKILL.md) on a scratch clone of the head, so its checks run on the reviewed code and not on what is checked out. Make the clone first:
     1. `git clone -q --shared --no-checkout <repo> <clone>`, with `<clone>` in the scratch directory.
     2. `git -C <clone> update-ref refs/remotes/origin/main <base-sha>`, so "changed against origin/main" means this diff.
     3. `git -C <clone> checkout -q --detach <head-sha>`, then link the repo's `node_modules` into it.

     Give the subagent `<clone>` as the repo, the list of changed files and these differences from that skill:
     - Skip its `git fetch`, and do not pass the PR URL. Do not read commit messages or PR text, and do not post.
     - Skip its ticket and spec check (`checking-requirements.md`), its Merge Danger check and the report's Requirements section: step 4 does them.
     - Check `<clone>` with `npm run format:check` and `npm run lint`, or `<repo>/.venv/bin/ruff format --check .` and `<repo>/.venv/bin/ruff check .` for impact-assessor. If the repo has no such check or it cannot run, say so. Run `check-fixture-literals.mjs` on `<clone>`.
     - Do not record the findings (its step 8), and do not edit any file.

4. Check every finding against `git -C <repo> show <head-sha>:<path>`.
   - Drop a finding only if it is wrong, or if "Not live yet" in the root `AGENTS.md` rules it out. If Codex or the Claude bug reviewer reports standards or style, keep it only if the standards review found it too. For a standards finding, also check that this diff added or changed the code and that any rule it names is in `.ai/rules/`; drop it otherwise. Keep one that names no rule if the problem is real. A standards `Blocker` becomes `major`, and a `Suggestion` or `Nit` becomes `minor`. If other tests partly cover it, keep it as `minor` and say what is covered.
   - Prove any finding that a test cannot fail: export the head with `git -C <repo> archive <head-sha>` to a scratch directory, link the repo's installed dependencies, break the code there and run the test. If it cannot be run, mark the finding "not proven by running".
   - Only now check the diff against its Jira ticket and feature spec, following [checking-requirements.md](../review-nrf-code/references/checking-requirements.md) to find, read and compare them. Tag each finding `AC check`. Its `Blocker` becomes `major`, or `blocking` if it fits that definition in step 2, and its `Suggestion` becomes `minor`. Correct any finding or suggested fix that contradicts a requirement: that needs a product decision, not just a code change.
   - If Target is a PR, check the `## Merge Danger` section of its body as step 6 of [review-nrf-code](../review-nrf-code/SKILL.md) describes. Add a section that understates the danger as a `major` finding tagged `Standards`.
   - If a ticket number was given, use that ticket, and compare it and its spec with all the reviewed branches together. A criterion is a mismatch only if none of them meets it and `origin/main` in the repo it belongs to does not already meet it. List the criteria that no reviewed branch covers, and say where each is met or that it is missing.
   - For a finding that depends on another PR (a `Depends-On:` line, a PR named in the body, a code comment or another finding), read that PR's state with `gh pr view <url> --json state` before keeping it. Never ask for a change in a closed or merged PR: ask for it in the one under review.
     - Merged: drop the finding.
     - Closed without merging: keep it, and ask the PR under review to name where that change now lives, or to stop depending on it.
   - Merge duplicates last, across Claude, Codex, the standards review and the AC check. Two findings are duplicates if one fix would resolve both, even when the path, line or wording differs. Keep the clearest one, list every affected line in it, and tag every reviewer that raised it. A missing test for a bug already listed belongs in that bug's finding.
   - If Target is a PR, only now read what has already been raised: `gh api --paginate` on `repos/<owner>/<repo>/pulls/<num>/comments`, `pulls/<num>/reviews` and `issues/<num>/comments`, plus any review the user has shared in this session. Compare by problem, not by line or wording, and include resolved threads. Mark a match "already raised" with a link or its source. If ours adds something new, say what in one sentence.

5. Output the repo, the reviewed SHAs and the Claude and Codex model IDs used, then one list grouped by `blocking`, `major` and `minor`, each tagged `Claude`, `Codex`, `both`, `Standards` or `AC check` (more than one if merged). List dropped findings at the end with the reason. With `major`, leave out minor and dropped findings but give their counts ("3 minor and 1 dropped not shown"), so a short report does not read as a clean one. If Codex or the Claude bug reviewer failed, put "Single-model review: <name> failed, <reason>" first.

6. End with a line on coding standards: "Coding standards checked at <short-head-sha>: <n> major, <n> minor", plus any check that could not run. If the standards review failed, say "Coding standards not checked: <reason>" instead. Then name the ticket and spec checked, or say which could not be found or read. If the ticket links to no spec, ask the user for one, unless `checking-requirements.md` says that kind of ticket does not need it.

7. Ask for the next step, unless `post` was given (then go to step 8). Use the AskUserQuestion tool, or a numbered list if it is not available. Put the counts in the question, for example "Frontend PR 682: 0 blocking, 1 major, 2 minor. What next?". Offer only the options that apply, at most four, in this order:
   - **Post blocking and major to the PR**: Target is a PR and there are any to post. Say how many comments, and how many `minor` findings are left out.
   - **Choose which to post**: Target is a PR and there are `minor` findings shown, or two or more findings. Then ask for the numbers. This is the only way to post a `minor` finding.
   - **Show minor findings**: `major` was given and some were hidden. Show them, then ask again.
   - **Retry coding standards**: the standards review failed. Run it again, then ask again.
   - **Finish**: do nothing more.

   If only "Finish" applies, do not ask: say there is nothing to post and stop.

   If more than four apply, leave out "Choose which to post" and say in the "Post blocking and major" description that they can reply with numbers instead.

8. Post to GitHub only on `post` or the user's choice in step 7. Post `blocking` and `major` findings, and a `minor` one only if the user picked it by number: `post` or a general yes does not cover it. Tell the user which findings were not posted. First show the exact text to be sent: the review `body`, then a numbered list of comments, each with its path, line(s) and full text including the signature. Unless `post` was given, get a yes to that text before sending it. If they change the wording, show the changed comments again. Read [posting-to-github.md](../review-nrf-code/references/posting-to-github.md) and follow it for line numbers, the API call and the allowed `gh` commands, with these differences:
   - Use the reviewed head SHA as `commit_id` and take line numbers from the diff in step 2. If the PR's head has moved since, say so in the review `body`.
   - If a finding is on a line outside the diff, GitHub rejects the comment. Put it on the changed line that causes the problem and name the real path and line in the text. If no changed line causes it, put it in the review `body`.
   - Start each comment with `**Blocking:**`, `**Major:**` or `**Minor:**`.
   - End each comment with a signature naming only the models that raised the finding, by exact model ID: `_Found by Claude (<claude-model-id>) and Codex (<codex-model-id>)_`, or just the one. For a `Standards` finding use `_Found by Claude (<claude-model-id>), coding standards check_`, and for an `AC check` finding use `_Found by Claude (<claude-model-id>), acceptance criteria check_`.
   - End the review `body` with `_Multi-model review by Claude (<claude-model-id>) and Codex (<codex-model-id>), at <short-head-sha>_`. If Codex or the Claude bug reviewer failed, name only the one that ran and include the "Single-model review" line.
   - Leave out dropped findings, "already raised" findings and the coding standards, ticket and spec lines. Never post a finding that came from someone else's review. If nothing is left, say so and post nothing.
   - Just before posting, read the PR's comments, reviews and head SHA again, as in step 4. Leave out any finding that a newer comment already raises, or that a newer commit already fixes, and tell the user which and why. If a newer reply disputes a finding, check it again before posting. If this leaves nothing, post nothing. Leaving a finding out needs no second yes, but show any reworded comment again and, unless `post` was given, get a yes to it.
   - Afterwards, give the user the review's URL.
