---
name: check-ac-test-coverage
description: Assess whether every acceptance-criteria scenario in a Jira ticket (or every story in a Jira epic) is covered by unit, integration or journey tests, across all submodules (not just one PR). TRIGGER when asked to check, audit or map test coverage against a ticket's or epic's ACs.
---

## Parameters

`args` is a Jira ticket or epic reference (e.g. `NRF2-1259`) or full URL. If given a URL, take the key from it.

- **Ticket:** use only the ACs of that ticket; ignore sub-tasks and linked tickets.
- **Epic:** assess every story in the epic, each against its own ACs, and report one table per story. Ignore sub-tasks and linked tickets of those stories.

Decide which it is in Step 1.

The skill runs the tests it cites, not only reads them (Step 4b). A test that reads as covering an AC but is failing, skipped or broken must not count as covered. Running needs Docker or a database for some suites and can take minutes; where the environment cannot run a file, record it as not run and carry on. Journey tests are deliberately never run (they need the full compose stack and a browser, and a run would not show whether an AC is asserted), so judge them by reading only and do not present that as a problem.

This skill never edits tests, code or the ticket. It writes only the report file in Step 5 (to a gitignored folder, replacing earlier reports for the same key), and also prints the report in the chat. It also runs tests (Step 4b), with commands set to write no coverage or pytest cache files.

**Scope:** by default, assess only what is on disk now: the currently checked-out branch and working files (including uncommitted changes) in every submodule. Do not fetch, and do not read other branches or remote refs (`git show`, `origin/...`). Only do so if the user names a branch or ref in the args, and then say which ref you used. If the implementation for an AC is missing from the checkout, report its tests as Not covered and note that the work may be on an unchecked-out branch; do not go looking for it.

Prerequisites:
- `ATLASSIAN_USER` and `ATLASSIAN_TOKEN` set. See [atlassian-credentials.md](../../../docs/ai/atlassian-credentials.md). If either is unset, stop and tell the user.

## Steps

### Step 1 — Fetch the ACs

Use `util-read-jira-ticket` for the reference. If its issue type is `Epic`:

1. Run `node .ai/skills/tools/jira/get-epic-issues.mjs <epic>` to list the child issues. If it fails, stop and report the error.
2. Skip children that are sub-tasks or epics. Run `util-read-jira-ticket` on each remaining story.
3. Run Steps 2–4b once per story. Share implementation searches between stories where they overlap, but keep each story's ACs, evidence and table separate.
4. A story with no `Acceptance criteria` section is not a reason to stop: list it in the final summary as "no ACs" and move on.
5. Run Step 5 once, after every story has been assessed, to write one report for the whole epic. Do not save or delete any report file before then.

Otherwise it is a single ticket. If there is no `Acceptance criteria` section, stop and tell the user.

List every AC as `AC1…ACn`. Current tickets use the simplified format — a single-line bold-label numbered item (`# *<Prefix>:* <sentence>`) — so the whole sentence is the one assertion to cover; treat the prefix as the heading. Older tickets may still use Given/When/Then: for those, use the heading and the `Then` line(s) as the assertion(s) to cover instead, and treat each distinct `Then` separately.

Mark an AC **manual-only** (not a gap) only if its assertion cannot be checked in code: copy matching a prototype, visual layout, or content taken from a design link. An assertion that states concrete content (e.g. "the page shows the heading 'Enter your email'") is automatable, so it is not manual-only.

### Step 2 — Locate the implementation

Do not scan test directories. From the ACs, extract the page names, URL paths, error messages, field names and behaviours (e.g. "saves answer", "redirects to…"). Search for these (route paths, controller/handler names, view models, page objects) to find the implementation. Use whatever code-navigation tooling is available; otherwise Grep. Record:
- the implementation symbols and their files (per submodule: `frontend`, `backend`, `admin-frontend`, `impact-assessor`, `journey-tests`)
- any test files that depend on them

If the first search is thin, try different terms (e.g. the URL path). Stop at three searches. If the implementation is still not found, mark the affected ACs Not covered with the note "implementation not found in checkout" and continue; do not ask the user.

### Step 3 — Build the candidate test list

Candidate tests are the union of:
1. Test files that depend on the implementation symbols (unit and integration, colocated `*.test.js` / `test_*.py`). Grep the implementation file names and symbol names across test files.
2. Journey tests: Grep `journey-tests/` for the page's URL path and its page-object name. Page objects are shared, so a hit in a `.feature` file or step definition that uses the page object counts.
3. Cross-cutting tests: global hooks, middleware, plugins and shared session helpers that enforce a behaviour the AC relies on (e.g. cache headers for back navigation) are not linked to the page's symbols. Search for them by behaviour, not by page name. Typical places: plugin and middleware tests, `server.inject` tests asserting response headers or redirects, and the shared guard / session helper tests.
4. Backend/API tests: Grep `backend/` and `impact-assessor/` test files for the endpoint path.

Use Grep with `output_mode: files_with_matches` first. Do not read test files yet.

### Step 4 — Outline, then verify

For each candidate test file, Grep with `output_mode: content` and line numbers for `describe(|it(|test(|def test_` to get titles cheaply. Shortlist titles that plausibly match an AC.

Journey tests are Cucumber features, not `describe`/`it` files: they live in `journey-tests/test/features/**/*.feature`, with steps in `journey-tests/test/step-definitions/`. Outline them with `Grep` for `^\s*(Feature|Scenario|Scenario Outline):` and read the matching scenario's `Given`/`When`/`Then`/`And` lines (and, for a step that does the asserting, its step definition). A journey test is read only: it is never run (Step 4b), and that is intentional.

For each shortlisted test, Read only that test's body (use the line number from the Grep as `offset`, with a `limit`); never read whole test files. Judge from the **assertions**, not the title: does it set up the trigger and assert the AC's sentence (or, for a Given/When/Then AC, the `Then`)? A title that claims coverage with no matching assertion is not coverage.

Read up to 6 tests per AC, more if the AC has several distinct assertions (up to 6 per assertion). If the cap stops you before every assertion is verified, mark the AC Partial and say which were not checked. If more tests exist than the cap allows, pick the one per layer that best matches. Follow the layer order in [test-pyramid.md](references/test-pyramid.md).

### Step 4b — Run the shortlisted tests

Once the Step 4 outline has shortlisted files, read [run-tests.md](references/run-tests.md) and run them (commands by repo, preconditions, how results change status). Start the runs in the background and read test bodies while they run. Journey tests are never run.

### Step 5 — Report

Before assigning any status, or recommending any new test, read [test-pyramid.md](references/test-pyramid.md): it says when a missing layer or a mocked backend makes an AC Partial, and to prefer the lowest layer that can genuinely assert the AC. Then read [report-format.md](references/report-format.md) for the exact layout and the status values, and print the full report as your reply in the chat and save it to the file named there.
