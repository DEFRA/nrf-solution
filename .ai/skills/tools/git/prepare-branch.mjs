#!/usr/bin/env node
// Start a clean branch in a repo (submodule) off the latest default branch.
// Usage: node .ai/skills/tools/git/prepare-branch.mjs <repo-dir> <branch-prefix>
//   e.g. prepare-branch.mjs frontend chore/npm-minor-patch   -> chore/npm-minor-patch-YYYYMMDD[-2...]
// Fails (exit 1) if the working tree has changes other than a stray package-lock.json.
// Prints JSON: { repo, base, branch }.
import { execFileSync } from 'node:child_process'

const [repo, prefix] = process.argv.slice(2)
if (!repo || !prefix) {
  console.error('usage: prepare-branch.mjs <repo-dir> <branch-prefix>')
  process.exit(2)
}
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()

git('fetch', 'origin')
const dirty = git('status', '-s').split('\n').filter((l) => l && !/package-lock\.json$/.test(l))
if (dirty.length) {
  console.error(`${repo} has uncommitted changes:\n${dirty.join('\n')}`)
  process.exit(1)
}
const base = git('rev-parse', '--abbrev-ref', 'origin/HEAD').replace(/^origin\//, '')
git('checkout', base)
git('pull', '--ff-only', 'origin', base)

const date = new Date().toISOString().slice(0, 10).replace(/-/g, '')
const exists = (b) => {
  try {
    git('rev-parse', '--verify', '--quiet', b)
    return true
  } catch {
    return false
  }
}
let branch = `${prefix}-${date}`
for (let n = 2; exists(branch) || exists(`origin/${branch}`); n++) branch = `${prefix}-${date}-${n}`
git('checkout', '-b', branch)
console.log(JSON.stringify({ repo, base, branch }))
