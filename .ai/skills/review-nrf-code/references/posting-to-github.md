# Posting to GitHub

If a GitHub PR URL was provided, after outputting the report ask the user whether they want to post it on the PR. Post only if they confirm, or if the caller explicitly asked to post (for example a `post` argument). A PR URL alone is not consent to publish. Post each finding as an inline review comment on the line(s) it refers to, not as one summary comment. If there is nothing to post, post nothing.

## What to post

Each comment costs the author time, so post only what they clearly need to act on:

- **Blockers:** post them.
- **Suggestions:** post one only if a rule in `.ai/rules/` clearly covers that kind of problem, and you're sure it's worth the author's time here. If in any doubt, don't.
- **Nits:** don't post them.

List what you don't post in the report's "Left for you" section (see [output-format.md](output-format.md)), and tell the user. Post one of those only when they ask for it by name or number. A general yes to posting the review, or a `post` argument, doesn't cover them.

## How to post

1. Get the head commit: `gh pr view <url> --json headRefOid -q .headRefOid`.
2. Work out each finding's line numbers in the **new** version of the file (the `+` side of `gh pr diff <url>`): take the hunk's `+start` and count down through context and `+` lines, skipping `-` lines. Re-check each number against the diff before posting. Anchor a multi-line finding with `start_line` and `line`; use `"side": "RIGHT"`.
3. Post one review with all the comments: `gh api repos/<owner>/<repo>/pulls/<number>/reviews --method POST --input -`, with `commit_id`, `event: "COMMENT"` (never `APPROVE` or `REQUEST_CHANGES`), a `body`, and a `comments` array of `{ path, line, start_line?, side, body }`, in the format below.
4. A finding that has no line in the diff (for example a missing file or a lint failure) goes in the review `body` instead.

## Comment format

Use exactly this, so people and tools can tell an AI review from a person's, and which model wrote it:

```
🤖 **Blocker:** <the finding>

_Reviewed by <model>_

<!-- nrf-finding:<ID> -->
```

- **Label:** `🤖 **Blocker:**`, `🤖 **Suggestion:**` or `🤖 **Nit:**`.
- **Model:** the exact ID of the model that reviewed, from the end of the report, as `<model-id>`, written as the model's own ID (never copy an example). If you're posting for a reviewer that ran as a subagent, that may not be your own. If several models reviewed, give only those that raised this finding, separated by commas. Leave the line out if the report doesn't name a model.
- **ID:** the one step 8 of SKILL.md printed for the finding, so the comment can be matched to its log entry (GitHub hides it). Leave the line out if the findings weren't recorded.

The review `body` has, with a blank line between each:

1. `🤖 Review agent: <totals>`, for example `🤖 Review agent: 1 blocker, 2 suggestions`. The PR review bridge in `.ai/pr-review` uses this prefix to tell agent reviews from your own.
2. Any findings with no line in the diff, each as ``- `<file>`: `` followed by its label, text and ID line as above, without the model line.
3. `_Reviewed by <model>_`, naming every model that reviewed, if known.

> **Note:** `gh` may only be used for `gh pr diff`, `gh pr view --json` (for `headRefOid`, `title`, `headRefName` and `body`), and `gh api` calls to the PR's `reviews` and `comments` endpoints (posting, and deleting a comment you posted by mistake). Do not use any other `gh` subcommands (e.g. `gh pr create`, `gh pr merge`, `gh issue`).
