---
name: manage-pull-requests
description: Raise, update and stack pull requests in any nrf-* repo. TRIGGER before running `gh pr create`, `gh pr edit` or `gh stack`, and whenever asked to raise, open, draft, update or stack a PR. Covers the title format, keeping descriptions short and easy to read, no Test plan section, Depends-On lines for cross-repo PRs, and creating stacked PRs with `gh stack`.
---

# Manage pull requests

Read this before `gh pr create`, `gh pr edit` or `gh stack` in any nrf-* repo (frontend, backend, impact-assessor, journey-tests, admin-frontend, performance-tests, nrf-solution).


## PR descriptions

### Keep it short and easy to read

The reviewer has the diff open next to the description. Give them what the diff can't: why, and what to watch for.

- Shape, in this order:
  1. One intro line: the Jira link and what the PR does.
  2. A `## Summary` heading with 3 to 6 bullets of behaviour changes.
  3. A `## Notes` heading, only if something could trip a reviewer.
  4. A `## Merge Danger` heading, always (see below).
  5. An optional "Generated with…" footer line.
  6. `Depends-On` lines, last, when needed.
- Aim for a screenful, not a page.
- Describe behaviour and decisions, not files. Don't list changed files, functions or test names; the diff does that.
- One sentence of reasoning for any non-obvious choice. Cut anything the reviewer can see in the diff or in the ticket.
- Plain language. No filler, no emojis, no restating the acceptance criteria, no "all tests pass" or test counts.
- Mention only what a reviewer needs to know, for example:
  - a new `env:` config key that needs wiring into `compose.yml`, `compose.override.yml` or deployment config
  - merge or release order, or a half-working state if this PR lands alone
  - other callers or repos affected, and known gaps or follow-ups
- Before submitting, delete any line a reviewer could get from the diff or the ticket.

### Merge Danger

Every PR says what could go wrong if it's merged:

```
## Merge Danger
**Reversible change:** <yes or no> <optional detail>
**Blast Radius:** <Low, Medium or High> <optional: what could break>
```

- Reversible: can it be undone by reverting the commit? A migration that drops, renames or rewrites data, or a message sent to users, is not.
- Blast radius: if it goes wrong, how much is affected. For example Low for one page's wording, High for auth, payments or every quote.
- Write your best judgement from the diff, and ask the user to confirm it before creating the PR.
- A PR marked not reversible, or with a High blast radius, needs a person to approve it with a comment saying they reviewed the code. The PR review bridge holds back its ✅ until they do.

### Changes from a rules analysis

A PR that applies recommendations from the PR review dashboard's rules analysis adds a `## Why` section after the Summary. For each change, give the analysis's reason and evidence from its report in `.ai/pr-review/insights/applied-analyses/`: how many findings it would have prevented, on how many PRs, with a few PR numbers. Say which were blockers, and which people raised that the agents missed. A reviewer can then judge the change on the problems it fixes.

### Title

`<JIRA-KEY> - <short description>`, e.g. `NRF2-1186 - Enter NRL reference page`. Use the same format for commit messages.

### Never

- Add a "Test plan" section. Features are verified against the Jira acceptance criteria, not a PR checklist.
- Put anything after the `Depends-On` lines, including a "Generated with…" footer. It goes above them.

### Passing the body

Pass the body with a quoted HEREDOC so backticks and newlines survive:

```sh
gh pr create --title "NRF2-1186 - Enter NRL reference page" --body "$(cat <<'EOF'
...
EOF
)"
```

## More detail, only when it applies

- **The PR depends on a PR in another service repo** (merging alone would break something at runtime): read [depends-on.md](references/depends-on.md). Never for nrf-library or nrf-solution.
- **Stacking PRs** (more than one layer of changes in one repo): read [stacked-prs.md](references/stacked-prs.md).
- **Unsure how a description should look:** read [examples.md](references/examples.md).
