# Step 4b: run the shortlisted tests

Reading an assertion shows what a test would check, not that it passes today. Run each shortlisted test file once, so a status of Covered means the assertion is asserted and holds.

Run after the Step 4 outline has shortlisted files, not before. Before the outline you do not know which files matter, and running whole suites would be slow and mostly irrelevant. Start the runs in the background as soon as the shortlist exists, then read test bodies while they run, so the two overlap. Use the run's verbose output as a cross-check on the titles you copy: a title that does not appear in the output is a title you got wrong or a test that did not run.

Pick the command by repo, run it from inside that repo, and keep coverage and cache files from being written (they would dirty the working tree):

| Repo | Command |
|------|---------|
| `frontend`, `backend` | `TZ=UTC npx vitest run <test files> --coverage.enabled=false --reporter=verbose` |
| `admin-frontend` | `AWS_EMF_ENVIRONMENT=Local TZ=UTC npx vitest run <test files> --coverage.enabled=false --reporter=verbose` |
| `impact-assessor` unit tests | `uv run pytest <test files> -v --no-cov -p no:cacheprovider` |
| `impact-assessor` integration tests (under `tests/integration/`) | `uv run pytest <test files> -m integration -v --no-cov -p no:cacheprovider` |
| `journey-tests` | Never run, by design. Judge by reading. Run is `n/a`. Do not mention it as "not run", skipped or a limitation anywhere in the report. |

Rules:
- Before the first run, record `git status --short` in each repo you will run tests in.
- Before the first `frontend` or `backend` run, check Docker with `docker info`. Before the first `impact-assessor` integration run, check the Postgres server with `pg_isready -h localhost -p 5432`. Do not check for the `test_nrf_impact` database: the tests create and drop it. If a check fails, do not start services yourself: record those files as "not run" with the reason, and carry on.
- Run files, not single tests. Run one command per row of the table, passing all of that row's shortlisted files. Never run two commands in the same repo at once, because they can share a test database. Commands for different repos may run in parallel. Give each command a timeout of 10 minutes. If it times out, record "not run (timeout)" for each test without a result.
- Record the result of each cited test, matched by file and title: pass, fail, skipped (an `it.skip`, `it.todo` or `pytest.skip` counts) or not run. A parameterised test matches every printed case of its title (`accepts %s` prints as `accepts foo`, `accepts bar`). It passes only if all its cases pass, and any failing case makes it fail.
- A failure caused by the environment, not the test, is "not run": a missing dependency (`Cannot find package ...`, `ModuleNotFoundError`), a missing `node_modules` or `.venv`, or a service that is down. Do not run `npm install` or `uv sync`; say which dependency is missing so the user can install it. Only a failure in the test's own code or the code it exercises is a fail. A syntax error in the test file itself is a fail for every test in it.
- Do not fix a failing test or change the code. Report it.
- Afterwards run `git status --short` again and compare. Delete nothing: a new file may be someone else's work. List any new files under "How this was run" for the user to check.

How the result changes the status:
- A passing unit or integration test counts towards Covered. A journey test counts if its steps assert the AC (it is not run, so Run is `n/a`).
- A failed, skipped or not-run unit or integration test (no Docker, timeout) does not count. If an assertion is asserted only by such tests, mark the AC Partial. Give the reason in Summary: failed (quote the first decisive line), skipped, or not run (say why). Name it in Gap / note too.
