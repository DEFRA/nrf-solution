---
name: review-nrf-code
description: Mandatory completion gate that reviews changed code against team coding standards. ALWAYS run after writing or changing any code in an nrf-* repository, before reporting the work as done — never skip it because tests pass.
run_as_subagent: true
---

## Run it in a fresh subagent

The agent that wrote the code must not run these steps itself: its context is long, the rules were read hours earlier, and it reviews its own reasoning. Spawn a fresh subagent with the Agent tool (for example `subagent_type: "general-purpose"`), and tell it to follow this skill's file for the repo and branch in question. Only the subagent runs the steps below. If you are that subagent, run them directly.

## Parameters

1. **Files to review** (optional) — specific file paths to review; defaults to every file changed on the current branch vs `origin/main`, committed or not (see step 2)
2. **GitHub PR URL** (optional) — if provided, use `gh pr diff <url>` to get the changed files instead of git diff

## Steps

1. Read [.ai/rules/index.md](../../rules/index.md) and all files it links to, to load the project coding standards.
2. Identify files to review:
   - If a GitHub PR URL was provided, run `gh pr diff <url> --name-only` to get the changed files, and `gh pr diff <url>` to read the diff content.
   - Otherwise, if files were passed as a parameter, use those.
   - Otherwise combine all of these, after `git fetch origin main`: `git diff --name-only origin/main...HEAD` (committed on the branch), `git diff --name-only HEAD` (staged and unstaged) and `git ls-files --others --exclude-standard` (untracked).
   - Review every one of those files, whoever wrote it, including uncommitted work carried over from an earlier session. Code in the PR is in scope even if this session didn't write it.
   - If there are no files, report that there is nothing to review and stop.
3. For each file, read the file and any associated test files in the same directory (`*.test.js`, `*.acceptance.test.js`).
4. Run the automated checks and report each failure as a Blocker:
   - `npm run lint` in the repo, which includes `local/no-object-jsdoc-type` (no `{object}` JSDoc types).
   - `node .ai/skills/tools/check-fixture-literals.mjs <repo-dir>` from the nrf-solution root, which lists literals in the changed test lines that a fixture already holds.
5. Review each file against the rules loaded in step 1, going through the Checklist at the top of `javascript.md` and `tests.md` one line at a time.
6. **Check across files.** The review in step 5 reads one file at a time, so it misses copies spread over several files. For the files under review:
   - For each string, number or date literal in a test file that a test could share (names, IDs, texts, times, expected messages), grep every test file in the repo and `src/test-utils/fixtures/` for the same value. A value typed in two or more test files, or already held by a fixture, is a Blocker under the fixture rule in `tests.md`; name every file and line.
   - For each inline JSDoc type (`{{ ... }}`, `Awaited<ReturnType<...>>`, `import(...)` shapes) and each new `@typedef`, grep the repo for the same or an equivalent shape. A shape that already has a typedef, or that is written out in two or more places, is a Blocker under the typedef rule in `javascript.md`.
   - For each new exported option, enum value or fault in a test helper, check that a test in the files under review uses it. Report an unused one as a Suggestion: coverage tools do not measure `src/test-utils/`.
7. Output a structured report grouped by file. Within each file, group findings by severity:
   - **Blocker** — violates a project rule and must be fixed before merge
   - **Suggestion** — improvement that would be good to address but is not a rule violation

8. **Feed findings back into the rules.** Always do this, even when the findings are all Suggestions, and even if the rules loaded in step 1 already seem complete. For each finding, ask: "Would a rule in `.ai/rules/` have prevented this reaching a PR?"
   - Only capture recurring, generalisable problems. Ignore unique, one-off or edge cases, and anything specific to a single file or feature.
   - If a finding is a Suggestion or Blocker that no existing rule covers, or an existing rule is too vague/ambiguous to have prevented it, update the relevant file in `.ai/rules/` (`javascript.md`, `tests.md`, `html.md`, `styles.md`), following that file's existing style, section structure and level of detail. Add to or tighten an existing rule rather than duplicating it. Keep each rule short, imperative and checkable, with a brief example only if it removes ambiguity.
   - If a new rule file is genuinely needed, create it and link it from `.ai/rules/index.md`.
   - Do not weaken or remove existing rules, and do not add rules for findings you are unsure are real problems.
   - Make the edits directly in the working tree of the nrf-solution repo (do not commit or push) so the user can review them in the diff.

## Output format

For each file with findings:

```
### path/to/file.js

**Blockers**
- Line 42: `logger.error('message')` — first param must be an error instance, not a string

**Suggestions**
- Line 10: function `doThing` has 4 primitive params — consider using an object param
```

If a file has no findings, omit it from the report.

After the per-file findings, if any rules were updated in step 8, add a section:

```
### Rule updates
- .ai/rules/javascript.md: added "<short rule summary>" (prevents: <finding>)
```

If no rule changes were warranted, omit this section.

End with a one-line summary: total files reviewed, total blockers, total suggestions, total rules updated.

## Fixing findings

When fixing a finding, from this review or from a reviewer on the PR, fix the pattern, not just the line reported. Before calling it fixed, search every file in the PR for other instances, and in a stack of PRs search every branch in the stack. Fix each instance on the branch that introduced it.

## Posting to GitHub

If a GitHub PR URL was provided, after outputting the report ask the user whether they want to post it on the PR. Post only if they confirm, or if the caller explicitly asked to post (for example a `post` argument). A PR URL alone is not consent to publish. Post each finding as an inline review comment on the line(s) it refers to, not as one summary comment. If there are no findings, post nothing:

1. Get the head commit: `gh pr view <url> --json headRefOid -q .headRefOid`.
2. Work out each finding's line numbers in the **new** version of the file (the `+` side of `gh pr diff <url>`): take the hunk's `+start` and count down through context and `+` lines, skipping `-` lines. Re-check each number against the diff before posting. Anchor a multi-line finding with `start_line` and `line`; use `"side": "RIGHT"`.
3. Post one review with all the comments: `gh api repos/<owner>/<repo>/pulls/<number>/reviews --method POST --input -`, with `commit_id`, `event: "COMMENT"` (never `APPROVE` or `REQUEST_CHANGES`), a one-line `body` with the totals, and a `comments` array of `{ path, line, start_line?, side, body }`. Start each comment body with `**Blocker:**` or `**Suggestion:**`.
4. A finding that has no line in the diff (for example a missing file or a lint failure) goes in the review `body` instead.

> **Note:** `gh` may only be used for `gh pr diff`, `gh pr view --json headRefOid`, and `gh api` calls to the PR's `reviews` and `comments` endpoints (posting, and deleting a comment you posted by mistake). Do not use any other `gh` subcommands (e.g. `gh pr create`, `gh pr merge`, `gh issue`).

## Subagent behaviour

If a GitHub PR URL was provided and the caller explicitly asked to post (for example a `post` argument), post the review yourself (see "Posting to GitHub") before returning, and include the review's URL. Otherwise do not post: return the findings so the main agent can ask the user first. Return only the structured findings report, the "Rule updates" section (if any) and the one-line summary to the main agent. Do not include preamble, tool call narration, or explanation of steps taken.
