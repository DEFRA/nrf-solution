import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import { claudeEnv } from './claude.js'
import { run as runCommand } from './run.js'

/** How long downloading a Node version may take. */
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000

/** The only versions installed: a number, such as v24.24.0 or 24. */
const VERSION = /^v?\d+(?:\.\d+){0,2}$/

// nvm is a shell function, so it's loaded first. The version is an argument,
// never part of the script. nvm install asks nodejs.org even for a version
// that's here, so it only runs for one that isn't, and never builds Node from
// source (-b), which could take an hour.
const INSTALL_SCRIPT = `. "$1" --no-use
nvm which "$2" 2>/dev/null || { nvm install -b "$2" >&2 && nvm which "$2"; }`

/** @returns {string} nvm's script, whether or not nvm is installed */
const nvmScript = () =>
  join(process.env.NVM_DIR || join(homedir(), '.nvm'), 'nvm.sh')

/**
 * Installs the Node version a repo's .nvmrc names with nvm, if it isn't
 * already, so its git hooks' `nvm use` works. Your default version stays as
 * it is.
 * @param {{ nvmrc: string, nvm?: string, run?: typeof runCommand }} wanted - What .nvmrc says, nvm's script, and how to run commands
 * @returns {Promise<string | undefined>} The folder that version's node and npm are in, or undefined if .nvmrc names no version number or nvm isn't installed
 */
export async function installNode({
  nvmrc,
  nvm = nvmScript(),
  run = runCommand
}) {
  const version = nvmrc.trim()
  if (!VERSION.test(version) || !existsSync(nvm)) return undefined
  const node = await run({
    command: 'bash',
    args: ['-c', INSTALL_SCRIPT, 'install-node', nvm, version],
    env: claudeEnv(process.env),
    timeoutMs: INSTALL_TIMEOUT_MS
  })
  return dirname(node.trim())
}

/**
 * @param {string} [nodeDir] - The folder a Node version is in, if not the bridge's own
 * @returns {Record<string, string | undefined>} The environment for a repo's npm commands, with that version first
 */
export const nodeEnv = (nodeDir) => {
  const env = claudeEnv(process.env)
  return nodeDir ? { ...env, PATH: [nodeDir, env.PATH].join(delimiter) } : env
}
