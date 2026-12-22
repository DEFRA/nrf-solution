# Posting to GitHub

If a GitHub PR URL was provided, after outputting the report ask the user whether they want to post it on the PR. Post only if they confirm, or if the caller explicitly asked to post (for example a `post` argument). A PR URL alone is not consent to publish. Post each finding as an inline review comment on the line(s) it refers to, not as one summary comment. If there are no findings, post nothing:

1. Get the head commit: `gh pr view <url> --json headRefOid -q .headRefOid`.
2. Work out each finding's line numbers in the **new** version of the file (the `+` side of `gh pr diff <url>`): take the hunk's `+start` and count down through context and `+` lines, skipping `-` lines. Re-check each number against the diff before posting. Anchor a multi-line finding with `start_line` and `line`; use `"side": "RIGHT"`.
3. Post one review with all the comments: `gh api repos/<owner>/<repo>/pulls/<number>/reviews --method POST --input -`, with `commit_id`, `event: "COMMENT"` (never `APPROVE` or `REQUEST_CHANGES`), a one-line `body` with the totals, and a `comments` array of `{ path, line, start_line?, side, body }`. Start each comment body with `**Blocker:**`, `**Suggestion:**` or `**Nit:**`. End it with a blank line and `<!-- nrf-finding:<ID> -->`, using the ID step 8 of SKILL.md printed for that finding, so the comment can be matched to its log entry (GitHub hides it). Leave it out if the findings weren't recorded.
4. A finding that has no line in the diff (for example a missing file or a lint failure) goes in the review `body` instead.

> **Note:** `gh` may only be used for `gh pr diff`, `gh pr view --json headRefOid`, and `gh api` calls to the PR's `reviews` and `comments` endpoints (posting, and deleting a comment you posted by mistake). Do not use any other `gh` subcommands (e.g. `gh pr create`, `gh pr merge`, `gh issue`).
