import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { harnessStatuses } from '../src/harness-status.js'
import { allHarnesses, harnessNamed } from '../src/harness.js'
import { codexCatalogue } from './fake-codex-models.js'
import {
  codexOnApiKey,
  noCodexModels,
  notLoggedIn,
  onChatGptPlan,
  onClaudePlan
} from './fixtures.js'

const notInstalled = () => {
  throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
}
const exited = (stdout) => () => {
  throw Object.assign(new Error('exited 1'), { stdout })
}

const localModels = {
  models: { review: 'qwen', repeats: 'qwen', humanComments: 'qwen' }
}

const goodCodex = 'codex-cli 0.180.0'
/** npm, where the newest Codex is the one the tests have. */
const fetch = async () => Response.json({ version: '0.180.0' })

describe('harnessStatuses', () => {
  /**
   * @param {{ claude?: () => string, version?: () => string, login?: () => string, ollama?: () => Promise<typeof localModels | undefined>, serving?: () => string, catalogue?: () => string }} machine - What `claude auth status`, `codex --version` and `codex login status` do on it, the models Ollama has, and what `ollama --version` and `codex debug models` do
   * @returns {Promise<Record<string, import('../src/harness-status.js').NotReady | undefined>>} What stops each coding agent, by its name
   */
  const notReadyOn = async ({
    claude = () => onClaudePlan,
    version = () => goodCodex,
    login = () => onChatGptPlan,
    ollama = async () => localModels,
    catalogue = () => codexCatalogue,
    serving = () => 'ollama version is 0.40.21'
  }) => {
    const answers = { claude, codex: version, sh: login, ollama: serving }
    const statuses = await harnessStatuses({
      run: async ({ command, args }) =>
        args[0] === 'debug' ? catalogue() : answers[command](),
      fetch,
      harnesses: allHarnesses().map((harness) =>
        harness.name === 'ollama' ? { ...harness, uses: ollama } : harness
      )
    })
    return Object.fromEntries(
      statuses.map(({ name, notReady }) => [name, notReady])
    )
  }

  it('says nothing stops either when both are installed and signed in', async () => {
    assert.deepEqual(await notReadyOn({}), {
      claude: undefined,
      codex: undefined,
      ollama: undefined
    })
  })

  it('says which are missing, and how to install them', async () => {
    const { claude, codex } = await notReadyOn({
      claude: notInstalled,
      version: notInstalled
    })

    assert.match(claude.problem, /isn't installed/)
    assert.match(codex.problem, /isn't installed/)
    assert.match(codex.fix, /npm install/)
  })

  it('says to sign in to your Claude plan when signed out, or in a way that bills the API', async () => {
    for (const claude of [
      exited('{"loggedIn": false, "authMethod": "none"}'),
      () => '{"loggedIn": true, "authMethod": "api_key"}'
    ]) {
      const { claude: notReady } = await notReadyOn({ claude })

      assert.match(notReady.problem, /Claude plan/)
      assert.equal(notReady.fix, 'claude auth login')
    }
  })

  it('says when Codex is older than the bridge needs', async () => {
    for (const old of ['0.146.0', '0.179.9']) {
      const { codex } = await notReadyOn({ version: () => `codex-cli ${old}` })

      assert.match(codex.problem, new RegExp(`Codex ${old} is too old`))
    }
    for (const fine of ['0.180.1', '1.0.0']) {
      const { codex } = await notReadyOn({ version: () => `codex-cli ${fine}` })

      assert.equal(codex, undefined)
    }
  })

  it('says to sign in to your ChatGPT plan when signed out or on an API key', async () => {
    for (const login of [exited(notLoggedIn), () => codexOnApiKey]) {
      const { codex } = await notReadyOn({ login })

      assert.match(codex.problem, /ChatGPT plan/)
      assert.equal(codex.fix, 'codex login')
    }
  })

  it('lets Codex use a local model without a ChatGPT plan, but not without Codex', async () => {
    const signedOut = await notReadyOn({ login: exited(notLoggedIn) })
    assert.ok(signedOut.codex)
    assert.equal(signedOut.ollama, undefined)

    const { ollama } = await notReadyOn({ version: notInstalled })
    assert.match(ollama.problem, /Codex isn't installed/)
  })

  it("says when Ollama isn't installed or running, or has no model that will do", async () => {
    const unreachable = async () => {
      throw new TypeError('fetch failed')
    }
    const missing = await notReadyOn({
      ollama: unreachable,
      serving: notInstalled
    })
    const stopped = await notReadyOn({ ollama: unreachable })
    const empty = await notReadyOn({ ollama: async () => undefined })

    assert.match(missing.ollama.problem, /isn't installed/)
    assert.match(stopped.ollama.problem, /isn't running/)
    assert.match(empty.ollama.problem, /no model that can call tools/)
    assert.equal(empty.codex, undefined)
  })

  it("says when a model has to be loaded first, which doesn't stop it being used", async () => {
    const [ollama] = await harnessStatuses({
      run: async () => goodCodex,
      harnesses: [
        {
          ...harnessNamed('ollama'),
          uses: async () => ({ ...localModels, needsLoading: true })
        }
      ]
    })

    assert.equal(ollama.needsLoading, true)
    assert.equal(ollama.notReady, undefined)
  })

  it("says when Codex can't say which models it has, rather than blaming Ollama", async () => {
    const { codex } = await notReadyOn({ catalogue: () => noCodexModels })

    assert.match(codex.problem, /Codex lists no astra model/)
    assert.equal(codex.fix, 'codex update')
  })

  it("says when a newer version is out, which doesn't stop it being used", async () => {
    const [codex] = await harnessStatuses({
      run: async ({ command, args }) => {
        if (args[0] === 'debug') return codexCatalogue
        return command === 'sh' ? onChatGptPlan : goodCodex
      },
      harnesses: [harnessNamed('codex')],
      fetch
    })
    const [claude] = await harnessStatuses({
      run: async ({ args }) => (args[0] === 'auth' ? onClaudePlan : '0.1.0'),
      harnesses: [
        {
          ...harnessNamed('claude'),
          uses: async () => localModels
        }
      ],
      fetch
    })

    assert.equal(codex.newer, undefined)
    assert.deepEqual(claude.newer, { version: '0.180.0', fix: 'claude update' })
    assert.equal(claude.notReady, undefined)
  })
})
