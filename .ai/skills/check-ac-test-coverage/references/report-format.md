# Step 5: report

Print the full report as your reply in the chat, and write the same report to `docs/ac-test-coverage-results/YYYY-MM-DD-<key>.md` at the nrf-solution root, not inside a submodule, even if the tests were run from one (today's date; the ticket or epic key), creating the folder if missing and overwriting a file of the same name. Then delete any earlier report for the same key in that folder (`*-<key>.md` with an older date), so only the latest run is kept. The folder is gitignored, so the file does not dirty the working tree. Give the file's absolute path on the last line of the reply, so the user can open it in a Markdown preview, where the wide matrix is easier to read than in the terminal. Whoever reads it is a developer deciding what test to write next, so put the actions first and keep the matrix scannable.

Use exactly this layout, so reports from different runs compare:

```
# AC test coverage: <key> — <summary>

Date: <YYYY-MM-DD>
Ticket: <url> (<type>, <status>)
Scope: <branch checked out, or the ref the user named>. No other branches or remote refs were read.

## Summary

<n> Covered, <n> Partial, <n> Not covered, <n> Manual-only.

<Numbered list of gaps, one per Partial or Not covered AC: the AC id, what no passing test asserts, and the test to add with the file it belongs in. Where a test already asserts it but failed, was skipped or was not run, name that test and the reason, and say to fix, enable or run it instead. Write "No gaps." if there are none.>

## Matrix

<table>

## Journey tests

<What journey tests exist for this behaviour, and whether any is recommended and why. One or two sentences.>

## How this was run

<Submodules searched with branch; the grep commands used, in code blocks, so the user can rerun them. Also the test commands run, any unit or integration test file that could not be run and why, and any new files left by the runs. Say nothing about journey tests not being run.>

## Caveat

<Matching is a judgement from reading assertions, not measured coverage; tests not reachable via the searches may be missed. Name every AC with Low confidence, and the Medium ones.>
```

For an epic: one report for the whole epic, with the epic key in the title and the file name. Under `## Matrix`, give each story its own `### <story key> — <story summary>` heading, table and count line. Put a one-line-per-story summary (story key, counts, or "no ACs") at the top of `## Summary`, then the numbered gaps grouped by story. Keep the other sections once per report.

The matrix has one row per test that asserts an AC, so a reader can see each test next to what it proves:

| AC | Scenario | Status | Test description | Level | Evidence | Run | Gap / note | Confidence |
|----|----------|--------|------------------|-------|----------|-----|------------|------------|

Print this legend under every matrix, so the Status values are not a puzzle:

> Status: **Covered** = every assertion is asserted by a passing test. **Partial** = see the reason in brackets. **Not covered** = no test asserts it. **Manual-only** = cannot be checked in code.

- AC, Scenario, Status and Confidence: fill them on the AC's first row only and leave them empty on its other rows. Scenario is a few words, not the whole assertion.
- Test description: the test's title string, copied character for character from the `describe`/`it`/`test` call, or the `def test_` name, on the line you cite in Evidence. Take it from the line you Read in Step 4, not from memory or an outline fragment. For a nested test, give `describe title > it title`. For a journey test, use this format, with the Feature title, the Scenario title and the steps that assert the AC, each copied exactly: `"<Feature title>" scenario: "<Scenario title>" (steps <step>, <step>)`, e.g. `"Request to use journey when already signed in with Defra ID" scenario: "Signed-in employee skips the question about who they are requesting for" (steps When I sign out, Then I should be signed out of the service and Defra ID)`. Evidence points to the `Scenario:` line in the `.feature` file. Put a JS title in quotes, e.g. `"redirects to sign-in when the session has expired"`, and a Python name in backticks. Give one title per row: never join two, never use `...` or paraphrase. A parameterised title keeps its `%s`. If you did not read the title, Read the line now before writing the row.
- Level: the layer of that test: `unit`, `integration` or `journey`. See [test-pyramid.md](test-pyramid.md) for what each means.
- Evidence: that one test as `repo/path/to/file:line`, with no annotation after it (the layer goes in Level).
  - Prefix the path with the repo it belongs to: `frontend`, `backend`, `admin-frontend`, `impact-assessor` or `journey-tests`.
  - Example: `frontend/src/server/quote/email/controller.test.js:42`
- Run: `pass`, `fail`, `skipped` or `not run`, from Step 4b. For a journey test always `n/a`.
- Gap / note: one short sentence on what this test asserts for the AC, or what it leaves out. Base it on the assertions in the body you Read, and mention every step the body checks that matters to the AC (a test that saves, signs out, signs back in and checks the field is empty asserts all of that, not only its first step). Per-test, so each row stays independent. Do not repeat the AC-level gap on every row: put it in the Summary and write "See Summary 1." on the AC's last row.
- List up to 8 tests per AC, the ones that best assert it, lowest layer first. If more than 8 assert it, list the best 8 and say in Gap / note on the last row how many others were left out. An AC with no test gets a single row with the Test description "none found" and empty Evidence.
- Config values and defaults (a TTL, a limit, a flag): quote them from the file you Read, with `path:line`. Do not report one from memory or from another run.
- Confidence: High, Medium or Low, on the first row. Use Low where matching relied on inference or the read cap, and say why in that row's Gap / note.

Status:
- **Covered** — each assertion is asserted by at least one passing test (or, for a journey test, one whose steps assert it).
- **Partial** — the AC is not fully covered by a passing test. Always write the cause in brackets after the status, using exactly one of these:
  - `Partial (some assertions untested)` — the AC has several assertions and at least one has no test.
  - `Partial (test failing)`, `Partial (test skipped)` or `Partial (test not run)` — the only tests asserting it failed, were skipped, or could not be run (name the reason in Summary).
  - `Partial (recommend integration test)` or `Partial (recommend journey test)` — a multi-page AC whose hops are each asserted but whose chained outcome is not, or a core cross-service AC with no journey test. Pick the layer by the test-pyramid rules and name the missing test in Summary.
  - `Partial (read cap)` — the read cap stopped verification of every assertion.
- **Not covered** — no test asserts it.
- **Manual-only** — not automatable; say why.
