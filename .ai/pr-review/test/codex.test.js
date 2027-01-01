import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { SETTINGS_ARGS, codexEnv, isOnChatGptPlan } from '../src/codex.js'
import { codexOnApiKey, notLoggedIn, onChatGptPlan } from './fixtures.js'
import { failedRun } from './helpers.js'

describe('codexEnv', () => {
  it('leaves out API keys and logins, and keeps the rest', () => {
    const kept = { PATH: '/bin', CODEX_HOME: '/yours' }

    assert.deepEqual(
      codexEnv({
        ...kept,
        SLACK_BOT_TOKEN: 'slack',
        ATLASSIAN_TOKEN: 'atlassian',
        OPENAI_API_KEY: 'key',
        OPENAI_BASE_URL: 'https://proxy',
        CODEX_API_KEY: 'key',
        CODEX_ACCESS_TOKEN: 'token',
        CODEX_OSS_BASE_URL: 'https://elsewhere',
        GH_TOKEN: 'github',
        SSH_AUTH_SOCK: '/agent'
      }),
      kept
    )
  })
})

describe('SETTINGS_ARGS', () => {
  it('replace your own settings, with no connectors, browser or web, and never asking to do more', () => {
    for (const arg of [
      '--ignore-user-config',
      'approval_policy="never"',
      'web_search="disabled"',
      'features.apps=false',
      'features.plugins=false',
      'features.browser_use=false'
    ]) {
      assert.ok(SETTINGS_ARGS.includes(arg), arg)
    }
  })

  it('leave out the setting that would sign you out of an API key', () => {
    assert.ok(!SETTINGS_ARGS.join(' ').includes('forced_login_method'))
  })
})

describe('isOnChatGptPlan', () => {
  it('is true only when signed in with ChatGPT', async () => {
    assert.equal(await isOnChatGptPlan(async () => `${onChatGptPlan}\n`), true)
    assert.equal(await isOnChatGptPlan(async () => codexOnApiKey), false)
    assert.equal(
      await isOnChatGptPlan(async () => {
        throw failedRun({ stdout: notLoggedIn })
      }),
      false
    )
  })
})
