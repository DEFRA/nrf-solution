import { existsSync, statSync } from 'node:fs'
import { readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, join, relative, resolve } from 'node:path'

import { config } from './config.js'
import { run as runCommand } from './run.js'

/**
 * What a folder or file allows, as Codex's permission profiles say it. The
 * most specific entry for a path wins.
 * @typedef {'read' | 'write' | 'deny'} Permission
 */

/**
 * @typedef {object} Sandbox
 * @property {Record<string, any>} profile - The permission profile, as Codex's config takes it
 * @property {Record<string, string>} env - Variables its commands need
 */

/** Files of secrets a checkout of yours may hold, which no run may read. */
const SECRETS = new Set([
  '.env',
  '.env.local',
  '.envrc',
  'secrets.env',
  'compose.override.yml'
])

/** Folders too big to look for them in, and with none of yours. */
const NOT_SEARCHED = new Set(['node_modules', '.git', '.venv'])

/** What staging, deleting and renaming files writes in a checkout's own git folder. */
const INDEX = ['index', 'index.lock']

/**
 * @param {{ paths: string[], permission: Permission }} given - Some paths, and what each allows
 * @returns {Record<string, Permission>} Them as a profile lists them
 */
const allowing = ({ paths, permission }) =>
  Object.fromEntries(paths.map((path) => [path, permission]))

/**
 * Where the tools that commands use are installed, and the git settings they
 * read: not the rest of your home folder, such as .npmrc or .ssh.
 * @returns {string[]} Those that are on this machine
 */
function toolPaths() {
  const home = homedir()
  return [
    dirname(dirname(process.execPath)),
    process.env.NVM_DIR || join(home, '.nvm'),
    join(home, '.local', 'bin'),
    join(home, '.local', 'share', 'uv'),
    join(home, '.gitconfig'),
    join(home, '.config', 'git'),
    join(home, '.gitignore_global'),
    join(home, '.huskyrc'),
    join(home, '.config', 'husky'),
    '/usr/local',
    '/opt/homebrew',
    '/Library/Developer/CommandLineTools',
    '/System/Library/OpenSSL'
  ].filter((path) => existsSync(path))
}

/**
 * Finds the files of secrets in a folder. Each is named in the sandbox, as a
 * pattern such as **\/.env would also stop a run deleting any folder there.
 * @param {string} folder - The folder
 * @returns {Promise<Record<string, Permission>>} Them, as not to be read
 */
async function secretsIn(folder) {
  // Not fs.glob: its ** leaves out names starting with a dot.
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) {
        return NOT_SEARCHED.has(entry.name) ? {} : secretsIn(path)
      }
      return SECRETS.has(entry.name) ? { [path]: 'deny' } : {}
    })
  )
  return Object.assign({}, ...found)
}

/**
 * Keeps a folder that may be changed from having its git files or hooks
 * changed, which would run when the bridge commits or pushes, and its secrets
 * from being read.
 * @param {string} path - A file or folder that may be changed
 * @returns {Promise<Record<string, Permission>>} What it and those allow
 */
async function editable(path) {
  const isFolder = statSync(path, { throwIfNoEntry: false })?.isDirectory()
  return {
    [path]: 'write',
    ...(isFolder && {
      ...allowing({
        paths: [join(path, '.git'), join(path, '.husky')],
        permission: 'read'
      }),
      ...(await secretsIn(path))
    })
  }
}

/**
 * What staging changes writes to a checkout's git folders: its own, and the
 * repo's, which a worktree shares. Nothing else there can change: not
 * branches, as commits are made outside the sandbox (see openOutside), where
 * they can't skip hooks; nor the config and hooks the bridge's own git
 * commands would use.
 * @param {{ repo: string, run: typeof runCommand }} checkout - The checkout, and how to run git
 * @returns {Promise<Record<string, Permission>>} What they allow
 */
async function gitFolders({ repo, run }) {
  const found = await run({
    command: 'git',
    args: [
      '-C',
      repo,
      'rev-parse',
      '--path-format=absolute',
      '--git-dir',
      '--git-common-dir'
    ]
  })
  const [own, common] = found.trim().split('\n')
  return {
    ...allowing({ paths: [common, own], permission: 'read' }),
    ...allowing({
      paths: [join(common, 'objects'), ...INDEX.map((name) => join(own, name))],
      permission: 'write'
    })
  }
}

