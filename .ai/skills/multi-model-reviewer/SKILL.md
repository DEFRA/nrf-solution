---
name: multi-model-reviewer
description: Use when asked for a multi-model, second-opinion, or Claude-and-Codex review of a PR, a branch, or the current branch, in this repo or a submodule. Covers bugs, regressions, security and missing tests, not coding standards (use review-nrf-code for those).
argument-hint: "[repo-dir] [pr-number | branch-name] [base-branch] [codex-model] [major] [post]"
disable-model-invocation: true
---

Arguments: `$ARGUMENTS`, in this order, all optional:

- **Repo**: `.` for nrf-solution, or a submodule directory (`frontend`, `backend`, `impact-assessor`, `journey-tests`, `admin-frontend`, `performance-tests`). If the first argument is none of these, treat it as the Target and use the repo of the current directory.
- **Target**: PR number or branch name. Default `HEAD`.
- **Base**: base branch override.
- **Codex model**: default `gpt-6.3-astra`.
- **`major`**: the literal word, in any position. Reports and posts only `blocking` and `major` findings.
- **`post`**: the literal word, in any position. Posts the findings to the PR (step 8) without asking first; the comments are still listed before they are sent.

Resolve Repo to an absolute path, `<repo>`. Run every `git` command as `git -C <repo>` and every `gh` command from inside `<repo>`. A submodule is its own GitHub repo, so PR numbers belong to it, not to nrf-solution.

1. Pin both ends to SHAs. Never check out files.
   - PR number (strip any `#`): get its base and state with `gh pr view <num> --json baseRefName,state`. If the state is `CLOSED` or `MERGED`, stop and say so: a review cannot change it. Otherwise run `git fetch origin <base>` and `git fetch origin pull/<num>/head`. Head is `git rev-parse FETCH_HEAD`, read straight after the second fetch.
   - Otherwise: run `git fetch origin`. Head is `origin/<target>`, or the local ref if there is no remote one, or `HEAD` if Target is empty.
   - Base is `origin/<Base>` if given, else the PR's base, else `origin/main`.
   - Stop if the diff is empty. If Target is `HEAD` and the tree is dirty, say that uncommitted changes are excluded.

2. Give both reviewers this prompt, with the repo path and SHAs filled in:

   > Review `git -C <repo> diff <base-sha>...<head-sha>` for bugs, regressions, security issues and missing tests. Do not report coding standards or style: a separate review covers them. The working tree may be on another revision: read files only with `git -C <repo> show <head-sha>:<path>`. Do not read commit messages or PR text. Do not edit files. For each finding give severity, path, line and a concrete failure scenario.

3. Start both before reading either result:
   - Codex, as a background command, with the prompt saved to a scratch file first (its backticks would be executed inside double quotes): `codex exec -C <repo> -m <codex-model> -c model_reasoning_effort=medium -s read-only --ephemeral -o <result-file> - < <prompt-file>`
   - Claude: a fresh subagent, not a fork.

4. Check every finding against `git -C <repo> show <head-sha>:<path>`.
   - Drop a finding only if it is wrong, or is about standards or style. If other tests partly cover it, keep it as `minor` and say what is covered.
   - Prove any finding that a test cannot fail: export the head with `git -C <repo> archive <head-sha>` to a scratch directory, link the repo's installed dependencies, break the code there and run the test. If it cannot be run, mark the finding "not proven by running".
   - If Target is a PR, only now read its title and body, then each Jira ticket they name with [util-read-jira-ticket](../util-read-jira-ticket/SKILL.md). Compare the diff with every acceptance criterion. Add each mismatch as a finding tagged `AC check`, and correct any finding or suggested fix that contradicts a criterion: that needs a product decision, not just a code change. If there is no ticket or it cannot be read, say so in the report.
   - For a finding that depends on another PR (a `Depends-On:` line, a PR named in the body, a code comment or another finding), read that PR's state with `gh pr view <url> --json state` before keeping it. Never ask for a change in a closed or merged PR: ask for it in the one under review.
     - Merged: drop the finding unless the PR under review needs that change released first and it is not; then say what waits for the release.
     - Closed without merging: keep it, and ask the PR under review to name where that change now lives, or to stop depending on it.
   - Merge duplicates last, across Claude, Codex and the AC check. Two findings are duplicates if one fix would resolve both, even when the path, line or wording differs. Keep the clearest one, list every affected line in it, and tag every model that raised it. A missing test for a bug already listed belongs in that bug's finding.
   - If Target is a PR, only now read what has already been raised: `gh api --paginate` on `repos/<owner>/<repo>/pulls/<num>/comments`, `pulls/<num>/reviews` and `issues/<num>/comments`, plus any review the user has shared in this session. Compare by problem, not by line or wording, and include resolved threads. Mark a match "already raised" with a link or its source. If ours adds something new, say what in one sentence.

