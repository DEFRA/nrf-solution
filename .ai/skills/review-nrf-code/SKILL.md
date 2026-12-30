---
name: review-nrf-code
description: Mandatory completion gate that reviews changed code against team coding standards and its Jira ticket. ALWAYS run after writing or changing any code in an nrf-* repository, before reporting the work as done — never skip it because tests pass.
context: fork
background: false
---

## Run in a fresh subagent

The agent that wrote the code must not run these steps itself: its context is long, the rules were read hours earlier, and it reviews its own reasoning.

- **If this conversation started with this review, you are the fresh subagent.** Run the steps below yourself and don't start another agent.
- **If you can see earlier work in this conversation**, start a fresh subagent however your tool does it, and tell it to read and follow this file for the repo and branch, or PR, in question. If your tool has no subagents, ask the user to run the review in a new session.

Claude Code starts the subagent itself, from `context: fork` above; other tools ignore that setting. Either way the subagent can't see your conversation, so pass it the repo and branch, or the PR URL.

## Parameters

1. **Files to review** (optional) — specific file paths to review, and optionally the commit the changes started from; defaults to every file changed on the current branch vs `origin/main`, committed or not (see step 2)
2. **GitHub PR URL** (optional) — if provided, use `gh pr diff <url>` to get the changed files instead of git diff
3. **Jira ticket or Confluence spec URL** (optional) — what to check the change against, when its PR or branch doesn't name the ticket, or the ticket doesn't link to the spec

Review the whole branch, or the whole PR, by default: new code can break code it doesn't touch. Pass **Files to review** and the commit a batch started from only when the user asks for it, on an unusually large unmerged branch where reviewing everything again on every run costs too much.

## Steps

1. Read [.ai/rules/index.md](../../rules/index.md) and all files it links to, to load the project coding standards.
2. Identify files to review:
   - If a GitHub PR URL was provided, run `gh pr diff <url> --name-only` to get the changed files, and `gh pr diff <url>` to read the diff content.
   - Otherwise, if files were passed as a parameter, use those. Read their diff since the commit given (`git diff <commit> -- <files>`, plus any untracked ones in full), and review the lines it changes; read the rest of each file for context, and report what's outside the change only if the change makes it wrong.
   - Otherwise combine all of these, after `git fetch origin main`: `git diff --name-only origin/main...HEAD` (committed on the branch), `git diff --name-only HEAD` (staged and unstaged) and `git ls-files --others --exclude-standard` (untracked).
   - Review every one of those files, whoever wrote it, including uncommitted work carried over from an earlier session. Code in the PR is in scope even if this session didn't write it.
   - If there are no files, report that there is nothing to review and stop.
3. For each file, read the file and any associated test files in the same directory (`*.test.js`, `*.acceptance.test.js`). Then read the change's Jira ticket and the feature spec it links to, as [checking-requirements.md](references/checking-requirements.md) describes.
4. Run the automated checks and report each failure as a Blocker:
   - `npm run format:check` and `npm run lint` in the repo. Lint includes the team's own rules in `eslint-rules/`, such as `local/no-object-jsdoc-type` (no `{object}` JSDoc types).
   - `node .ai/skills/tools/check-fixture-literals.mjs <repo-dir>` from the nrf-solution root. On the changed test lines, it lists literals a fixture already holds, literals another test file types, literals typed 3 or more times in one file, and helpers and `vi.mock` factories another test file already has.