/**
 * What a run that changes files may reach, more than one that reads.
 * @param {{ access: import('./types.js').CodexAccess, cwd: string, outside?: string, run: typeof runCommand }} change - What it may change, the folder it runs in, where the bridge listens for commands to run outside the sandbox, and how to run commands
 * @returns {Promise<{ files: Record<string, Permission>, network: Record<string, any> }>} The files, and the network
 */
async function changing({ access, cwd, outside, run }) {
  const repo = access.repo && resolve(cwd, access.repo)
  const folders = await Promise.all(
    [...(access.write ?? []), ...(repo ? [repo] : [])].map((path) =>
      editable(resolve(cwd, path))
    )
  )
  return {
    files: {
      [config.codexToolsDir]: 'write',
      ...Object.assign({}, ...folders),
      ...(repo && (await gitFolders({ repo, run })))
    },
    // Its checks may need packages. What could be sent anywhere is only what
    // it can read: the repos' code.
    network: {
      enabled: true,
      ...(outside && { unix_sockets: { [outside]: 'allow' } })
    }
  }
}

/** @returns {string} Your Codex folder, which holds your sign-in and may hold Codex itself */
const codexHome = () => process.env.CODEX_HOME || join(homedir(), '.codex')

/**
 * Where Codex is installed, as it starts itself again inside the sandbox: its
 * own installer puts it in your Codex folder, and npm wherever Node is.
 * @returns {Promise<string[]>} What it needs to read, if it's on your path
 */
async function codexPaths() {
  const command = (process.env.PATH ?? '')
    .split(delimiter)
    .map((dir) => join(dir, 'codex'))
    .find((path) => existsSync(path))
  if (!command) return []
  const file = await realpath(command)
  // npm's is a script, with the program in a package beside its own.
  const folder = file.endsWith('.js')
    ? dirname(dirname(dirname(file)))
    : dirname(file)
  // The folder its link is in too, as the sandbox takes a link for what it's
  // to. Never one holding your home folder, wherever Codex was put.
  return [dirname(command), folder, join(codexHome(), 'packages')].filter(
    (path) => existsSync(path) && relative(path, homedir()).startsWith('..')
  )
}

/** @returns {Record<string, string>} Where tools keep what they download, as a run can't write to your own caches */
const toolCaches = () => ({
  npm_config_cache: join(config.codexToolsDir, 'npm'),
  UV_CACHE_DIR: join(config.codexToolsDir, 'uv'),
  PRE_COMMIT_HOME: join(config.codexToolsDir, 'pre-commit')
})

/**
 * The sandbox for a run: what it may read, change and reach. It holds for
 * every command the run starts itself; the few it may ask the bridge to run
 * are outside it (see openOutside).
 * @param {{ access?: import('./types.js').CodexAccess, cwd: string, runDir: string, outside?: string, run?: typeof runCommand }} wanted - What the run may reach (no files at all if not given), the folder it runs in, a folder made for it alone, where the bridge listens for commands to run outside the sandbox, and how to run commands
 * @returns {Promise<Sandbox>} The sandbox
 */
export async function sandboxFor({
  access,
  cwd,
  runDir,
  outside,
  run = runCommand
}) {
  const minimal = {
    ':minimal': 'read',
    ...allowing({ paths: await codexPaths(), permission: 'read' }),
    // No command may read your sign-in, wherever it is.
    [join(codexHome(), 'auth.json')]: 'deny'
  }
  if (!access) {
    return {
      profile: { filesystem: minimal, network: { enabled: false } },
      env: {}
    }
  }
  const { files, network } =
    access.repo || access.write
      ? await changing({ access, cwd, outside, run })
      : { files: {}, network: { enabled: false } }
  const temporary = join(runDir, 'tmp')
  return {
    profile: {
      filesystem: {
        ...minimal,
        ...allowing({ paths: toolPaths(), permission: 'read' }),
        ':workspace_roots': { '.': 'read' },
        ...(await secretsIn(cwd)),
        [runDir]: 'read',
        [temporary]: 'write',
        ...files
      },
      network
    },
    env: { TMPDIR: temporary, ...toolCaches() }
  }
}

/**
 * Writes a value as TOML on one line, as codex --config takes it. A JSON
 * string is a TOML one too.
 * @param {any} value - A string, boolean, or object of them
 * @returns {string} It in TOML
 */
export const toToml = (value) =>
  value !== null && typeof value === 'object'
    ? `{${Object.entries(value)
        .map(([name, held]) => `${JSON.stringify(name)}=${toToml(held)}`)
        .join(',')}}`
    : JSON.stringify(value)
