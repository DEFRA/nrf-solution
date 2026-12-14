#!/usr/bin/env node
// Checks the skills tree for progressive-loading hygiene.
// Usage: node .ai/skills/tools/check-skill-links.mjs
//  - every relative markdown link in a skill file resolves (anchors are ignored)
//  - every file under <skill>/references/ and skills/references/ is linked from some skill file
//  - SKILL.md files stay within the line budget (warning only)
// Links into a git submodule (paths listed in .gitmodules) are skipped, so it works without --recurse-submodules.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const BUDGET = 120
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) return []
    return e.isDirectory() ? walk(p) : [p]
  })

const repoRoot = resolve(root, '../..')
const submodulePaths = existsSync(join(repoRoot, '.gitmodules'))
  ? [...readFileSync(join(repoRoot, '.gitmodules'), 'utf8').matchAll(/^\s*path\s*=\s*(\S+)/gm)].map((m) => resolve(repoRoot, m[1]))
  : []
const inSubmodule = (target) => submodulePaths.some((p) => target === p || target.startsWith(`${p}/`))

const files = walk(root).filter((f) => f.endsWith('.md'))
const linked = new Set()
const errors = []
const warnings = []
const link = /\[[^\]]*\]\(([^)\s]+)\)/g

for (const f of files) {
  const text = readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '')
  for (const [, href] of text.matchAll(link)) {
    if (/^(https?:|mailto:|#)/.test(href) || !/\.(md|mjs|js|py|sh)(#.*)?$/.test(href)) continue
    const target = resolve(dirname(f), href.split('#')[0])
    if (inSubmodule(target)) continue
    if (!existsSync(target)) errors.push(`${relative(root, f)}: broken link ${href}`)
    else if (statSync(target).isFile()) linked.add(target)
  }
  if (f.endsWith('SKILL.md')) {
    const lines = readFileSync(f, 'utf8').split('\n').length
    if (lines > BUDGET) warnings.push(`${relative(root, f)}: ${lines} lines (budget ${BUDGET})`)
  }
}
for (const f of files) {
  const rel = relative(root, f)
  if (/(^|\/)references\//.test(rel) && !linked.has(f)) errors.push(`${rel}: not linked from any skill file`)
}
warnings.forEach((w) => console.warn('warn:', w))
errors.forEach((e) => console.error('error:', e))
console.log(`${files.length} markdown files checked, ${errors.length} errors, ${warnings.length} warnings`)
process.exit(errors.length ? 1 : 0)
