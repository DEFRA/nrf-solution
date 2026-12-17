# Cross-repo PRs: Depends-On

If merging this PR alone would break anything, every PR in the group lists all the others.

- Full PR URL only: `Depends-On: https://github.com/DEFRA/<repo>/pull/<n>`. The `owner/repo#n` shorthand fails the CI check with `ValueError: Invalid URL`.
- `Depends-On` lines go last. Prose after them breaks the CI parsing.
- The PR number of the second PR isn't known when the first is created: create the first with a placeholder, create the second, then `gh pr edit` the first with the real URL.

