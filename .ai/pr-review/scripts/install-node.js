// Installs the Node version a repo's .nvmrc names, for a Claude run that has
// changed .nvmrc: its git hooks run `nvm use`, which needs it. nvm itself is
// a shell function, which a run can't be allowed on its own.
//
// Usage: node scripts/install-node.js <repo folder>

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { installNode } from '../src/node-version.js'

const nvmrc = await readFile(join(process.argv[2], '.nvmrc'), 'utf8')
const nodeDir = await installNode({ nvmrc })
console.log(
  nodeDir
    ? `Node ${nvmrc.trim()} is installed in ${nodeDir}`
    : `Nothing installed: ${nvmrc.trim()} isn't a version number, or nvm isn't here`
)
