# Per-repo PR run

For skills that make the same change in several submodules and raise one PR per repo (`update-npm-deps`, `upgrade-docker-images`). Process repos sequentially so working trees stay clean and output is easy to follow. If a `$REPO` argument is given, do only that repo.

Preconditions: `gh auth status` succeeds (otherwise stop and tell the user to run `gh auth login`).

## Per repo

1. **Check there is anything to do first** (no upgrades available means skip, no branch, no PR).
2. **Start a branch:** `node .ai/skills/tools/git/prepare-branch.mjs <repo> <branch-prefix>`. It fetches, refuses a dirty tree (stop and ask the user how to proceed), updates the default branch, and creates a uniquely named branch. Its JSON gives `base` and `branch`.
3. Make the change and validate it (skill-specific). If a gate fails, don't push: fix in-branch if it's a direct consequence of the change, otherwise leave the branch for inspection and report. A red PR is worse than no PR.
4. **Commit** only the files the change touched. Never bypass hooks (`--no-verify`, `--no-gpg-sign`). If a hook fails, fix the cause and make a **new** commit rather than amending.
5. **Push and open the PR:** `git push -u origin <branch>`, then `gh pr create --base <base> --head <branch> --title ... --body ...` (always pass `--head`, otherwise `gh` can resolve the wrong branch and fail with "No commits between main and main"). Follow the `manage-pull-requests` skill for the title and body rules (no Test plan section).
6. **Return to base:** `git checkout <base>` in the repo, then move on.

## Final report

A table, one row per repo: PR number and what changed, "already up to date", or the failure with the branch left for inspection. Include PR URLs. Call out any repo skipped, and any repo where an extra fix was needed so the reviewer knows to look.
