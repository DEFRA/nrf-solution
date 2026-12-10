---
name: update-npm-deps
description: Run npm-check-updates across each npm sub-repo, applying only minor and patch upgrades (excluding major), and raise one PR per repo. A faster, on-demand alternative to Dependabot.
allowed-tools: Bash, Read
---

Bumps non-major npm dependencies in each npm submodule and opens **one PR per repo** with all minor and patch updates. Majors are skipped as likely breaking. This complements Dependabot; it doesn't disable it.

Repos: `frontend/`, `backend/`, `admin-frontend/`, `journey-tests/` (skip `impact-assessor/`, which is Python).

Follow [per-repo-pr-run.md](../references/per-repo-pr-run.md) for the loop, branch, commit, PR and report. Branch prefix: `chore/npm-minor-patch`.

Preconditions: Node >= 24 (`node --version`; the user normally runs `nvm use` first), and `ncu` on PATH (`which ncu`, otherwise use `npx npm-check-updates`).

## Per repo

1. **Check for updates:** `ncu --target minor` (no `-u`). `--target minor` never crosses a major. If nothing is reported, skip the repo ("no minor/patch updates") with no branch and no PR. Keep this output: it is the basis for the PR body.
2. **Prepare the branch** (per-repo-pr-run).
3. **Apply:** `ncu --target minor -u`.
4. **Regenerate the lockfile from scratch:** `rm -rf node_modules package-lock.json && npm install`. An incremental install after `ncu -u` often leaves the lockfile partially resolved, and CI's strict `npm ci` then fails with `EUSAGE`.
5. **Capture:** `git --no-pager diff --stat`.
6. **Validate locally, all three gates:**
   - **6a. `npm ci`**: reproduces CI. The most important and most forgotten gate. If it errors, the lockfile is wrong: see [failure-modes.md](references/failure-modes.md).
   - **6b. Lint:** `npm run lint` (if a `lint:fix` exists and the only issue is formatting, run it and re-stage).
   - **6c. Tests / build:** `npm test`. Some repos have no unit `test` script (`journey-tests` only has `test:e2e`, which needs the full stack): there the pre-commit gate (often `format:check && lint`) is the local check. Prefer a target that exercises the build, since some conflicts only surface when the bundler runs.
   If any gate fails, read [failure-modes.md](references/failure-modes.md) (lockfile drift, transitive peer conflict, undeclared dependency), fix in-branch if you can, otherwise leave the branch and report.
7. **Commit** `package.json` and `package-lock.json` with `chore: bump minor and patch npm dependencies`. Also stage other files only when they are a direct, demonstrable consequence of the bump: a prettier-driven reformat (confirm it passes on the base with the old prettier and fails with the new one), an `overrides` block for a peer conflict, or a first-party dependency the code imports but never declared. Anything else that fails CI is out of scope: leave it and report.
8. **Push and open the PR.** Body: `## Summary` (one line: automated non-major upgrade, minor and patch only) and `## Updated packages` with the `ncu` table from step 1.

## Notes

- Never include major bumps: don't switch to `--target latest`.
- Beyond the cases in step 7, this skill edits no source.
- Transitive security fixes `ncu` doesn't surface are out of scope (`npm audit fix` separately).
