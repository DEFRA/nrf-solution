---
name: review-nrf-code
description: Mandatory completion gate that reviews changed code against team coding standards. ALWAYS run after writing or changing any code in an nrf-* repository, before reporting the work as done — never skip it because tests pass.
context: fork
agent: general-purpose
background: false
model: opus
effort: low
---

## Run in a fresh subagent

The agent that wrote the code must not run these steps itself: its context is long, the rules were read hours earlier, and it reviews its own reasoning.

- **If this is the start of your conversation, you are the fresh subagent.** Run the steps below yourself and don't start another agent. Claude Code does this whenever the skill is invoked, on Opus at low effort, which keeps its judgement on bugs that span files while cutting most of its thinking time.
- **If you can see earlier work in this conversation** (a coding tool that ignores `context: fork`), start a fresh subagent and tell it to follow this file.

When invoking it:

- **Say what to review:** the subagent can't see your conversation, so pass the repo and branch, or the PR URL, as the skill's arguments.
- **Last review before raising a PR or asking for review:** use the default effort. The skill's effort is fixed at low, so start this one with the Agent tool instead (`subagent_type: "general-purpose"`, `model: "opus"`, no `effort`), and tell it to read and follow this file, and that it's running at the default effort.
- **Scope:** review the whole branch, or the whole PR: new code can break code it doesn't touch, so a fresh review of everything is the default. Pass **Files to review** and the commit a batch started from only when the user asks for it, on an unusually large unmerged branch where reviewing everything again on every run costs too much.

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
   - `npm run lint` in the repo, which includes `local/no-object-jsdoc-type` (no `{object}` JSDoc types).
   - `node .ai/skills/tools/check-fixture-literals.mjs <repo-dir>` from the nrf-solution root, which lists literals in the changed test lines that a fixture already holds.
5. Review each file against the rules loaded in step 1, going through the Checklist at the top of `javascript.md` and `tests.md` one line at a time.
6. **Check across files.** The review in step 5 reads one file at a time, so it misses copies spread over several files. For the files under review:
   - For each string, number or date literal in a test file that a test could share (names, IDs, texts, times, expected messages), grep every test file in the repo and `src/test-utils/fixtures/` for the same value. A value typed in two or more test files, or already held by a fixture, is a Blocker under the fixture rule in `tests.md`; name every file and line.
   - For each inline JSDoc type (`{{ ... }}`, `Awaited<ReturnType<...>>`, `import(...)` shapes) and each new `@typedef`, grep the repo for the same or an equivalent shape. A shape that already has a typedef, or that is written out in two or more places, is a Blocker under the typedef rule in `javascript.md`.
   - For each new exported option, enum value or fault in a test helper, check that a test in the files under review uses it. Report an unused one as a Suggestion: coverage tools do not measure `src/test-utils/`.
   - For each exported function, schema or constant whose behaviour the change alters (what it accepts, returns or throws), grep the repo for its callers, and check each still works with it. A caller it breaks is a Blocker, even though the caller isn't under review.
   - Report every match that breaks a rule. List any other repeated value or shape you decided not to report, with the reason, under "Matches not reported" (see the output format), so nothing is dropped silently.
   - For each finding from any step, search the other files under review for the same problem (e.g. one test that mocks an internal helper means checking every changed test's `vi.mock` calls). List every instance in the finding, not one example.
7. Output a structured report grouped by file (format below). Within each file, group findings by severity:
   - **Blocker** — violates a project rule and must be fixed before merge
   - **Suggestion** — improvement that would be good to address but is not a rule violation
   - **Nit** — minor and cosmetic (formatting, word choice, ordering). Report nits: each one points to a lint setting or rule that is missing

8. **Note rule gaps; don't edit the rules.** For each finding, ask: "Would a lint setting, or a rule in `.ai/rules/`, have prevented this reaching here?" List the answers under "Rule gaps" in the report, but don't edit `.ai/rules/` or any lint config. One review sees one change, and a rule written from it tends to patch an edge case. Rule changes are made periodically from the findings of many reviews, where recurring themes show.
   - Only list recurring, generalisable problems. Leave out one-offs and anything specific to a single file or feature.
   - Prefer a lint setting to a written rule wherever a tool can catch the problem, and always for style nits: name the tool, setting and value (for example ESLint `prefer-const`: `error`).
   - Otherwise, say whether no rule covers it or an existing rule is too vague to have prevented it, name the rule file and heading, and give the wording you'd suggest.
   - Edit the rules only if the user asks you to.

9. **Record the findings** in the team's review insights, unless the caller says not to. A problem found while coding was still missed by whoever wrote the code, so it counts as much as one found in a PR. Run this even when there are no findings: a clean review counts too.
   - Classify each finding as [classify.md](../../pr-review/prompts/classify.md) describes. For `category`, reuse one that `node .ai/pr-review/scripts/record-findings.js --categories` lists if it fits.
   - From the nrf-solution root, pipe JSON to `node .ai/pr-review/scripts/record-findings.js`: `{ "repo": "nrf-frontend", "branch": "<branch>", "pr": "<PR URL, or null>", "headSha": "<commit reviewed>", "model": "<your exact model ID, e.g. claude-opus-5-5, not an alias such as opus>", "effort": "<low, or the effort the caller said it set>", "linesChanged": <added plus removed lines in what you reviewed, from `git diff --shortstat origin/main`, or the PR's own totals, plus any untracked files>, "findings": [{ "file", "line", "severity", "concern", "ruleNotFollowed", "area", "preventableBy", "category", "rule", "ruleStatus", "summary", "proposedRule" }] }`.
   - If it lists invalid fields, fix them and run it again.
   - Keep the finding IDs it prints, in the order you gave the findings: posting to GitHub marks each comment with its finding's ID.

## Output format

Read [output-format.md](references/output-format.md) for the report layout before writing the report.

## Fixing findings

When fixing a finding, from this review or from a reviewer on the PR, fix the pattern, not just the line reported. Before calling it fixed, search every file in the PR for other instances, and in a stack of PRs search every branch in the stack. Fix each instance on the branch that introduced it.

## Reviewing an update

When a PR has new commits since the last review, checking only those commits shows whether the earlier findings are fixed. It does not show that the PR is ready to merge. Say "ready to merge" or "nothing left" only if every changed file, tests included, has been reviewed at the current head commit. Otherwise say which files or checks were not covered.

## Posting to GitHub

Only if a GitHub PR URL was provided: after the report, ask the user whether to post it on the PR. Post only if they confirm, or if the caller explicitly asked to post (for example a `post` argument). A PR URL alone is not consent to publish. To post, read [posting-to-github.md](references/posting-to-github.md) and follow it. Never use `gh` subcommands other than those it lists.

## Subagent behaviour

If a GitHub PR URL was provided and the caller explicitly asked to post (for example a `post` argument), post the review yourself (see "Posting to GitHub") before returning, and include the review's URL. Otherwise do not post: return the findings so the main agent can ask the user first. Return only the structured findings report, the "Matches not reported" and "Rule gaps" sections (if any) and the one-line summary to the main agent. Do not include preamble, tool call narration, or explanation of steps taken.
