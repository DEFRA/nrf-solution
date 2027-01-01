import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { before, describe, it } from 'node:test'

import { config } from '../src/config.js'
import { sandboxFor, toToml } from '../src/codex-sandbox.js'
import { useTempDir } from './helpers.js'

const readme = 'README.md'
const secrets = [
  '.env',
  '.envrc',
  'compose.override.yml',
  join('docs', '.env.local'),
  join('docs', 'secrets.env')
]

describe('sandboxFor', () => {
  const signIn = join(
    process.env.CODEX_HOME || join(homedir(), '.codex'),
    'auth.json'
  )
  const tempDir = useTempDir({ prefix: 'sandbox-' })
  let root
  let repo
  let worktree

  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args],
      { cwd: repo, encoding: 'utf8' }
    )

  before(async () => {
    root = await realpath(tempDir())
    repo = join(root, 'repo')
    worktree = join(root, 'worktree')
    await mkdir(repo)
    await writeFile(join(repo, readme), 'Read me')
    git('init', '--quiet')
    git('config', 'commit.gpgsign', 'false')
    git('add', '.')
    git('commit', '--quiet', '-m', 'Start')
    git('worktree', 'add', '--quiet', worktree)
    for (const checkout of [repo, worktree]) {
      await mkdir(join(checkout, 'docs'), { recursive: true })
      for (const secret of [...secrets, join('docs', '.env.example')]) {
        await writeFile(join(checkout, secret), 'SECRET=1')
      }
    }
  })

  /**
   * @param {{ access?: import('../src/types.js').CodexAccess, outside?: string }} wanted - What the run may reach, and where the bridge listens
   * @returns {ReturnType<typeof sandboxFor>} Its sandbox, in the repo
   */
  const sandbox = ({ access, outside }) =>
    sandboxFor({ access, cwd: repo, runDir: join(root, 'run'), outside })

  /**
   * @param {{ bin: string, home?: string }} machine - The only folder on your path, and your home folder, if not the real one
   * @returns {ReturnType<typeof sandboxFor>} The sandbox there, for a run with nothing to reach
   */
  const sandboxOn = async ({ bin, home }) => {
    const { PATH, HOME } = process.env
    Object.assign(process.env, { PATH: bin, HOME: home ?? HOME })
    try {
      return await sandbox({})
    } finally {
      Object.assign(process.env, { PATH, HOME })
    }
  }

  it('gives a run with nothing to reach no files but Codex itself, and no network', async () => {
    const bin = join(root, 'bin')
    const installed = join(root, 'installed')
    await mkdir(installed)
    await mkdir(bin)
    await writeFile(join(installed, 'codex'), '')
    await symlink(join(installed, 'codex'), join(bin, 'codex'))

    const { profile, env } = await sandboxOn({ bin })

    const packages = join(dirname(signIn), 'packages')
    const { [packages]: installer, ...filesystem } = profile.filesystem
    assert.ok([undefined, 'read'].includes(installer))
    assert.deepEqual(filesystem, {
      ':minimal': 'read',
      [bin]: 'read',
      [installed]: 'read',
      [signIn]: 'deny'
    })
    assert.deepEqual(profile.network, { enabled: false })
    assert.deepEqual(env, {})
  })

  it('never gives a run your home folder, even with Codex in it', async () => {
    const home = join(root, 'home')
    const bin = join(home, 'bin')
    await mkdir(bin, { recursive: true })
    for (const folder of [home, bin]) {
      await writeFile(join(folder, 'codex'), '')

      const { profile } = await sandboxOn({ bin: folder, home })

      assert.ok(!(home in profile.filesystem))
      assert.ok(!(root in profile.filesystem))
    }
  })

  it('lets a review read the folder it runs in, less its secrets, and change only its temporary files', async () => {
    const { filesystem, network } = (await sandbox({ access: {} })).profile

    assert.equal(filesystem[signIn], 'deny')
    assert.deepEqual(filesystem[':workspace_roots'], { '.': 'read' })
    for (const secret of secrets) {
      assert.equal(filesystem[join(repo, secret)], 'deny')
    }
    assert.ok(!(join(repo, 'docs', '.env.example') in filesystem))
    assert.deepEqual(
      Object.keys(filesystem).filter((path) => filesystem[path] === 'write'),
      [join(root, 'run', 'tmp')]
    )
    assert.deepEqual(network, { enabled: false })
  })

  it('lets a run change only the paths given, never a git folder or hooks in them', async () => {
    const { filesystem, network } = (
      await sandbox({ access: { write: ['docs', readme] } })
    ).profile

    assert.equal(filesystem[join(repo, 'docs')], 'write')
    assert.equal(filesystem[join(repo, 'docs', '.git')], 'read')
    assert.equal(filesystem[join(repo, 'docs', '.husky')], 'read')
    assert.equal(filesystem[join(repo, readme)], 'write')
    assert.ok(!(join(repo, readme, '.git') in filesystem))
    // The Python lint keeps what it downloads here.
    assert.equal(filesystem[config.codexToolsDir], 'write')
    assert.deepEqual(network, { enabled: true })
  })

  it("lets work on a PR stage changes, but not change the repo's branches, config or hooks, in a worktree or a clone", async () => {
    const common = join(repo, '.git')
    for (const { checkout, own } of [
      { checkout: worktree, own: join(common, 'worktrees', 'worktree') },
      { checkout: repo, own: common }
    ]) {
      const { filesystem, network } = (
        await sandbox({ access: { repo: checkout } })
      ).profile

      assert.equal(filesystem[checkout], 'write')
      assert.equal(filesystem[join(checkout, '.husky')], 'read')
      assert.equal(filesystem[join(checkout, '.git')], 'read')
      for (const secret of secrets) {
        assert.equal(filesystem[join(checkout, secret)], 'deny')
      }
      assert.deepEqual(
        Object.keys(filesystem).filter(
          (path) => path.startsWith(common) && filesystem[path] === 'write'
        ),
        [join(common, 'objects'), join(own, 'index'), join(own, 'index.lock')]
      )
      assert.deepEqual(network, { enabled: true })
    }
  })

  it('lets a run reach the bridge, to run commands outside the sandbox', async () => {
    const { profile } = await sandbox({
      access: { repo: worktree },
      outside: '/run/outside'
    })

    assert.deepEqual(profile.network.unix_sockets, { '/run/outside': 'allow' })
  })
})

describe('toToml', () => {
  it('writes nested settings on one line, with every name quoted', () => {
    assert.equal(
      toToml({ filesystem: { '/a "b"': 'read' }, network: { enabled: false } }),
      '{"filesystem"={"/a \\"b\\""="read"},"network"={"enabled"=false}}'
    )
  })
})