5. Review each file against the rules loaded in step 1, going through the Checklist at the top of `javascript.md` and `tests.md` one line at a time. Then compare the change as a whole with its ticket and spec, as `checking-requirements.md` describes.
6. **Check across files.** The review in step 5 reads one file at a time, so it misses copies spread over several files. For the files under review:
   - Check each match the script in step 4 reports; grep the test files yourself only for values it can't see, such as numbers and dates. A value typed in two or more test files, or already held by a fixture, is a Blocker under the fixture rule in `tests.md`; name every file and line.
   - For each new Joi chain, limit, pattern, allowlist, formatter or endpoint path in source, grep `node_modules/@defra/nrf-library/src` and the repo for an existing one.
   - For each thing the change adds, extracts or changes (fixture, helper, fragment, schema, export, behaviour), grep every submodule for copies, callers, fixtures and docs still on the old version (`index.md > Every change`; `docs/contributing.md > Changing an API contract`).
   - For a new journey scenario, check whether an existing scenario's seed could reach the outcome, and flag tags that limit it to an environment or stub mode.
   - For each inline JSDoc type (`{{ ... }}`, `Awaited<ReturnType<...>>`, `import(...)` shapes) and each new `@typedef`, grep the repo for the same or an equivalent shape. A shape that already has a typedef, or that is written out in two or more places, is a Blocker under the typedef rule in `javascript.md`.
   - For each new exported option, enum value or fault in a test helper, check that a test in the files under review uses it. Report an unused one as a Suggestion: coverage tools do not measure `src/test-utils/`.
   - For each exported function, schema or constant whose behaviour the change alters (what it accepts, returns or throws), grep the repo for its callers, and check each still works with it. A caller it breaks is a Blocker, even though the caller isn't under review.
   - If a GitHub PR URL was provided, read the description's `## Merge Danger` section (`gh pr view <url> --json body`) and check it against the diff, using the criteria under Merge Danger in [manage-pull-requests](../manage-pull-requests/SKILL.md). A section that understates the danger is a Blocker, for example a Low or Medium blast radius when a fault could stop users completing the core quote or request to use journey, including by wrongly refusing them. Report it on the changed line that carries the danger, and say what the section should be. Don't report a missing section or field: older PRs don't have them.
   - Report every match that breaks a rule. List any other repeated value or shape you decided not to report, with the reason, under "Matches not reported" (see the output format), so nothing is dropped silently.
   - For each finding from any step, search the other files under review for the same problem (e.g. one test that mocks an internal helper means checking every changed test's `vi.mock` calls). List every instance in the finding, not one example.
7. Output a structured report grouped by file (format below). Within each file, group findings by severity:
   - **Blocker** — clearly breaks a project rule, or contradicts or doesn't meet a clear requirement, or the code is wrong, and must be fixed before merge. A small fix doesn't make a rule break less than a Blocker
   - **Suggestion** — whether it breaks a rule is a judgement (does this journey scenario repeat a lower-level test?), or no rule covers it but it would be good to address, or it's a question about a requirement
   - **Nit** — minor and cosmetic (word choice, ordering), and no rule covers it: a rule break is never a Nit, as Nits aren't posted

8. **Record the findings**, unless the caller says not to. Do this even when there are none: a clean review counts too. Don't edit `.ai/rules/` or any lint config: rules are changed separately, from the findings of many reviews.
   - Classify each finding as [classifying-findings.md](references/classifying-findings.md) describes.
   - From the nrf-solution root, pipe JSON to `node .ai/skills/review-nrf-code/scripts/record-findings.mjs`: `{ "repo": "<e.g. nrf-frontend>", "branch": "<branch>", "pr": "<PR URL, or null>", "headSha": "<commit reviewed>", "model": "<your exact model ID, whoever provides it, without any context window suffix such as [1m]; leave out if you don't know it>", "effort": "<your reasoning effort; leave out if you don't know it>", "linesChanged": <added plus removed lines in what you reviewed>, "findings": [{ "file", "line", "severity", "concern", "ruleNotFollowed", "area", "preventableBy", "category", "rule", "ruleStatus", "summary" }] }`.
   - If it names invalid fields, fix them and run it again.
   - For a PR, end each finding in the report with the ID it prints for it (they're in the order you gave the findings): comments posted to GitHub are marked with them.
   - It adds to the logs in `.ai/pr-review/insights/`. Leave them uncommitted for the user to commit.

## Output format

Read [output-format.md](references/output-format.md) for the report layout before writing the report.

## Fixing findings

When fixing a finding, from this review or from a reviewer on the PR, fix the pattern, not just the line reported. Before calling it fixed, search every file in the PR for other instances, and in a stack of PRs search every branch in the stack. Fix each instance on the branch that introduced it.

## Reviewing an update

When a PR has new commits since the last review, checking only those commits shows whether the earlier findings are fixed. It does not show that the PR is ready to merge. Say "ready to merge" or "nothing left" only if every changed file, tests included, has been reviewed at the current head commit. Otherwise say which files or checks were not covered.

## Posting to GitHub

Only if a GitHub PR URL was provided: after the report, ask the user whether to post it on the PR. Post only if they confirm, or if the caller explicitly asked to post (for example a `post` argument). A PR URL alone is not consent to publish. To post, read [posting-to-github.md](references/posting-to-github.md) and follow it. Never use `gh` subcommands other than those it lists.

Post only Blockers, and Suggestions about a rule in `.ai/rules/` that clearly covers that kind of problem. Everything else, including every Nit, stays in the report for the user to decide: see "What to post" in that file.

## Subagent behaviour

If a GitHub PR URL was provided and the caller explicitly asked to post (for example a `post` argument), post the review yourself (see "Posting to GitHub") before returning, and include the review's URL. Otherwise do not post: return the findings so the main agent can ask the user first. Return only the structured findings report, the "Matches not reported" section (if any), the "Requirements" section, the "Left for you" section (if any), the one-line summary and the model line to the main agent. Do not include preamble, tool call narration, or explanation of steps taken.
