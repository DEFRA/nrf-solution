---
name: review-nrf-code
description: Mandatory completion gate that reviews changed code against team coding standards. ALWAYS run after writing or changing any code in an nrf-* repository, before reporting the work as done — never skip it because tests pass.
context: fork
background: false
---

## Run in a fresh subagent

The agent that wrote the code must not run these steps itself: its context is long, the rules were read hours earlier, and it reviews its own reasoning.

- **If this conversation started with this review, you are the fresh subagent.** Run the steps below yourself and don't start another agent.
- **If you can see earlier work in this conversation**, start a fresh subagent however your tool does it, and tell it to read and follow this file for the repo and branch, or PR, in question. If your tool has no subagents, ask the user to run the review in a new session.

Claude Code starts the subagent itself, from `context: fork` above; other tools ignore that setting. Either way the subagent can't see your conversation, so pass it the repo and branch, or the PR URL.

- **Model:** unless the user asks for another, set `model: "opus"` on the Agent call, and for a review of a batch of changes also `effort: "low"`. Low effort keeps Opus's judgement on bugs that span files while cutting most of its thinking time, as most of a batch review is checking code against written rules. A review of the whole branch, such as before raising a PR, runs at the default effort. Tell the subagent the model and effort you set, for step 9.
- **Scope:** after a batch of changes, pass the files you changed in it as **Files to review**, and the commit the batch started from (`HEAD` if nothing is committed yet). Without them, the review covers the whole branch against `origin/main`, which on a long-lived branch is hundreds of files reviewed again on every run. Leave them out only for a review of the whole branch, such as before raising a PR.

## Parameters

1. **Files to review** (optional) — specific file paths to review, and optionally the commit the changes started from; defaults to every file changed on the current branch vs `origin/main`, committed or not (see step 2)
2. **GitHub PR URL** (optional) — if provided, use `gh pr diff <url>` to get the changed files instead of git diff

## Steps

1. Read [.ai/rules/index.md](../../rules/index.md) and all files it links to, to load the project coding standards.
2. Identify files to review:
   - If a GitHub PR URL was provided, run `gh pr diff <url> --name-only` to get the changed files, and `gh pr diff <url>` to read the diff content.
   - Otherwise, if files were passed as a parameter, use those. Read their diff since the commit given (`git diff <commit> -- <files>`, plus any untracked ones in full), and review the lines it changes; read the rest of each file for context, and report what's outside the change only if the change makes it wrong.
   - Otherwise combine all of these, after `git fetch origin main`: `git diff --name-only origin/main...HEAD` (committed on the branch), `git diff --name-only HEAD` (staged and unstaged) and `git ls-files --others --exclude-standard` (untracked).
   - Review every one of those files, whoever wrote it, including uncommitted work carried over from an earlier session. Code in the PR is in scope even if this session didn't write it.
   - If there are no files, report that there is nothing to review and stop.
3. For each file, read the file and any associated test files in the same directory (`*.test.js`, `*.acceptance.test.js`).
4. Run the automated checks and report each failure as a Blocker:
   - `npm run format:check` and `npm run lint` in the repo. Lint includes the team's own rules in `eslint-rules/`, such as `local/no-object-jsdoc-type` (no `{object}` JSDoc types).
   - `node .ai/skills/tools/check-fixture-literals.mjs <repo-dir>` from the nrf-solution root. On the changed test lines, it lists literals a fixture already holds, literals another test file types, literals typed 3 or more times in one file, and helpers and `vi.mock` factories another test file already has.
5. Review each file against the rules loaded in step 1, going through the Checklist at the top of `javascript.md` and `tests.md` one line at a time.
6. **Check across files.** The review in step 5 reads one file at a time, so it misses copies spread over several files. For the files under review:
   - Check each match the script in step 4 reports; grep the test files yourself only for values it can't see, such as numbers and dates. A value typed in two or more test files, or already held by a fixture, is a Blocker under the fixture rule in `tests.md`; name every file and line.
   - For each new Joi chain, limit, pattern, allowlist, formatter or endpoint path in source, grep `node_modules/@defra/nrf-library/src` and the repo for an existing one.
   - For each thing the change adds, extracts or changes (fixture, helper, fragment, schema, export, behaviour), grep every submodule for copies, callers, fixtures and docs still on the old version (`index.md > Every change`; `docs/contributing.md > Changing an API contract`).
   - For a new journey scenario, check whether an existing scenario's seed could reach the outcome, and flag tags that limit it to an environment or stub mode.
   - For each inline JSDoc type (`{{ ... }}`, `Awaited<ReturnType<...>>`, `import(...)` shapes) and each new `@typedef`, grep the repo for the same or an equivalent shape. A shape that already has a typedef, or that is written out in two or more places, is a Blocker under the typedef rule in `javascript.md`.
   - For each new exported option, enum value or fault in a test helper, check that a test in the files under review uses it. Report an unused one as a Suggestion: coverage tools do not measure `src/test-utils/`.
   - For each exported function, schema or constant whose behaviour the change alters (what it accepts, returns or throws), grep the repo for its callers, and check each still works with it. A caller it breaks is a Blocker, even though the caller isn't under review.
7. Output a structured report grouped by file (format below). Within each file, group findings by severity:
   - **Blocker** — violates a project rule and must be fixed before merge
   - **Suggestion** — improvement that would be good to address but is not a rule violation
   - **Nit** — minor and cosmetic (formatting, word choice, ordering). Report nits: each one points to a lint setting or rule that is missing

