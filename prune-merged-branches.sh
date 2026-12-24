#!/usr/bin/env bash
# Delete local branches in each submodule whose PR has been merged or closed.
# Keeps any branch that has no upstream branch, has commits that aren't in the PR,
# has an open PR or no PR, or is checked out (here or in another worktree).
#
# Usage: ./prune-merged-branches.sh [--dry-run]
set -euo pipefail

cd "$(dirname "$0")"

dry_run=false
case "${1:-}" in
  '') ;;
  -n | --dry-run) dry_run=true ;;
  *)
    echo "Usage: $0 [--dry-run]" >&2
    exit 1
    ;;
esac

command -v gh >/dev/null || { echo "This needs the GitHub CLI (gh)." >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run 'gh auth login' first." >&2; exit 1; }

keep() {
  echo "  - kept $1: $2"
}

# Fetch a PR's commits into FETCH_HEAD, to check a branch's commits are all in it.
# A squash merge leaves them out of main, and the remote branch is usually
# deleted, but GitHub keeps each PR's commits under refs/pull.
fetch_pr() {
  local repo=$1 number=$2
  git -C "$repo" fetch --quiet --no-tags origin "refs/pull/$number/head" </dev/null
}

prune_branch() {
  local repo=$1 url=$2 branch=$3
  local remote upstream sha worktree prs number state

  remote=$(git -C "$repo" config "branch.$branch.remote" || true)
  upstream=$(git -C "$repo" config "branch.$branch.merge" || true)
  upstream=${upstream#refs/heads/}
  if [ "$remote" != origin ] || [ -z "$upstream" ]; then
    keep "$branch" "no upstream branch set"
    return
  fi
  if [ "$upstream" = main ]; then
    keep "$branch" "tracks main"
    return
  fi

  # In a submodule's own checkout, %(worktreepath) gives its git directory
  # (.git/modules/<name>), so name the submodule folder instead.
  if [ "$branch" = "$(git -C "$repo" symbolic-ref --short -q HEAD || true)" ]; then
    keep "$branch" "checked out in $repo"
    return
  fi
  worktree=$(git -C "$repo" for-each-ref --format='%(worktreepath)' "refs/heads/$branch")
  if [ -n "$worktree" ]; then
    keep "$branch" "checked out in $worktree"
    return
  fi

  if ! prs=$(gh pr list --repo "$url" --head "$upstream" --state all --limit 100 \
    --json number,state,isCrossRepository \
    --jq '.[] | select(.isCrossRepository | not) | "\(.number) \(.state)"' </dev/null); then
    keep "$branch" "couldn't read its PRs"
    return
  fi
  if [ -z "$prs" ]; then
    keep "$branch" "no PR"
    return
  fi
  if grep -q ' OPEN$' <<<"$prs"; then
    keep "$branch" "PR is open"
    return
  fi

  sha=$(git -C "$repo" rev-parse "refs/heads/$branch")
  while read -r number state; do
    if ! fetch_pr "$repo" "$number"; then
      keep "$branch" "couldn't fetch PR #$number"
      return
    fi
    git -C "$repo" merge-base --is-ancestor "$sha" FETCH_HEAD || continue
    state=$(tr '[:upper:]' '[:lower:]' <<<"$state")
    if $dry_run; then
      echo "  ✓ would delete $branch (#$number $state)"
    elif git -C "$repo" branch --quiet -D -- "$branch"; then
      echo "  ✓ deleted $branch (#$number $state, was ${sha:0:9})"
    else
      keep "$branch" "git couldn't delete it"
    fi
    return
  done <<<"$prs"
  keep "$branch" "PR is merged or closed, but it has commits that aren't in it"
}

git config --file .gitmodules --get-regexp '\.path$' | while read -r _ repo; do
  echo "$repo"
  if [ ! -e "$repo/.git" ]; then
    echo "  - skipped: not checked out"
    continue
  fi
  url=$(git -C "$repo" remote get-url origin)
  git -C "$repo" for-each-ref --format='%(refname:lstrip=2)' refs/heads |
    while read -r branch; do
      [ "$branch" = main ] || prune_branch "$repo" "$url" "$branch"
    done
done
