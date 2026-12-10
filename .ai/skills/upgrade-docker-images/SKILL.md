---
name: upgrade-docker-images
description: Check each submodule's Dockerfile for a newer base image on Docker Hub, keeping the Node version aligned with .nvmrc and package.json, then raise one PR per repo where an upgrade is available.
allowed-tools: Bash, Read
---

Finds the newest compatible base image tag for each submodule, updates the Dockerfile and raises one PR per repo with an upgrade.

| Repo | Image family |
|---|---|
| `backend/`, `frontend/`, `admin-frontend/` | `defradigital/node` + `node-development` (`ARG PARENT_VERSION`) |
| `impact-assessor/` | `defradigital/python` + `python-development` (`ARG PARENT_VERSION`) |
| `journey-tests/` | `node:<x.y>-slim` (plain library image, `FROM` line) |

Follow [per-repo-pr-run.md](../references/per-repo-pr-run.md) for the loop, commit, PR and report. The tag lookup is a script, so no `curl`/`jq` is needed. Branch prefix: `chore/upgrade-docker-base`.

## Per repo

1. **Find the tag:** `node .ai/skills/tools/docker/latest-tag.mjs <repo>`. It reads the current tag, applies the constraints below, queries Docker Hub and prints `{ current, latest, upgrade, runtimeCurrent, runtimeLatest, nvmrc }`. If `upgrade` is false, skip the repo ("already on latest"). If it errors (API failure), skip and report the error.
2. **Check `engines.node`** in `package.json` for Node repos. If it pins a minor or patch (e.g. `>=24.14.1`), the new runtime must be >= it.
3. **Prepare the branch** (per-repo-pr-run).
4. **Edit the Dockerfile:**
   - `defradigital` repos: `sed -i '' "s/^ARG PARENT_VERSION=.*/ARG PARENT_VERSION=<latest>/" Dockerfile`
   - `journey-tests`: `sed -i '' "s|^FROM node:.*|FROM node:<latest>|" Dockerfile`
   - `admin-frontend` `.nvmrc` is pinned to a patch (e.g. `v24.14.1`): if the new tag's node version differs, update `.nvmrc` to match (tag `3.0.6-node24.15.0` → `v24.15.0`). Leave `.nvmrc` alone in repos that pin only a major (`v24`).
5. **Validate:** `git --no-pager diff` shows only the `ARG`/`FROM` line (plus `.nvmrc` for `admin-frontend`). There is no local build; CI validates the image.
6. **Commit** `chore: upgrade Docker base image to <latest>` (stage `Dockerfile`, and `.nvmrc` only if changed), push and open the PR. Body: one intro line, a `## Summary` with a Before/After table (base image tag and runtime version), and "No source changes. CI validates the image build."

## Constraints

- Never cross a Node major (`.nvmrc` says `v24` → only `24.x.y`) or a Python major.minor (`python3.14.x` stays `3.14.x`). The script enforces both.
- Never downgrade.
- No source edits: only `Dockerfile` and, for `admin-frontend`, `.nvmrc`.
