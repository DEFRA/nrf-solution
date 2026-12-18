#!/usr/bin/env node
// Find the newest compatible Docker Hub base image tag for a repo's Dockerfile.
// Usage: node .ai/skills/tools/docker/latest-tag.mjs <repo-dir>
// Prints JSON: { repo, image, current, latest, upgrade, constraint, runtimeCurrent, runtimeLatest }
// Never crosses a Node major (from .nvmrc) or a Python major.minor (from the current tag), and never downgrades.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const repo = process.argv[2]
if (!repo) {
  console.error('usage: latest-tag.mjs <repo-dir>')
  process.exit(2)
}
const dockerfile = readFileSync(join(repo, 'Dockerfile'), 'utf8')
const parent = dockerfile.match(/^ARG PARENT_VERSION=(\S+)/m)?.[1]
const library = dockerfile.match(/^FROM node:(\S+)/m)?.[1]

const cmp = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d
  }
  return 0
}

async function tags(path, nameFilter = '') {
  const names = []
  let url = `https://hub.docker.com/v2/repositories/${path}/tags?page_size=100${nameFilter ? `&name=${encodeURIComponent(nameFilter)}` : ''}`
  while (url) {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`Docker Hub ${res.status} for ${url}`)
    const body = await res.json()
    names.push(...body.results.map((r) => r.name))
    url = body.next
  }
  return names
}

let image, current, constraint, candidates, runtimeOf
if (parent) {
  const m = parent.match(/^(\d+\.\d+\.\d+)-(node|python)(\d+(?:\.\d+)+)$/)
  if (!m) throw new Error(`Unrecognised PARENT_VERSION ${parent}`)
  const [, , lang, runtime] = m
  image = `defradigital/${lang}`
  current = parent
  const re = new RegExp(`^(\\d+\\.\\d+\\.\\d+)-${lang}(\\d+(?:\\.\\d+)+)$`)
  runtimeOf = (t) => t.match(re)[2]
  if (lang === 'node') {
    const nvmrc = join(repo, '.nvmrc')
    const major = (existsSync(nvmrc) ? readFileSync(nvmrc, 'utf8').trim().replace(/^v/, '') : runtime).split('.')[0]
    constraint = `node ${major}.x`
    candidates = (await tags(image, `-node${major}.`)).filter((t) => re.test(t) && runtimeOf(t).split('.')[0] === major)
  } else {
    const mm = runtime.split('.').slice(0, 2).join('.')
    constraint = `python ${mm}.x`
    candidates = (await tags(image, `-python${mm}.`)).filter((t) => re.test(t) && runtimeOf(t).split('.').slice(0, 2).join('.') === mm)
  }
  candidates.sort((a, b) => cmp(runtimeOf(b), runtimeOf(a)) || cmp(b.split('-')[0], a.split('-')[0]))
} else if (library) {
  image = 'library/node'
  current = library
  const nvmrc = join(repo, '.nvmrc')
  const major = (existsSync(nvmrc) ? readFileSync(nvmrc, 'utf8').trim().replace(/^v/, '') : library).split('.')[0]
  constraint = `node ${major}.x`
  runtimeOf = (t) => t.replace('-slim', '')
  candidates = (await tags(image, `${major}.`)).filter((t) => new RegExp(`^${major}\\.\\d+-slim$`).test(t))
  candidates.sort((a, b) => cmp(runtimeOf(b), runtimeOf(a)))
} else {
  throw new Error(`No PARENT_VERSION or FROM node: line in ${repo}/Dockerfile`)
}

const latest = candidates.find((t) => cmp(runtimeOf(t), runtimeOf(current)) >= 0) ?? current
const nvmrcPinned = existsSync(join(repo, '.nvmrc')) ? readFileSync(join(repo, '.nvmrc'), 'utf8').trim() : null
console.log(
  JSON.stringify(
    { repo, image, current, latest, upgrade: latest !== current, constraint, runtimeCurrent: runtimeOf(current), runtimeLatest: runtimeOf(latest), nvmrc: nvmrcPinned },
    null,
    2
  )
)
