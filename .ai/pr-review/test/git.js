import { execFileSync } from 'node:child_process'

// Commits the tests make, themselves or through the code under test, aren't
// signed: with commit.gpgsign on in your global config, each would call gpg,
// which adds about a sixth of a second to every commit. Set for the whole
// process on import, since the code under test runs git with process.env.
Object.assign(process.env, {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'commit.gpgsign',
  GIT_CONFIG_VALUE_0: 'false'
})

/**
 * Runs git in a test's repo.
 * @param {{ cwd: string, args: string[] }} command - Where to run it, and its arguments
 * @returns {string} What it printed, trimmed
 */
export const git = ({ cwd, args }) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()

/**
 * Sets who commits in a test's repo.
 * @param {string} repo - A repo the tests commit in
 */
export const identify = (repo) => {
  git({ cwd: repo, args: ['config', 'user.name', 'Test'] })
  git({ cwd: repo, args: ['config', 'user.email', 'test@example.com'] })
}