8. **Note rule gaps; don't edit the rules.** For each finding, ask: "Would a lint setting, or a rule in `.ai/rules/`, have prevented this reaching here?" List the answers under "Rule gaps" in the report, but don't edit `.ai/rules/` or any lint config. One review sees one change, and a rule written from it tends to patch an edge case. Rule changes are made periodically from the findings of many reviews (`npm run update-rules` in `.ai/pr-review`), where recurring themes show.
   - Only list recurring, generalisable problems. Leave out one-offs and anything specific to a single file or feature.
   - Prefer a lint setting to a written rule wherever a tool can catch the problem, and always for style nits: name the tool, setting and value (for example ESLint `prefer-const`: `error`).
   - Otherwise, say whether no rule covers it or an existing rule is too vague to have prevented it, name the rule file and heading, and give the wording you'd suggest.
   - Edit the rules only if the user asks you to.

9. **Record the findings** in the team's review insights, unless the caller says not to. A problem found while coding was still missed by whoever wrote the code, so it counts as much as one found in a PR. Run this even when there are no findings: a clean review counts too.
   - Classify each finding as [classify.md](../../pr-review/prompts/classify.md) describes. For `category`, reuse one that `node .ai/pr-review/scripts/record-findings.js --categories` lists if it fits.
   - From the nrf-solution root, pipe JSON to `node .ai/pr-review/scripts/record-findings.js`: `{ "repo": "nrf-frontend", "branch": "<branch>", "pr": "<PR URL, or null>", "headSha": "<commit reviewed>", "model": "<the model you run on, e.g. opus>", "effort": "<the effort the caller set, if it said>", "findings": [{ "file", "line", "severity", "concern", "ruleNotFollowed", "area", "detectedBy", "preventableBy", "category", "rule", "ruleStatus", "summary", "proposedRule" }] }`.
   - If it lists invalid fields, fix them and run it again. If it says it's time to update the rules, add that line to the end of the report.
   - Keep the finding IDs it prints, in the order you gave the findings: posting to GitHub marks each comment with its finding's ID.
   - For a PR, it also checks the findings against the comments already on the PR and lists any already raised. Don't post those; it has logged the repeats so each problem is counted once.

## Output format

For each file with findings:

```
### path/to/file.js

**Blockers**
- Line 42: `logger.error('message')` — first param must be an error instance, not a string

**Suggestions**
- Line 10: function `doThing` has 4 primitive params — consider using an object param

**Nits**
- Line 3: imports aren't grouped as the other files group them
```

If a file has no findings, omit it from the report.

After the per-file findings, if step 8 found any rule gaps, add a section (omit it if there are none):

```
### Rule gaps
- Lint: nrf-frontend ESLint `import/order`: `error` (would prevent: <finding>)
- Missing rule: tests.md > Fixtures: "<suggested wording>" (would prevent: <finding>)
- Unclear rule: javascript.md > Logging: "<suggested rewording>" (would prevent: <finding>)
```

End with a one-line summary: total files reviewed, total blockers, total suggestions, total nits, total rule gaps.

## Fixing findings

When fixing a finding, from this review or from a reviewer on the PR, fix the pattern, not just the line reported. Before calling it fixed, search every file in the PR for other instances, and in a stack of PRs search every branch in the stack. Fix each instance on the branch that introduced it.

## Reviewing an update

When a PR has new commits since the last review, checking only those commits shows whether the earlier findings are fixed. It does not show that the PR is ready to merge. Say "ready to merge" or "nothing left" only if every changed file, tests included, has been reviewed at the current head commit. Otherwise say which files or checks were not covered.

## Posting to GitHub

If a GitHub PR URL was provided, after outputting the report ask the user whether they want to post it on the PR. Post only if they confirm, or if the caller explicitly asked to post (for example a `post` argument). A PR URL alone is not consent to publish. Post each finding as an inline review comment on the line(s) it refers to, not as one summary comment. If there are no findings, post nothing:

1. Get the head commit: `gh pr view <url> --json headRefOid -q .headRefOid`.
2. Work out each finding's line numbers in the **new** version of the file (the `+` side of `gh pr diff <url>`): take the hunk's `+start` and count down through context and `+` lines, skipping `-` lines. Re-check each number against the diff before posting. Anchor a multi-line finding with `start_line` and `line`; use `"side": "RIGHT"`.
3. Post one review with all the comments: `gh api repos/<owner>/<repo>/pulls/<number>/reviews --method POST --input -`, with `commit_id`, `event: "COMMENT"` (never `APPROVE` or `REQUEST_CHANGES`), a one-line `body` starting `🤖 Review agent:` followed by the totals (the PR review bridge in `.ai/pr-review` uses this prefix to tell agent reviews from your own), and a `comments` array of `{ path, line, start_line?, side, body }`. Start each comment body with `🤖 **Blocker:**`, `🤖 **Suggestion:**` or `🤖 **Nit:**`.
4. A finding that has no line in the diff (for example a missing file or a lint failure) goes in the review `body` instead.

> **Note:** `gh` may only be used for `gh pr diff`, `gh pr view --json headRefOid`, and `gh api` calls to the PR's `reviews` and `comments` endpoints (posting, and deleting a comment you posted by mistake). Do not use any other `gh` subcommands (e.g. `gh pr create`, `gh pr merge`, `gh issue`).

## Subagent behaviour

If a GitHub PR URL was provided and the caller explicitly asked to post (for example a `post` argument), post the review yourself (see "Posting to GitHub") before returning, and include the review's URL. Otherwise do not post: return the findings so the main agent can ask the user first. Return only the structured findings report, the "Rule gaps" section (if any) and the one-line summary to the main agent. Do not include preamble, tool call narration, or explanation of steps taken.
