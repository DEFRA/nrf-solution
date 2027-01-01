import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { config } from '../src/config.js'
import {
  claudeModels,
  codexModels,
  newerVersionOf
} from '../src/latest-models.js'
import { codexCatalogue } from './fake-codex-models.js'
import {
  gptModel,
  haikuModel,
  lunaModel,
  newerOpus,
  noCodexModels,
  olderAstra,
  onClaudePlan,
  opusModel,
  solModel
} from './fixtures.js'
import { option } from './helpers.js'

describe('claudeModels', () => {
  /**
   * A fake Claude Code that knows one version of each model.
   * @param {{ version: string, minor: number }} installed - Its version, and the models' minor version
   * @returns {import('node:test').Mock<(command: import('../src/run.js').RunOptions) => Promise<string>>} How to run it
   */
  const claude = ({ version, minor }) =>
    mock.fn(async ({ args, onStdout, signal }) => {
      if (args[0] === 'auth') return onClaudePlan
      if (args[0] === '--version') return version
      const name = option({ args, name: '--model' })
      // In two parts, as it may arrive.
      const event = `{"type":"system","subtype":"init","model":"claude-${name}-5-${minor}"}\n`
      onStdout(event.slice(0, 50))
      assert.ok(!signal.aborted)
      onStdout(event.slice(50))
      assert.ok(signal.aborted, 'stopped before it answers')
      throw new Error('aborted')
    })

  it('gives the exact model each short name means, and asks again only once Claude Code is updated', async () => {
    const before = claude({ version: '2.0.1', minor: 5 })

    for (let asked = 0; asked < 2; asked += 1) {
      assert.deepEqual(await claudeModels({ run: before }), {
        review: opusModel,
        repeats: haikuModel,
        humanComments: 'claude-sonnet-5-5'
      })
    }
    const asks = before.mock.calls.filter(
      ({ arguments: [{ args }] }) => args[0] === '--print'
    )
    assert.equal(asks.length, 3)

    const after = claude({ version: '2.0.2', minor: 6 })
    const { review } = await claudeModels({ run: after })
    assert.equal(review, newerOpus)
  })

  it("gives the short name when Claude Code doesn't say, and asks again next time", async () => {
    const run = mock.fn(async ({ args }) => {
      if (args[0] === 'auth') return onClaudePlan
      if (args[0] === '--version') return '2.0.3'
      throw new Error('offline')
    })

    assert.equal((await claudeModels({ run })).review, 'opus')
    await claudeModels({ run })

    assert.equal(run.mock.callCount(), 10)
  })
})

describe('claudeModels when not on your plan', () => {
  it('asks nothing, as that would start a run on an API account', async () => {
    const run = mock.fn(
      async () => '{"loggedIn": true, "authMethod": "api_key"}'
    )

    assert.equal((await claudeModels({ run })).review, 'opus')
    assert.equal(run.mock.callCount(), 1)
  })
})

describe('codexModels', () => {
  const run = async () => codexCatalogue

  it('gives the newest of each kind that Codex lists', async () => {
    assert.deepEqual(await codexModels({ run }), {
      review: gptModel,
      repeats: lunaModel,
      humanComments: solModel
    })
  })

  it('uses an exact ID as it is', async () => {
    const { codex } = config.models
    config.models.codex = { ...codex, review: olderAstra }
    try {
      assert.equal((await codexModels({ run })).review, olderAstra)
    } finally {
      config.models.codex = codex
    }
  })

  it('uses the review model for a lesser kind Codex lists none of', async () => {
    const onlyAstra = JSON.stringify({
      models: [{ slug: gptModel, visibility: 'list' }]
    })

    assert.deepEqual(await codexModels({ run: async () => onlyAstra }), {
      review: gptModel,
      repeats: gptModel,
      humanComments: gptModel
    })
  })

  it('says when Codex lists none for reviews, or nothing that can be read', async () => {
    await assert.rejects(
      codexModels({ run: async () => noCodexModels }),
      /Codex lists no astra model/
    )
    await assert.rejects(
      codexModels({ run: async () => 'not JSON' }),
      /Codex couldn't say which models it has/
    )
  })
})

describe('newerVersionOf', () => {
  const latest = '2.1.358'
  const fetch = async (url) =>
    Response.json({ version: url.includes('codex') ? '0.180.0' : latest })

  it("gives the version published if it's newer than the one here", async () => {
    const claudeAt = (version) =>
      newerVersionOf({
        command: 'claude',
        run: async () => `${version} (Claude Code)`,
        fetch
      })

    assert.equal(await claudeAt('2.1.337'), latest)
    assert.equal(await claudeAt(latest), undefined)
    assert.equal(await claudeAt('2.2.0'), undefined)
  })

  it("gives nothing when npm can't be asked, or it isn't installed", async () => {
    const offline = async () => {
      throw new TypeError('fetch failed')
    }
    const notInstalled = async () => {
      throw new Error('spawn ENOENT')
    }

    assert.equal(
      await newerVersionOf({
        command: 'codex',
        run: async () => 'codex-cli 0.1.0',
        fetch: offline
      }),
      undefined
    )
    assert.equal(
      await newerVersionOf({ command: 'codex', run: notInstalled, fetch }),
      undefined
    )
  })
})