5. Output the repo, the reviewed SHAs and the Claude and Codex model IDs used, then one list grouped by `blocking`, `major` and `minor`, each tagged `Claude`, `Codex`, `both` or `AC check`. List dropped findings at the end with the reason. With `major`, leave out minor and dropped findings but give their counts ("3 minor and 1 dropped not shown"), so a short report does not read as a clean one. If a reviewer failed, put "Single-model review: <name> failed, <reason>" first.

6. End with a line on coding standards. This review does not check them, so unless [review-nrf-code](../review-nrf-code/SKILL.md) ran on this head SHA in this session, say "Coding standards not checked: no `review-nrf-code` run seen for this head." Do not run it unless the user picks it in step 7: it reads the working tree and can edit `.ai/rules/`.

7. Ask for the next step, unless `post` was given (then go to step 8). Use the AskUserQuestion tool, or a numbered list if it is not available. Put the counts in the question, for example "Frontend PR 682: 0 blocking, 1 major, 2 minor. What next?". Offer only the options that apply, at most four, in this order:
   - **Post all to the PR**: Target is a PR and there are findings to post. Say how many comments.
   - **Choose which to post**: as above, with two or more findings. Then ask for the numbers.
   - **Show minor findings**: `major` was given and some were hidden. Show them, then ask again.
   - **Check coding standards**: `review-nrf-code` has not run on this head. Run it in a fresh subagent as that skill says, with the PR URL if there is one, then ask again. Without a PR, offer it only if the head is what is checked out.
   - **Finish**: do nothing more.

   If more than four apply, leave out "Choose which to post" and say in the "Post all" description that they can reply with numbers instead.

8. Post to GitHub only on `post` or the user's choice in step 7. First show the exact text to be sent: the review `body`, then a numbered list of comments, each with its path, line(s) and full text including the signature. Unless `post` was given, get a yes to that text before sending it. If they change the wording, show the changed comments again. Read [posting-to-github.md](../review-nrf-code/references/posting-to-github.md) and follow it for line numbers, the API call and the allowed `gh` commands, with these differences:
   - Use the reviewed head SHA as `commit_id` and take line numbers from the diff in step 2. If the PR's head has moved since, say so in the review `body`.
   - Start each comment with `**Blocking:**`, `**Major:**` or `**Minor:**`.
   - End each comment with a signature naming only the models that raised the finding, by exact model ID: `_Found by Claude (<claude-model-id>) and Codex (<codex-model-id>)_`, or just the one. For an `AC check` finding use `_Found by Claude (<claude-model-id>), acceptance criteria check_`.
   - End the review `body` with `_Multi-model review by Claude (<claude-model-id>) and Codex (<codex-model-id>), at <short-head-sha>_`. If a reviewer failed, name only the one that ran and include the "Single-model review" line.
   - Leave out dropped findings, "already raised" findings and the coding standards line. Never post a finding that came from someone else's review. If nothing is left, say so and post nothing.
   - Read the PR's comments again just before posting, in case one was added since step 4.
   - Afterwards, give the user the review's URL.
