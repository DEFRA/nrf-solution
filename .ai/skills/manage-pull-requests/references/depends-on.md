# Cross-repo PRs: Depends-On

If merging this PR alone would break anything, every PR in the group lists all the others.

`Depends-On` is only for runtime dependencies between services: the PRs that must be deployed together for the journey tests to pass (nrf-frontend, nrf-backend, nrf-impact-assessor, nrf-admin-frontend, nrf-journey-tests). Don't add `Depends-On` lines for nrf-library or nrf-solution PRs, and don't list them in other PRs: consumers pick up an nrf-library change through a tagged version in `package.json`, and nrf-solution isn't deployed.

- Full PR URL only: `Depends-On: https://github.com/DEFRA/<repo>/pull/<n>`. The `owner/repo#n` shorthand fails the CI check with `ValueError: Invalid URL`.
- `Depends-On` lines go last. Prose after them breaks the CI parsing.
- The PR number of the second PR isn't known when the first is created: create the first with a placeholder, create the second, then `gh pr edit` the first with the real URL.
- From a stack of PRs in one repo, list only the top PR: CI checks its branch out, which holds the layers below. CI can't check out two PRs from one repo, so listing more fails the journey tests with `remote fork already exists` before any test runs.

